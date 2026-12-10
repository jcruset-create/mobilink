/**
 * Aislamiento de la API de TyreControl para Assist (Fase 0 · PR-0c), por HTTP
 * contra PostgreSQL real.
 *
 *  · No hay consulta de vehículo sin contexto (asistencia u OTF).
 *  · Un usuario con taller fijo no ve ni toca asistencias de otro taller, y
 *    nunca encuentra vehículos fuera de la empresa mapeada.
 *  · El personal interno sigue viendo lo de siempre (sin regresión) hasta que
 *    se enciende TC_RESOLUCION_ESTRICTA.
 *
 * TyreControl se simula; el mapeo cliente ↔ empresa es el real
 * (integration_mappings).
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

vi.mock("./vehiculos.ts", async (original) => {
  const real = await original<typeof import("./vehiculos.ts")>();
  const veh = (empresaId: string) => ({
    tcVehicleId: `v-${empresaId}`, empresaId, empresaNombre: empresaId, matricula: "1234ABC",
    tipoVehiculoId: null, tipoVehiculo: null, marca: null, modelo: null, kmActual: null,
    origenKm: null, activo: true, updatedAt: null,
  });
  return {
    ...real,
    // Sin mapeo: la matrícula «existe» en otra empresa.
    resolverVehiculo: async () => ({ estado: "FOUND", vehiculo: veh("emp-otra"), origenEmpresa: "unica" }),
    // Con mapeo: está en la empresa del cliente.
    resolverVehiculoDeCliente: async () => ({ estado: "FOUND", vehiculo: veh("emp-suya"), origenEmpresa: "mapping" }),
  };
});
vi.mock("./estadoVehiculo.ts", () => ({
  estadoDeVehiculo: async (v: any) => ({
    vehiculo: v, ejes: [], posiciones: [],
    resumen: { posiciones: 0, montados: 0, alertas: 0, profundidadMinimaMm: null, ultimaRevisionFecha: null },
  }),
}));

let db: typeof import("../db.ts").default;
let server: Server;
let base = "";

const sufijo = String(process.hrtime.bigint()).slice(-9);
const CLIENTE_MAPEADO = 900_000_000 + Number(sufijo.slice(-6));
const TALLER_A = 9_100_000 + Number(sufijo.slice(-4));
const TALLER_B = TALLER_A + 1;
let asisA = 0;          // taller A, cliente sin mapeo
let asisAMapeada = 0;   // taller A, cliente mapeado
let asisB = 0;          // taller B
let otfId = 0;

/** El usuario que «llama», por cabecera; lo lee la función quienConsulta. */
type Quien = "admin" | "tallerA" | "supervisor" | "viaAntigua";
const USUARIOS: Record<Quien, { esAdmin: boolean; tallerId: number | null } | null> = {
  admin: { esAdmin: true, tallerId: null },
  tallerA: { esAdmin: false, tallerId: TALLER_A },
  // Supervisor con sesión pero sin fila en assist_panel_users: hoy, todos menos los superadmin.
  supervisor: { esAdmin: false, tallerId: null },
  // Vía antigua del panel (x-admin-token): getAssistPanelUser devuelve null.
  viaAntigua: null,
};

async function pedir(quien: Quien, ruta: string, init: RequestInit = {}) {
  const r = await fetch(`${base}/api/tyrecontrol${ruta}`, {
    ...init, headers: { "content-type": "application/json", "x-prueba": quien, ...(init.headers ?? {}) },
  });
  const body = (await r.json().catch(() => null)) as { code?: string; estado?: string; [k: string]: unknown };
  return { status: r.status, body };
}

async function asistencia(tallerId: number, clienteId: number | null) {
  const r = await db.query(
    `INSERT INTO roadside_assistances
       (status, priority, "customerName", "customerPhone", address, plate,
        "descripcionAveria", "trackingToken", "createdAtMs", "updatedAtMs", "tallerId", "clienteFacturacionId")
     VALUES ('finalizada','normal','C','600','Calle','1234ABC','Pinchazo',$1,$2,$2,$3,$4)
     RETURNING id`,
    [`tok-ais-${sufijo}-${tallerId}-${clienteId ?? 0}`, Date.now(), tallerId, clienteId]);
  return Number(r.rows[0].id);
}

