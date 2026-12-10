/**
 * Robustez de la cola de TyreControl (Fase 0 · PR-0b), contra PostgreSQL real.
 *
 *  · Idempotencia garantizada por la BASE, también después de completar.
 *  · Diez cierres simultáneos de la misma rueda encolan UNA operación.
 *  · Central y Assist resuelven la misma intervención a la misma clave.
 *  · Huérfanas en PROCESSING: se recuperan, y el siguiente intento sabe que el
 *    anterior pudo escribir.
 *  · Un intento que perdió la operación no pisa al que la tiene.
 *  · Backoff exponencial y tope de intentos.
 *  · La incidencia queda apuntada en la operación antes del RPC.
 *  · El reintento manual no procesa dos veces una operación en curso.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

/** Lo que hace la ejecución simulada; recibe lo mismo que la real. */
type Ejecutor = (plan: any, opciones: any) => Promise<any>;
const COMPLETAR: Ejecutor = async () =>
  ({ estado: "COMPLETED", operacionTcId: "op-1", incidenciaId: "inc-1", camino: "en_sitio" });
let ejecutor: Ejecutor = COMPLETAR;
let llamadas: { plan: any; opciones: any }[] = [];

vi.mock("./reparacionServicio.ts", () => ({
  ejecutarReparacion: async (plan: any, opciones: any) => {
    llamadas.push({ plan, opciones });
    return ejecutor(plan, opciones);
  },
  situacionDePosicion: async () => ({
    posicionId: "pos-1", montajeActualId: "mon-1", neumaticoId: "neu-1", estadoNeumatico: "montado",
  }),
}));

let db: typeof import("../db.ts").default;
let outbox: typeof import("./outbox.ts");
let identidad: typeof import("./identidadIntervencion.ts");
let schema: typeof import("./schema.ts");

const sufijo = String(process.hrtime.bigint()).slice(-9);
let asistencia = 0;
let central = 0;

const PLAN = {
  tcVehicleId: "veh-1", tcEmpresaId: `emp-${sufijo}`, posicionCodigo: "E2_IZQ_EXT",
  tipo: "pinchazo" as const, resultado: "reparado" as const, observaciones: "prueba",
};
const corr = (rueda = "E2_IZQ_EXT") => `assist:${asistencia}:tc:repair:${rueda}`;

async function fila(correlationId = corr()) {
  const r = await db.query(
    `SELECT * FROM integration_operations WHERE correlation_id = $1 ORDER BY id DESC LIMIT 1`, [correlationId]);
  return r.rows[0];
}

async function encolarYReclamar() {
  await outbox.encolarReparacion({ assistanceId: asistencia, plan: PLAN, refRueda: "E2_IZQ_EXT" });
  const op = await outbox.reclamarSiguiente();
  expect(op).toBeTruthy();
  return op;
}

