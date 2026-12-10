/**
 * Fase 2 · Unidad 1 — Operaciones de ruedas contra PostgreSQL y por HTTP.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let db: typeof import("../../db.ts").default;
let V: typeof import("../vinculoEmpresa.ts");
let S: typeof import("./servicio.ts");
let C: typeof import("./conversionFase0.ts");
let E: typeof import("./esquema.ts");
let servidor: Server, apagado: Server;
let base = "", baseApagada = "";

const suf = String(process.hrtime.bigint()).slice(-7);
const E1 = randomUUID(), E2 = randomUUID();
const USU_SUPER = randomUUID();
let C1 = 0;
const M = (x: string) => `${x}${suf}`;
const asis: number[] = [];

async function crearAsistencia(campos: Record<string, unknown>): Promise<number> {
  const cols = ["status", "priority", '"customerName"', '"customerPhone"', "address", '"trackingToken"', '"createdAtMs"', '"updatedAtMs"'];
  const vals: unknown[] = ["pendiente", "normal", "Prueba ruedas", "000", "Calle", `rue-${suf}-${asis.length}`, Date.now(), Date.now()];
  for (const [k, v] of Object.entries(campos)) { cols.push(`"${k}"`); vals.push(v); }
  const r = await db.query(`INSERT INTO roadside_assistances (${cols.join(",")}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, vals);
  asis.push(Number(r.rows[0].id));
  return Number(r.rows[0].id);
}

type Como = { userId?: string | null; esAdmin?: boolean; tallerId?: number | null } | null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON de respuesta en una prueba
type Json = any;
async function api(ruta: string, como: Como, opts: { method?: string; body?: unknown; base?: string } = {}) {
  const res = await fetch(`${opts.base ?? base}${ruta}`, {
    method: opts.method ?? "GET",
    headers: { "Content-Type": "application/json", "x-como": JSON.stringify(como) },
    body: opts.body != null ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Json };
}
const ADMIN: Como = { userId: null, esAdmin: true };     // supervisor del panel sin identidad en TC
const SUPER: Como = { userId: USU_SUPER, esAdmin: true }; // superadmin de TC
const ruta = (id: number, resto = "") => `/api/tyrecontrol/asistencias/${id}/ruedas/operaciones${resto}`;
const reparacion = (extra: Record<string, unknown> = {}) => ({
  clientOpId: randomUUID(), rol: "tractora", codigoPosicion: "E2_IZQ_EXT", tipo: "REPARACION", ...extra,
});
const filasOp = async (id: number) => (await db.query(`SELECT * FROM asistencia_tc_operaciones WHERE assistance_id = $1 ORDER BY id`, [id])).rows;

let A = 0;      // tractora y remolque de E1 (ámbito)
let AR = 0;     // remolque vinculado por oficina a E2 (fuera del ámbito)

describe.skipIf(!RUN)("F2 · unidad 1 · operaciones de ruedas", () => {
  beforeAll(async () => {
    process.env.TC_VINCULO_EMPRESA = "1";
    process.env.TC_RUEDAS_OPERACIONES = "1";
    db = (await import("../../db.ts")).default;
    const { initDb } = await import("../../db.ts");
    const { initAuditoria } = await import("../../core/auditoriaSchema.ts");
    const { initConnect } = await import("../../connect/schema.ts");
    const { initIntegrationHub } = await import("../../integration-hub/index.ts");
    const { initTyreControlAssist } = await import("../schema.ts");
    await initDb(); await initAuditoria(); await initConnect(); await initIntegrationHub(); await initTyreControlAssist();
    await db.query(`
      CREATE TABLE IF NOT EXISTS tc_empresas (id uuid PRIMARY KEY, nombre text, activo boolean DEFAULT true);
      CREATE TABLE IF NOT EXISTS tc_vehiculos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), empresa_id uuid, matricula text,
        marca text, modelo text, tipo_vehiculo_id uuid, activo boolean DEFAULT true);
      CREATE TABLE IF NOT EXISTS tc_usuarios (id uuid PRIMARY KEY, empresa_id uuid, rol text, activo boolean DEFAULT true, es_superadmin boolean DEFAULT false);
      CREATE TABLE IF NOT EXISTS tc_operador_empresas (usuario_id uuid, empresa_id uuid);
      ALTER TABLE tc_usuarios ADD COLUMN IF NOT EXISTS es_superadmin boolean DEFAULT false;
      ALTER TABLE tc_usuarios ADD COLUMN IF NOT EXISTS activo boolean DEFAULT true;
    `);
    V = await import("../vinculoEmpresa.ts");
    E = await import("./esquema.ts");
    S = await import("./servicio.ts");
    C = await import("./conversionFase0.ts");
    await V.initVinculos();
    await E.initRuedas();

    await db.query(`INSERT INTO tc_empresas (id, nombre) VALUES ($1, 'RUEDAS UNO'), ($2, 'RUEDAS DOS')`, [E1, E2]);
    for (const [m, e] of [[M("RT1"), E1], [M("RR1"), E1], [M("RR2"), E2]] as const) {
      await db.query(`INSERT INTO tc_vehiculos (empresa_id, matricula, marca, modelo) VALUES ($1, $2, 'MAN', 'TGX')`, [e, m]);
    }
    await db.query(`INSERT INTO tc_usuarios (id, rol, es_superadmin) VALUES ($1, 'administrador', true)`, [USU_SUPER]);
    const now = Date.now();
    C1 = Number((await db.query(`INSERT INTO connect_clients (uuid, name, "createdAtMs", "updatedAtMs") VALUES ($1, $2, $3, $3) RETURNING id`,
      [randomUUID(), `Cliente ruedas ${suf}`, now])).rows[0].id);
    await db.query(`INSERT INTO integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, metadata, created_at_ms, updated_at_ms)
                    VALUES ('assist', 'customer', 'tyrecontrol', $1, $2, '{}', $3, $3)`, [E1, String(C1), now]);

    A = await crearAsistencia({ plate: M("RT1"), plateRemolque: M("RR1"), solicitanteClienteId: C1 });
    await V.recalcular(A);
    AR = await crearAsistencia({ plate: M("RT1"), plateRemolque: M("RR2"), solicitanteClienteId: C1 });
    await V.recalcular(AR);
    // La oficina (con permiso en TC) vinculó el remolque a una empresa de fuera del ámbito.
    const v2 = (await db.query(`SELECT id FROM tc_vehiculos WHERE matricula = $1`, [M("RR2")])).rows[0].id;
    await db.query(`UPDATE asistencia_tc_vinculos SET estado = 'VINCULADO_OFICINA', motivo = NULL, tc_vehiculo_id = $2, tc_empresa_id = $3
                     WHERE assistance_id = $1 AND rol = 'remolque'`, [AR, v2, E2]);

    const { montarOperacionesRuedas } = await import("./router.ts");
    const deps = {
      guarda: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
      usuario: async (req: express.Request) => {
        const c = JSON.parse(String(req.headers["x-como"] ?? "null"));
        return c ? { userId: c.userId ?? null, username: "prueba", esAdmin: c.esAdmin === true, tallerId: c.tallerId ?? null } : null;
      },
    };
    const app = express();
    expect(montarOperacionesRuedas(app, deps)).toBe(true);
    servidor = app.listen(0);
    // Mismo montaje con la llave de ruedas apagada (y con la de vínculos apagada).
    const app2 = express();
    expect(montarOperacionesRuedas(app2, deps, { TC_VINCULO_EMPRESA: "1" })).toBe(false);
    expect(montarOperacionesRuedas(app2, deps, { TC_RUEDAS_OPERACIONES: "1" })).toBe(false);
    apagado = app2.listen(0);
    await Promise.all([servidor, apagado].map((s) => new Promise<void>((ok) => s.once("listening", () => ok()))));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
    baseApagada = `http://127.0.0.1:${(apagado.address() as AddressInfo).port}`;
  }, 90_000);

  afterAll(async () => {
    if (!RUN) return;
    servidor?.close(); apagado?.close();
    await db.query(`DELETE FROM integration_operations WHERE correlation_id LIKE ANY($1)`, [asis.map((x) => `assist:${x}:%`)]).catch(() => {});
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [asis]).catch(() => {});
    await db.query(`DELETE FROM integration_mappings WHERE mobilink_id = $1`, [String(C1)]).catch(() => {});
    await db.query(`DELETE FROM tc_vehiculos WHERE empresa_id = ANY($1)`, [[E1, E2]]).catch(() => {});
  });

  it("llave apagada: las rutas no existen (404), initRuedas no toca la base y no se crea nada", async () => {
    const antes = (await db.query(`SELECT count(*)::int AS n FROM asistencia_tc_operaciones`)).rows[0].n;
    expect((await api(ruta(A), ADMIN, { base: baseApagada })).status).toBe(404);
    expect((await api(ruta(A), ADMIN, { base: baseApagada, method: "POST", body: reparacion() })).status).toBe(404);
    expect((await api(`/api/tyrecontrol/ruedas/admin/convertir-fase0`, ADMIN, { base: baseApagada, method: "POST", body: { ejecutar: true } })).status).toBe(404);
    const espia = vi.spyOn(db, "query");
    const guardado = process.env.TC_RUEDAS_OPERACIONES;
    try {
      process.env.TC_RUEDAS_OPERACIONES = "0";
      await E.initRuedas();
      expect(espia).not.toHaveBeenCalled();
    } finally {
      process.env.TC_RUEDAS_OPERACIONES = guardado;
      espia.mockRestore();
    }
    expect((await db.query(`SELECT count(*)::int AS n FROM asistencia_tc_operaciones`)).rows[0].n).toBe(antes);
  });

  it("esquema: RLS activada, sin acceso para anon/authenticated y migración idéntica e idempotente", async () => {
    const t = (await db.query(`SELECT relrowsecurity FROM pg_class WHERE relname = 'asistencia_tc_operaciones'`)).rows[0];
    expect(t.relrowsecurity).toBe(true);
    for (const rol of ["anon", "authenticated"]) {
      const existe = (await db.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [rol])).rows.length;
      if (!existe) continue;
      const p = (await db.query(`SELECT has_table_privilege($1, 'asistencia_tc_operaciones', 'SELECT') AS s,
                                         has_table_privilege($1, 'asistencia_tc_operaciones', 'INSERT') AS i`, [rol])).rows[0];
      expect(p).toEqual({ s: false, i: false });
    }
    const sql = readFileSync(new URL("../../../supabase/migrations/assist_tc_ruedas_f2_1.sql", import.meta.url), "utf8");
    expect(sql).toContain(E.DDL_RUEDAS);
    await db.query(sql);
    await db.query(sql);
  });

  it("crear: 201 y, con el mismo clientOpId, 200 con la misma fila; dos POST concurrentes → una sola", async () => {
    const cuerpo = reparacion({ codigoPosicion: "e1 izq", datos: { tipoReparacion: "pinchazo" }, km: { valor: 812345, origen: "manual" } });
    const a = await api(ruta(A), ADMIN, { method: "POST", body: cuerpo });
    expect(a.status).toBe(201);
    expect(a.body.operacion).toMatchObject({
      estado: "BORRADOR", estadoSync: null, rol: "tractora", codigoPosicion: "E1_IZQ", origen: "panel", version: 1,
      correlationId: `assist:${A}:tc:repair:tractora:E1_IZQ`, km: { valor: 812345, origen: "manual" },
    });
    const b = await api(ruta(A), ADMIN, { method: "POST", body: { ...cuerpo, observaciones: "otra cosa" } });
    expect(b.status).toBe(200);
    expect(b.body.operacion.id).toBe(a.body.operacion.id);
    expect(b.body.operacion.observaciones).toBeNull();

    const conc = reparacion({ codigoPosicion: "E3_DER" });
    const rs = await Promise.all([1, 2, 3].map(() => api(ruta(A), ADMIN, { method: "POST", body: conc })));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(rs.map((r) => r.body.operacion.id)).size).toBe(1);
    expect((await db.query(`SELECT count(*)::int AS n FROM asistencia_tc_operaciones WHERE client_op_id = $1`, [conc.clientOpId])).rows[0].n).toBe(1);

    // El mismo clientOpId en otra asistencia: 409 sin decir de cuál.
    const otro = await api(ruta(AR), ADMIN, { method: "POST", body: cuerpo });
    expect(otro).toMatchObject({ status: 409, body: { error: "client_op_id_en_uso" } });
  });

  it("una operación viva por rueda y tipo (también con POST concurrentes); tras anular se puede crear otra", async () => {
    const pos = { codigoPosicion: "E2_DER_INT", rol: "remolque" };
    const rs = await Promise.all([1, 2].map(() => api(ruta(A), ADMIN, { method: "POST", body: reparacion(pos) })));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
    const ok = rs.find((r) => r.status === 201)!.body.operacion;
    expect(rs.find((r) => r.status === 409)!.body).toEqual({ error: "operacion_viva_en_rueda", operacionId: ok.id });
    // Otro tipo en la misma rueda sí (reparar y, si no se puede, sustituir).
    expect((await api(ruta(A), ADMIN, { method: "POST", body: { ...reparacion(pos), tipo: "SUSTITUCION" } })).status).toBe(201);
    // La misma posición en la tractora es otra rueda.
    expect((await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ ...pos, rol: "tractora" }) })).status).toBe(201);
    const an = await api(ruta(A, `/${ok.id}`), ADMIN, { method: "DELETE", body: { version: ok.version, motivo: "duplicada" } });
    expect(an.body.operacion).toMatchObject({ estado: "ANULADA", motivoAnulacion: "duplicada", anuladoPor: "prueba" });
    expect((await api(ruta(A), ADMIN, { method: "POST", body: reparacion(pos) })).status).toBe(201);
  });

  it("editar con bloqueo optimista: versión obsoleta → 409; inmutables y desconocidos → 422", async () => {
    const { body } = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E1_DER" }) });
    const op = body.operacion;
    const e1 = await api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { version: 1, datos: { tipoReparacion: "valvula" }, profundidadMm: "6,5" } });
    expect(e1.status).toBe(200);
    expect(e1.body.operacion).toMatchObject({ version: 2, profundidadMm: 6.5, datos: { tipoReparacion: "valvula" } });
    const viejo = await api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { version: 1, observaciones: "tarde" } });
    expect(viejo).toMatchObject({ status: 409, body: { error: "version_obsoleta", versionActual: 2 } });
    expect((await api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { observaciones: "x" } })).body.error).toBe("falta_version");
    expect((await api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { version: 2, codigoPosicion: "E9" } })).status).toBe(422);
    expect((await api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { version: 2, datos: { resultado: "magia" } } })).status).toBe(422);
    expect((await api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { version: 2, km: { valor: 5 } } })).status).toBe(422);
    // Dos ediciones a la vez con la misma versión: solo una gana.
    const dos = await Promise.all(["a", "b"].map((o) => api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { version: 2, observaciones: o } })));
    expect(dos.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("enviar a validar: exige datos completos; las transiciones prohibidas dan 409", async () => {
    const { body } = await api(ruta(A), ADMIN, { method: "POST", body: { ...reparacion({ codigoPosicion: "E4_IZQ" }), tipo: "DESMONTAJE",
      datos: { motivoDesmontaje: "desgaste", destinoRetirado: "almacen_cliente" } } });
    let op = body.operacion;
    expect(op).toMatchObject({ destinoRetirado: "almacen_cliente", procedenciaEntrante: null });
    const inc = await api(ruta(A, `/${op.id}/enviar-validar`), ADMIN, { method: "POST", body: { version: op.version } });
    expect(inc).toMatchObject({ status: 422, body: { error: "incompleta", errores: [{ campo: "datos.confirmaAlmacenCliente", codigo: "confirmar_almacen" }] } });
    op = (await api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { version: op.version,
      datos: { motivoDesmontaje: "desgaste", destinoRetirado: "almacen_cliente", confirmaAlmacenCliente: true } } })).body.operacion;
    const env = await api(ruta(A, `/${op.id}/enviar-validar`), ADMIN, { method: "POST", body: { version: op.version } });
    expect(env.body.operacion).toMatchObject({ estado: "PENDIENTE_VALIDAR", aviso: "sin_testigo_de_montaje", estadoSync: null });
    expect(env.body.operacion.enviadoValidarAtMs).toBeGreaterThan(0);
    op = env.body.operacion;
    expect((await api(ruta(A, `/${op.id}/enviar-validar`), ADMIN, { method: "POST", body: { version: op.version } })).body)
      .toMatchObject({ error: "transicion_no_permitida", motivo: "no_es_borrador" });
    // La oficina edita en PENDIENTE, pero sin dejarla incompleta.
    expect((await api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { version: op.version, datos: { motivoDesmontaje: "desgaste" } } })).status).toBe(422);
    const anul = await api(ruta(A, `/${op.id}`), ADMIN, { method: "DELETE", body: { version: op.version, motivo: "error" } });
    expect(anul.body.operacion.estado).toBe("ANULADA");
    op = anul.body.operacion;
    expect((await api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { version: op.version, observaciones: "x" } })).body)
      .toMatchObject({ error: "transicion_no_permitida", motivo: "estado_terminal" });
    expect((await api(ruta(A, `/${op.id}`), ADMIN, { method: "DELETE", body: { version: op.version } })).body.error).toBe("falta_motivo");
  });

  it("una validada que ya está en la cola no se puede anular (servicio)", async () => {
    const { body } = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E5_IZQ" }) });
    await db.query(`UPDATE asistencia_tc_operaciones SET estado = 'VALIDADA', estado_sync = 'PENDIENTE' WHERE id = $1`, [body.operacion.id]);
    await expect(S.anularOperacion({ assistanceId: A, opId: body.operacion.id, autor: { nombre: "t", userId: null }, actor: "oficina", version: 1, motivo: "m" }))
      .rejects.toMatchObject({ status: 409, extra: { motivo: "ya_enviada_a_tc" } });
    // La base tampoco admite estado de sincronización sin validar.
    await expect(db.query(`UPDATE asistencia_tc_operaciones SET estado = 'BORRADOR' WHERE id = $1`, [body.operacion.id])).rejects.toThrow();
    // Ni km sin origen.
    await expect(db.query(`UPDATE asistencia_tc_operaciones SET km = 5 WHERE id = $1`, [body.operacion.id])).rejects.toThrow();
  });

  it("rol de una empresa fuera del ámbito: sin permiso en TC no se ve ni se usa; con permiso, sí", async () => {
    expect((await api(ruta(AR), ADMIN, { method: "POST", body: reparacion({ rol: "remolque" }) })).body.error).toBe("rol_no_disponible");
    const r = await api(ruta(AR), SUPER, { method: "POST", body: reparacion({ rol: "remolque", codigoPosicion: "E1_DER" }) });
    expect(r.status).toBe(201);
    expect(r.body.operacion.tcEmpresaId).toBe(E2);
    expect((await api(ruta(AR), ADMIN)).body.operaciones).toEqual([]);
    expect((await api(ruta(AR, `/${r.body.operacion.id}`), ADMIN)).status).toBe(404);
    expect((await api(ruta(AR, `/${r.body.operacion.id}`), ADMIN, { method: "PATCH", body: { version: 1, observaciones: "x" } })).status).toBe(404);
    expect((await api(ruta(AR), SUPER)).body.operaciones).toHaveLength(1);
    // Asistencia que no se ve: 404.
    expect((await api(ruta(A), { userId: null, esAdmin: false, tallerId: 999_003 })).status).toBe(404);
    // Rol sin vínculo.
    const sin = await crearAsistencia({ plate: `ZZ${suf}` });
    expect((await api(ruta(sin), ADMIN, { method: "POST", body: reparacion() })).body.error).toBe("rol_sin_vinculo");
  });

  it("auditoría con entidad propia en cada transición", async () => {
    const { body } = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E6_IZQ" }) });
    await api(ruta(A, `/${body.operacion.id}`), ADMIN, { method: "PATCH", body: { version: 1, observaciones: "o" } });
    await api(ruta(A, `/${body.operacion.id}`), ADMIN, { method: "DELETE", body: { version: 2, motivo: "m" } });
    const aud = (await db.query(`SELECT accion, detalle FROM app_auditoria WHERE entidad = 'roadside_assistance_tc_op' AND entidad_id = $1 ORDER BY id`,
      [String(body.operacion.id)])).rows;
    expect(aud.map((x) => x.accion)).toEqual(["tc.rueda.creada", "tc.rueda.editada", "tc.rueda.anulada"]);
    expect(aud[0].detalle).toMatchObject({ assistanceId: A, rol: "tractora", porQuien: "prueba" });
  });

  it("correlaciones ya usadas: detecta la nueva y la antigua sin rol (solo tractora)", async () => {
    const op = (await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E7_IZQ" }) })).body.operacion;
    expect(await S.correlacionesEnCola(op)).toEqual([]);
    const ins = async (tipo: string, corr: string) => db.query(
      `INSERT INTO integration_operations (tenant_id, connector_key, operation_type, source_system, target_system, correlation_id,
         work_order_id, request_payload, status, retry_count, created_at_ms, updated_at_ms)
       VALUES ('assist','tyrecontrol',$1,'assist','tyrecontrol',$2,$3,'{}','COMPLETED',0,0,0)`, [tipo, corr, String(A)]);
    await ins("TC_TYRE_REPAIR", `assist:${A}:tc:repair:E7_IZQ`);
    expect(await S.correlacionesEnCola(op)).toMatchObject([{ formato: "antiguo", status: "COMPLETED" }]);
    const rem = (await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E7_IZQ", rol: "remolque" }) })).body.operacion;
    expect(await S.correlacionesEnCola(rem)).toEqual([]);
  });

  it("D7: conversión de la marca de Fase 0 — simula, convierte, no duplica, no escribe en la cola ni toca la asistencia", async () => {
    const marca = { tcOperacion: "reparacion_neumatico", tcTipoReparacion: "pinchazo", tcResultadoReparacion: "reparado", tcPosicionCodigo: "E2_IZQ_EXT" };
    const nueva = async (extra: Record<string, unknown> = {}) => {
      const id = await crearAsistencia({ plate: M("RT1"), solicitanteClienteId: C1, ...marca, ...extra });
      await V.recalcular(id);
      return id;
    };
    const convertible = await nueva();
    const sust = await nueva({ tcOperacion: "sustitucion_neumatico", tcPosicionCodigo: "E1_DER", tcProductoAlmacenId: "prod-1",
      tcCondicion: "nuevo", tcDestinoRetirado: "descartado", tcMotivoDesmontaje: "rotura" });
    const enviada = await nueva({ tcOperacionTcId: "op-tc-1", tcSyncEstado: "SINCRONIZADA" });
    const enCola = await nueva();
    await db.query(`INSERT INTO integration_operations (tenant_id, connector_key, operation_type, source_system, target_system, correlation_id,
      work_order_id, request_payload, status, retry_count, created_at_ms, updated_at_ms)
      VALUES ('assist','tyrecontrol','TC_TYRE_REPAIR','assist','tyrecontrol',$1,$2,'{}','RETRY_PENDING',0,0,0)`,
    [`assist:${enCola}:tc:repair:E2_IZQ_EXT`, String(enCola)]);
    const sinVinculo = await crearAsistencia({ ...marca });
    const noAplica = await nueva({ tcSyncEstado: "NO_APLICA", tcSyncMotivo: "no finalizada" });
    const ids = [convertible, sust, enviada, enCola, sinVinculo, noAplica];

    const foto = async () => (await db.query(`SELECT * FROM roadside_assistances WHERE id = ANY($1) ORDER BY id`, [ids])).rows
      .map((x) => ({ ...x, updatedAtMs: undefined }));
    const cola = async () => (await db.query(`SELECT count(*)::int AS n FROM integration_operations`)).rows[0].n;
    const antesAsis = await foto();
    const antesCola = await cola();

    const sim = await C.convertirMarcasFase0({ ejecutar: false, porQuien: "prueba", asistencias: ids });
    expect(sim.ejecutada).toBe(false);
    expect(sim.convertidas.map((x) => x.assistanceId).sort()).toEqual([convertible, sust, noAplica].sort());
    expect(sim.convertidas.every((x) => x.operacionId === null)).toBe(true);
    expect((await db.query(`SELECT count(*)::int AS n FROM asistencia_tc_operaciones WHERE assistance_id = ANY($1)`, [ids])).rows[0].n).toBe(0);

    // Por HTTP, como administrador.
    const r1 = await api(`/api/tyrecontrol/ruedas/admin/convertir-fase0`, ADMIN, { method: "POST", body: { ejecutar: true, asistencias: ids } });
    expect(r1.status).toBe(200);
    expect(r1.body.convertidas).toHaveLength(3);
    expect(Object.fromEntries(r1.body.omitidas.map((x: Json) => [x.assistanceId, x.motivo])))
      .toEqual({ [enviada]: "ya_sincronizada", [enCola]: "en_cola", [sinVinculo]: "sin_vinculo" });
    const r2 = await C.convertirMarcasFase0({ ejecutar: true, porQuien: "prueba", asistencias: ids });
    expect(r2.convertidas).toEqual([]);
    expect(r2.yaConvertidas.map((x) => x.assistanceId).sort()).toEqual([convertible, sust, noAplica].sort());
    // Con las dos ejecuciones a la vez, tampoco.
    await Promise.all([1, 2].map(() => C.convertirMarcasFase0({ ejecutar: true, porQuien: "prueba", asistencias: ids })));

    const filas = await filasOp(convertible);
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ estado: "BORRADOR", origen: "fase0", rol: "tractora", tipo: "REPARACION", codigo_posicion: "E2_IZQ_EXT",
      client_op_id: (await import("./dominio.ts")).clientOpIdFase0(convertible),
      correlation_id: `assist:${convertible}:tc:repair:tractora:E2_IZQ_EXT`, datos: { tipoReparacion: "pinchazo", resultado: "reparado" } });
    expect(filas[0].fase0).toMatchObject({ tcOperacion: "reparacion_neumatico", tcPosicionCodigo: "E2_IZQ_EXT" });
    expect((await filasOp(sust))[0]).toMatchObject({ tipo: "SUSTITUCION", procedencia_entrante: "almacen_empresa_tc", destino_retirado: "reciclaje_desecho" });
    expect((await filasOp(noAplica))[0].fase0).toMatchObject({ tcSyncEstado: "NO_APLICA" });
    for (const id of [enviada, enCola, sinVinculo]) expect(await filasOp(id)).toEqual([]);

    expect(await cola()).toBe(antesCola);
    expect(await foto()).toEqual(antesAsis);
    const aud = (await db.query(`SELECT count(*)::int AS n FROM app_auditoria WHERE accion = 'tc.rueda.convertida_fase0' AND (detalle->>'assistanceId')::int = ANY($1)`, [ids])).rows[0].n;
    expect(aud).toBe(3);

    // Solo administrador de Assist.
    expect((await api(`/api/tyrecontrol/ruedas/admin/convertir-fase0`, { userId: null, esAdmin: false }, { method: "POST", body: {} })).status).toBe(403);
  });
});
