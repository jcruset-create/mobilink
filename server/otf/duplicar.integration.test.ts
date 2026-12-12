/**
 * Duplicar una OTF, contra PostgreSQL: la copia lleva la planificación y nada
 * de la ejecución. Contra base de verdad porque lo que puede fallar es el SQL
 * (una columna que no existe, un ::jsonb que falta).
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { duplicarOtf } from "./duplicar.ts";

const CORRE = process.env.RUN_DB_TESTS === "1" && Boolean(process.env.DATABASE_URL);
const describeSiHayBase = CORRE ? describe : describe.skip;

const pos = (codigo: string, eje: number, lado: string, ie: string | null = null) => ({
  id: `id-${codigo}`, codigo, nombre: codigo, eje, lado, interiorExterior: ie, x: 1, y: 2, w: 14, h: 14, montado: null,
});
const RUEDAS = {
  tcEmpresaId: "emp", tcVehiculoId: "veh", tcTipoVehiculoId: "tipo", tipoNombre: "Tractora", config: "4x2",
  posiciones: [pos("E1_IZQ", 1, "izq"), pos("E1_DER", 1, "der"), pos("E2_IZQ_EXT", 2, "izq", "ext"), pos("E2_IZQ_INT", 2, "izq", "int")],
  seleccion: ["E1_IZQ", "E2_IZQ_EXT"],
  intervenciones: [{ codigo: "E1_IZQ", tipo: "pinchazo" }, { codigo: "E2_IZQ_EXT", tipo: "cambio" }],
  referenciaId: "ref", marca: "Continental", modelo: "Conti Hybrid", medida: "315/70R22.5", condicion: "nuevo",
};

describeSiHayBase("duplicar una OTF", () => {
  let db: any;
  let origen = 0;
  let copia = 0;
  const ahora = Date.now();

  beforeAll(async () => {
    db = (await import("../db.ts")).default;
    // Una orden YA EJECUTADA: todo lo de la ejecución relleno.
    origen = Number((await db.query(
      `INSERT INTO otf ("clientName","baseName",direccion,"knownPlaceId","fechaProgramadaMs",status,"assignedTechName",
         "assignedVehicleName",notas,"contactoNombre","contactoTelefono","emailInforme","firmaUrl","firmanteNombre",
         "departedAtMs","arrivedAtBaseMs","finishedAtMs","vistaAtMs","trackingToken","informeEnviadoAtMs","informeResultado",
         "avisoLlegadaAtMs","sinResponsable","createdAtMs","updatedAtMs")
       VALUES ('Duplicar SA','Base Prueba','Calle Ficticia 1',NULL,$1,'finalizada','Operario Dup',
         'Furgoneta 010','Plaza 4','Jordi','600000000','flota@ejemplo.test','https://x/firma.png','Pepe',
         $1,$1,$1,$1,'tok-dup-${ahora}',$1,'enviado',$1,true,$1,$1) RETURNING id`, [ahora])).rows[0].id);
    const t = await db.query(
      `INSERT INTO otf_trabajos ("otfId",plate,"plateRemolque","tipoVehiculo","trabajoPlantilla",trabajo,status,origen,
         observaciones,neumaticos,"iniciadoAtMs","finalizadoAtMs","motivoNoRealizado","matriculaLeida",checklist,"tcMontaje",
         "createdAtMs","updatedAtMs")
       VALUES ($1,'2427MLK','R4455BCD','Tractora','Reparar pinchazo','Reparar pinchazo','finalizado','tecnico',
         'Plaza 12',$2::jsonb,$3,$3,'no habia nadie','2427MLK','[{"texto":"Presiones","hecho":true}]'::jsonb,'{"ok":true}'::jsonb,$3,$3)
       RETURNING id`, [origen, JSON.stringify(RUEDAS), ahora]);
    await db.query(
      `INSERT INTO otf_trabajo_material ("trabajoId","otfId",tipo,descripcion,cantidad,"creadoPor","createdAtMs")
       VALUES ($1,$2,'otro','Válvula puesta por el operario',1,'tecnico',$3)`, [t.rows[0].id, origen, ahora]);
    await db.query(
      `INSERT INTO otf_trabajos ("otfId",plate,trabajo,status,"createdAtMs","updatedAtMs") VALUES ($1,'1234ABC','Revisar','no_realizado',$2,$2)`,
      [origen, ahora]);

    const tx = await db.connect();
    try {
      await tx.query("BEGIN");
      const r = await duplicarOtf(tx, origen, { operario: "Operario Dup", esperaAsistenciaId: null, ahora: ahora + 1 });
      await tx.query("COMMIT");
      copia = r!.id;
      expect(r!.trabajos).toBe(2);
    } finally {
      tx.release();
    }
  });

  afterAll(async () => {
    if (!db) return;
    await db.query(`DELETE FROM otf_trabajo_material WHERE "otfId" = ANY($1)`, [[origen, copia]]);
    await db.query(`DELETE FROM otf WHERE id = ANY($1)`, [[origen, copia]]);
  });

  it("la orden nueva: misma planificación, planificada, sin fecha y sin nada de la ejecución", async () => {
    const o = (await db.query(`SELECT * FROM otf WHERE id = $1`, [copia])).rows[0];
    expect(o).toMatchObject({
      clientName: "Duplicar SA", baseName: "Base Prueba", direccion: "Calle Ficticia 1", assignedTechName: "Operario Dup",
      assignedVehicleName: "Furgoneta 010", notas: "Plaza 4", contactoNombre: "Jordi", contactoTelefono: "600000000",
      emailInforme: "flota@ejemplo.test", status: "planificada",
    });
    for (const c of ["fechaProgramadaMs", "firmaUrl", "firmanteNombre", "departedAtMs", "arrivedAtBaseMs", "finishedAtMs",
      "vistaAtMs", "trackingToken", "informeEnviadoAtMs", "informeResultado", "avisoLlegadaAtMs"]) {
      expect(o[c], c).toBeNull();
    }
    expect(o.sinResponsable).toBe(false);
  });

  it("los trabajos: mismas matrículas, trabajo, observaciones y ruedas; pendientes y sin ejecución", async () => {
    const ts = (await db.query(`SELECT * FROM otf_trabajos WHERE "otfId" = $1 ORDER BY id`, [copia])).rows;
    expect(ts).toHaveLength(2);
    expect(ts[0]).toMatchObject({
      plate: "2427MLK", plateRemolque: "R4455BCD", tipoVehiculo: "Tractora", trabajo: "Reparar pinchazo",
      observaciones: "Plaza 12", status: "pendiente", origen: "oficina",
    });
    expect(ts[0].neumaticos.seleccion).toEqual(["E1_IZQ", "E2_IZQ_EXT"]);
    expect(ts[0].neumaticos.intervenciones.map((i: any) => [i.codigo, i.tipo])).toEqual([["E1_IZQ", "pinchazo"], ["E2_IZQ_EXT", "cambio"]]);
    for (const c of ["iniciadoAtMs", "finalizadoAtMs", "motivoNoRealizado", "matriculaLeida", "checklist", "tcMontaje"]) {
      expect(ts[0][c], c).toBeNull();
    }
    expect(ts[1]).toMatchObject({ plate: "1234ABC", status: "pendiente" });
  });

  it("material: solo el neumático a montar, no lo que puso el operario", async () => {
    const m = (await db.query(`SELECT * FROM otf_trabajo_material WHERE "otfId" = $1`, [copia])).rows;
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ tipo: "neumatico", descripcion: "315/70R22.5", cantidad: 1, creadoPor: "oficina" });
  });

  it("la de origen no cambia", async () => {
    const o = (await db.query(`SELECT status, "trackingToken" FROM otf WHERE id = $1`, [origen])).rows[0];
    expect(o).toEqual({ status: "finalizada", trackingToken: `tok-dup-${ahora}` });
  });

  it("una OTF que no existe: nada", async () => {
    const tx = await db.connect();
    try {
      expect(await duplicarOtf(tx, -1, { operario: null, esperaAsistenciaId: null, ahora })).toBeNull();
    } finally {
      tx.release();
    }
  });
});
