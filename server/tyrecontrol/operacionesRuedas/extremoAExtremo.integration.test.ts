/**
 * Fase 2 · De extremo a extremo, por HTTP y contra PostgreSQL:
 *
 *   hoja (técnico) → fotos (bucket privado, almacén doble) → enviar a validar
 *   → validar (oficina) → cola → worker → TC → relectura.
 *
 * TyreControl va SIMULADO: las lecturas, a tablas `tc_*` sintéticas
 * (`../supabaseSobreSql.ts`); las escrituras pasan por el conector REAL (con su
 * puerta: llave, entorno que no es producción, empresas) hasta un cliente falso
 * (`../sesion.ts` simulado) que apunta cada RPC e imita lo que haría TC. La
 * llave de escritura solo se enciende en `process.env` de ESTA prueba. Ningún
 * acceso a TC ni a Supabase reales.
 *
 *   · cola encendida, escrituras apagadas → SIMULADA, nada en la cola;
 *   · cola + escrituras simuladas → PENDIENTE (encolada en la transacción de
 *     validar) → ENVIADA → relectura → CONFIRMADA;
 *   · si encolar falla, la validación se deshace;
 *   · el montaje cambia entre validar y enviar → CONFLICTO sin envío; y tras
 *     revisar y volver a validar, la MISMA fila de la cola vuelve a empezar;
 *   · el vehículo cambia tras validar → vuelta a revisión y cola neutralizada.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";

import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DDL_TC_SINTETICO } from "../supabaseSobreSql.ts";
import type { AlmacenEvidencias } from "../evidenciasTc.ts";

vi.mock("../../supabase.ts", async () => (await import("../supabaseSobreSql.ts")).moduloSupabaseSobreSql());

/* ── TC simulado para las ESCRITURAS ─────────────────────────────────────── */
let rpcs: { rpc: string; args: Record<string, unknown> }[] = [];
const aplicadas = new Map<string, Record<string, unknown>>();
vi.mock("../sesion.ts", () => ({
  olvidarSesionTc: () => {},
  clienteTyreControl: async () => ({
    rpc: async (rpc: string, args: Record<string, unknown>) => {
      const pg = (await import("../../db.ts")).default;
      // Lectura de la relectura (unidad 7): ¿está aplicada esta correlación?
      if (rpc === "tc_assist_aplicacion") return { data: aplicadas.get(String(args.p_correlacion)) ?? null, error: null };
      rpcs.push({ rpc, args });
      if (rpc === "tc_assist_desmontar_neumatico") {
        const corr = String(args.p_correlacion);
        if (aplicadas.has(corr)) return { data: { ...aplicadas.get(corr), ya_aplicada: true }, error: null };
        const m = (await pg.query(`DELETE FROM tc_montajes_actuales WHERE id = $1 RETURNING id`, [args.p_montaje])).rows[0];
        if (!m) return { data: null, error: { message: "MONTAJE_CAMBIADO: el montaje esperado ya no existe (Montaje no encontrado)" } };
        aplicadas.set(corr, { correlacion: corr, neumatico_saliente_id: args.p_neumatico });
        return { data: { ...aplicadas.get(corr), ya_aplicada: false }, error: null };
      }
      return { data: null, error: { message: `rpc no simulado: ${rpc}` } };
    },
  }),
}));

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let db: typeof import("../../db.ts").default;
let V: typeof import("../vinculoEmpresa.ts");
let K: typeof import("./cola.ts");
let Hj: typeof import("./hoja.ts");
let O: typeof import("../outbox.ts");
let EN: typeof import("./envio.ts");
let servidor: Server;
let base = "";

const suf = String(process.hrtime.bigint()).slice(-7);
const E1 = randomUUID();
const U_VAL = randomUUID();
const TIPO_T = randomUUID();
const VT = randomUUID(), VB = randomUUID(), VB2 = randomUUID();
const TECNICO = `Técnico e2e ${suf}`;
const M = (x: string) => `${x}${suf}`;
const POS = ["E1_IZQ", "E1_DER", "E2_IZQ_EXT", "E2_IZQ_INT"];
const idPos: Record<string, string> = {};
const asis: number[] = [];
let C1 = 0, A = 0, B = 0;

