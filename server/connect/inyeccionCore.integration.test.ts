/**
 * Inyección de una asistencia de Central en Mobilink Assist, de punta a punta
 * y contra PostgreSQL, por las rutas reales del backoffice: alta
 * (`POST /assistances`), asignación a un taller Assist (`POST /assign`) y
 * edición del vehículo (`PATCH /vehicle`).
 *
 * Lo que se fija aquí:
 *
 *   · Llegan a `roadside_assistances` el solicitante (misma ficha
 *     `connect_clients`), el cliente de facturación, el remolque, el tipo de
 *     servicio y lo pactado de antemano.
 *   · Con eso, el vínculo con TyreControl ya vincula solo la tractora Y el
 *     remolque (antes no tenía ámbito: faltaba el solicitante).
 *   · La inyección no pone taller propio (`tallerId`/`tallerOrigen`): eso es
 *     del disparador del taller automático.
 *   · Quien da de alta sin remolque (formulario antiguo, API) sigue igual.
 *   · Editar el vehículo en Central lleva el remolque a Assist solo si la
 *     petición lo trae.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";

import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

/** Identidad por cabecera, como en tenant.integration.test.ts. */
vi.mock("../core/auth.ts", () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mock de Express en una prueba
  authenticate: (req: any, _res: any, next: any) => {
    req.authCtx = {
      userId: `test-${req.headers["x-test-user"] ?? ""}`,
      username: String(req.headers["x-test-user"] ?? ""),
      nombre: "Prueba", empresaId: "test", esSuperadmin: false,
    };
    next();
  },
}));

let db: typeof import("../db.ts").default;
let V: typeof import("../tyrecontrol/vinculoEmpresa.ts");
let servidor: Server;
let base = "";