describe.skipIf(!RUN)("Robustez de la cola de TyreControl", () => {
  beforeAll(async () => {
    db = (await import("../db.ts")).default;
    const { initDb } = await import("../db.ts");
    const { initIntegrationHub } = await import("../integration-hub/index.ts");
    const { initConnect } = await import("../connect/schema.ts");
    schema = await import("./schema.ts");
    await initDb(); await initIntegrationHub(); await initConnect(); await schema.initTyreControlAssist();
    outbox = await import("./outbox.ts");
    identidad = await import("./identidadIntervencion.ts");

    const r = await db.query(
      `INSERT INTO roadside_assistances
         (status, priority, "customerName", "customerPhone", address, plate,
          "descripcionAveria", "trackingToken", "createdAtMs", "updatedAtMs")
       VALUES ('finalizada','normal','C','600','Calle','1234ABC','Pinchazo',$1,$2,$2)
       RETURNING id`,
      [`tok-rob-${sufijo}`, Date.now()]);
    asistencia = Number(r.rows[0].id);

    const c = await db.query(
      `INSERT INTO connect_assistances (uuid, status, "coreAssistanceId", "createdAtMs", "updatedAtMs")
       VALUES ($1, 'finished', $2, $3, $3) RETURNING id`,
      [`uuid-rob-${sufijo}`, asistencia, Date.now()]);
    central = Number(c.rows[0].id);
  }, 120_000);

  afterAll(async () => {
    if (!RUN) return;
    await db.query(`DELETE FROM integration_operation_logs WHERE correlation_id LIKE $1`,
      [`assist:${asistencia}:%`]).catch(() => {});
    await db.query(`DELETE FROM integration_operations WHERE correlation_id LIKE $1`,
      [`assist:${asistencia}:%`]).catch(() => {});
    await db.query(`DELETE FROM connect_assistances WHERE id = $1`, [central]).catch(() => {});
    await db.query(`DELETE FROM roadside_assistances WHERE id = $1`, [asistencia]).catch(() => {});
  }, 30_000);

  beforeEach(async () => {
    ejecutor = COMPLETAR;
    llamadas = [];
    process.env.TYRE_CONTROL_WRITE_ENABLED = "true";
    process.env.TYRE_CONTROL_REPAIR_SYNC_ENABLED = "true";
    process.env.TYRE_CONTROL_SYNC_COMPANIES = PLAN.tcEmpresaId;
    await db.query(`DELETE FROM integration_operations WHERE correlation_id LIKE $1`,
      [`assist:${asistencia}:%`]).catch(() => {});
    await db.query(
      `UPDATE roadside_assistances SET "tcSyncEstado" = NULL, "tcSyncMotivo" = NULL,
              "tcIncidenciaId" = NULL, "tcOperacionTcId" = NULL WHERE id = $1`, [asistencia]);
  });

  afterEach(() => {
    delete process.env.TYRE_CONTROL_WRITE_ENABLED;
    delete process.env.TYRE_CONTROL_REPAIR_SYNC_ENABLED;
    delete process.env.TYRE_CONTROL_SYNC_COMPANIES;
  });

  /* ── Idempotencia ──────────────────────────────────────────────────────── */

  it("el índice único existe y es válido tras el arranque", async () => {
    const r = await db.query(
      `SELECT i.indisvalid, i.indisunique FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
        WHERE c.relname = $1`, [schema.INDICE_UNICO_COLA]);
    expect(r.rows[0]).toEqual({ indisvalid: true, indisunique: true });
  });

  it("la BASE impide una segunda fila de un hecho ya completado, aunque se salte el código", async () => {
    const op = await encolarYReclamar();
    expect(await outbox.procesar(op)).toBe("COMPLETED");

    await expect(db.query(
      `INSERT INTO integration_operations
         (tenant_id, operation_type, source_system, target_system, correlation_id,
          status, retry_count, created_at_ms, updated_at_ms)
       VALUES ('central','TC_TYRE_REPAIR','central','tyrecontrol',$1,'RECEIVED',0,1,1)`, [corr()]),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("una operación cancelada no bloquea volver a encolar el hecho", async () => {
    await outbox.encolarReparacion({ assistanceId: asistencia, plan: PLAN, refRueda: "E2_IZQ_EXT" });
    await db.query(`UPDATE integration_operations SET status = 'CANCELLED' WHERE correlation_id = $1`, [corr()]);
    const otra = await outbox.encolarReparacion({ assistanceId: asistencia, plan: PLAN, refRueda: "E2_IZQ_EXT" });
    expect(otra.encolada).toBe(true);
  });

  it("diez cierres simultáneos de la misma rueda encolan UNA sola operación", async () => {
    const rs = await Promise.all(Array.from({ length: 10 }, () =>
      outbox.encolarReparacion({ assistanceId: asistencia, plan: PLAN, refRueda: "E2_IZQ_EXT" })));
    expect(rs.filter((r) => r.encolada)).toHaveLength(1);
    const n = await db.query(`SELECT count(*)::int n FROM integration_operations WHERE correlation_id = $1`, [corr()]);
    expect(n.rows[0].n).toBe(1);
  });

  /* ── Identidad entre Central y Assist ──────────────────────────────────── */

  it("una asistencia de Central enlazada a Assist resuelve a la MISMA clave", async () => {
    const desdeCentral = await identidad.resolverIdentidadIntervencion({ centralAssistanceId: central });
    const desdeAssist = await identidad.resolverIdentidadIntervencion({ assistanceId: asistencia });
    expect(desdeCentral).toBe(desdeAssist);
    expect(outbox.correlacionDeIntervencion(desdeCentral, "E2_IZQ_EXT")).toBe(corr());
  });

  it("y por tanto Central no puede encolar la rueda que ya encoló Assist", async () => {
    await outbox.encolarReparacion({ assistanceId: asistencia, plan: PLAN, refRueda: "E2_IZQ_EXT" });
    const clave = outbox.correlacionDeIntervencion(
      await identidad.resolverIdentidadIntervencion({ centralAssistanceId: `uuid-rob-${sufijo}` }), "E2_IZQ_EXT");
    await expect(db.query(
      `INSERT INTO integration_operations
         (tenant_id, operation_type, source_system, target_system, correlation_id,
          status, retry_count, created_at_ms, updated_at_ms)
       VALUES ('central','TC_TYRE_REPAIR','central','tyrecontrol',$1,'RECEIVED',0,1,1)`, [clave]),
    ).rejects.toMatchObject({ code: "23505" });
  });

  /* ── Huérfanas y concurrencia ──────────────────────────────────────────── */

  it("una operación colgada en PROCESSING se recupera y el siguiente intento lo sabe", async () => {
    await encolarYReclamar();
    // El proceso murió: lleva más que el lease en PROCESSING.
    await db.query(`UPDATE integration_operations SET updated_at_ms = $2 WHERE correlation_id = $1`,
      [corr(), Date.now() - outbox.LEASE_MS - 1000]);

    expect(await outbox.recuperarHuerfanas()).toBe(1);
    expect(await fila()).toMatchObject({ status: "RETRY_PENDING", error_code: "tc_recuperada", retry_count: 1 });

    await db.query(`UPDATE integration_operations SET updated_at_ms = updated_at_ms - $2 WHERE correlation_id = $1`,
      [corr(), outbox.esperaTrasIntentos(1) + 1000]);
    const op = await outbox.reclamarSiguiente();
    await outbox.procesar(op);
    expect(llamadas.at(-1)?.opciones.intentoPrevioIncierto).toBe(true);
  });

  it("una operación en curso dentro del lease NO se toca", async () => {
    await encolarYReclamar();
    expect(await outbox.recuperarHuerfanas()).toBe(0);
    expect(await fila()).toMatchObject({ status: "PROCESSING" });
  });

  it("un intento que perdió la operación no pisa al que la tiene ahora", async () => {
    const viejo = await encolarYReclamar();
    // Mientras el intento viejo «trabaja», el recuperador la rescata y otro la coge.
    await db.query(`UPDATE integration_operations SET updated_at_ms = $2 WHERE id = $1`,
      [viejo.id, Date.now() - outbox.LEASE_MS - 1000]);
    await outbox.recuperarHuerfanas();
    await db.query(`UPDATE integration_operations SET updated_at_ms = updated_at_ms - $2 WHERE id = $1`,
      [viejo.id, outbox.esperaTrasIntentos(1) + 1000]);
    const nuevo = await outbox.reclamarSiguiente();
    expect(nuevo?.id).toBe(viejo.id);

    // El viejo termina tarde: no debe cerrar la operación ni anotar la asistencia.
    expect(await outbox.procesar(viejo)).toBe("PERDIDA");
    expect(await fila()).toMatchObject({ status: "PROCESSING" });
    const a = await db.query(`SELECT "tcSyncEstado" FROM roadside_assistances WHERE id = $1`, [asistencia]);
    expect(a.rows[0].tcSyncEstado).toBeNull();

    // El nuevo sí.
    expect(await outbox.procesar(nuevo)).toBe("COMPLETED");
  });

  it("el estado de la operación y la anotación de la asistencia van juntos", async () => {
    const op = await encolarYReclamar();
    await outbox.procesar(op);
    const o = await fila();
    const a = await db.query(`SELECT "tcSyncEstado", "tcOperacionTcId" FROM roadside_assistances WHERE id = $1`,
      [asistencia]);
    expect(o.status).toBe("COMPLETED");
    expect(a.rows[0]).toEqual({ tcSyncEstado: "SINCRONIZADA", tcOperacionTcId: "op-1" });
  });

  /* ── Backoff y tope ────────────────────────────────────────────────────── */

  it("backoff exponencial: tras 3 fallos espera 4 minutos", async () => {
    expect(outbox.esperaTrasIntentos(1)).toBe(60_000);
    expect(outbox.esperaTrasIntentos(3)).toBe(4 * 60_000);
    expect(outbox.esperaTrasIntentos(20)).toBe(outbox.BACKOFF_MAX_MS);

    await outbox.encolarReparacion({ assistanceId: asistencia, plan: PLAN, refRueda: "E2_IZQ_EXT" });
    await db.query(
      `UPDATE integration_operations SET status = 'RETRY_PENDING', retry_count = 3, updated_at_ms = $2
        WHERE correlation_id = $1`, [corr(), Date.now() - 3 * 60_000]);
    expect(await outbox.reclamarSiguiente()).toBeNull();

    await db.query(`UPDATE integration_operations SET updated_at_ms = $2 WHERE correlation_id = $1`,
      [corr(), Date.now() - 4 * 60_000 - 1000]);
    expect(await outbox.reclamarSiguiente()).toBeTruthy();
  });

  it("al llegar al máximo de intentos se rinde: FAILED y la asistencia lo dice", async () => {
    ejecutor = async () => ({ estado: "RETRY", codigo: "tc_unavailable", motivo: "sin red" });
    const op = await encolarYReclamar();
    await db.query(`UPDATE integration_operations SET retry_count = $2 WHERE id = $1`,
      [op.id, outbox.MAX_INTENTOS - 1]);
    const reclamada = (await db.query(`SELECT * FROM integration_operations WHERE id = $1`, [op.id])).rows[0];

    expect(await outbox.procesar(reclamada)).toBe("FAILED");
    expect(await fila()).toMatchObject({ status: "FAILED", error_code: "tc_max_reintentos" });
    const a = await db.query(`SELECT "tcSyncEstado" FROM roadside_assistances WHERE id = $1`, [asistencia]);
    expect(a.rows[0].tcSyncEstado).toBe("ERROR");
  });

  /* ── Evidencia ─────────────────────────────────────────────────────────── */

  it("la incidencia queda apuntada en la operación y el reintento la usa", async () => {
    ejecutor = async (_plan, o) => {
      await o.alCrearIncidencia("inc-77");
      return { estado: "RETRY", codigo: "tc_unavailable", motivo: "se cortó tras abrir la incidencia" };
    };
    const op = await encolarYReclamar();
    expect(await outbox.procesar(op)).toBe("RETRY_PENDING");
    expect((await fila()).response_payload).toMatchObject({ incidenciaId: "inc-77" });

    ejecutor = COMPLETAR;
    await db.query(`UPDATE integration_operations SET updated_at_ms = updated_at_ms - $2 WHERE correlation_id = $1`,
      [corr(), outbox.esperaTrasIntentos(1) + 1000]);
    await outbox.procesar(await outbox.reclamarSiguiente());
    expect(llamadas.at(-1)?.plan.incidenciaId).toBe("inc-77");
  });

  /* ── Reintento manual ──────────────────────────────────────────────────── */

  it("el reintento manual no procesa una operación que el worker tiene en curso", async () => {
    await encolarYReclamar();
    llamadas = [];
    expect(await outbox.reintentarAMano(corr())).toBe("PROCESSING");
    expect(llamadas).toHaveLength(0);
  });

  it("el reintento manual de una fallida empieza la cuenta de cero", async () => {
    ejecutor = async () => ({ estado: "FAILED", codigo: "tc_error", motivo: "permiso" });
    const op = await encolarYReclamar();
    await db.query(`UPDATE integration_operations SET retry_count = 7 WHERE id = $1`, [op.id]);
    await outbox.procesar((await db.query(`SELECT * FROM integration_operations WHERE id = $1`, [op.id])).rows[0]);

    ejecutor = COMPLETAR;
    expect(await outbox.reintentarAMano(corr())).toBe("COMPLETED");
    expect(await fila()).toMatchObject({ status: "COMPLETED", retry_count: 0 });
  });
});