const ENTORNO_ORIGINAL = { SUPABASE_URL: process.env.SUPABASE_URL };
const LLAVES_PANTALLAS: Record<string, string> = {
  TC_VINCULO_EMPRESA: "1", TC_RUEDAS: "1", TC_RUEDAS_OPERACIONES: "1", TC_RUEDAS_EVIDENCIAS: "1",
  TC_RUEDAS_HOJA: "1", TC_RUEDAS_VALIDACION: "1", TC_RUEDAS_COLA: "1",
};
/** Escrituras SIMULADAS permitidas: solo aquí, con el conector apuntando al TC falso. */
const ESCRITURA_SIMULADA: Record<string, string> = {
  TYRE_CONTROL_WRITE_ENABLED: "true", TYRE_CONTROL_REMOVAL_SYNC_ENABLED: "true",
  TYRE_CONTROL_SYNC_COMPANIES: E1, SUPABASE_URL: "https://ficticio-staging.supabase.co",
};
const ESCRITURA_APAGADA: Record<string, string> = { TYRE_CONTROL_WRITE_ENABLED: "false", TYRE_CONTROL_REMOVAL_SYNC_ENABLED: "true" };

const almacen: AlmacenEvidencias = {
  getBucket: async () => ({ data: { public: false }, error: null }),
  createBucket: async () => ({ error: null }),
  updateBucket: async () => ({ error: null }),
  subir: async () => ({ error: null }),
  firmar: async (b, r) => ({ url: `https://firmada.invalid/${b}/${r}`, error: null }),
  borrar: async () => ({ error: null }),
};

async function montar(veh: string, posId: string, marca = "Goodyear") {
  await db.query(`DELETE FROM tc_montajes_actuales WHERE vehiculo_id = $1 AND posicion_id = $2`, [veh, posId]);
  const n = await db.query(`INSERT INTO tc_neumaticos (marca, modelo, medida, dot, numero_serie, estado, profundidad_actual_mm)
    VALUES ($1, 'KMAX', '315/70R22.5', '2423', $2, 'montado', 7.5) RETURNING id`, [marca, `SER-${randomUUID().slice(0, 8)}`]);
  await db.query(`INSERT INTO tc_montajes_actuales (vehiculo_id, posicion_id, neumatico_id) VALUES ($1, $2, $3)`, [veh, posId, n.rows[0].id]);
}

type Como = { userId?: string | null; esAdmin?: boolean } | null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON de respuesta en una prueba
type Json = any;
type Quien = { panel?: Como; tecnico?: string };
async function api(ruta: string, quien: Quien, opts: { method?: string; body?: unknown } = {}) {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (quien.panel !== undefined) h["x-como"] = JSON.stringify(quien.panel);
  if (quien.tecnico) h["x-tec"] = encodeURIComponent(quien.tecnico);
  const res = await fetch(`${base}${ruta}`, { method: opts.method ?? "GET", headers: h, body: opts.body != null ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Json };
}
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]);
async function foto(id: number, clientOpId: string, kind: string) {
  const f = new FormData();
  f.append("clientOpId", clientOpId); f.append("kind", kind); f.append("rol", "tractora");
  f.append("file", new Blob([new Uint8Array(JPEG)], { type: "image/jpeg" }), "f.jpg");
  const res = await fetch(`${base}/api/roadside-operator/assistances/${id}/tc-evidencias`, {
    method: "POST", headers: { "x-tec": encodeURIComponent(TECNICO) }, body: f,
  });
  return res.status;
}

const T: Quien = { tecnico: TECNICO };
const VAL: Quien = { panel: { userId: U_VAL, esAdmin: true } };
const OFICINA: Quien = { panel: { userId: null, esAdmin: true } };
const opsTec = (id: number, resto = "") => `/api/roadside-operator/assistances/${id}/ruedas/operaciones${resto}`;
const opsPanel = (id: number, resto = "") => `/api/tyrecontrol/asistencias/${id}/ruedas/operaciones${resto}`;

const fila = async (id: number) => (await db.query(`SELECT * FROM asistencia_tc_operaciones WHERE id = $1`, [id])).rows[0];
const colaDe = async (id: number) => (await db.query(
  `SELECT q.* FROM integration_operations q JOIN asistencia_tc_operaciones o ON o.correlation_id = q.correlation_id WHERE o.id = $1 ORDER BY q.id`, [id])).rows;
const eventos = async (id: number) => (await K.historialOperacion(id)).filter((x) => x.origen === "sincronizacion").map((x) => x.evento);

/**
 * El camino del técnico y la oficina hasta PENDIENTE_VALIDAR: crea la hoja de
 * desmontaje, comprueba que sin fotos NO se puede enviar, sube las fotos
 * obligatorias y la envía. Devuelve la operación (vista del panel).
 */
