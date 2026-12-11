/**
 * Taller automático: el disparador de assist/tallerAutomatico.ts contra PostgreSQL.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let db: typeof import("../db.ts").default;
let init: typeof import("./tallerAutomatico.ts").initTallerAutomatico;
const suf = String(process.hrtime.bigint()).slice(-8);
const T1 = 70_000 + Number(suf.slice(-3)), T2 = T1 + 1;
const TEC1 = `Téc-A-${suf}`, TEC2 = `Téc-B-${suf}`, FUR1 = `Fur-A-${suf}`, FUR2 = `Fur-B-${suf}`;
const ids: number[] = [];

async function crear(campos: Record<string, unknown> = {}, createdAtMs = Date.now()): Promise<number> {
  const cols = ["status", "priority", '"customerName"', '"customerPhone"', "address", "plate", '"trackingToken"', '"createdAtMs"', '"updatedAtMs"'];
  const vals: unknown[] = ["pendiente", "normal", "Prueba taller auto", "000", "Calle", "1234TST", `ta-${suf}-${ids.length}-${Math.random()}`, createdAtMs, createdAtMs];
  for (const [k, v] of Object.entries(campos)) { cols.push(`"${k}"`); vals.push(v); }
  const r = await db.query(
    `INSERT INTO roadside_assistances (${cols.join(",")}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, vals);
  ids.push(Number(r.rows[0].id));
  return Number(r.rows[0].id);
}
const leer = async (id: number) => (await db.query(
  `SELECT "tallerId", "tallerOrigen", "tallerRevisar", "tallerRevisarDetalle" FROM roadside_assistances WHERE id = $1`, [id])).rows[0];
const asignar = (id: number, campos: Record<string, unknown>) => db.query(
  `UPDATE roadside_assistances SET ${Object.keys(campos).map((k, i) => `"${k}" = $${i + 2}`).join(", ")} WHERE id = $1`,
  [id, ...Object.values(campos)]);
const auditoria = async (id: number) => (await db.query(
  `SELECT accion, detalle FROM app_auditoria WHERE entidad = 'roadside_assistance' AND entidad_id = $1 ORDER BY id`, [String(id)])).rows;

describe.skipIf(!RUN)("Taller automático por técnico y furgoneta", () => {
  beforeAll(async () => {
    db = (await import("../db.ts")).default;
    const { initDb } = await import("../db.ts");
    const { initAuditoria } = await import("../core/auditoriaSchema.ts");
    await initDb(); await initAuditoria();
    init = (await import("./tallerAutomatico.ts")).initTallerAutomatico;
    for (const [n, t] of [[TEC1, T1], [TEC2, T2]] as const) {
      await db.query(`INSERT INTO techs (name, status, "tallerId") VALUES ($1, 'disponible', $2) ON CONFLICT (name) DO UPDATE SET "tallerId" = EXCLUDED."tallerId"`, [n, t]);
    }
    for (const [n, t] of [[FUR1, T1], [FUR2, T2]] as const) {
      await db.query(`INSERT INTO roadside_vehicles (name, "tallerId", "createdAtMs", "updatedAtMs") VALUES ($1, $2, 0, 0)`, [n, t]);
    }
    await db.query(`DELETE FROM assist_taller_auto`).catch(() => {});
  }, 60_000);

  beforeEach(async () => {
    process.env.ASSIST_TALLER_AUTO = "1";
    await init();
  });

  afterAll(async () => {
    if (!RUN) return;
    delete process.env.ASSIST_TALLER_AUTO;
    await init();
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [ids]).catch(() => {});
    await db.query(`DELETE FROM techs WHERE name = ANY($1)`, [[TEC1, TEC2]]).catch(() => {});
    await db.query(`DELETE FROM roadside_vehicles WHERE name = ANY($1)`, [[FUR1, FUR2]]).catch(() => {});
  });

  it("alta con técnico y furgoneta del mismo taller: lo asigna y lo audita", async () => {
    const id = await crear({ assignedTechName: TEC1, assignedVehicleName: FUR1 });
    expect(await leer(id)).toMatchObject({ tallerId: T1, tallerOrigen: "auto_tecnico_furgoneta", tallerRevisar: null });
    expect((await auditoria(id)).map((x) => x.accion)).toEqual(["assist.taller.auto_asignado"]);
  });

  it("en cualquier orden: primero la furgoneta y luego el técnico, o al revés", async () => {
    const a = await crear();
    await asignar(a, { assignedVehicleName: FUR1 });
    expect((await leer(a)).tallerId).toBeNull(); // una sola evidencia: nada
    await asignar(a, { assignedTechName: TEC1 });
    expect(await leer(a)).toMatchObject({ tallerId: T1, tallerOrigen: "auto_tecnico_furgoneta" });

    const b = await crear();
    await asignar(b, { assignedTechName: TEC2 });
    expect((await leer(b)).tallerId).toBeNull();
    await asignar(b, { assignedVehicleName: FUR2 });
    expect((await leer(b)).tallerId).toBe(T2);
  });

  it("técnico y furgoneta de talleres distintos: no asigna y deja aviso «conflicto»", async () => {
    const id = await crear();
    await asignar(id, { assignedTechName: TEC1, assignedVehicleName: FUR2 });
    const r = await leer(id);
    expect(r.tallerId).toBeNull();
    expect(r.tallerRevisar).toBe("conflicto");
    expect(r.tallerRevisarDetalle).toMatchObject({ tecnico: T1, furgoneta: T2 });
    expect((await auditoria(id)).map((x) => x.accion)).toEqual(["assist.taller.revisar"]);
    // Al corregir la furgoneta, el aviso se va y se asigna.
    await asignar(id, { assignedVehicleName: FUR1 });
    expect(await leer(id)).toMatchObject({ tallerId: T1, tallerRevisar: null });
  });

  it("nunca sobrescribe un taller: si las evidencias apuntan a otro, aviso «reasignación»", async () => {
    const id = await crear({ tallerId: T1, tallerOrigen: "alta_usuario" });
    await asignar(id, { assignedTechName: TEC2, assignedVehicleName: FUR2 });
    const r = await leer(id);
    expect(r.tallerId).toBe(T1);
    expect(r.tallerOrigen).toBe("alta_usuario");
    expect(r.tallerRevisar).toBe("reasignacion");
    // Volver a un técnico y furgoneta de su taller quita el aviso.
    await asignar(id, { assignedTechName: TEC1, assignedVehicleName: FUR1 });
    expect((await leer(id)).tallerRevisar).toBeNull();
  });

  it("un cambio de taller hecho por alguien manda: origen «manual» y aviso resuelto", async () => {
    const id = await crear();
    await asignar(id, { assignedTechName: TEC1, assignedVehicleName: FUR2 });
    expect((await leer(id)).tallerRevisar).toBe("conflicto");
    await asignar(id, { tallerId: T2 });
    expect(await leer(id)).toMatchObject({ tallerId: T2, tallerOrigen: "manual", tallerRevisar: null });
  });

  it("las históricas (anteriores al encendido) no cambian aunque se editen", async () => {
    const vieja = await crear({}, 1_600_000_000_000);
    await asignar(vieja, { assignedTechName: TEC1, assignedVehicleName: FUR1 });
    expect(await leer(vieja)).toMatchObject({ tallerId: null, tallerOrigen: null, tallerRevisar: null });
  });

  it("apagado no hace nada; volver a encender no mueve la fecha de inicio", async () => {
    const desde = Number((await db.query(`SELECT desde_ms FROM assist_taller_auto`)).rows[0].desde_ms);
    process.env.ASSIST_TALLER_AUTO = "0";
    await init();
    const id = await crear({ assignedTechName: TEC1, assignedVehicleName: FUR1 });
    expect((await leer(id)).tallerId).toBeNull();
    process.env.ASSIST_TALLER_AUTO = "1";
    await init();
    expect(Number((await db.query(`SELECT desde_ms FROM assist_taller_auto`)).rows[0].desde_ms)).toBe(desde);
  });

  it("camino de Central: la asignación con COALESCE de connect/service.ts también asigna", async () => {
    const id = await crear({ origen: "central" });
    await db.query(
      `UPDATE roadside_assistances SET "assignedTechName" = COALESCE($1, "assignedTechName"),
              "assignedVehicleName" = COALESCE($2, "assignedVehicleName") WHERE id = $3`, [TEC2, FUR2, id]);
    expect(await leer(id)).toMatchObject({ tallerId: T2, tallerOrigen: "auto_tecnico_furgoneta" });
  });

  it("guardar sin cambiar técnico ni furgoneta no audita de nuevo", async () => {
    const id = await crear({ assignedTechName: TEC1, assignedVehicleName: FUR2 });
    const n = (await auditoria(id)).length;
    await asignar(id, { assignedTechName: TEC1, assignedVehicleName: FUR2 });
    expect((await auditoria(id)).length).toBe(n);
  });
});
