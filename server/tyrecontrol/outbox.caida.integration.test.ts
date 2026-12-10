/**
 * El proceso muere ENTRE la escritura en TyreControl y la confirmación de la
 * cola (Fase 0 · PR-0b), y el índice único no se puede crear o tiene que
 * esperar. Contra PostgreSQL real, con la cola y el servicio de reparación
 * REALES: solo TyreControl está simulado.
 *
 *  · En sitio: TC registra la reparación y no contesta nunca. La operación se
 *    queda en PROCESSING, el recuperador la rescata y el reintento encuentra
 *    la evidencia por la incidencia: la rueda se repara UNA vez.
 *  · En taller: igual, pero sin evidencia posible → revisión manual, y el RPC
 *    no se repite.
 *  · Si el índice único no se puede crear (duplicados previos) o una
 *    transacción abierta lo retiene, el arranque sigue y la cola no duplica.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

/* ── TyreControl simulado ──────────────────────────────────────────────── */

/** Lo que TC ha registrado de verdad: incidencia → operación, y reparaciones en taller. */
let tcOperacionPorIncidencia: Record<string, string> = {};
let tcReparacionesTaller = 0;
let tcResolucionesEnSitio = 0;
/** Si está, la próxima llamada a ese RPC registra en TC y luego NO contesta nunca. */
let colgarEn: string | null = null;
let estadoRueda = "montado";
let siguienteIncidencia = 0;

vi.mock("./estadoVehiculo.ts", () => ({
  estadoDeVehiculo: async () => ({
    vehiculo: { tcVehicleId: "veh-1" }, ejes: [],
    posiciones: [{
      posicionId: "pos-1", codigoPosicion: "E2_IZQ_EXT", eje: 2, ordenVisual: 1,
      montajeActualId: "mon-1", neumatico: { neumaticoId: "neu-1", estado: estadoRueda },
      fechaMontaje: null, kmMontaje: null, ultimaRevision: null,
    }],
    resumen: { posiciones: 1, montados: 1, alertas: 0, profundidadMinimaMm: null, ultimaRevisionFecha: null },
  }),
}));

const nunca = () => new Promise<never>(() => {});

vi.mock("./sesion.ts", () => ({
  clienteTyreControl: async () => ({
    rpc: async (nombre: string, args: any) => {
      if (nombre === "tc_resolver_incidencia_parcial") {
        tcResolucionesEnSitio++;
        tcOperacionPorIncidencia[args.p_incidencia_id] = `op-${args.p_incidencia_id}`;
      }
      if (nombre === "tc_registrar_reparacion") tcReparacionesTaller++;
      if (colgarEn === nombre) { colgarEn = null; return nunca(); }
      return { data: "op-taller", error: null };
    },
    from: (tabla: string) => {
      const api: any = {
        insert: () => ({
          select: () => ({
            single: async () => ({
              data: { id: tabla === "tc_incidencias" ? `inc-${++siguienteIncidencia}` : "prob-1" }, error: null,
            }),
          }),
        }),
        select: () => api,
        eq: (col: string, val: any) => { if (col === "incidencia_id") api._inc = val; return api; },
        limit: async () => {
          const op = api._inc ? tcOperacionPorIncidencia[api._inc] : null;
          return { data: op ? [{ id: op }] : [], error: null };
        },
      };
      return api;
    },
  }),
  olvidarSesionTc: () => {},
}));

let db: typeof import("../db.ts").default;
let outbox: typeof import("./outbox.ts");
let schema: typeof import("./schema.ts");

const sufijo = String(process.hrtime.bigint()).slice(-9);
let asistencia = 0;
const EMPRESA = `emp-${sufijo}`;
const PLAN = {
  tcVehicleId: "veh-1", tcEmpresaId: EMPRESA, posicionCodigo: "E2_IZQ_EXT",
  tipo: "pinchazo" as const, resultado: "reparado" as const, observaciones: "prueba de caída",
  montajeEsperado: "mon-1", neumaticoEsperado: "neu-1",
};
const corr = () => `assist:${asistencia}:tc:repair:E2_IZQ_EXT`;

async function fila() {
  return (await db.query(
    `SELECT * FROM integration_operations WHERE correlation_id = $1 ORDER BY id DESC LIMIT 1`, [corr()])).rows[0];
}