async function hastaPendienteValidar(asistencia: number, codigo: string): Promise<Json> {
  const clientOpId = randomUUID();
  const c = await api(opsTec(asistencia), T, { method: "POST", body: {
    clientOpId, rol: "tractora", codigoPosicion: codigo, tipo: "DESMONTAJE",
    datos: { motivoDesmontaje: "desgaste", destinoRetirado: "reciclaje_desecho" },
  } });
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  const op = c.body.operacion;
  const sinFotos = await api(opsTec(asistencia, `/${op.id}/enviar-validar`), T, { method: "POST", body: { version: op.version } });
  expect(sinFotos.status).toBe(422);
  expect(sinFotos.body.errores.map((e: Json) => e.campo)).toEqual(["fotos.tc_antes", "fotos.tc_profundimetro"]);
  for (const k of ["tc_antes", "tc_profundimetro"]) expect(await foto(asistencia, clientOpId, k)).toBe(201);
  const e = await api(opsTec(asistencia, `/${op.id}/enviar-validar`), T, { method: "POST", body: { version: op.version } });
  expect(e.status, JSON.stringify(e.body)).toBe(200);
  expect(e.body.operacion.estado).toBe("PENDIENTE_VALIDAR");
  return aPanel(op.id);
}
const aPanel = async (id: number) => {
  const f = await fila(id);
  return { id, assistanceId: Number(f.assistance_id), version: Number(f.version), clientOpId: f.client_op_id };
};
const validar = (op: Json, accion: "validar" | "revalidar" = "validar") =>
  api(opsPanel(op.assistanceId, `/${op.id}/${accion}`), VAL, { method: "POST", body: { version: op.version } });

/** Un paso del worker, solo para ESTA operación: reclama su fila y la procesa (sin relectura). */
async function enviarUna(id: number) {
  const q = await O.reclamarDeCola({ tipos: EN.tiposColaActivos(), fuente: O.FUENTE_RUEDAS });
  expect(q, "no había nada en la cola").not.toBeNull();
  expect(Number(q!.id)).toBe(Number((await fila(id)).integration_operation_id));
  await K.procesarOperacionCola(q);
}

