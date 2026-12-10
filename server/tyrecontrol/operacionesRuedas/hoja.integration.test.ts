/**
 * Fase 2 · Unidad 4 — Hoja de ruedas contra PostgreSQL y por HTTP: llave,
 * fotos obligatorias al enviar a validar (con evidencias reales del bucket
 * privado, cuyo almacén es un doble), stock de la empresa del vehículo y
 * rutas del técnico (solo su asistencia, solo BORRADOR, lista blanca).
 *
 * TyreControl se simula con tablas `tc_*` sintéticas (`../supabaseSobreSql.ts`):
 * la posición se comprueba de verdad contra el plano del vehículo.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";

import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { DDL_TC_SINTETICO } from "../supabaseSobreSql.ts";
import type { AlmacenEvidencias } from "../evidenciasTc.ts";

vi.mock("../../supabase.ts", async () => (await import("../supabaseSobreSql.ts")).moduloSupabaseSobreSql());

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let db: typeof import("../../db.ts").default;
let V: typeof import("../vinculoEmpresa.ts");
let Hj: typeof import("./hoja.ts");
let servidor: Server;
let base = "";

const suf = String(process.hrtime.bigint()).slice(-7);
const E1 = randomUUID(), E2 = randomUUID();
const TIPO_T = randomUUID(), TIPO_R = randomUUID();
const VT = randomUUID(), VR = randomUUID(), VR2 = randomUUID();
const TECNICO = `Técnico hoja ${suf}`;
const M = (x: string) => `${x}${suf}`;
const asis: number[] = [];
let C1 = 0, A = 0, AR = 0;
const idPos: Record<string, string> = {};
const POS_T = ["E1_IZQ", "E1_DER", "E2_IZQ_EXT", "E2_IZQ_INT", "E2_DER_INT", "E2_DER_EXT", "E9_IZQ"];
const POS_R = ["E1_IZQ", "E1_DER", "E2_IZQ", "E2_DER"];

/** Lo que pidió la hoja al almacén de TC (empresa). */
const stockPedido: string[] = [];
let stockFalla = false;

const almacen: AlmacenEvidencias = {
  getBucket: async () => ({ data: { public: false }, error: null }),
  createBucket: async () => ({ error: null }),
  updateBucket: async () => ({ error: null }),
  subir: async () => ({ error: null }),
  firmar: async (b, r) => ({ url: `https://firmada.invalid/${b}/${r}`, error: null }),
  borrar: async () => ({ error: null }),
};