/** El proceso «muere»: la operación se queda en PROCESSING y envejece más que el lease. */
async function morirYRecuperar() {
  await db.query(`UPDATE integration_operations SET updated_at_ms = $2 WHERE correlation_id = $1`,
    [corr(), Date.now() - outbox.LEASE_MS - 1000]);
  expect(await outbox.recuperarHuerfanas()).toBe(1);
  await db.query(`UPDATE integration_operations SET updated_at_ms = updated_at_ms - $2 WHERE correlation_id = $1`,
    [corr(), outbox.esperaTrasIntentos(1) + 1000]);
}

/** Lanza procesar sin esperarlo (se queda colgado en el RPC) y da tiempo a que llegue. */
async function procesarHastaColgarse(op: any) {
  void outbox.procesar(op);
  for (let i = 0; i < 50 && colgarEn !== null; i++) await new Promise((r) => setTimeout(r, 20));
  expect(colgarEn).toBeNull();
}

describe.skipIf(!RUN)("Caída entre TyreControl y la confirmación de la cola", () => {
  beforeAll(async () => {
    db = (await import("../db.ts")).default;
    const { initDb } = await import("../db.ts");
    const { initIntegrationHub } = await import("../integration-hub/index.ts");
    schema = await import("./schema.ts");
    await initDb(); await initIntegrationHub(); await schema.initTyreControlAssist();
    outbox = await import("./outbox.ts");
    const r = await db.query(
      `INSERT INTO roadside_assistances
         (status, priority, "customerName", "customerPhone", address, plate,
          "descripcionAveria", "trackingToken", "createdAtMs", "updatedAtMs")
       VALUES ('finalizada','normal','C','600','Calle','1234ABC','Pinchazo',$1,$2,$2)
       RETURNING id`, [`tok-caida-${sufijo}`, Date.now()]);
    asistencia = Number(r.rows[0].id);
  }, 120_000);

  afterAll(async () => {
    if (!RUN) return;
    await db.query(`DELETE FROM integration_operation_logs WHERE correlation_id LIKE $1`, [`assist:${asistencia}:%`]).catch(() => {});
    await db.query(`DELETE FROM integration_operations WHERE correlation_id LIKE $1 OR correlation_id LIKE $2`,
      [`assist:${asistencia}:%`, `dup-${sufijo}%`]).catch(() => {});
    await db.query(`DELETE FROM roadside_assistances WHERE id = $1`, [asistencia]).catch(() => {});
    delete process.env.TC_INDICE_ESPERA_MS;
    await schema.asegurarIndiceUnicoCola();
  }, 60_000);

  beforeEach(async () => {
    tcOperacionPorIncidencia = {}; tcReparacionesTaller = 0; tcResolucionesEnSitio = 0;
    colgarEn = null; estadoRueda = "montado";
    process.env.TYRE_CONTROL_WRITE_ENABLED = "true";
    process.env.TYRE_CONTROL_REPAIR_SYNC_ENABLED = "true";
    process.env.TYRE_CONTROL_SYNC_COMPANIES = EMPRESA;
    await db.query(`DELETE FROM integration_operations WHERE correlation_id LIKE $1`, [`assist:${asistencia}:%`]);
    await db.query(`UPDATE roadside_assistances SET "tcSyncEstado" = NULL, "tcIncidenciaId" = NULL,
                    "tcOperacionTcId" = NULL WHERE id = $1`, [asistencia]);
  });

  afterEach(() => {
    delete process.env.TYRE_CONTROL_WRITE_ENABLED;
    delete process.env.TYRE_CONTROL_REPAIR_SYNC_ENABLED;
    delete process.env.TYRE_CONTROL_SYNC_COMPANIES;
  });

  it("en sitio: TC registró la reparación y el proceso murió; el reintento NO repara otra vez", async () => {
    await outbox.encolarReparacion({ assistanceId: asistencia, plan: PLAN, refRueda: "E2_IZQ_EXT" });
    colgarEn = "tc_resolver_incidencia_parcial";
    await procesarHastaColgarse(await outbox.reclamarSiguiente());

    // TC ya tiene la reparación; la cola no lo sabe, pero sí conoce la incidencia.
    expect(tcResolucionesEnSitio).toBe(1);
    expect(await fila()).toMatchObject({ status: "PROCESSING" });
    expect((await fila()).response_payload).toMatchObject({ incidenciaId: "inc-1" });

    await morirYRecuperar();
    expect(await outbox.procesar(await outbox.reclamarSiguiente())).toBe("COMPLETED");

    expect(tcResolucionesEnSitio).toBe(1); // ← la rueda se reparó UNA vez
    expect(await fila()).toMatchObject({ status: "COMPLETED" });
    const a = await db.query(`SELECT "tcSyncEstado", "tcOperacionTcId" FROM roadside_assistances WHERE id = $1`, [asistencia]);
    expect(a.rows[0]).toEqual({ tcSyncEstado: "SINCRONIZADA", tcOperacionTcId: "op-inc-1" });
  });

  it("en taller: sin evidencia posible, el reintento va a una persona y NO repite el RPC", async () => {
    estadoRueda = "almacen";
    await outbox.encolarReparacion({ assistanceId: asistencia, plan: PLAN, refRueda: "E2_IZQ_EXT" });
    colgarEn = "tc_registrar_reparacion";
    await procesarHastaColgarse(await outbox.reclamarSiguiente());
    expect(tcReparacionesTaller).toBe(1);

    await morirYRecuperar();
    expect(await outbox.procesar(await outbox.reclamarSiguiente())).toBe("MANUAL_REVIEW");
    expect(tcReparacionesTaller).toBe(1);
    const a = await db.query(`SELECT "tcSyncEstado" FROM roadside_assistances WHERE id = $1`, [asistencia]);
    expect(a.rows[0].tcSyncEstado).toBe("REVISION");
  });

  it("si el índice no se puede crear (duplicados previos), el arranque sigue y la cola no duplica", async () => {
    await db.query(`DROP INDEX IF EXISTS ${schema.INDICE_UNICO_COLA}`);
    for (let i = 0; i < 2; i++) {
      await db.query(
        `INSERT INTO integration_operations (tenant_id, operation_type, source_system, target_system,
           correlation_id, status, retry_count, created_at_ms, updated_at_ms)
         VALUES ('assist','TC_TYRE_REPAIR','assist','tyrecontrol',$1,'COMPLETED',0,1,1)`, [`dup-${sufijo}`]);
    }
    expect(await schema.asegurarIndiceUnicoCola()).toBe("no_creado");
    const idx = await db.query(`SELECT 1 FROM pg_class WHERE relname = $1`, [schema.INDICE_UNICO_COLA]);
    expect(idx.rows).toHaveLength(0); // ni un índice inválido a medias

    const rs = await Promise.all(Array.from({ length: 8 }, () =>
      outbox.encolarReparacion({ assistanceId: asistencia, plan: PLAN, refRueda: "E2_IZQ_EXT" })));
    expect(rs.filter((r) => r.encolada)).toHaveLength(1); // cerrojo + comprobación previa

    await db.query(`DELETE FROM integration_operations WHERE correlation_id = $1`, [`dup-${sufijo}`]);
    expect(await schema.asegurarIndiceUnicoCola()).toBe("creado");
  });

  it("una transacción abierta no retiene el arranque: se rinde a tiempo y lo crea la siguiente vez", async () => {
    await db.query(`DROP INDEX IF EXISTS ${schema.INDICE_UNICO_COLA}`);
    const larga = await db.connect();
    try {
      await larga.query("BEGIN");
      // Una transacción olvidada que escribió en la tabla y no ha terminado:
      // es lo que hace esperar a CREATE INDEX CONCURRENTLY.
      await larga.query("LOCK TABLE integration_operations IN ROW EXCLUSIVE MODE");
      process.env.TC_INDICE_ESPERA_MS = "500";
      const t0 = Date.now();
      expect(await schema.asegurarIndiceUnicoCola()).toBe("no_creado");
      expect(Date.now() - t0).toBeLessThan(10_000);
    } finally {
      await larga.query("ROLLBACK").catch(() => {});
      larga.release();
      delete process.env.TC_INDICE_ESPERA_MS;
    }
    expect(await schema.asegurarIndiceUnicoCola()).toBe("creado");
    const v = await db.query(
      `SELECT i.indisvalid FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.relname = $1`,
      [schema.INDICE_UNICO_COLA]);
    expect(v.rows[0].indisvalid).toBe(true);
  });
});
