/**
 * La matrícula leída de la foto, escrita contra PostgreSQL de verdad, con la
 * IA simulada y la llave del vínculo de TyreControl encendida.
 *
 * Comprueba lo que la prueba unitaria no puede: que al escribir la matrícula
 * el disparador de la base apunta la asistencia en
 * `asistencia_tc_vinculos_cola` (para recalcular el vínculo con su empresa de
 * TC), y que cuando la matrícula NO se escribe tampoco se apunta.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { PeticionIA, RespuestaIA } from "../core/openaiService.ts";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

const pedirIA = vi.fn<(req: PeticionIA) => Promise<RespuestaIA<unknown>>>();
vi.mock("../core/openaiService.ts", () => ({ pedirIA: (req: PeticionIA) => pedirIA(req) }));

let db: typeof import("../db.ts").default;
let M: typeof import("./matriculaFoto.ts");
const suf = String(process.hrtime.bigint()).slice(-7);
const asis: number[] = [];

// La columna plate es NOT NULL DEFAULT '': «sin matrícula» es la cadena vacía.
async function crear(campos: Record<string, unknown> = {}): Promise<number> {
  const cols = ["status", "priority", '"customerName"', '"customerPhone"', "address", '"trackingToken"', '"createdAtMs"', '"updatedAtMs"'];
  const vals: unknown[] = ["pendiente", "normal", "Prueba matrícula IA", "000", "Calle", `mia-${suf}-${asis.length}`, Date.now(), Date.now()];
  for (const [k, v] of Object.entries(campos)) { cols.push(`"${k}"`); vals.push(v); }
  const r = await db.query(`INSERT INTO roadside_assistances (${cols.join(",")}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, vals);
  const id = Number(r.rows[0].id);
  asis.push(id);
  // El alta ya la apunta (INSERT): se vacía para ver solo lo que hace la foto.
  await db.query(`DELETE FROM asistencia_tc_vinculos_cola WHERE assistance_id = $1`, [id]);
  return id;
}
const fila = async (id: number) =>
  (await db.query(`SELECT plate, "plateRemolque", "plateMismatch", "paisMatricula" FROM roadside_assistances WHERE id = $1`, [id])).rows[0];
const enCola = async (id: number) =>
  (await db.query(`SELECT * FROM asistencia_tc_vinculos_cola WHERE assistance_id = $1`, [id])).rows[0];

/** La foto del camión de principio a fin: IA simulada → lectura → asistencia. */
async function fotoDelCamion(id: number, ia: { blanca: string | null; roja: string | null; pais: string | null }) {
  pedirIA.mockResolvedValueOnce({ ok: true, texto: JSON.stringify(ia), datos: ia, modelo: "simulado", duracionMs: 1 });
  const lectura = await M.leerMatriculasDeFoto("matricula_camion", "https://almacen.invalid/x.jpg");
  return { lectura, ...(await M.aplicarMatriculaDeFoto(db, id, "matricula_camion", lectura)) };
}

describe.skipIf(!RUN)("matrícula de la foto → asistencia → cola del vínculo TC", () => {
  beforeAll(async () => {
    process.env.TC_VINCULO_EMPRESA = "1";
    db = (await import("../db.ts")).default;
    const V = await import("../tyrecontrol/vinculoEmpresa.ts");
    await V.initVinculos();
    M = await import("./matriculaFoto.ts");
  }, 60_000);

  beforeEach(() => { pedirIA.mockReset(); });

  afterAll(async () => {
    if (!RUN) return;
    await db.query(`DELETE FROM asistencia_tc_vinculos_cola WHERE assistance_id = ANY($1)`, [asis]).catch(() => {});
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [asis]).catch(() => {});
  });

  it("sin matrícula: escribe la de la foto, su país, y apunta el recálculo del vínculo", async () => {
    const id = await crear();
    const r = await fotoDelCamion(id, { blanca: " 1234-bcd ", roja: null, pais: "E" });
    expect(r.plateAction).toBe("assigned");
    expect(await fila(id)).toMatchObject({ plate: "1234BCD", paisMatricula: "E", plateMismatch: false });
    expect(await enCola(id)).toMatchObject({ assistance_id: id, motivo: "UPDATE" });
  });

  it("con matrícula puesta a mano: no la pisa, marca la discrepancia y no apunta nada", async () => {
    const id = await crear({ plate: "9999-ZZZ" });
    const r = await fotoDelCamion(id, { blanca: "1234BCD", roja: null, pais: "F" });
    expect(r.plateAction).toBe("mismatch");
    expect(await fila(id)).toMatchObject({ plate: "9999-ZZZ", plateMismatch: true, paisMatricula: null });
    expect(await enCola(id)).toBeUndefined();
  });

  it("la misma matrícula con otro formato: no reescribe y no apunta", async () => {
    const id = await crear({ plate: "1234 bcd" });
    expect((await fotoDelCamion(id, { blanca: "1234BCD", roja: null, pais: null })).plateAction).toBe("match");
    expect((await fila(id)).plate).toBe("1234 bcd");
    expect(await enCola(id)).toBeUndefined();
  });

  it("IA sin respuesta (no configurada / timeout): la asistencia queda igual", async () => {
    const id = await crear();
    pedirIA.mockResolvedValueOnce({ ok: false, texto: "", modelo: "simulado", duracionMs: 0, error: "OPENAI_API_KEY no configurada" });
    const lectura = await M.leerMatriculasDeFoto("matricula_camion", "https://almacen.invalid/x.jpg");
    expect(await M.aplicarMatriculaDeFoto(db, id, "matricula_camion", lectura)).toEqual({ plateAction: "none", currentPlate: null, paisLeido: null });
    expect(await fila(id)).toMatchObject({ plate: "", plateMismatch: false });
    expect(await enCola(id)).toBeUndefined();
  });

  it("solo el remolque en la foto: no se escribe como tractora ni en plateRemolque", async () => {
    const id = await crear();
    const r = await fotoDelCamion(id, { blanca: "R-1234-BCD", roja: null, pais: "E" });
    expect(r.lectura).toMatchObject({ detectedPlate: null, detectedRemolquePlate: "R1234BCD" });
    expect(await fila(id)).toMatchObject({ plate: "", plateRemolque: null });
    expect(await enCola(id)).toBeUndefined();
  });

  it("matrícula extranjera: se escribe; el país solo si es una letra de la UE", async () => {
    const id = await crear();
    await fotoDelCamion(id, { blanca: "AB-123-CD", roja: null, pais: "Francia" });
    expect(await fila(id)).toMatchObject({ plate: "AB123CD", paisMatricula: null });
    expect(await enCola(id)).toBeTruthy();
  });
});