async function crearAsistencia(campos: Record<string, unknown>): Promise<number> {
  const cols = ["status", "priority", '"customerName"', '"customerPhone"', "address", '"trackingToken"', '"createdAtMs"', '"updatedAtMs"'];
  const vals: unknown[] = ["pendiente", "normal", "Prueba hoja", "000", "Calle", `hoja-${suf}-${asis.length}`, Date.now(), Date.now()];
  for (const [k, v] of Object.entries(campos)) { cols.push(`"${k}"`); vals.push(v); }
  const r = await db.query(`INSERT INTO roadside_assistances (${cols.join(",")}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, vals);
  asis.push(Number(r.rows[0].id));
  return Number(r.rows[0].id);
}

async function montar(veh: string, posId: string, marca = "Goodyear") {
  const n = await db.query(`INSERT INTO tc_neumaticos (marca, modelo, medida, dot, numero_serie, rfid_epc, estado, profundidad_actual_mm)
    VALUES ($1, 'KMAX', '315/70R22.5', '2423', $2, 'E2801160', 'montado', 7.5) RETURNING id`, [marca, `SER-${randomUUID().slice(0, 8)}`]);
  await db.query(`INSERT INTO tc_montajes_actuales (vehiculo_id, posicion_id, neumatico_id) VALUES ($1, $2, $3)`, [veh, posId, n.rows[0].id]);
}

type Como = { userId?: string | null; esAdmin?: boolean } | null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON de respuesta en una prueba
type Json = any;
async function api(ruta: string, quien: { panel?: Como; tecnico?: string }, opts: { method?: string; body?: unknown } = {}) {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (quien.panel !== undefined) h["x-como"] = JSON.stringify(quien.panel);
  if (quien.tecnico) h["x-tec"] = encodeURIComponent(quien.tecnico);
  const res = await fetch(`${base}${ruta}`, { method: opts.method ?? "GET", headers: h, body: opts.body != null ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Json };
}
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]);
async function foto(id: number, quien: { panel?: Como; tecnico?: string }, clientOpId: string, kind: string, rol = "tractora") {
  const f = new FormData();
  f.append("clientOpId", clientOpId); f.append("kind", kind); f.append("rol", rol);
  f.append("file", new Blob([new Uint8Array(JPEG)], { type: "image/jpeg" }), "f.jpg");
  const h: Record<string, string> = {};
  if (quien.panel !== undefined) h["x-como"] = JSON.stringify(quien.panel);
  if (quien.tecnico) h["x-tec"] = encodeURIComponent(quien.tecnico);
  const ruta = quien.tecnico ? `/api/roadside-operator/assistances/${id}/tc-evidencias` : `/api/tyrecontrol/asistencias/${id}/evidencias`;
  const res = await fetch(`${base}${ruta}`, { method: "POST", headers: h, body: f });
  return res.status;
}

const ADMIN: Como = { userId: null, esAdmin: true };
const P = { panel: ADMIN };
const T = { tecnico: TECNICO };
const opsPanel = (id: number, resto = "") => `/api/tyrecontrol/asistencias/${id}/ruedas/operaciones${resto}`;
const opsTec = (id: number, resto = "") => `/api/roadside-operator/assistances/${id}/ruedas/operaciones${resto}`;
const desmontajeCompleto = (extra: Record<string, unknown> = {}) => ({
  clientOpId: randomUUID(), rol: "tractora", codigoPosicion: "E1_IZQ", tipo: "DESMONTAJE",
  datos: { motivoDesmontaje: "desgaste", destinoRetirado: "recogido_taller" }, ...extra,
});

const LLAVES = ["TC_VINCULO_EMPRESA", "TC_RUEDAS", "TC_RUEDAS_OPERACIONES", "TC_RUEDAS_EVIDENCIAS", "TC_RUEDAS_HOJA"];

describe.skipIf(!RUN)("F2 · unidad 4 · hoja de ruedas", () => {
  beforeAll(async () => {
    for (const k of LLAVES) process.env[k] = "1";
    db = (await import("../../db.ts")).default;
    const { initDb } = await import("../../db.ts");
    const { initAuditoria } = await import("../../core/auditoriaSchema.ts");
    const { initConnect } = await import("../../connect/schema.ts");
    const { initIntegrationHub } = await import("../../integration-hub/index.ts");
    const { initTyreControlAssist } = await import("../schema.ts");
    await initDb(); await initAuditoria(); await initConnect(); await initIntegrationHub(); await initTyreControlAssist();
    await db.query(DDL_TC_SINTETICO);
    V = await import("../vinculoEmpresa.ts");
    await V.initVinculos();
    await (await import("./esquema.ts")).initRuedas();
    await (await import("../evidenciasTc.ts")).initEvidencias();
    Hj = await import("./hoja.ts");

    await db.query(`INSERT INTO tc_empresas (id, nombre) VALUES ($1, 'HOJA UNO'), ($2, 'HOJA DOS')`, [E1, E2]);
    await db.query(`INSERT INTO tc_tipos_vehiculo (id, nombre, configuracion_ejes) VALUES ($1, 'Tractora', NULL), ($2, 'Remolque', NULL)`, [TIPO_T, TIPO_R]);
    for (const [tipo, pref, lista] of [[TIPO_T, "T", POS_T], [TIPO_R, "R", POS_R]] as const) {
      for (const [i, c] of lista.entries()) {
        const r = await db.query(`INSERT INTO tc_posiciones_vehiculo (tipo_vehiculo_id, codigo_posicion, nombre, eje, lado, orden_visual)
          VALUES ($1, $2, $2, $3, $4, $5) RETURNING id`, [tipo, c, Number(c.match(/\d+/)![0]), c.includes("IZQ") ? "izq" : "der", i + 1]);
        idPos[`${pref}-${c}`] = String(r.rows[0].id);
      }
    }
    await db.query(`INSERT INTO tc_vehiculos (id, empresa_id, matricula, marca, modelo, tipo_vehiculo_id, km_actual) VALUES
      ($1, $4, $5, 'MAN', 'TGX', $7, 812400), ($2, $4, $6, 'Krone', NULL, $8, NULL), ($3, $9, $10, 'Krone', NULL, $8, NULL)`,
    [VT, VR, VR2, E1, M("HT1"), M("HR1"), TIPO_T, TIPO_R, E2, M("HR2")]);
    for (const c of POS_T) if (c !== "E9_IZQ") await montar(VT, idPos[`T-${c}`]);
    for (const v of [VR, VR2]) for (const c of POS_R) await montar(v, idPos[`R-${c}`], "Hankook");

    const now = Date.now();
    C1 = Number((await db.query(`INSERT INTO connect_clients (uuid, name, "createdAtMs", "updatedAtMs") VALUES ($1, $2, $3, $3) RETURNING id`,
      [randomUUID(), `Cliente hoja ${suf}`, now])).rows[0].id);
    await db.query(`INSERT INTO integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, metadata, created_at_ms, updated_at_ms)
                    VALUES ('assist', 'customer', 'tyrecontrol', $1, $2, '{}', $3, $3)`, [E1, String(C1), now]);
    A = await crearAsistencia({ plate: M("HT1"), plateRemolque: M("HR1"), solicitanteClienteId: C1, assignedTechName: TECNICO });
    await V.recalcular(A);
    AR = await crearAsistencia({ plate: M("HT1"), plateRemolque: M("HR2"), solicitanteClienteId: C1, assignedTechName: TECNICO });
    await V.recalcular(AR);
    // El remolque de AR, vinculado por la oficina a una empresa de fuera del ámbito.
    await db.query(`UPDATE asistencia_tc_vinculos SET estado = 'VINCULADO_OFICINA', motivo = NULL, tc_vehiculo_id = $2, tc_empresa_id = $3
                     WHERE assistance_id = $1 AND rol = 'remolque'`, [AR, VR2, E2]);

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
    const { montarPlanoRuedas } = await import("../routerRuedas.ts");
    const { createEvidenciasRouter } = await import("../routerEvidencias.ts");
    const app = express();
    expect(montarOperacionesRuedas(app, deps)).toBe(true);
    expect(montarPlanoRuedas(app, { guardaPanel: deps.guarda, usuario: deps.usuario, guardaOperador })).toBe(true);
    expect(Hj.montarHojaRuedas(app, {
      ...deps, guardaOperador,
      stock: async (empresa) => {
        stockPedido.push(empresa);
        if (stockFalla) throw new Error("TC caído");
        return [
          { productoId: "p-1", marca: "Goodyear", modelo: "KMAX T", medida: "315/70R22.5", nuevo: 4, usado: 1 },
          { productoId: "p-0", marca: "Sin", modelo: "Existencias", medida: "315/70R22.5", nuevo: 0, usado: 0 },
        ];
      },
    })).toBe(true);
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
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [asis]).catch(() => {});
    await db.query(`DELETE FROM integration_mappings WHERE mobilink_id = $1`, [String(C1)]).catch(() => {});
    await db.query(`DELETE FROM tc_montajes_actuales WHERE vehiculo_id = ANY($1)`, [[VT, VR, VR2]]).catch(() => {});
    await db.query(`DELETE FROM tc_vehiculos WHERE empresa_id = ANY($1)`, [[E1, E2]]).catch(() => {});
    await db.query(`DELETE FROM tc_posiciones_vehiculo WHERE tipo_vehiculo_id = ANY($1)`, [[TIPO_T, TIPO_R]]).catch(() => {});
  });

  it("llave: hace falta TC_RUEDAS_HOJA y TODAS las de las unidades 1–3 y evidencias; apagada no se monta nada", () => {
    const todas = Object.fromEntries(LLAVES.map((k) => [k, "1"]));
    expect(Hj.hojaEncendida(todas)).toBe(true);
    for (const k of LLAVES) expect(Hj.hojaEncendida({ ...todas, [k]: "0" })).toBe(false);
    const app = express();
    const usos: string[] = [];
    const falsa = { use: (ruta: string) => { usos.push(ruta); return app; } } as unknown as express.Express;
    expect(Hj.montarHojaRuedas(falsa, { guarda: (_q, _s, n) => n(), usuario: async () => null, guardaOperador: (_q, _s, n) => n() },
      { ...todas, TC_RUEDAS_HOJA: "" })).toBe(false);
    expect(usos).toEqual([]);
  });

  it("el plano dice al panel y a la APK que la hoja está encendida, con el km de TC solo como dato", async () => {
    const panel = await api(`/api/tyrecontrol/asistencias/${A}/ruedas`, P);
    expect(panel.status).toBe(200);
    expect(panel.body.hoja).toBe(true);
    expect(panel.body.vehiculos.find((v: Json) => v.rol === "tractora").vehiculo.kmTc).toBe(812400);
    const tec = await api(`/api/roadside-operator/assistances/${A}/ruedas`, T);
    expect(tec.body.hoja).toBe(true);
    expect(JSON.stringify(tec.body)).not.toContain("812400");
  });

  /* ── Fotos obligatorias ───────────────────────────────────────────────── */

  it("enviar a validar exige las fotos del tipo; valen las del clientOpId, papel y empresa de la operación", async () => {
    const cuerpo = desmontajeCompleto();
    const c = await api(opsPanel(A), P, { method: "POST", body: cuerpo });
    expect(c.status).toBe(201);
    const op = c.body.operacion;

    let r = await api(opsPanel(A, `/${op.id}/enviar-validar`), P, { method: "POST", body: { version: op.version } });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe("incompleta");
    expect(r.body.errores).toEqual([
      { campo: "fotos.tc_antes", codigo: "foto_obligatoria" }, { campo: "fotos.tc_profundimetro", codigo: "foto_obligatoria" },
    ]);

    // Una foto de otro papel, o de otra operación, no cuenta.
    expect(await foto(A, P, cuerpo.clientOpId, "tc_antes", "remolque")).toBe(201);
    expect(await foto(A, P, randomUUID(), "tc_profundimetro")).toBe(201);
    r = await api(opsPanel(A, `/${op.id}/enviar-validar`), P, { method: "POST", body: { version: op.version } });
    expect(r.body.errores.map((e: Json) => e.campo)).toEqual(["fotos.tc_antes", "fotos.tc_profundimetro"]);

    // Una foto de la operación pero con la empresa de otro vehículo, tampoco.
    expect(await foto(A, P, cuerpo.clientOpId, "tc_antes")).toBe(201);
    await db.query(`UPDATE asistencia_tc_evidencias SET tc_empresa_id = $2 WHERE client_op_id = $1 AND rol = 'tractora'`, [cuerpo.clientOpId, E2]);
    r = await api(opsPanel(A, `/${op.id}/enviar-validar`), P, { method: "POST", body: { version: op.version } });
    expect(r.body.errores.map((e: Json) => e.campo)).toEqual(["fotos.tc_antes", "fotos.tc_profundimetro"]);
    await db.query(`UPDATE asistencia_tc_evidencias SET tc_empresa_id = $2 WHERE client_op_id = $1 AND rol = 'tractora'`, [cuerpo.clientOpId, E1]);

    // Las fotos se pueden subir antes de que exista la operación (mismo clientOpId) y en cualquier orden.
    expect(await foto(A, P, cuerpo.clientOpId, "tc_profundimetro")).toBe(201);
    r = await api(opsPanel(A, `/${op.id}/enviar-validar`), P, { method: "POST", body: { version: op.version } });
    expect(r.status).toBe(200);
    expect(r.body.operacion.estado).toBe("PENDIENTE_VALIDAR");
    // Y no se escribió nada en la cola.
    expect((await db.query(`SELECT count(*)::int AS n FROM integration_operations WHERE correlation_id LIKE $1`, [`assist:${A}:%`])).rows[0].n).toBe(0);
  });

  it("lo incompleto de datos y las fotos se dicen juntos", async () => {
    const cuerpo = { clientOpId: randomUUID(), rol: "tractora", codigoPosicion: "E1_DER", tipo: "SUSTITUCION", datos: { motivoDesmontaje: "pinchazo" } };
    const op = (await api(opsPanel(A), P, { method: "POST", body: cuerpo })).body.operacion;
    const r = await api(opsPanel(A, `/${op.id}/enviar-validar`), P, { method: "POST", body: { version: op.version } });
    expect(r.status).toBe(422);
    const campos = r.body.errores.map((e: Json) => e.campo);
    expect(campos).toEqual(expect.arrayContaining(["datos.destinoRetirado", "datos.entrante", "fotos.tc_antes", "fotos.tc_dot", "fotos.tc_serie", "fotos.tc_despues"]));
  });

  /* ── Stock de la empresa del vehículo (D4) ────────────────────────────── */

  it("stock: el de la empresa del VEHÍCULO (sale del vínculo), solo con existencias", async () => {
    stockPedido.length = 0;
    const r = await api(`/api/tyrecontrol/asistencias/${A}/ruedas/stock?rol=tractora&tcEmpresaId=${E2}`, P);
    expect(r.status).toBe(200);
    expect(stockPedido).toEqual([E1]);
    expect(r.body.productos.map((p: Json) => p.productoId)).toEqual(["p-1"]);
    expect(JSON.stringify(r.body)).not.toContain(E1);
  });

  it("stock: rol no válido 422; empresa fuera del ámbito sin permiso 404 sin leer TC; TC caído 503", async () => {
    stockPedido.length = 0;
    expect((await api(`/api/tyrecontrol/asistencias/${A}/ruedas/stock?rol=camion`, P)).status).toBe(422);
    const r = await api(`/api/tyrecontrol/asistencias/${AR}/ruedas/stock?rol=remolque`, P);
    expect(r.status).toBe(404);
    expect(stockPedido).toEqual([]);
    stockFalla = true;
    try {
      expect((await api(`/api/tyrecontrol/asistencias/${A}/ruedas/stock?rol=tractora`, P)).body.error).toBe("tc_no_disponible");
    } finally { stockFalla = false; }
  });

  /* ── Técnico ──────────────────────────────────────────────────────────── */

  it("técnico: crea en BORRADOR (origen apk) y ve una lista blanca, sin empresa ni vehículo de TC", async () => {
    const cuerpo = { clientOpId: randomUUID(), rol: "tractora", codigoPosicion: "E2_IZQ_EXT", tipo: "REPARACION", datos: { tipoReparacion: "pinchazo" } };
    const c = await api(opsTec(A), T, { method: "POST", body: cuerpo });
    expect(c.status).toBe(201);
    const op = c.body.operacion;
    expect(op).toMatchObject({ estado: "BORRADOR", tipo: "REPARACION", codigoPosicion: "E2_IZQ_EXT", fotosObligatorias: ["tc_antes", "tc_despues"] });
    for (const k of ["tcEmpresaId", "tcVehiculoId", "correlationId", "saliente", "simulacro", "integrationOperationId", "montajeEsperado", "estadoSync"]) {
      expect(op).not.toHaveProperty(k);
    }
    expect(JSON.stringify(op)).not.toContain(E1);
    const fila = (await db.query(`SELECT origen, creado_por FROM asistencia_tc_operaciones WHERE id = $1`, [op.id])).rows[0];
    expect(fila).toEqual({ origen: "apk", creado_por: TECNICO });

    // Reenvío (cola offline): la misma, 200.
    const otra = await api(opsTec(A), T, { method: "POST", body: cuerpo });
    expect(otra.status).toBe(200);
    expect(otra.body).toMatchObject({ creada: false, operacion: { id: op.id } });

    // Lista: solo la lista blanca.
    const l = await api(opsTec(A), T);
    expect(l.status).toBe(200);
    expect(l.body.operaciones.find((x: Json) => x.id === op.id)).not.toHaveProperty("tcEmpresaId");

    // Editar en BORRADOR; versión obsoleta, 409.
    const e = await api(opsTec(A, `/${op.id}`), T, { method: "PATCH", body: { version: op.version, datos: { tipoReparacion: "pinchazo", resultado: "reparado" }, profundidadMm: 6.5 } });
    expect(e.status).toBe(200);
    expect(e.body.operacion).toMatchObject({ version: op.version + 1, profundidadMm: 6.5 });
    expect((await api(opsTec(A, `/${op.id}`), T, { method: "PATCH", body: { version: op.version, observaciones: "x" } })).body.error).toBe("version_obsoleta");

    // Enviar: fotos obligatorias también para el técnico; las sube por su ruta.
    let r = await api(opsTec(A, `/${op.id}/enviar-validar`), T, { method: "POST", body: { version: op.version + 1 } });
    expect(r.status).toBe(422);
    expect(await foto(A, T, cuerpo.clientOpId, "tc_antes")).toBe(201);
    expect(await foto(A, T, cuerpo.clientOpId, "tc_despues")).toBe(201);
    r = await api(opsTec(A, `/${op.id}/enviar-validar`), T, { method: "POST", body: { version: op.version + 1 } });
    expect(r.status).toBe(200);
    expect(r.body.operacion.estado).toBe("PENDIENTE_VALIDAR");

    // Ya no es BORRADOR: el técnico no la toca.
    const no = await api(opsTec(A, `/${op.id}`), T, { method: "PATCH", body: { version: r.body.operacion.version, observaciones: "tarde" } });
    expect(no.status).toBe(409);
    expect(no.body).toMatchObject({ error: "transicion_no_permitida", motivo: "solo_oficina" });
  });

  it("técnico: mismas reglas del servidor (clientOpId obligatorio, posición exacta, rueda vacía, operación viva, testigo)", async () => {
    const base0 = { rol: "tractora", tipo: "DESMONTAJE" };
    expect((await api(opsTec(A), T, { method: "POST", body: { ...base0, codigoPosicion: "E2_DER_EXT" } })).body.errores)
      .toEqual(expect.arrayContaining([{ campo: "clientOpId", codigo: "uuid" }]));
    const inexistente = await api(opsTec(A), T, { method: "POST", body: { ...base0, clientOpId: randomUUID(), codigoPosicion: "E2DEREXT" } });
    expect(inexistente).toMatchObject({ status: 422, body: { error: "posicion_inexistente" } });
    const vacia = await api(opsTec(A), T, { method: "POST", body: { ...base0, clientOpId: randomUUID(), codigoPosicion: "E9_IZQ" } });
    expect(vacia).toMatchObject({ status: 422, body: { error: "sin_neumatico_montado" } });
    const cambiado = await api(opsTec(A), T, { method: "POST", body: { ...base0, clientOpId: randomUUID(), codigoPosicion: "E2_DER_EXT", montajeEsperado: randomUUID() } });
    expect(cambiado).toMatchObject({ status: 409, body: { error: "montaje_cambiado" } });
    // E1_IZQ ya tiene un desmontaje vivo (de la oficina): sustituir ahí es incompatible.
    const viva = await api(opsTec(A), T, { method: "POST", body: { rol: "tractora", tipo: "SUSTITUCION", clientOpId: randomUUID(), codigoPosicion: "E1_IZQ" } });
    expect(viva).toMatchObject({ status: 409, body: { error: "operacion_incompatible_en_rueda" } });
  });

  it("técnico: con el vínculo restringido registra igual (§5.1) y sin ver nada de la empresa", async () => {
    const c = await api(opsTec(AR), T, { method: "POST", body: { clientOpId: randomUUID(), rol: "remolque", codigoPosicion: "E1_IZQ", tipo: "REPARACION" } });
    expect(c.status).toBe(201);
    expect(JSON.stringify(c.body)).not.toContain(E2);
    // El panel sin permiso sobre esa empresa no la ve.
    expect((await api(opsPanel(AR), P)).body.operaciones.map((o: Json) => o.id)).not.toContain(c.body.operacion.id);
  });

  it("técnico: 404 si la asistencia no es suya; 401 sin sesión; fuera del piloto no ve ni cambia nada", async () => {
    expect((await api(opsTec(A), { tecnico: "Otro técnico" })).status).toBe(404);
    expect((await api(opsTec(A), {})).status).toBe(401);
    const antes = process.env.TC_VINCULO_CLIENTES;
    process.env.TC_VINCULO_CLIENTES = String(C1 + 1_000_000);
    try {
      expect((await api(opsTec(A), T)).body).toEqual({ operaciones: [] });
      const r = await api(opsTec(A), T, { method: "POST", body: desmontajeCompleto({ codigoPosicion: "E2_DER_INT" }) });
      expect(r).toMatchObject({ status: 409, body: { error: "fuera_de_piloto" } });
      expect((await api(`/api/tyrecontrol/asistencias/${A}/ruedas/stock?rol=tractora`, P)).body.error).toBe("fuera_de_piloto");
    } finally {
      if (antes === undefined) delete process.env.TC_VINCULO_CLIENTES; else process.env.TC_VINCULO_CLIENTES = antes;
    }
  });
});