const suf = String(process.hrtime.bigint()).slice(-7);
const M = (x: string) => `${x}${suf}`;
const EMPRESA = randomUUID();
const EMAIL = `operador-iny-${suf}@example.com`;
let centroId = 0, clienteId = 0, facturacionId = 0, tallerId = 0;
const coreIds: number[] = [];

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON de respuesta en una prueba
type Json = any;
async function api(ruta: string, method: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const res = await fetch(`${base}${ruta}`, {
    method,
    headers: { "Content-Type": "application/json", "x-test-user": EMAIL },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** Lo que manda el formulario de alta de Central (NuevaAsistencia.tsx). */
function cuerpoAlta(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    clientId: clienteId,
    billingClientId: facturacionId,
    priority: "urgente",
    slaMinutes: 45,
    serviceType: `neum_${suf}`,
    externalReference: "PO-77",
    customer: { name: "Pedro Conductor", phone: "600999888" },
    requester: { name: "Laura Tráfico", phone: "933111222", email: "laura@flota.test", language: "es", notes: "avisar al llegar" },
    address: "AP-7 km 150",
    location: { lat: 41.39, lng: 2.17 },
    locationDetails: { road: "AP-7", km: "150", direction: "Girona", placeRef: null },
    vehicle: { type: "truck", make: "Volvo", model: "FH", plate: M("T"), trailerPlate: M("R"), trailer: true },
    description: "Reventón rueda remolque",
    ...extra,
  };
}

/** Alta y asignación directa al taller Assist; devuelve la fila de Assist. */
async function altaYAsignacion(extra: Record<string, unknown> = {}): Promise<{ connectId: number; ra: Json }> {
  const alta = await api("/assistances", "POST", cuerpoAlta(extra));
  expect(alta.status).toBe(201);
  const connectId = Number(alta.body.id);
  await db.query(
    `INSERT INTO connect_assistance_concepts ("controlCenterId", "assistanceId", kind, size, brand, position, quantity,
       "createdAtMs", "updatedAtMs") VALUES ($1, $2, 'TIRE', '385/65R22.5', 'Michelin', 'TRAILER', 1, $3, $3)`,
    [centroId, connectId, Date.now()]);
  const asg = await api(`/assistances/${connectId}/assign`, "POST", { workshopId: tallerId, mode: "direct" });
  expect(asg.status).toBe(200);
  expect(asg.body.status).toBe("assigned");
  const coreId = Number(asg.body.coreAssistanceId);
  coreIds.push(coreId);
  const ra = (await db.query(`SELECT * FROM roadside_assistances WHERE id = $1`, [coreId])).rows[0];
  return { connectId, ra };
}

describe.skipIf(!RUN)("Central → Assist: inyección completa", () => {
  beforeAll(async () => {
    process.env.TC_VINCULO_EMPRESA = "1";
    db = (await import("../db.ts")).default;
    const { initDb } = await import("../db.ts");
    const { initConnect } = await import("./schema.ts");
    const { initIntegrationHub } = await import("../integration-hub/index.ts");
    await initDb(); await initConnect(); await initIntegrationHub();
    // Tablas mínimas de TyreControl (en la base real ya existen), como en
    // tyrecontrol/vinculoEmpresa.integration.test.ts.
    await db.query(`
      CREATE TABLE IF NOT EXISTS tc_empresas (id uuid PRIMARY KEY, nombre text, activo boolean DEFAULT true);
      CREATE TABLE IF NOT EXISTS tc_vehiculos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), empresa_id uuid, matricula text,
        marca text, modelo text, tipo_vehiculo_id uuid, activo boolean DEFAULT true);
    `);
    V = await import("../tyrecontrol/vinculoEmpresa.ts");
    await V.initVinculos();

    const now = Date.now();
    centroId = Number((await db.query(
      `INSERT INTO connect_control_centers (uuid, name, settings, "createdAtMs", "updatedAtMs")
       VALUES ($1, $2, '{}', $3, $3) RETURNING id`, [`cc-iny-${suf}`, `Central inyección ${suf}`, now])).rows[0].id);
    await db.query(
      `INSERT INTO connect_users ("controlCenterId", email, name, role, "createdAtMs", "updatedAtMs")
       VALUES ($1, $2, 'Operador', 'cc_admin', $3, $3)`, [centroId, EMAIL, now]);
    clienteId = Number((await db.query(
      `INSERT INTO connect_clients ("controlCenterId", name, "createdAtMs", "updatedAtMs")
       VALUES ($1, $2, $3, $3) RETURNING id`, [centroId, `Transportes Inyección ${suf}`, now])).rows[0].id);
    facturacionId = Number((await db.query(
      `INSERT INTO connect_clients ("controlCenterId", name, "createdAtMs", "updatedAtMs")
       VALUES ($1, $2, $3, $3) RETURNING id`, [centroId, `Aseguradora ${suf}`, now])).rows[0].id);
    await db.query(`INSERT INTO connect_service_types (code, name) VALUES ($1, 'Neumáticos camión') ON CONFLICT (code) DO NOTHING`,
      [`neum_${suf}`]);
    tallerId = Number((await db.query(
      `INSERT INTO connect_workshops ("coreWorkshopId", name, latitude, longitude, "integrationType", "createdAtMs", "updatedAtMs")
       VALUES ($1, $2, 41.4, 2.2, 'assist', $3, $3) RETURNING id`, [`core-${suf}`, `Taller Assist ${suf}`, now])).rows[0].id);

    // El cliente solicitante abre EMPRESA en TyreControl; tractora y remolque son suyos.
    await db.query(`INSERT INTO tc_empresas (id, nombre) VALUES ($1, 'EMPRESA INYECCIÓN')`, [EMPRESA]);
    for (const m of [M("T"), M("R")]) {
      await db.query(`INSERT INTO tc_vehiculos (empresa_id, matricula, marca, modelo) VALUES ($1, $2, 'VOLVO', 'FH')`, [EMPRESA, m]);
    }
    await db.query(
      `INSERT INTO integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, metadata, created_at_ms, updated_at_ms)
       VALUES ('assist', 'customer', 'tyrecontrol', $1, $2, '{}', $3, $3)`, [EMPRESA, String(clienteId), now]);

    const { createConnectBackofficeRouter } = await import("./backoffice.ts");
    const app = express();
    app.use("/bo", createConnectBackofficeRouter());
    await new Promise<void>((ok) => { servidor = app.listen(0, () => ok()); });
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/bo`;
  }, 90_000);

  afterAll(async () => {
    if (!RUN || !db) return;
    servidor?.closeAllConnections?.();
    servidor?.close();
    await db.query(`DELETE FROM asistencia_tc_vinculos_cola WHERE assistance_id = ANY($1)`, [coreIds]).catch(() => {});
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [coreIds]).catch(() => {});
    await db.query(`DELETE FROM connect_assistances WHERE "controlCenterId" = $1`, [centroId]).catch(() => {});
    await db.query(`DELETE FROM connect_workshops WHERE id = $1`, [tallerId]).catch(() => {});
    await db.query(`DELETE FROM integration_mappings WHERE mobilink_id = $1 AND system = 'tyrecontrol'`, [String(clienteId)]).catch(() => {});
    await db.query(`DELETE FROM connect_clients WHERE "controlCenterId" = $1`, [centroId]).catch(() => {});
    await db.query(`DELETE FROM connect_users WHERE "controlCenterId" = $1`, [centroId]).catch(() => {});
    await db.query(`DELETE FROM connect_service_types WHERE code = $1`, [`neum_${suf}`]).catch(() => {});
    await db.query(`DELETE FROM connect_control_centers WHERE id = $1`, [centroId]).catch(() => {});
    await db.query(`DELETE FROM tc_vehiculos WHERE empresa_id = $1`, [EMPRESA]).catch(() => {});
    await db.query(`DELETE FROM tc_empresas WHERE id = $1`, [EMPRESA]).catch(() => {});
  }, 30_000);

  it("llega todo lo que Central sabe", async () => {
    const { ra } = await altaYAsignacion();
    expect(ra).toMatchObject({
      origen: "central", status: "pendiente", priority: "urgente", workshopId: `core-${suf}`,
      customerName: "Pedro Conductor", customerPhone: "600999888",
      address: "AP-7 km 150", latitude: 41.39, longitude: 2.17,
      plate: M("T"), plateRemolque: M("R"), vehicleDescription: "Volvo FH",
      solicitanteClienteId: clienteId, solicitanteEmpresa: `Transportes Inyección ${suf}`,
      solicitanteNombre: "Laura Tráfico", solicitanteTelefono: "933111222",
      clienteFacturacionId: facturacionId,
      trabajosARealizar: "Montar 1 × 385/65R22.5 Michelin (remolque)",
    });
    expect(ra.descripcionAveria).toBe("Servicio: Neumáticos camión\nReventón rueda remolque\nRef. externa: PO-77");
    expect(ra.expedienteCentral).toMatch(/^AS-\d{4}-\d+$/);
    expect(ra.notes).toContain("Ubicación: carretera AP-7 · km 150 · sentido Girona");
    expect(ra.notes).toContain("Solicitante: email laura@flota.test · obs. avisar al llegar");
    expect(ra.notes).toContain("SLA: 45 min");
    // El taller propio lo decide el disparador del taller automático, no la inyección.
    expect(ra.tallerOrigen ?? null).toBeNull(); // la columna solo existe si otro test inicializó el taller automático
    expect(ra.tallerId).toBeNull();
    const ev = await db.query(`SELECT note FROM roadside_assistance_events WHERE "assistanceId" = $1`, [ra.id]);
    expect(ev.rows.map((r) => r.note)).toContain("Creada vía Mobilink Connect Pro");
  }, 30_000);

  it("con el solicitante, el vínculo con TyreControl vincula solo tractora y remolque", async () => {
    const { ra } = await altaYAsignacion();
    // El disparador la ha apuntado al insertarla, ya con todo dentro.
    expect((await db.query(`SELECT 1 FROM asistencia_tc_vinculos_cola WHERE assistance_id = $1`, [ra.id])).rows.length).toBe(1);
    await V.recalcular(Number(ra.id));
    const vs = await V.leerVinculos(Number(ra.id));
    expect(vs.find((v) => v.rol === "tractora")).toMatchObject({ estado: "VINCULADO_AUTO", tc_empresa_id: EMPRESA, permiso_origen: "solicitante" });
    expect(vs.find((v) => v.rol === "remolque")).toMatchObject({ estado: "VINCULADO_AUTO", tc_empresa_id: EMPRESA, matricula: M("R") });
  }, 30_000);

  it("el alta de siempre (sin cliente ni remolque) sale igual que antes", async () => {
    const { ra } = await altaYAsignacion({
      clientId: null, billingClientId: null, requester: {},
      vehicle: { type: "truck", plate: M("T") },
    });
    expect(ra).toMatchObject({
      plate: M("T"), plateRemolque: null, solicitanteClienteId: null, solicitanteEmpresa: null,
      solicitanteNombre: null, clienteFacturacionId: null,
    });
  }, 30_000);

  it("editar el vehículo en Central lleva el remolque a Assist solo si viene", async () => {
    const { connectId, ra } = await altaYAsignacion();
    const remolque = async () =>
      (await db.query(`SELECT plate, "plateRemolque" FROM roadside_assistances WHERE id = $1`, [ra.id])).rows[0];

    // Cliente antiguo: no manda trailerPlate → ni Central ni Assist lo pierden.
    let r = await api(`/assistances/${connectId}/vehicle`, "PATCH", { type: "truck", plate: M("T"), make: "Volvo", model: "FH" });
    expect(r.status).toBe(200);
    expect(r.body.trailerPlate).toBe(M("R"));
    expect(await remolque()).toMatchObject({ plate: M("T"), plateRemolque: M("R") });

    // Lo trae: se corrige también en Assist.
    r = await api(`/assistances/${connectId}/vehicle`, "PATCH", { type: "truck", plate: M("T"), trailerPlate: M("Q") });
    expect(r.body.trailerPlate).toBe(M("Q"));
    expect((await remolque()).plateRemolque).toBe(M("Q"));

    // Lo trae vacío: se borra.
    await api(`/assistances/${connectId}/vehicle`, "PATCH", { type: "truck", plate: M("T"), trailerPlate: "" });
    expect((await remolque()).plateRemolque).toBeNull();
  }, 30_000);
});
