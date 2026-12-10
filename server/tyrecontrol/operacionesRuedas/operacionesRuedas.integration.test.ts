/**
 * Fase 2 · Unidad 1 — Operaciones de ruedas contra PostgreSQL y por HTTP.
 *
 * TyreControl se simula con tablas `tc_*` sintéticas y el cliente de Supabase
 * con el adaptador de `../supabaseSobreSql.ts`: la posición se comprueba de
 * verdad contra el plano del vehículo (tipo → posiciones → montajes).
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { DDL_TC_SINTETICO } from "../supabaseSobreSql.ts";

vi.mock("../../supabase.ts", async () => (await import("../supabaseSobreSql.ts")).moduloSupabaseSobreSql());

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
const USU_SUPER = randomUUID(), USU_CONV = randomUUID(), USU_SIN = randomUUID(), USU_TALLER = randomUUID();
const TIPO_T = randomUUID(), TIPO_R = randomUUID();
const VT = randomUUID(), VT2 = randomUUID(), VR = randomUUID(), VR2 = randomUUID(), VP1 = randomUUID(), VP2 = randomUUID();
const TALLER = 8_800_000 + Number(suf.slice(-4));
let C1 = 0;
const M = (x: string) => `${x}${suf}`;
const asis: number[] = [];

/** Posiciones de cada tipo. E9_IZQ de la tractora está VACÍA; E10_IZQ solo existe en el remolque. */
const POS_T = ["E1_IZQ", "E1_DER", "E2_IZQ_EXT", "E2_IZQ_INT", "E2_DER_INT", "E2_DER_EXT", "E3_IZQ", "E3_DER", "E4_IZQ", "E4_DER",
  "E5_IZQ", "E5_DER", "E6_IZQ", "E6_DER", "E7_IZQ", "E7_DER", "E8_IZQ", "E8_DER", "E9_IZQ"];
const POS_R = ["E1_IZQ", "E1_DER", "E2_IZQ", "E2_DER", "E3_IZQ", "E3_DER", "E10_IZQ"];
const idPos: Record<string, string> = {};