describe.skipIf(!RUN)("API de TyreControl: contexto y alcance", () => {
  beforeAll(async () => {
    db = (await import("../db.ts")).default;
    const { initDb } = await import("../db.ts");
    const { initIntegrationHub } = await import("../integration-hub/index.ts");
    const { initMapeoEmpresas } = await import("./empresas.ts");
    const { initTyreControlAssist } = await import("./schema.ts");
    await initDb(); await initIntegrationHub(); await initMapeoEmpresas(); await initTyreControlAssist();

    asisA = await asistencia(TALLER_A, null);
    asisAMapeada = await asistencia(TALLER_A, CLIENTE_MAPEADO);
    asisB = await asistencia(TALLER_B, null);
    const o = await db.query(`INSERT INTO otf ("createdAtMs", "updatedAtMs") VALUES ($1,$1) RETURNING id`, [Date.now()])
      .catch(async () => db.query(`INSERT INTO otf DEFAULT VALUES RETURNING id`));
    otfId = Number(o.rows[0].id);

    // El cliente mapeado: tenant del mapeo = el taller de la asistencia.
    for (const tenant of [String(TALLER_A), "assist"]) {
      await db.query(
        `INSERT INTO integration_mappings
           (tenant_id, entity_type, system, external_code, mobilink_id, metadata, created_at_ms, updated_at_ms)
         VALUES ($1,'customer','tyrecontrol',$2,$3,'{}'::jsonb,1,1)`,
        [tenant, `emp-suya-${sufijo}-${tenant}`, String(CLIENTE_MAPEADO)]);
    }

    const { createTyreControlRouter } = await import("./router.ts");
    const app = express();
    const pasa = (_q: any, _r: any, next: any) => next();
    app.use("/api/tyrecontrol", createTyreControlRouter(pasa,
      async (req) => USUARIOS[String(req.headers["x-prueba"]) as Quien] ?? null));
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterAll(async () => {
    server?.close();
    if (!RUN) return;
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [[asisA, asisAMapeada, asisB]]).catch(() => {});
    await db.query(`DELETE FROM otf WHERE id = $1`, [otfId]).catch(() => {});
    await db.query(`DELETE FROM integration_mappings WHERE mobilink_id = $1 AND system = 'tyrecontrol'`,
      [String(CLIENTE_MAPEADO)]).catch(() => {});
  }, 30_000);

  afterEach(() => { delete process.env.TC_RESOLUCION_ESTRICTA; });

  /* ── Sin contexto no hay consulta ──────────────────────────────────────── */

  it("una matrícula suelta ya no se acepta (ni para el admin)", async () => {
    for (const q of ["?plate=1234ABC", "?tcVehicleId=v-1", "?plate=1234ABC&empresaId=emp-otra"]) {
      const r = await pedir("admin", `/vehicle-state${q}`);
      expect(r.status).toBe(422);
      expect(r.body.code).toBe("contexto_requerido");
    }
    expect((await pedir("admin", "/resolve?plate=1234ABC")).status).toBe(422);
  });

  /* ── Personal interno: sin regresión ───────────────────────────────────── */

  it("admin, cliente sin mapeo: sigue encontrando por coincidencia (como hoy)", async () => {
    const r = await pedir("admin", `/vehicle-state?asistenciaId=${asisA}`);
    expect(r.body).toMatchObject({ estado: "FOUND", origenEmpresa: "unica" });
  });

  it("admin con la llave estricta: sin mapeo no hay vehículo", async () => {
    process.env.TC_RESOLUCION_ESTRICTA = "true";
    const r = await pedir("admin", `/vehicle-state?asistenciaId=${asisA}`);
    expect(r.body).toMatchObject({ estado: "SIN_MAPEO" });
  });

  it("cliente mapeado: siempre por su empresa", async () => {
    const r = await pedir("admin", `/vehicle-state?asistenciaId=${asisAMapeada}`);
    expect(r.body).toMatchObject({ estado: "FOUND", origenEmpresa: "mapping" });
  });

  /* ── Usuario con taller fijo ───────────────────────────────────────────── */

  it("taller fijo, su asistencia sin mapeo: NO busca en otras empresas", async () => {
    const r = await pedir("tallerA", `/vehicle-state?asistenciaId=${asisA}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ estado: "SIN_MAPEO" });
    expect(JSON.stringify(r.body)).not.toContain("emp-otra");
  });

  it("taller fijo, su asistencia con cliente mapeado: lo ve", async () => {
    const r = await pedir("tallerA", `/vehicle-state?asistenciaId=${asisAMapeada}`);
    expect(r.body).toMatchObject({ estado: "FOUND", origenEmpresa: "mapping" });
  });

  it("taller fijo, asistencia de OTRO taller: 404, ni la ficha ni nada", async () => {
    expect((await pedir("tallerA", `/vehicle-state?asistenciaId=${asisB}`)).status).toBe(404);
    expect((await pedir("tallerA", `/resolve?asistenciaId=${asisB}`)).status).toBe(404);
    expect((await pedir("tallerA", `/simulacro/asistencia/${asisB}`)).status).toBe(404);
    expect((await pedir("tallerA", `/sync/asistencia/${asisB}`)).status).toBe(404);
    expect((await pedir("tallerA", `/simulacro/sustitucion/${asisB}`)).status).toBe(404);
    const marca = await pedir("tallerA", `/asistencias/${asisB}/marca`, {
      method: "PATCH", body: JSON.stringify({ tcOperacion: null }),
    });
    expect(marca.status).toBe(404);
    const reintento = await pedir("tallerA", "/sync/reintentar", {
      method: "POST", body: JSON.stringify({ correlationId: `assist:${asisB}:tc:repair:E1_IZQ` }),
    });
    expect(reintento.status).toBe(404);
  });

  it("la marca de una asistencia de otro taller no se escribe", async () => {
    await pedir("tallerA", `/asistencias/${asisB}/marca`, {
      method: "PATCH", body: JSON.stringify({ tcOperacion: "reparacion_neumatico", tcPosicionCodigo: "E1_IZQ" }),
    });
    const a = await db.query(`SELECT "tcOperacion" FROM roadside_assistances WHERE id = $1`, [asisB]);
    expect(a.rows[0].tcOperacion).toBeNull();
  });

  /* ── Sin regresión para quien hoy lo usa ───────────────────────────────── */

  /*
   * En producción (8/12) assist_panel_users está vacía y AUTH_MODE es «dual»:
   * los supervisores sin fila y quien entra por la vía antigua usan hoy la
   * ficha y el plano. Tienen que seguir viéndolos igual con la llave apagada.
   */
  it("supervisor sin fila en assist_panel_users: como hoy (coincidencia, cualquier taller)", async () => {
    expect((await pedir("supervisor", `/vehicle-state?asistenciaId=${asisA}`)).body)
      .toMatchObject({ estado: "FOUND", origenEmpresa: "unica" });
    expect((await pedir("supervisor", `/vehicle-state?asistenciaId=${asisB}`)).status).toBe(200);
    expect((await pedir("supervisor", `/vehicle-state?otfId=${otfId}&plate=1234ABC`)).body)
      .toMatchObject({ estado: "FOUND" });
  });

  it("vía antigua del panel (sin sesión): como hoy", async () => {
    expect((await pedir("viaAntigua", `/vehicle-state?asistenciaId=${asisB}`)).body)
      .toMatchObject({ estado: "FOUND", origenEmpresa: "unica" });
  });

  it("y con la llave estricta, tampoco ellos salen de la empresa mapeada", async () => {
    process.env.TC_RESOLUCION_ESTRICTA = "true";
    for (const q of ["supervisor", "viaAntigua"] as const) {
      expect((await pedir(q, `/vehicle-state?asistenciaId=${asisA}`)).body).toMatchObject({ estado: "SIN_MAPEO" });
    }
  });

  /* ── OTF ───────────────────────────────────────────────────────────────── */

  it("OTF: el admin sigue viendo por coincidencia; el taller fijo no", async () => {
    expect((await pedir("admin", `/vehicle-state?otfId=${otfId}&plate=1234ABC`)).body)
      .toMatchObject({ estado: "FOUND" });
    expect((await pedir("tallerA", `/vehicle-state?otfId=${otfId}&plate=1234ABC`)).body)
      .toMatchObject({ estado: "SIN_MAPEO" });
  });

  it("OTF inexistente: 404", async () => {
    expect((await pedir("admin", `/vehicle-state?otfId=999999999&plate=1234ABC`)).status).toBe(404);
  });
});
