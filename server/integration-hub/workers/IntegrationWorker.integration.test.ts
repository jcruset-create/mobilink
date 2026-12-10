/**
 * El worker genérico del Hub NO puede tocar las operaciones de TyreControl.
 *
 * Por qué existe este fichero: `integration_operations` es compartida. La cola
 * de TyreControl deja sus reintentos en RETRY_PENDING y el worker genérico
 * (cada 30 s) reclamaba CUALQUIER RETRY_PENDING. Como no tiene handler para
 * `TC_TYRE_REPAIR`, la cerraba en MANUAL_REVIEW con NO_RETRY_HANDLER: la
 * reparación no llegaba nunca a TyreControl y la asistencia seguía diciendo
 * «pendiente». Estas pruebas reproducen ese escenario y fijan el arreglo.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let ejecucionesTc = 0;
vi.mock("../../tyrecontrol/reparacionServicio.ts", () => ({
  ejecutarReparacion: async () => {
    ejecucionesTc++;
    return { estado: "COMPLETED", operacionTcId: "op-1", incidenciaId: "inc-1", camino: "en_sitio" };
  },
  situacionDePosicion: async () => ({
    posicionId: "pos-1", montajeActualId: "mon-1", neumaticoId: "neu-1", estadoNeumatico: "montado",
  }),
}));

let db: typeof import("../../db.ts").default;
let worker: typeof import("./IntegrationWorker.ts");
let outbox: typeof import("../../tyrecontrol/outbox.ts");

const sufijo = String(process.hrtime.bigint()).slice(-9);
const PREFIJO = `ihw-${sufijo}`;
let asistencia = 0;

async function crear(tipo: string, correlacion: string, tenant = "assist", payload: unknown = null) {
  const r = await db.query(
    `INSERT INTO integration_operations
       (tenant_id, operation_type, source_system, target_system, correlation_id,
        request_payload, status, retry_count, created_at_ms, updated_at_ms)
     VALUES ($1,$2,'mobilink','tyrecontrol',$3,$4,'RETRY_PENDING',1,$5,$5)
     RETURNING id`,
    [tenant, tipo, correlacion, payload ? JSON.stringify(payload) : null, Date.now() - 60_000],
  );
  return Number(r.rows[0].id);
}

async function estado(id: number) {
  const r = await db.query(
    `SELECT status, retry_count, error_code FROM integration_operations WHERE id = $1`, [id]);
  return r.rows[0];
}

describe.skipIf(!RUN)("Worker del Hub frente a la cola de TyreControl", () => {
  beforeAll(async () => {
    db = (await import("../../db.ts")).default;
    const { initDb } = await import("../../db.ts");
    const { initIntegrationHub } = await import("../index.ts");
    const { initTyreControlAssist } = await import("../../tyrecontrol/schema.ts");
    await initDb(); await initIntegrationHub(); await initTyreControlAssist();
    worker = await import("./IntegrationWorker.ts");
    outbox = await import("../../tyrecontrol/outbox.ts");

    const r = await db.query(
      `INSERT INTO roadside_assistances
         (status, priority, "customerName", "customerPhone", address, plate,
          "descripcionAveria", "trackingToken", "createdAtMs", "updatedAtMs")
       VALUES ('finalizada','normal','C','600','Calle','1234ABC','Pinchazo',$1,$2,$2)
       RETURNING id`,
      [`tok-${PREFIJO}`, Date.now()]);
    asistencia = Number(r.rows[0].id);
  }, 60_000);

  beforeEach(async () => {
    ejecucionesTc = 0;
    // Nada ajeno a esta prueba en RETRY_PENDING: el ciclo del Hub es global.
    await db.query(`UPDATE integration_operations SET status = 'CANCELLED'
                     WHERE status = 'RETRY_PENDING'`);
  });

  afterEach(() => {
    delete process.env.TYRE_CONTROL_WRITE_ENABLED;
    delete process.env.TYRE_CONTROL_REPAIR_SYNC_ENABLED;
    delete process.env.TYRE_CONTROL_SYNC_COMPANIES;
  });

  afterAll(async () => {
    if (!RUN) return;
    await db.query(`DELETE FROM integration_operation_logs WHERE correlation_id LIKE $1 OR correlation_id LIKE $2`,
      [`${PREFIJO}%`, `assist:${asistencia}:%`]).catch(() => {});
    await db.query(`DELETE FROM integration_operations WHERE correlation_id LIKE $1 OR correlation_id LIKE $2`,
      [`${PREFIJO}%`, `assist:${asistencia}:%`]).catch(() => {});
    await db.query(`DELETE FROM roadside_assistances WHERE id = $1`, [asistencia]).catch(() => {});
  }, 30_000);

  it("no reclama ninguna operación TC_* aunque esté en RETRY_PENDING", async () => {
    const ids = await Promise.all(
      ["TC_TYRE_REPAIR", "TC_TYRE_REPLACE", "TC_ASSISTANCE_RECORD"].map((t) => crear(t, `${PREFIJO}:${t}`)),
    );

    const r = await worker.runWorkerCycle();

    expect(r.claimed).toBe(0);
    expect(r.noHandler).toBe(0);
    for (const id of ids) {
      expect(await estado(id)).toMatchObject({ status: "RETRY_PENDING", retry_count: 1, error_code: null });
    }
  });

  it("sigue cerrando en MANUAL_REVIEW los tipos del Hub sin handler (comportamiento de siempre)", async () => {
    const ajena = await crear("ERP_GET_STOCK", `${PREFIJO}:erp`, "tenant-prueba");
    const tc = await crear("TC_TYRE_REPAIR", `${PREFIJO}:tc`);

    const r = await worker.runWorkerCycle();

    expect(r.claimed).toBe(1);
    expect(r.noHandler).toBe(1);
    expect(await estado(ajena)).toMatchObject({ status: "MANUAL_REVIEW", error_code: "NO_RETRY_HANDLER" });
    expect(await estado(tc)).toMatchObject({ status: "RETRY_PENDING" });
  });

  it("escenario real: un reintento de TC sobrevive al worker del Hub y lo completa el worker de TC", async () => {
    process.env.TYRE_CONTROL_WRITE_ENABLED = "true";
    process.env.TYRE_CONTROL_REPAIR_SYNC_ENABLED = "true";
    process.env.TYRE_CONTROL_SYNC_COMPANIES = `emp-${sufijo}`;

    const plan = {
      tcVehicleId: "veh-1", tcEmpresaId: `emp-${sufijo}`, posicionCodigo: "E2_IZQ_EXT",
      tipo: "pinchazo", resultado: "reparado", observaciones: "prueba",
    };
    const enc = await outbox.encolarReparacion({ assistanceId: asistencia, plan: plan as Parameters<typeof outbox.encolarReparacion>[0]["plan"], refRueda: "E2_IZQ_EXT" });
    expect(enc.encolada).toBe(true);
    const id = (enc as { operationId: number }).operationId;
    // Simula un fallo transitorio previo: queda en RETRY_PENDING, como lo deja el outbox.
    await db.query(`UPDATE integration_operations SET status = 'RETRY_PENDING', retry_count = 1 WHERE id = $1`, [id]);

    // Primero pasa el worker del Hub (cada 30 s, se adelanta al de TC, cada 60 s).
    await worker.runWorkerCycle();
    expect(await estado(id)).toMatchObject({ status: "RETRY_PENDING" });

    // Después el de TC la procesa de verdad, cumplida su espera de backoff
    // (la cola de TC espera 1 minuto tras el primer fallo).
    await db.query(`UPDATE integration_operations SET updated_at_ms = $2 WHERE id = $1`,
      [id, Date.now() - 2 * 60_000]);
    await outbox.cicloReparaciones();
    expect(ejecucionesTc).toBe(1);
    expect(await estado(id)).toMatchObject({ status: "COMPLETED" });
  });
});

describe("tieneWorkerPropio", () => {
  it("reconoce los tipos de TyreControl y solo esos", async () => {
    const { tieneWorkerPropio, TIPOS_CON_WORKER_PROPIO } = await import("./IntegrationWorker.ts");
    expect(tieneWorkerPropio("TC_TYRE_REPAIR")).toBe(true);
    expect(tieneWorkerPropio("TC_ASSISTANCE_RECORD")).toBe(true);
    expect(tieneWorkerPropio("ERP_CREATE_SALES_QUOTE")).toBe(false);
    expect(tieneWorkerPropio("COMM_SEND_QUOTE")).toBe(false);
    // El patrón SQL escapa el guion bajo: «TCX…» no debe excluirse.
    expect(TIPOS_CON_WORKER_PROPIO).toEqual(["TC\\_%"]);
  });
});