async function crearAsistencia(campos: Record<string, unknown>): Promise<number> {
  const cols = ["status", "priority", '"customerName"', '"customerPhone"', "address", '"trackingToken"', '"createdAtMs"', '"updatedAtMs"'];
  const vals: unknown[] = ["pendiente", "normal", "Prueba ruedas", "000", "Calle", `rue-${suf}-${asis.length}`, Date.now(), Date.now()];
  for (const [k, v] of Object.entries(campos)) { cols.push(`"${k}"`); vals.push(v); }
  const r = await db.query(`INSERT INTO roadside_assistances (${cols.join(",")}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, vals);
  asis.push(Number(r.rows[0].id));
  return Number(r.rows[0].id);
}

/** Monta un neumático nuevo en (vehículo, posición). Si ya había uno, lo sustituye (nuevo montaje = nuevo testigo). */
async function montar(veh: string, posId: string, marca = "Goodyear") {
  await db.query(`DELETE FROM tc_montajes_actuales WHERE vehiculo_id = $1 AND posicion_id = $2`, [veh, posId]);
  const n = await db.query(`INSERT INTO tc_neumaticos (marca, modelo, medida, dot, numero_serie, rfid_epc, estado, profundidad_actual_mm)
    VALUES ($1, 'KMAX', '315/70R22.5', '2423', $2, 'E2801160', 'montado', 7.5) RETURNING id`, [marca, `SER-${randomUUID().slice(0, 8)}`]);
  const m = await db.query(`INSERT INTO tc_montajes_actuales (vehiculo_id, posicion_id, neumatico_id) VALUES ($1, $2, $3) RETURNING id`,
    [veh, posId, n.rows[0].id]);
  return { montaje: String(m.rows[0].id), neumatico: String(n.rows[0].id) };
}
async function montajeDe(veh: string, posId: string) {
  const r = (await db.query(`SELECT id, neumatico_id FROM tc_montajes_actuales WHERE vehiculo_id = $1 AND posicion_id = $2`, [veh, posId])).rows[0];
  return r ? { montaje: String(r.id), neumatico: String(r.neumatico_id) } : null;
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
const ADMIN: Como = { userId: null, esAdmin: true };     // supervisor del panel sin identidad (o token clásico)
const SUPER: Como = { userId: USU_SUPER, esAdmin: true }; // superadmin de TC
const CONV: Como = { userId: USU_CONV, esAdmin: true };   // con el permiso convertir_marcas_tc
const ruta = (id: number, resto = "") => `/api/tyrecontrol/asistencias/${id}/ruedas/operaciones${resto}`;
const RUTA_CONV = `/api/tyrecontrol/ruedas/admin/convertir-fase0`;
const reparacion = (extra: Record<string, unknown> = {}) => ({
  clientOpId: randomUUID(), rol: "tractora", codigoPosicion: "E2_IZQ_EXT", tipo: "REPARACION", ...extra,
});
const filasOp = async (id: number) => (await db.query(`SELECT * FROM asistencia_tc_operaciones WHERE assistance_id = $1 ORDER BY id`, [id])).rows;
const cuantasOp = async (id: number) => (await db.query(`SELECT count(*)::int AS n FROM asistencia_tc_operaciones WHERE assistance_id = $1`, [id])).rows[0].n;

let A = 0;      // tractora VT y remolque VR, de E1 (ámbito)
let AR = 0;     // remolque vinculado por oficina a VR2 de E2 (fuera del ámbito)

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
    await db.query(DDL_TC_SINTETICO);
    await db.query(`
      CREATE TABLE IF NOT EXISTS app_usuario_modulos (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, modulo text NOT NULL,
        rol text, pantallas text[], empresa_id uuid, centro_id uuid, UNIQUE (user_id, modulo));
    `);
    V = await import("../vinculoEmpresa.ts");
    E = await import("./esquema.ts");
    S = await import("./servicio.ts");
    C = await import("./conversionFase0.ts");
    await V.initVinculos();
    await E.initRuedas();

    await db.query(`INSERT INTO tc_empresas (id, nombre) VALUES ($1, 'RUEDAS UNO'), ($2, 'RUEDAS DOS')`, [E1, E2]);
    await db.query(`INSERT INTO tc_tipos_vehiculo (id, nombre, configuracion_ejes) VALUES ($1, 'Tractora', NULL), ($2, 'Remolque', NULL)`, [TIPO_T, TIPO_R]);
    for (const [tipo, pref, lista] of [[TIPO_T, "T", POS_T], [TIPO_R, "R", POS_R]] as const) {
      for (const [i, c] of lista.entries()) {
        const r = await db.query(`INSERT INTO tc_posiciones_vehiculo (tipo_vehiculo_id, codigo_posicion, nombre, eje, lado, orden_visual)
          VALUES ($1, $2, $2, $3, $4, $5) RETURNING id`, [tipo, c, Number(c.match(/\d+/)![0]), c.includes("IZQ") ? "izq" : "der", i + 1]);
        idPos[`${pref}-${c}`] = String(r.rows[0].id);
      }
    }
    await db.query(`INSERT INTO tc_vehiculos (id, empresa_id, matricula, marca, modelo, tipo_vehiculo_id) VALUES
      ($1, $7, $2, 'MAN', 'TGX', $9), ($3, $7, $4, 'MAN', 'TGX', $9), ($5, $7, $6, 'Krone', NULL, $10), ($8, $11, $12, 'Krone', NULL, $10),
      ($13, $7, $15, 'Volvo', 'FH', $9), ($14, $7, $15, 'Volvo', 'FH', $9)`,
    [VT, M("RT1"), VT2, M("RT2"), VR, M("RR1"), E1, VR2, TIPO_T, TIPO_R, E2, M("RR2"), VP1, VP2, M("RP")]);
    for (const v of [VT, VT2, VP1, VP2]) for (const c of POS_T) if (c !== "E9_IZQ") await montar(v, idPos[`T-${c}`]);
    for (const v of [VR, VR2]) for (const c of POS_R) await montar(v, idPos[`R-${c}`], "Hankook");

    await db.query(`INSERT INTO tc_usuarios (id, rol, es_superadmin) VALUES ($1, 'administrador', true)`, [USU_SUPER]);
    await db.query(`INSERT INTO app_usuario_modulos (user_id, modulo, rol) VALUES ($1, 'assist', 'convertir_marcas_tc'), ($2, 'assist', 'convertir_marcas_tc')`,
      [USU_CONV, USU_TALLER]);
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
    await db.query(`UPDATE asistencia_tc_vinculos SET estado = 'VINCULADO_OFICINA', motivo = NULL, tc_vehiculo_id = $2, tc_empresa_id = $3
                     WHERE assistance_id = $1 AND rol = 'remolque'`, [AR, VR2, E2]);

    const { montarOperacionesRuedas } = await import("./router.ts");
    const { createVinculosRouter } = await import("../routerVinculos.ts");
    const deps = {
      guarda: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
      usuario: async (req: express.Request) => {
        const c = JSON.parse(String(req.headers["x-como"] ?? "null"));
        return c ? { userId: c.userId ?? null, username: "prueba", esAdmin: c.esAdmin === true, tallerId: c.tallerId ?? null } : null;
      },
    };
    const app = express();
    expect(montarOperacionesRuedas(app, deps)).toBe(true);
    app.use("/api/tyrecontrol", createVinculosRouter(deps));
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
    await db.query(`DELETE FROM tc_montajes_actuales WHERE vehiculo_id = ANY($1)`, [[VT, VT2, VR, VR2, VP1, VP2]]).catch(() => {});
    await db.query(`DELETE FROM tc_vehiculos WHERE empresa_id = ANY($1)`, [[E1, E2]]).catch(() => {});
    await db.query(`DELETE FROM tc_posiciones_vehiculo WHERE tipo_vehiculo_id = ANY($1)`, [[TIPO_T, TIPO_R]]).catch(() => {});
    await db.query(`DELETE FROM app_usuario_modulos WHERE user_id = ANY($1)`, [[USU_CONV, USU_TALLER]]).catch(() => {});
  });

  it("llave apagada: las rutas no existen (404), initRuedas no toca la base y no se crea nada", async () => {
    const antes = (await db.query(`SELECT count(*)::int AS n FROM asistencia_tc_operaciones`)).rows[0].n;
    expect((await api(ruta(A), ADMIN, { base: baseApagada })).status).toBe(404);
    expect((await api(ruta(A), ADMIN, { base: baseApagada, method: "POST", body: reparacion() })).status).toBe(404);
    expect((await api(RUTA_CONV, CONV, { base: baseApagada, method: "POST", body: { ejecutar: true } })).status).toBe(404);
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

  describe("esquema y migración", () => {
    const sql = () => readFileSync(new URL("../../../supabase/migrations/assist_tc_ruedas_f2_1.sql", import.meta.url), "utf8");
    /** Columnas, índices y restricciones de la tabla en un esquema, sin el nombre del esquema. */
    async function catalogo(esquema: string) {
      const quitar = (x: string | null) => (x ?? "").replaceAll(`${esquema}.`, "").replaceAll("public.", "");
      const cols = (await db.query(`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'asistencia_tc_operaciones' ORDER BY column_name`, [esquema])).rows
        .map((x) => `${x.column_name} ${x.data_type} ${x.is_nullable} ${quitar(x.column_default)}`);
      const idx = (await db.query(`SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = 'asistencia_tc_operaciones'`, [esquema])).rows
        .map((x) => quitar(x.indexdef).replace(/ ON \S+ /, " ON t ")).sort();
      const cons = (await db.query(`SELECT conname, pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'asistencia_tc_operaciones'`, [esquema])).rows
        .map((x) => `${x.conname}: ${quitar(x.def)}`).sort();
      const rls = (await db.query(`SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = 'asistencia_tc_operaciones'`, [esquema])).rows[0]?.relrowsecurity;
      return { cols, idx, cons, rls };
    }
    async function enEsquema<T>(esquema: string, fn: (c: import("pg").PoolClient) => Promise<T>): Promise<T> {
      const c = await db.connect();
      try {
        await c.query(`DROP SCHEMA IF EXISTS ${esquema} CASCADE; CREATE SCHEMA ${esquema}; SET search_path TO ${esquema}, public`);
        return await fn(c);
      } finally {
        await c.query(`RESET search_path; DROP SCHEMA IF EXISTS ${esquema} CASCADE`).catch(() => {});
        c.release();
      }
    }

    it("RLS activada, sin acceso para anon/authenticated y migración con el DDL del servidor, idempotente", async () => {
      const t = (await db.query(`SELECT relrowsecurity FROM pg_class WHERE relname = 'asistencia_tc_operaciones'`)).rows[0];
      expect(t.relrowsecurity).toBe(true);
      for (const rol of ["anon", "authenticated"]) {
        const existe = (await db.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [rol])).rows.length;
        if (!existe) continue;
        const p = (await db.query(`SELECT has_table_privilege($1, 'asistencia_tc_operaciones', 'SELECT') AS s,
                                           has_table_privilege($1, 'asistencia_tc_operaciones', 'INSERT') AS i`, [rol])).rows[0];
        expect(p).toEqual({ s: false, i: false });
      }
      expect(sql()).toContain(E.DDL_RUEDAS);
      await db.query(sql());
      await db.query(sql());
    });

    it("equivalencia: base vacía y tabla de la versión anterior (staging) acaban igual que la del servidor", async () => {
      const servidorCat = await catalogo("public");
      expect(servidorCat.cols.some((x) => x.startsWith("secuencia integer NO"))).toBe(true);
      expect(servidorCat.idx.join("\n")).toContain("uq_tc_op_rueda_viva_grupo");
      expect(servidorCat.idx.join("\n")).not.toContain("uq_tc_op_rueda_viva ");

      const nueva = `mig_nueva_${suf}`;
      expect(await enEsquema(nueva, async (c) => { await c.query(sql()); await c.query(sql()); return catalogo(nueva); })).toEqual(servidorCat);

      // La versión anterior: misma tabla, sin las columnas nuevas y con los índices viejos, con datos.
      const anterior = E.DDL_RUEDAS.slice(0, E.DDL_RUEDAS.indexOf("-- ── D1, D3 y D4")) + `
        CREATE UNIQUE INDEX IF NOT EXISTS uq_tc_op_rueda_viva ON asistencia_tc_operaciones (assistance_id, rol, codigo_posicion, tipo)
          WHERE estado NOT IN ('RECHAZADA','ANULADA');
        CREATE INDEX IF NOT EXISTS idx_tc_op_correlacion ON asistencia_tc_operaciones (correlation_id);`;
      const vieja = `mig_vieja_${suf}`;
      const r = await enEsquema(vieja, async (c) => {
        await c.query(anterior);
        const ins = (codigo: string, estado: string, corr: string) => c.query(
          `INSERT INTO asistencia_tc_operaciones (assistance_id, rol, tc_vehiculo_id, tc_empresa_id, codigo_posicion, tipo, estado,
             correlation_id, client_op_id, origen, creado_por, created_at_ms, updated_at_ms)
           VALUES ($1, 'tractora', $2, $3, $4, 'REPARACION', $5, $6, $7, 'panel', 'x', 1, 1) RETURNING id`,
          [A, VT, E1, codigo, estado, corr, randomUUID()]);
        const viejaCorr = `assist:${A}:tc:repair:tractora:E1_IZQ`;
        await ins("E1_IZQ", "ANULADA", viejaCorr);
        await ins("E1_IZQ", "BORRADOR", viejaCorr);
        await ins("E1_DER", "BORRADOR", `assist:${A}:tc:repair:tractora:E1_DER`);
        await c.query(sql());
        await c.query(sql());
        const filas = (await c.query(`SELECT codigo_posicion, secuencia, correlation_id FROM asistencia_tc_operaciones ORDER BY id`)).rows;
        return { filas, cat: await catalogo(vieja) };
      });
      expect(r.filas).toEqual([
        { codigo_posicion: "E1_IZQ", secuencia: 1, correlation_id: `assist:${A}:tc:repair:tractora:E1_IZQ:1` },
        { codigo_posicion: "E1_IZQ", secuencia: 2, correlation_id: `assist:${A}:tc:repair:tractora:E1_IZQ:2` },
        { codigo_posicion: "E1_DER", secuencia: 1, correlation_id: `assist:${A}:tc:repair:tractora:E1_DER:1` },
      ]);
      expect(r.cat).toEqual(servidorCat);
    });
  });

  describe("la posición la comprueba el servidor contra el plano REAL de TC", () => {
    it("E1IZQ → 422 posicion_inexistente (no se guarda nada); E1_IZQ → 201 con posicionId y testigo leídos de TC", async () => {
      const antes = await cuantasOp(A);
      const mal = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E1IZQ" }) });
      expect(mal).toMatchObject({ status: 422, body: { error: "posicion_inexistente", codigoPosicion: "E1IZQ" } });
      // Tampoco se «arregla» con guiones o espacios.
      for (const c of ["E1-IZQ", "E1 IZQ"]) expect((await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: c }) })).status).toBe(422);
      expect(await cuantasOp(A)) .toBe(antes);

      const tc = (await montajeDe(VT, idPos["T-E1_IZQ"]))!;
      const ok = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E1_IZQ", datos: { tipoReparacion: "pinchazo" },
        km: { valor: 812345, origen: "manual" } }) });
      expect(ok.status).toBe(201);
      expect(ok.body.operacion).toMatchObject({
        estado: "BORRADOR", estadoSync: null, rol: "tractora", codigoPosicion: "E1_IZQ", origen: "panel", version: 1, secuencia: 1,
        tcVehiculoId: VT, tcEmpresaId: E1, posicionId: idPos["T-E1_IZQ"], montajeEsperado: tc.montaje, neumaticoEsperado: tc.neumatico,
        correlationId: `assist:${A}:tc:repair:tractora:E1_IZQ:1`, km: { valor: 812345, origen: "manual" },
        saliente: { marca: "Goodyear", modelo: "KMAX", medida: "315/70R22.5", dot: "2423", profActualMm: 7.5 },
        requiereRectificacion: false, destinoPorConfirmar: false,
      });
      // Solo trim y mayúsculas.
      const minus = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "  e1_der ", tipo: "DESMONTAJE" }) });
      expect(minus.body.operacion).toMatchObject({ codigoPosicion: "E1_DER", posicionId: idPos["T-E1_DER"] });
    });

    it("idempotente por clientOpId (también en concurrencia); en otra asistencia, 409", async () => {
      const cuerpo = reparacion({ codigoPosicion: "E3_DER" });
      const rs = await Promise.all([1, 2, 3].map(() => api(ruta(A), ADMIN, { method: "POST", body: cuerpo })));
      expect(rs.map((r) => r.status).sort()).toEqual([200, 200, 201]);
      expect(new Set(rs.map((r) => r.body.operacion.id)).size).toBe(1);
      const otra = await api(ruta(A), ADMIN, { method: "POST", body: { ...cuerpo, observaciones: "otra cosa" } });
      expect(otra.status).toBe(200);
      expect(otra.body.operacion.observaciones).toBeNull();
      expect((await api(ruta(AR), ADMIN, { method: "POST", body: cuerpo })).body.error).toBe("client_op_id_en_uso");
    });

    it("posición de OTRO vehículo: un código que solo existe en el remolque no vale para la tractora", async () => {
      expect((await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E10_IZQ" }) })).body.error).toBe("posicion_inexistente");
      const rem = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E10_IZQ", rol: "remolque" }) });
      expect(rem.status).toBe(201);
      expect(rem.body.operacion).toMatchObject({ tcVehiculoId: VR, posicionId: idPos["R-E10_IZQ"] });
      // Mandar el id de una posición de otro vehículo: no coincide con TC.
      const ajeno = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E4_DER", posicionId: idPos["R-E1_DER"] }) });
      expect(ajeno).toMatchObject({ status: 409, body: { error: "montaje_cambiado", campo: "posicionId" } });
    });

    it("mismo código en tractora y remolque: cada rol usa su vehículo, su posición y su montaje", async () => {
      const t = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E2_IZQ", rol: "remolque", tipo: "DESMONTAJE" }) });
      const r = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E1_IZQ", rol: "remolque" }) });
      expect(r.body.operacion).toMatchObject({ tcVehiculoId: VR, posicionId: idPos["R-E1_IZQ"], montajeEsperado: (await montajeDe(VR, idPos["R-E1_IZQ"]))!.montaje,
        correlationId: `assist:${A}:tc:repair:remolque:E1_IZQ:1` });
      const trac = (await filasOp(A)).find((x) => x.rol === "tractora" && x.codigo_posicion === "E1_IZQ")!;
      expect(trac.posicion_id).not.toBe(r.body.operacion.posicionId);
      expect(trac.montaje_esperado).not.toBe(r.body.operacion.montajeEsperado);
      expect(t.status).toBe(201);
    });

    it("lo que el cliente manda de la rueda solo se coteja: si coincide, 201; si no, 409; la foto del saliente no se admite", async () => {
      const tc = (await montajeDe(VT, idPos["T-E4_IZQ"]))!;
      const bien = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E4_IZQ",
        posicionId: idPos["T-E4_IZQ"], montajeEsperado: tc.montaje, neumaticoEsperado: tc.neumatico }) });
      expect(bien.status).toBe(201);
      const mal = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E4_IZQ", tipo: "DESMONTAJE", montajeEsperado: randomUUID() }) });
      expect(mal).toMatchObject({ status: 409, body: { error: "montaje_cambiado", campo: "montajeEsperado" } });
      const sal = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E5_DER", saliente: { marca: "X" } }) });
      expect(sal).toMatchObject({ status: 422, body: { errores: [{ campo: "saliente", codigo: "lo_fija_el_servidor" }] } });
    });

    it("sin neumático montado no hay operación (no hay testigo): 422", async () => {
      for (const tipo of ["REPARACION", "SUSTITUCION", "DESMONTAJE"]) {
        expect((await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E9_IZQ", tipo }) })).body.error).toBe("sin_neumatico_montado");
      }
    });
  });

  describe("D1 · operaciones sucesivas y simultáneas incompatibles", () => {
    it("dos creaciones concurrentes en la misma rueda y tipo: una 201 y otra 409", async () => {
      const pos = { codigoPosicion: "E2_DER", rol: "remolque" };
      const rs = await Promise.all([1, 2].map(() => api(ruta(A), ADMIN, { method: "POST", body: reparacion(pos) })));
      expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
      const ok = rs.find((r) => r.status === 201)!.body.operacion;
      expect(rs.find((r) => r.status === 409)!.body).toEqual({ error: "operacion_viva_en_rueda", operacionId: ok.id });
    });

    it("sustitución y desmontaje se excluyen; la reparación va aparte; tras anular, otra con la siguiente secuencia", async () => {
      const pos = { codigoPosicion: "E3_IZQ", rol: "remolque" };
      const sus = (await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ ...pos, tipo: "SUSTITUCION" }) })).body.operacion;
      expect(sus.secuencia).toBe(1);
      expect((await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ ...pos, tipo: "DESMONTAJE" }) })).body)
        .toEqual({ error: "operacion_incompatible_en_rueda", operacionId: sus.id });
      const rep = await api(ruta(A), ADMIN, { method: "POST", body: reparacion(pos) });
      expect(rep.body.operacion.secuencia).toBe(2);
      await api(ruta(A, `/${sus.id}`), ADMIN, { method: "DELETE", body: { version: sus.version, motivo: "otra" } });
      const des = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ ...pos, tipo: "DESMONTAJE" }) });
      expect(des.body.operacion).toMatchObject({ secuencia: 3, correlationId: `assist:${A}:tc:remove:remolque:E3_IZQ:3` });
    });

    it("sucesivas del mismo tipo: aplicada la primera en TC, la siguiente es otra operación con su correlación", async () => {
      const pos = { codigoPosicion: "E5_IZQ" };
      const una = (await api(ruta(A), ADMIN, { method: "POST", body: reparacion(pos) })).body.operacion;
      await db.query(`UPDATE asistencia_tc_operaciones SET estado = 'VALIDADA', estado_sync = 'ENVIADA' WHERE id = $1`, [una.id]);
      const otra = await api(ruta(A), ADMIN, { method: "POST", body: reparacion(pos) });
      expect(otra.status).toBe(201);
      expect(otra.body.operacion).toMatchObject({ secuencia: 2, correlationId: `assist:${A}:tc:repair:tractora:E5_IZQ:2` });
      expect(otra.body.operacion.correlationId).not.toBe(una.correlationId);
      // La base tampoco admite dos con la misma correlación ni dos con el mismo movimiento de la cola.
      await expect(db.query(`UPDATE asistencia_tc_operaciones SET correlation_id = $2 WHERE id = $1`, [otra.body.operacion.id, una.correlationId]))
        .rejects.toMatchObject({ code: "23505" });
      const io = (await db.query(`INSERT INTO integration_operations (tenant_id, operation_type, source_system, target_system, correlation_id,
          status, retry_count, created_at_ms, updated_at_ms) VALUES ('assist','TC_TYRE_REPAIR','assist','tyrecontrol',$1,'COMPLETED',0,0,0) RETURNING id`,
      [una.correlationId])).rows[0].id;
      await db.query(`UPDATE asistencia_tc_operaciones SET integration_operation_id = $2 WHERE id = $1`, [una.id, io]);
      await expect(db.query(`UPDATE asistencia_tc_operaciones SET integration_operation_id = $2 WHERE id = $1`, [otra.body.operacion.id, io]))
        .rejects.toMatchObject({ code: "23505" });
    });
  });

  describe("editar, recomprobar y enviar a validar", () => {
    it("editar con bloqueo optimista: versión obsoleta → 409; inmutables y desconocidos → 422", async () => {
      const { body } = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E6_DER" }) });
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
      expect((await api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { version: 2, montajeEsperado: randomUUID() } })).body.error).toBe("montaje_cambiado");
      // Dos ediciones a la vez con la misma versión: solo una gana.
      const dos = await Promise.all(["a", "b"].map((o) => api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { version: 2, observaciones: o } })));
      expect(dos.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it("montaje cambiado en TC entre crear y enviar → 409 montaje_cambiado; recomprobar fija el nuevo testigo y entonces sí", async () => {
      const { body } = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E7_IZQ",
        datos: { tipoReparacion: "pinchazo", resultado: "reparado" } }) });
      let op = body.operacion;
      const nuevo = await montar(VT, idPos["T-E7_IZQ"], "Michelin"); // alguien cambia la rueda desde TC
      const env = await api(ruta(A, `/${op.id}/enviar-validar`), ADMIN, { method: "POST", body: { version: op.version } });
      expect(env).toMatchObject({ status: 409, body: { error: "montaje_cambiado" } });
      expect((await filasOp(A)).find((x) => Number(x.id) === op.id)).toMatchObject({ estado: "BORRADOR", montaje_esperado: op.montajeEsperado });
      expect((await api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { version: op.version, observaciones: "x" } })).body.error).toBe("montaje_cambiado");
      const rec = await api(ruta(A, `/${op.id}/recomprobar`), ADMIN, { method: "POST", body: { version: op.version } });
      expect(rec.body.operacion).toMatchObject({ montajeEsperado: nuevo.montaje, neumaticoEsperado: nuevo.neumatico, saliente: { marca: "Michelin" }, version: op.version + 1 });
      op = rec.body.operacion;
      const ok = await api(ruta(A, `/${op.id}/enviar-validar`), ADMIN, { method: "POST", body: { version: op.version } });
      expect(ok.body.operacion).toMatchObject({ estado: "PENDIENTE_VALIDAR", aviso: null, estadoSync: null });
      expect((await api(ruta(A, `/${op.id}/recomprobar`), ADMIN, { method: "POST", body: { version: ok.body.operacion.version } })).body)
        .toMatchObject({ error: "transicion_no_permitida", motivo: "no_es_borrador" });
    });

    it("enviar a validar exige datos completos; las transiciones prohibidas dan 409", async () => {
      const { body } = await api(ruta(A), ADMIN, { method: "POST", body: { ...reparacion({ codigoPosicion: "E4_DER" }), tipo: "DESMONTAJE",
        datos: { motivoDesmontaje: "desgaste", destinoRetirado: "almacen_cliente" } } });
      let op = body.operacion;
      expect(op).toMatchObject({ destinoRetirado: "almacen_cliente", procedenciaEntrante: null });
      const inc = await api(ruta(A, `/${op.id}/enviar-validar`), ADMIN, { method: "POST", body: { version: op.version } });
      expect(inc).toMatchObject({ status: 422, body: { error: "incompleta", errores: [{ campo: "datos.confirmaAlmacenCliente", codigo: "confirmar_almacen" }] } });
      op = (await api(ruta(A, `/${op.id}`), ADMIN, { method: "PATCH", body: { version: op.version,
        datos: { motivoDesmontaje: "desgaste", destinoRetirado: "almacen_cliente", confirmaAlmacenCliente: true } } })).body.operacion;
      const env = await api(ruta(A, `/${op.id}/enviar-validar`), ADMIN, { method: "POST", body: { version: op.version } });
      expect(env.body.operacion).toMatchObject({ estado: "PENDIENTE_VALIDAR", aviso: null, estadoSync: null });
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

    it("una validada que ya está en la cola no se puede anular; la base no admite sync sin validar ni km sin origen", async () => {
      const { body } = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E8_IZQ" }) });
      await db.query(`UPDATE asistencia_tc_operaciones SET estado = 'VALIDADA', estado_sync = 'PENDIENTE' WHERE id = $1`, [body.operacion.id]);
      await expect(S.anularOperacion({ assistanceId: A, opId: body.operacion.id, autor: { nombre: "t", userId: null }, actor: "oficina", version: 1, motivo: "m" }))
        .rejects.toMatchObject({ status: 409, extra: { motivo: "ya_enviada_a_tc" } });
      await expect(db.query(`UPDATE asistencia_tc_operaciones SET estado = 'BORRADOR' WHERE id = $1`, [body.operacion.id])).rejects.toThrow();
      await expect(db.query(`UPDATE asistencia_tc_operaciones SET km = 5 WHERE id = $1`, [body.operacion.id])).rejects.toThrow();
    });
  });

  it("rol de una empresa fuera del ámbito: sin permiso en TC no se ve ni se usa (404); con permiso, sí", async () => {
    expect((await api(ruta(AR), ADMIN, { method: "POST", body: reparacion({ rol: "remolque", codigoPosicion: "E1_DER" }) })))
      .toMatchObject({ status: 404, body: { error: "rol_no_disponible" } });
    const r = await api(ruta(AR), SUPER, { method: "POST", body: reparacion({ rol: "remolque", codigoPosicion: "E1_DER" }) });
    expect(r.status).toBe(201);
    expect(r.body.operacion).toMatchObject({ tcEmpresaId: E2, tcVehiculoId: VR2, posicionId: idPos["R-E1_DER"] });
    expect((await api(ruta(AR), ADMIN)).body.operaciones).toEqual([]);
    expect((await api(ruta(AR, `/${r.body.operacion.id}`), ADMIN)).status).toBe(404);
    expect((await api(ruta(AR, `/${r.body.operacion.id}`), ADMIN, { method: "PATCH", body: { version: 1, observaciones: "x" } })).status).toBe(404);
    expect((await api(ruta(AR, `/${r.body.operacion.id}/enviar-validar`), ADMIN, { method: "POST", body: { version: 1 } })).status).toBe(404);
    expect((await api(ruta(AR, `/${r.body.operacion.id}/recomprobar`), ADMIN, { method: "POST", body: { version: 1 } })).status).toBe(404);
    expect((await api(ruta(AR), SUPER)).body.operaciones).toHaveLength(1);
    // Asistencia que no se ve: 404.
    expect((await api(ruta(A), { userId: null, esAdmin: false, tallerId: 999_003 })).status).toBe(404);
    // Rol sin vínculo.
    const sin = await crearAsistencia({ plate: `ZZ${suf}` });
    expect((await api(ruta(sin), ADMIN, { method: "POST", body: reparacion() })).body.error).toBe("rol_sin_vinculo");
  });

  describe("D4 · el vínculo cambia de vehículo", () => {
    /** Una operación en cada situación, sobre el rol tractora de una asistencia nueva con RT1. */
    async function escenario() {
      const id = await crearAsistencia({ plate: M("RT1"), solicitanteClienteId: C1 });
      await V.recalcular(id);
      const crear = async (codigo: string, extra: Record<string, unknown> = {}) =>
        (await api(ruta(id), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: codigo, datos: { tipoReparacion: "pinchazo", resultado: "reparado" }, ...extra }) })).body.operacion;
      const borrador = await crear("E1_IZQ");
      let pendiente = await crear("E1_DER");
      pendiente = (await api(ruta(id, `/${pendiente.id}/enviar-validar`), ADMIN, { method: "POST", body: { version: pendiente.version } })).body.operacion;
      const validada = await crear("E2_IZQ_EXT");
      const enviada = await crear("E2_IZQ_INT");
      const anulada = await crear("E3_IZQ");
      await db.query(`UPDATE asistencia_tc_operaciones SET estado = 'VALIDADA', estado_sync = 'SIMULADA', validado_por = 'oficina', validado_at_ms = 1 WHERE id = $1`, [validada.id]);
      await db.query(`UPDATE asistencia_tc_operaciones SET estado = 'VALIDADA', estado_sync = 'CONFIRMADA', validado_por = 'oficina', validado_at_ms = 1 WHERE id = $1`, [enviada.id]);
      await api(ruta(id, `/${anulada.id}`), ADMIN, { method: "DELETE", body: { version: anulada.version, motivo: "m" } });
      const fila = async (opId: number) => (await filasOp(id)).find((x) => Number(x.id) === opId)!;
      return { id, borrador, pendiente, validada, enviada, anulada, fila };
    }

    it("recalcular con otra matrícula: abiertas → BORRADOR con aviso y validación invalidada; sincronizadas → requiere_rectificacion; todo auditado", async () => {
      const e = await escenario();
      const anuladaAntes = await e.fila(e.anulada.id);
      const enviadaAntes = await e.fila(e.enviada.id);
      await db.query(`UPDATE roadside_assistances SET plate = $2 WHERE id = $1`, [e.id, M("RT2")]);
      await V.recalcular(e.id, "prueba");
      for (const op of [e.borrador, e.pendiente, e.validada]) {
        expect(await e.fila(op.id)).toMatchObject({ estado: "BORRADOR", aviso: "vehiculo_cambiado", estado_sync: null, validado_por: null,
          validado_at_ms: null, tc_vehiculo_id: VT, requiere_rectificacion: false });
      }
      const env = await e.fila(e.enviada.id);
      expect(env).toMatchObject({ estado: "VALIDADA", estado_sync: "CONFIRMADA", validado_por: "oficina", requiere_rectificacion: true });
      expect({ ...env, requiere_rectificacion: undefined, updated_at_ms: undefined })
        .toEqual({ ...enviadaAntes, requiere_rectificacion: undefined, updated_at_ms: undefined });
      expect(await e.fila(e.anulada.id)).toEqual(anuladaAntes);
      const aud = (await db.query(`SELECT accion, entidad_id FROM app_auditoria WHERE entidad = 'roadside_assistance_tc_op' AND entidad_id = ANY($1)
        AND accion IN ('tc.rueda.a_revision','tc.rueda.requiere_rectificacion') ORDER BY entidad_id`,
      [[e.borrador, e.pendiente, e.validada, e.enviada].map((x) => String(x.id))])).rows;
      expect(aud).toHaveLength(4);

      // Bloqueada hasta recomprobar: no se edita ni se envía.
      const b = await e.fila(e.pendiente.id);
      expect((await api(ruta(e.id, `/${b.id}/enviar-validar`), ADMIN, { method: "POST", body: { version: b.version } })).body.error).toBe("vehiculo_cambiado");
      expect((await api(ruta(e.id, `/${b.id}`), ADMIN, { method: "PATCH", body: { version: b.version, observaciones: "x" } })).body.error).toBe("vehiculo_cambiado");
      // Recomprobar: vehículo, rueda y neumático del vehículo NUEVO.
      const rec = await api(ruta(e.id, `/${b.id}/recomprobar`), ADMIN, { method: "POST", body: { version: b.version } });
      expect(rec.body.operacion).toMatchObject({ tcVehiculoId: VT2, aviso: null, posicionId: idPos["T-E1_DER"],
        montajeEsperado: (await montajeDe(VT2, idPos["T-E1_DER"]))!.montaje });
      expect((await api(ruta(e.id, `/${b.id}/enviar-validar`), ADMIN, { method: "POST", body: { version: rec.body.operacion.version } })).body.operacion.estado)
        .toBe("PENDIENTE_VALIDAR");
    });

    it("con la llave apagada (sin oyente), el cambio de vínculo no toca las operaciones", async () => {
      const e = await escenario();
      const antes = await filasOp(e.id);
      const quitar = V.alCambiarVehiculo(S.revisarPorCambioDeVehiculo);
      quitar();
      try {
        await db.query(`UPDATE roadside_assistances SET plate = $2 WHERE id = $1`, [e.id, M("RT2")]);
        const vinculos = await V.recalcular(e.id, "prueba");
        expect(vinculos.find((x) => x.rol === "tractora")).toMatchObject({ estado: "VINCULADO_AUTO", tc_vehiculo_id: VT2 });
        expect(await filasOp(e.id)).toEqual(antes);
      } finally {
        V.alCambiarVehiculo(S.revisarPorCambioDeVehiculo);
      }
    });

    it("validar en oficina otro vehículo (PUT) y descartar el vínculo (DELETE) también devuelven a revisión", async () => {
      const id = await crearAsistencia({ plate: M("RP"), solicitanteClienteId: C1 });
      await V.recalcular(id);
      const vurl = (resto = "") => `/api/tyrecontrol/asistencias/${id}/vinculos/tractora${resto}`;
      expect((await api(vurl(), ADMIN, { method: "PUT", body: { tcVehiculoId: VP1, matricula: M("RP") } })).status).toBe(200);
      let op = (await api(ruta(id), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E1_IZQ" }) })).body.operacion;
      expect(op.tcVehiculoId).toBe(VP1);
      // Mismo vehículo otra vez: no es un cambio.
      expect((await api(vurl(), ADMIN, { method: "PUT", body: { tcVehiculoId: VP1, matricula: M("RP") } })).status).toBe(200);
      expect((await filasOp(id))[0]).toMatchObject({ aviso: null, version: 1 });
      expect((await api(vurl(), ADMIN, { method: "PUT", body: { tcVehiculoId: VP2, matricula: M("RP") } })).status).toBe(200);
      expect((await filasOp(id))[0]).toMatchObject({ estado: "BORRADOR", aviso: "vehiculo_cambiado", version: 2 });
      op = (await api(ruta(id, `/${op.id}/recomprobar`), ADMIN, { method: "POST", body: { version: 2 } })).body.operacion;
      expect(op).toMatchObject({ tcVehiculoId: VP2, aviso: null });
      expect((await api(vurl(), ADMIN, { method: "DELETE", body: { motivo: "no es", matricula: M("RP") } })).status).toBe(200);
      expect((await filasOp(id))[0]).toMatchObject({ aviso: "vehiculo_cambiado" });
      // Sin vínculo vigente no se puede recomprobar.
      expect((await api(ruta(id, `/${op.id}/recomprobar`), ADMIN, { method: "POST", body: { version: op.version + 1 } })).body.error).toBe("rol_sin_vinculo");
    });
  });

  it("piloto de #913 (TC_VINCULO_CLIENTES): fuera del piloto, lista vacía, 404 al leer una y 409 al cambiar", async () => {
    const op = (await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E8_DER" }) })).body.operacion;
    const antes = process.env.TC_VINCULO_CLIENTES;
    process.env.TC_VINCULO_CLIENTES = String(C1 + 1_000_000);
    try {
      expect((await api(ruta(A), ADMIN)).body).toEqual({ fueraDePiloto: true, operaciones: [] });
      expect((await api(ruta(A, `/${op.id}`), ADMIN)).status).toBe(404);
      expect((await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E8_DER", tipo: "DESMONTAJE" }) })).body.error).toBe("fuera_de_piloto");
      for (const [m, r] of [["PATCH", ""], ["POST", "/recomprobar"], ["POST", "/enviar-validar"], ["DELETE", ""]] as const) {
        expect((await api(ruta(A, `/${op.id}${r}`), ADMIN, { method: m, body: { version: 1, motivo: "m" } })))
          .toMatchObject({ status: 409, body: { error: "fuera_de_piloto" } });
      }
      process.env.TC_VINCULO_CLIENTES = String(C1);
      expect((await api(ruta(A, `/${op.id}`), ADMIN)).status).toBe(200);
    } finally {
      if (antes === undefined) delete process.env.TC_VINCULO_CLIENTES; else process.env.TC_VINCULO_CLIENTES = antes;
    }
  });

  it("auditoría con entidad propia en cada transición", async () => {
    const { body } = await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E6_IZQ" }) });
    await api(ruta(A, `/${body.operacion.id}`), ADMIN, { method: "PATCH", body: { version: 1, observaciones: "o" } });
    await api(ruta(A, `/${body.operacion.id}/recomprobar`), ADMIN, { method: "POST", body: { version: 2 } });
    await api(ruta(A, `/${body.operacion.id}`), ADMIN, { method: "DELETE", body: { version: 3, motivo: "m" } });
    const aud = (await db.query(`SELECT accion, detalle FROM app_auditoria WHERE entidad = 'roadside_assistance_tc_op' AND entidad_id = $1 ORDER BY id`,
      [String(body.operacion.id)])).rows;
    expect(aud.map((x) => x.accion)).toEqual(["tc.rueda.creada", "tc.rueda.editada", "tc.rueda.recomprobada", "tc.rueda.anulada"]);
    expect(aud[0].detalle).toMatchObject({ assistanceId: A, rol: "tractora", porQuien: "prueba", secuencia: 1, posicionId: idPos["T-E6_IZQ"] });
  });

  it("correlaciones ya usadas: detecta la nueva y la antigua sin rol (solo tractora)", async () => {
    const op = (await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E7_DER" }) })).body.operacion;
    expect(await S.correlacionesEnCola(op)).toEqual([]);
    const ins = async (tipo: string, corr: string) => db.query(
      `INSERT INTO integration_operations (tenant_id, connector_key, operation_type, source_system, target_system, correlation_id,
         work_order_id, request_payload, status, retry_count, created_at_ms, updated_at_ms)
       VALUES ('assist','tyrecontrol',$1,'assist','tyrecontrol',$2,$3,'{}','COMPLETED',0,0,0)`, [tipo, corr, String(A)]);
    await ins("TC_TYRE_REPAIR", `assist:${A}:tc:repair:E7_DER`);
    expect(await S.correlacionesEnCola(op)).toMatchObject([{ formato: "antiguo", status: "COMPLETED" }]);
    await ins("TC_TYRE_REPAIR", op.correlationId);
    expect((await S.correlacionesEnCola(op)).map((x: Json) => x.formato).sort()).toEqual(["antiguo", "nuevo"]);
    const rem = (await api(ruta(A), ADMIN, { method: "POST", body: reparacion({ codigoPosicion: "E3_DER", rol: "remolque" }) })).body.operacion;
    expect(await S.correlacionesEnCola(rem)).toEqual([]);
  });

  it("D2 · D3 · D5: conversión de la marca de Fase 0", async () => {
    const marca = { tcOperacion: "reparacion_neumatico", tcTipoReparacion: "pinchazo", tcResultadoReparacion: "reparado", tcPosicionCodigo: "E2_IZQ_EXT" };
    const nueva = async (extra: Record<string, unknown> = {}) => {
      const id = await crearAsistencia({ plate: M("RT1"), solicitanteClienteId: C1, tallerId: TALLER, ...marca, ...extra });
      await V.recalcular(id);
      return id;
    };
    const cola = async (id: number, status: string, corr = `assist:${id}:tc:repair:E2_IZQ_EXT`) => Number((await db.query(
      `INSERT INTO integration_operations (tenant_id, connector_key, operation_type, source_system, target_system, correlation_id,
        work_order_id, request_payload, status, retry_count, created_at_ms, updated_at_ms)
       VALUES ('assist','tyrecontrol','TC_TYRE_REPAIR','assist','tyrecontrol',$1,$2,'{}',$3,0,0,0) RETURNING id`, [corr, String(id), status])).rows[0].id);

    const convertible = await nueva();
    const enCola = await nueva({ tcSyncEstado: "PENDIENTE" });
    const filaCola = await cola(enCola, "RETRY_PENDING");
    const descartado = await nueva({ tcOperacion: "desmontaje_neumatico", tcPosicionCodigo: "E1_DER", tcDestinoRetirado: "descartado", tcMotivoDesmontaje: "rotura" });
    const almacen = await nueva({ tcOperacion: "sustitucion_neumatico", tcPosicionCodigo: "E1_IZQ", tcProductoAlmacenId: "prod-1",
      tcCondicion: "nuevo", tcDestinoRetirado: "almacen", tcMotivoDesmontaje: "rotura" });
    const enviada = await nueva({ tcOperacionTcId: "op-tc-1", tcSyncEstado: "SINCRONIZADA" });
    const procesando = await nueva();
    await cola(procesando, "PROCESSING");
    const incierta = await nueva();
    await cola(incierta, "MANUAL_REVIEW");
    const sinVinculo = await crearAsistencia({ ...marca, tallerId: TALLER });
    const colaSinVinculo = await cola(sinVinculo, "RECEIVED");
    const malCodigo = await nueva({ tcPosicionCodigo: "E2IZQEXT" });
    const colaMalCodigo = await cola(malCodigo, "RETRY_PENDING", `assist:${malCodigo}:tc:repair:E2IZQEXT`);
    const otroTaller = await nueva({ tallerId: TALLER + 1 });
    const ids = [convertible, enCola, descartado, almacen, enviada, procesando, incierta, sinVinculo, malCodigo, otroTaller];

    const foto = async () => (await db.query(`SELECT * FROM roadside_assistances WHERE id = ANY($1) ORDER BY id`, [ids])).rows
      .map((x) => ({ ...x, updatedAtMs: undefined }));
    const colaFoto = async () => (await db.query(`SELECT id, status, error_code FROM integration_operations WHERE work_order_id = ANY($1) ORDER BY id`,
      [ids.map(String)])).rows;
    const tcFoto = async () => (await db.query(`SELECT id, neumatico_id FROM tc_montajes_actuales WHERE vehiculo_id = $1 ORDER BY id`, [VT])).rows;
    const colaDeLasMarcas = async () => (await db.query(`SELECT count(*)::int AS n FROM integration_operations WHERE correlation_id LIKE ANY($1)`,
      [ids.map((x) => `assist:${x}:%`)])).rows[0].n;
    const antesAsis = await foto(), antesCola = await colaFoto(), antesTc = await tcFoto(), antesN = await colaDeLasMarcas();

    // D5: el token clásico (sin usuario) no vale; un administrador sin el permiso, tampoco.
    expect((await api(RUTA_CONV, ADMIN, { method: "POST", body: { asistencias: ids } }))).toMatchObject({ status: 403, body: { error: "usuario_no_identificado" } });
    expect((await api(RUTA_CONV, { userId: USU_SIN, esAdmin: true }, { method: "POST", body: { asistencias: ids } }))).toMatchObject({ status: 403, body: { error: "sin_permiso" } });

    // Simulación: dice qué haría y no escribe nada.
    const sim = await api(RUTA_CONV, CONV, { method: "POST", body: { asistencias: ids } });
    expect(sim.status).toBe(200);
    expect(sim.body.ejecutada).toBe(false);
    expect(sim.body.convertidas.map((x: Json) => x.assistanceId).sort()).toEqual([convertible, enCola, descartado, almacen, otroTaller].sort());
    expect((await db.query(`SELECT count(*)::int AS n FROM asistencia_tc_operaciones WHERE assistance_id = ANY($1)`, [ids])).rows[0].n).toBe(0);
    expect(await colaFoto()).toEqual(antesCola);

    // D5: con alcance de taller, lo de otro taller se omite sin más datos.
    const r1 = await api(RUTA_CONV, { userId: USU_TALLER, esAdmin: false, tallerId: TALLER }, { method: "POST", body: { ejecutar: true, asistencias: ids } });
    expect(r1.status).toBe(200);
    expect(r1.body.convertidas.map((x: Json) => x.assistanceId).sort()).toEqual([convertible, enCola, descartado, almacen].sort());
    expect(Object.fromEntries(r1.body.omitidas.map((x: Json) => [x.assistanceId, x.motivo]))).toEqual({
      [enviada]: "ya_sincronizada", [procesando]: "en_curso", [incierta]: "resultado_incierto", [sinVinculo]: "sin_vinculo",
      [malCodigo]: "posicion_inexistente", [otroTaller]: "sin_acceso",
    });
    expect(JSON.stringify(r1.body)).not.toContain(E1);

    // D2: la fila antigua de la cola no se borra ni se cancela «en masa»: se neutraliza la de cada marca, con su código.
    const colaDespues = await colaFoto();
    expect(colaDespues.find((x) => Number(x.id) === filaCola)).toMatchObject({ status: "CANCELLED", error_code: C.CODIGO_NEUTRALIZADA });
    expect(colaDespues.find((x) => Number(x.id) === colaSinVinculo)).toMatchObject({ status: "CANCELLED", error_code: C.CODIGO_NEUTRALIZADA });
    expect(colaDespues.find((x) => Number(x.id) === colaMalCodigo)).toMatchObject({ status: "CANCELLED", error_code: C.CODIGO_NEUTRALIZADA });
    expect(colaDespues.filter((x) => x.status === "CANCELLED")).toHaveLength(3);
    expect(colaDespues.map((x) => x.id)).toEqual(antesCola.map((x) => x.id));
    expect(r1.body.colaNeutralizada.map((x: Json) => x.assistanceId).sort()).toEqual([enCola, sinVinculo, malCodigo].sort());
    expect((await db.query(`SELECT count(*)::int AS n FROM integration_operation_logs WHERE operation_id = $1 AND status = 'CANCELLED'`, [filaCola])).rows[0].n).toBe(1);

    // La convertida: BORRADOR, rueda y testigo de TC, correlación con rol y secuencia, copia literal de la marca.
    const filas = await filasOp(enCola);
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ estado: "BORRADOR", origen: "fase0", rol: "tractora", tipo: "REPARACION", codigo_posicion: "E2_IZQ_EXT",
      posicion_id: idPos["T-E2_IZQ_EXT"], montaje_esperado: (await montajeDe(VT, idPos["T-E2_IZQ_EXT"]))!.montaje, secuencia: 1,
      correlation_id: `assist:${enCola}:tc:repair:tractora:E2_IZQ_EXT:1`, datos: { tipoReparacion: "pinchazo", resultado: "reparado" } });
    expect(filas[0].fase0).toMatchObject({ tcOperacion: "reparacion_neumatico", tcSyncEstado: "PENDIENTE" });

    // D3: descartado → reciclaje o desecho PROPUESTO: bloquea el envío hasta confirmarlo; el original se conserva.
    let d = (await api(ruta(descartado), ADMIN)).body.operaciones[0];
    expect(d).toMatchObject({ destinoRetirado: "reciclaje_desecho", destinoPorConfirmar: true, destinoOriginal: "descartado" });
    expect((await api(ruta(descartado, `/${d.id}/enviar-validar`), ADMIN, { method: "POST", body: { version: d.version } })).body)
      .toMatchObject({ error: "incompleta", errores: [{ campo: "datos.destinoRetirado", codigo: "confirmar_destino" }] });
    d = (await api(ruta(descartado, `/${d.id}`), ADMIN, { method: "PATCH", body: { version: d.version, confirmarDestino: true } })).body.operacion;
    expect(d).toMatchObject({ destinoPorConfirmar: false, destinoRetirado: "reciclaje_desecho", destinoOriginal: "descartado" });
    expect((await api(ruta(descartado, `/${d.id}/enviar-validar`), ADMIN, { method: "POST", body: { version: d.version } })).body.operacion.estado)
      .toBe("PENDIENTE_VALIDAR");
    // almacen → almacén del cliente SIN confirmar.
    const al = (await api(ruta(almacen), ADMIN)).body.operaciones[0];
    expect(al).toMatchObject({ destinoRetirado: "almacen_cliente", destinoOriginal: "almacen", destinoPorConfirmar: false });
    expect(al.datos.confirmaAlmacenCliente).toBeUndefined();

    // Idempotente: otra vez (y dos a la vez) no crea nada ni toca más la cola.
    const r2 = await api(RUTA_CONV, CONV, { method: "POST", body: { ejecutar: true, asistencias: ids } });
    expect(r2.body.convertidas.map((x: Json) => x.assistanceId)).toEqual([otroTaller]);
    expect(r2.body.yaConvertidas.map((x: Json) => x.assistanceId).sort()).toEqual([convertible, enCola, descartado, almacen].sort());
    await Promise.all([1, 2].map(() => C.convertirMarcasFase0({ ejecutar: true, porQuien: "prueba", asistencias: ids, acceso: async () => true })));
    for (const id of [convertible, enCola, descartado, almacen, otroTaller]) expect(await cuantasOp(id)).toBe(1);
    for (const id of [enviada, procesando, incierta, sinVinculo, malCodigo]) expect(await cuantasOp(id)).toBe(0);

    // Nada se envía a TC: ni montajes tocados, ni filas nuevas en la cola; la asistencia, intacta.
    expect(await tcFoto()).toEqual(antesTc);
    expect(await colaDeLasMarcas()).toBe(antesN);
    expect(await foto()).toEqual(antesAsis);
    const aud = (await db.query(`SELECT accion, count(*)::int AS n FROM app_auditoria WHERE accion IN ('tc.rueda.convertida_fase0','tc.rueda.cola_fase0_neutralizada')
      AND (detalle->>'assistanceId')::int = ANY($1) GROUP BY accion ORDER BY accion`, [ids])).rows;
    expect(aud).toEqual([{ accion: "tc.rueda.cola_fase0_neutralizada", n: 3 }, { accion: "tc.rueda.convertida_fase0", n: 5 }]);
  });
});