describe.skipIf(!RUN)("F2 · de extremo a extremo: hoja → fotos → validar → cola → TC simulado", () => {
  beforeAll(async () => {
    Object.assign(process.env, LLAVES_PANTALLAS, ESCRITURA_APAGADA);
    delete process.env.TC_ESCRITURA_EMPRESAS;
    db = (await import("../../db.ts")).default;
    const { initDb } = await import("../../db.ts");
    const { initAuditoria } = await import("../../core/auditoriaSchema.ts");
    const { initConnect } = await import("../../connect/schema.ts");
    const { initIntegrationHub } = await import("../../integration-hub/index.ts");
    const { initTyreControlAssist } = await import("../schema.ts");
    await initDb(); await initAuditoria(); await initConnect(); await initIntegrationHub(); await initTyreControlAssist();
    await db.query(DDL_TC_SINTETICO);
    await db.query(`
      CREATE TABLE IF NOT EXISTS app_usuario_modulos (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, modulo text NOT NULL,
        rol text, pantallas text[], empresa_id uuid, centro_id uuid, UNIQUE (user_id, modulo));
      ALTER TABLE tc_usuarios ADD COLUMN IF NOT EXISTS es_superadmin boolean DEFAULT false;
      ALTER TABLE tc_usuarios ADD COLUMN IF NOT EXISTS activo boolean DEFAULT true;
    `);
    V = await import("../vinculoEmpresa.ts");
    K = await import("./cola.ts");
    Hj = await import("./hoja.ts");
    O = await import("../outbox.ts");
    EN = await import("./envio.ts");
    await V.initVinculos();
    await (await import("./esquema.ts")).initRuedas();
    await (await import("./esquemaCola.ts")).initColaRuedas();
    await (await import("../permisosRuedas.ts")).initPermisosRuedas();
    await (await import("../evidenciasTc.ts")).initEvidencias();
    await (await import("./facturacionTc.ts")).initPoliticaFacturacion();

    await db.query(`INSERT INTO tc_empresas (id, nombre) VALUES ($1, 'MOBILINK TEST E2E')`, [E1]);
    await db.query(`INSERT INTO tc_tipos_vehiculo (id, nombre, configuracion_ejes) VALUES ($1, 'Tractora', NULL)`, [TIPO_T]);
    for (const [i, c] of POS.entries()) {
      idPos[c] = String((await db.query(`INSERT INTO tc_posiciones_vehiculo (tipo_vehiculo_id, codigo_posicion, nombre, eje, lado, orden_visual)
        VALUES ($1, $2, $2, $3, $4, $5) RETURNING id`, [TIPO_T, c, Number(c.match(/\d+/)![0]), c.includes("IZQ") ? "izq" : "der", i + 1])).rows[0].id);
    }
    await db.query(`INSERT INTO tc_vehiculos (id, empresa_id, matricula, marca, modelo, tipo_vehiculo_id) VALUES
      ($1, $4, $5, 'MAN', 'TGX', $8), ($2, $4, $6, 'MAN', 'TGX', $8), ($3, $4, $7, 'MAN', 'TGX', $8)`,
    [VT, VB, VB2, E1, M("ET1"), M("EB1"), M("EB2"), TIPO_T]);
    for (const v of [VT, VB, VB2]) for (const c of POS) await montar(v, idPos[c]);

    const ahora = Date.now();
    await db.query(`INSERT INTO assist_panel_users ("userId", username, "esAdmin", "validadorNeumaticos", "tallerId", "updatedAtMs")
                    VALUES ($1, $2, true, true, NULL, $3)`, [U_VAL, `e2e-${suf}`, ahora]);
    C1 = Number((await db.query(`INSERT INTO connect_clients (uuid, name, "createdAtMs", "updatedAtMs") VALUES ($1, $2, $3, $3) RETURNING id`,
      [randomUUID(), `Cliente e2e ${suf}`, ahora])).rows[0].id);
    await db.query(`INSERT INTO integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, metadata, created_at_ms, updated_at_ms)
                    VALUES ('assist', 'customer', 'tyrecontrol', $1, $2, '{}', $3, $3)`, [E1, String(C1), ahora]);
    for (const [plate, n] of [[M("ET1"), 0], [M("EB1"), 1]] as const) {
      const r = await db.query(`INSERT INTO roadside_assistances (status, priority, "customerName", "customerPhone", address, "trackingToken",
        "createdAtMs", "updatedAtMs", plate, "solicitanteClienteId", "assignedTechName")
        VALUES ('pendiente','normal','E2E','000','Calle',$1,$2,$2,$3,$4,$5) RETURNING id`, [`e2e-${suf}-${n}`, ahora, plate, C1, TECNICO]);
      asis.push(Number(r.rows[0].id));
      await V.recalcular(Number(r.rows[0].id));
    }
    [A, B] = asis;

    const deps = {
      guarda: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
      usuario: async (req: express.Request) => {
        const c = JSON.parse(String(req.headers["x-como"] ?? "null"));
        return c ? { userId: c.userId ?? null, username: "oficina", esAdmin: c.esAdmin === true, tallerId: null } : null;
      },
    };
    const guardaOperador: express.RequestHandler = (req, res, next) => {
      if (!req.headers["x-tec"]) return void res.status(401).json({ error: "Operario no autorizado" });
      (req as express.Request & { roadsideOperator?: unknown }).roadsideOperator = { techName: decodeURIComponent(String(req.headers["x-tec"])) };
      next();
    };
    const { montarOperacionesRuedas } = await import("./router.ts");
    const { montarValidacionRuedas } = await import("./routerValidacion.ts");
    const { createEvidenciasRouter } = await import("../routerEvidencias.ts");
    const app = express();
    expect(montarOperacionesRuedas(app, deps)).toBe(true);
    expect(montarValidacionRuedas(app, deps)).toBe(true);
    expect(Hj.montarHojaRuedas(app, { ...deps, guardaOperador, stock: async () => [] })).toBe(true);
    app.use("/api", createEvidenciasRouter({
      guardaSupervisor: deps.guarda, usuario: deps.usuario, almacen: async () => almacen,
      operador: async (req) => (req.headers["x-tec"] ? { techName: decodeURIComponent(String(req.headers["x-tec"])) } : null),
    }));
    servidor = app.listen(0);
    await new Promise<void>((ok) => servidor.once("listening", () => ok()));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  }, 90_000);

  afterAll(async () => {
    if (!RUN) return;
    Hj?._desmontarHoja();
    servidor?.close();
    await db.query(`DELETE FROM integration_operations WHERE work_order_id = ANY($1) AND source_system = 'assist-ruedas'`, [asis.map(String)]).catch(() => {});
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [asis]).catch(() => {});
    await db.query(`DELETE FROM integration_mappings WHERE mobilink_id = $1`, [String(C1)]).catch(() => {});
    await db.query(`DELETE FROM assist_panel_users WHERE "userId" = $1`, [U_VAL]).catch(() => {});
    await db.query(`DELETE FROM tc_montajes_actuales WHERE vehiculo_id = ANY($1)`, [[VT, VB, VB2]]).catch(() => {});
    await db.query(`DELETE FROM tc_vehiculos WHERE empresa_id = $1`, [E1]).catch(() => {});
    await db.query(`DELETE FROM tc_posiciones_vehiculo WHERE tipo_vehiculo_id = $1`, [TIPO_T]).catch(() => {});
    for (const k of [...Object.keys(LLAVES_PANTALLAS), ...Object.keys(ESCRITURA_SIMULADA), ...Object.keys(ESCRITURA_APAGADA)]) delete process.env[k];
    Object.assign(process.env, ENTORNO_ORIGINAL);
  });

  beforeEach(() => {
    Object.assign(process.env, LLAVES_PANTALLAS, ESCRITURA_APAGADA, ENTORNO_ORIGINAL);
    delete process.env.TYRE_CONTROL_SYNC_COMPANIES;
    rpcs = [];
  });

  it("cola encendida y escrituras apagadas: validar deja SIMULADA, nada en la cola y nada sale", async () => {
    const op = await hastaPendienteValidar(A, "E1_IZQ");
    const v = await validar(op);
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(await fila(op.id)).toMatchObject({ estado: "VALIDADA", estado_sync: "SIMULADA", integration_operation_id: null });
    expect(await colaDe(op.id)).toHaveLength(0);
    expect(await K.cicloRuedas()).toMatchObject({ encoladas: 0, procesadas: 0 });
    expect(rpcs).toEqual([]);
    expect((await fila(op.id)).estado_sync).toBe("SIMULADA");
  });

  it("cola + escrituras simuladas: PENDIENTE en la transacción de validar → ENVIADA → relectura → CONFIRMADA", async () => {
    Object.assign(process.env, ESCRITURA_SIMULADA);
    const op = await hastaPendienteValidar(A, "E1_DER");
    const v = await validar(op);
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    // La respuesta ya trae la operación encolada: lo hizo la misma transacción.
    expect(v.body.operacion).toMatchObject({ estado: "VALIDADA", estadoSync: "PENDIENTE" });
    const q = await colaDe(op.id);
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ status: "RECEIVED", operation_type: "TC_TYRE_REMOVE", source_system: "assist-ruedas" });
    expect(await fila(op.id)).toMatchObject({ estado_sync: "PENDIENTE", sync_detalle: "EN_COLA", integration_operation_id: q[0].id });
    expect(rpcs).toEqual([]);   // validar no escribe en TC

    await enviarUna(op.id);
    expect(rpcs.map((x) => x.rpc)).toEqual(["tc_assist_desmontar_neumatico"]);
    expect(rpcs[0].args).toMatchObject({ p_estado: "pendiente_reciclaje", p_ubicacion: "taller", p_motivo: "desgaste" });
    expect((await fila(op.id)).estado_sync).toBe("ENVIADA");   // enviada ≠ registrada (D10)

    await K.releerEnviadas();
    expect((await fila(op.id)).estado_sync).toBe("CONFIRMADA");
    expect((await colaDe(op.id))[0].status).toBe("COMPLETED");
    expect(await eventos(op.id)).toEqual(["cola.encolada", "cola.enviada", "relectura.confirmada"]);
    // Un segundo ciclo no vuelve a enviar.
    await K.cicloRuedas();
    expect(rpcs).toHaveLength(1);
  });

  it("si encolar falla, la validación se deshace (sigue PENDIENTE_VALIDAR, sin cola)", async () => {
    Object.assign(process.env, ESCRITURA_SIMULADA);
    const op = await hastaPendienteValidar(A, "E2_IZQ_EXT");
    // Que falle la cola (el evento de encolado) en mitad de la transacción de validar.
    await db.query(`ALTER TABLE asistencia_tc_op_eventos ADD CONSTRAINT e2e_rompe_eventos CHECK (evento <> 'cola.encolada') NOT VALID`);
    try {
      const v = await validar(op);
      expect(v.status).toBe(500);
    } finally {
      await db.query(`ALTER TABLE asistencia_tc_op_eventos DROP CONSTRAINT e2e_rompe_eventos`);
    }
    expect(await fila(op.id)).toMatchObject({ estado: "PENDIENTE_VALIDAR", estado_sync: null, version: op.version, integration_operation_id: null });
    expect(await colaDe(op.id)).toHaveLength(0);
    // Arreglado, se valida y se encola.
    expect((await validar(op)).status).toBe(200);
    expect(await colaDe(op.id)).toHaveLength(1);
    await K.cicloRuedas();   // la deja enviada y confirmada para no estorbar
  });

  it("el montaje cambia entre validar y enviar: CONFLICTO sin envío; revisada y revalidada, la MISMA fila vuelve a empezar", async () => {
    Object.assign(process.env, ESCRITURA_SIMULADA);
    const op = await hastaPendienteValidar(A, "E2_IZQ_INT");
    expect((await validar(op)).status).toBe(200);
    const [q] = await colaDe(op.id);
    await montar(VT, idPos.E2_IZQ_INT, "Cambiada en TC");   // alguien cambia la rueda desde TC
    await K.cicloRuedas();
    expect(rpcs).toEqual([]);
    expect(await fila(op.id)).toMatchObject({ estado: "VALIDADA", estado_sync: "CONFLICTO", sync_detalle: "MONTAJE_CAMBIADO" });
    expect((await colaDe(op.id))[0]).toMatchObject({ id: q.id, status: "FAILED", error_code: "tc_montaje_cambiado" });

    // Revalidar relee TC: la rueda cambió de verdad → vuelta a revisión.
    const r = await validar(await aPanel(op.id), "revalidar");
    expect(r).toMatchObject({ status: 409, body: { error: "conflicto_tc" } });
    expect(await fila(op.id)).toMatchObject({ estado: "BORRADOR", aviso: "montaje_cambiado" });
    // La oficina recomprueba, se reenvía (las fotos siguen valiendo) y se valida otra vez.
    const rc = await api(opsPanel(A, `/${op.id}/recomprobar`), OFICINA, { method: "POST", body: { version: (await aPanel(op.id)).version } });
    expect(rc.status, JSON.stringify(rc.body)).toBe(200);
    const ev = await api(opsPanel(A, `/${op.id}/enviar-validar`), OFICINA, { method: "POST", body: { version: rc.body.operacion.version } });
    expect(ev.status, JSON.stringify(ev.body)).toBe(200);
    const v2 = await validar(await aPanel(op.id));
    expect(v2.status, JSON.stringify(v2.body)).toBe(200);
    const filas = await colaDe(op.id);
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ id: q.id, status: "RECEIVED", retry_count: 0, error_code: null });
    expect(await fila(op.id)).toMatchObject({ estado_sync: "PENDIENTE", sync_detalle: "EN_COLA", integration_operation_id: q.id });
    await K.cicloRuedas();
    expect(rpcs.map((x) => x.rpc)).toEqual(["tc_assist_desmontar_neumatico"]);
    expect((await fila(op.id)).estado_sync).toBe("CONFIRMADA");
    expect(await eventos(op.id)).toEqual(
      ["cola.encolada", "cola.conflicto_testigo", "cola.reencolada_revalidada", "cola.enviada", "relectura.confirmada"]);
  });

  it("el vehículo cambia tras validar: vuelta a revisión y la fila de la cola se neutraliza sin enviar", async () => {
    Object.assign(process.env, ESCRITURA_SIMULADA);
    const op = await hastaPendienteValidar(B, "E1_IZQ");
    expect((await validar(op)).status).toBe(200);
    expect((await colaDe(op.id))[0].status).toBe("RECEIVED");
    // La asistencia pasa a otro vehículo: el vínculo se recalcula y avisa a sus oyentes.
    await db.query(`UPDATE roadside_assistances SET plate = $2 WHERE id = $1`, [B, M("EB2")]);
    await V.recalcular(B);
    expect((await db.query(`SELECT tc_vehiculo_id FROM asistencia_tc_vinculos WHERE assistance_id = $1 AND rol = 'tractora'`, [B])).rows[0].tc_vehiculo_id).toBe(VB2);
    expect(await fila(op.id)).toMatchObject({ estado: "BORRADOR", aviso: "vehiculo_cambiado", estado_sync: null, validado_por: null });
    await K.cicloRuedas();
    expect(rpcs).toEqual([]);
    expect((await colaDe(op.id))[0]).toMatchObject({ status: "CANCELLED", error_code: "tc_op_neutralizada" });
    expect(await eventos(op.id)).toContain("cola.neutralizada");
  });
});
