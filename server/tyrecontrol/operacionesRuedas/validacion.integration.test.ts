/**
 * Fase 2 · Unidad 5 — Validación de oficina contra PostgreSQL y por HTTP.
 *
 * TyreControl se simula con tablas `tc_*` sintéticas (`../supabaseSobreSql.ts`):
 * la validación relee de verdad el plano y el montaje del vehículo.
 *
 *   · matriz de permisos de validar (validador por usuario y por perfil, admin
 *     sin permiso, token clásico, fuera de ámbito con y sin permiso en TC) y
 *     la bandeja filtrada por permiso y ámbito;
 *   · atomicidad: dos validaciones a la vez → una gana; montaje o vehículo
 *     cambiados entre la carga y el validar → vuelta a revisión, sin validar;
 *   · bloqueos: destino por confirmar, sin foto obligatoria, vehículo cambiado;
 *   · revalidar desde CONFLICTO, rechazar con motivo, auditoría;
 *   · nada se encola ni se escribe en TC;
 *   · D10 con la política por empresa.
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
let SV: typeof import("./validacion.ts");
let F: typeof import("./facturacionTc.ts");
let servidor: Server, apagado: Server;
let base = "", baseApagada = "";

const suf = String(process.hrtime.bigint()).slice(-7);
const E1 = randomUUID(), E2 = randomUUID();
// Usuarios: validador por usuario, por perfil, admin sin permiso, validador con permiso en TC sobre E2,
// validador de un taller que no es el de la asistencia.
const U_VAL = randomUUID(), U_PERF = randomUUID(), U_ADMIN = randomUUID(), U_VAL_TC = randomUUID(), U_TALLER = randomUUID();
const TIPO_T = randomUUID(), TIPO_R = randomUUID();
const VT = randomUUID(), VT2 = randomUUID(), VR = randomUUID(), VR2 = randomUUID();
const TALLER = 8_700_000 + Number(suf.slice(-4));
let C1 = 0;
const M = (x: string) => `${x}${suf}`;
const asis: number[] = [];

const POS_T = ["E1_IZQ", "E1_DER", "E2_IZQ_EXT", "E2_IZQ_INT", "E2_DER_INT", "E2_DER_EXT", "E3_IZQ", "E3_DER", "E4_IZQ", "E4_DER",
  "E5_IZQ", "E5_DER", "E6_IZQ", "E6_DER", "E7_IZQ", "E7_DER", "E8_IZQ", "E8_DER"];
const POS_R = ["E1_IZQ", "E1_DER", "E2_IZQ", "E2_DER", "E3_IZQ", "E3_DER"];
const idPos: Record<string, string> = {};

async function crearAsistencia(campos: Record<string, unknown>): Promise<number> {
  const cols = ["status", "priority", '"customerName"', '"customerPhone"', "address", '"trackingToken"', '"createdAtMs"', '"updatedAtMs"'];
  const vals: unknown[] = ["pendiente", "normal", "Transportes Prueba", "000", "Calle", `val-${suf}-${asis.length}`, Date.now(), Date.now()];
  for (const [k, v] of Object.entries(campos)) { cols.push(`"${k}"`); vals.push(v); }
  const r = await db.query(`INSERT INTO roadside_assistances (${cols.join(",")}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, vals);
  asis.push(Number(r.rows[0].id));
  return Number(r.rows[0].id);
}

async function montar(veh: string, posId: string, marca = "Goodyear") {
  await db.query(`DELETE FROM tc_montajes_actuales WHERE vehiculo_id = $1 AND posicion_id = $2`, [veh, posId]);
  const n = await db.query(`INSERT INTO tc_neumaticos (marca, modelo, medida, dot, numero_serie, rfid_epc, estado, profundidad_actual_mm)
    VALUES ($1, 'KMAX', '315/70R22.5', '2423', $2, 'E2801160', 'montado', 7.5) RETURNING id`, [marca, `SER-${randomUUID().slice(0, 8)}`]);
  await db.query(`INSERT INTO tc_montajes_actuales (vehiculo_id, posicion_id, neumatico_id) VALUES ($1, $2, $3)`, [veh, posId, n.rows[0].id]);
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
const ADMIN_TOKEN: Como = null;                                   // token clásico del panel (sin usuario)
const OFICINA: Como = { userId: null, esAdmin: true };            // quien prepara las operaciones (unidad 1)
const VAL: Como = { userId: U_VAL, esAdmin: true };              // validador por usuario
const PERF: Como = { userId: U_PERF, esAdmin: false };           // validador por perfil del módulo Assist
const ADMIN: Como = { userId: U_ADMIN, esAdmin: true };          // admin de Assist sin el permiso
const VAL_TC: Como = { userId: U_VAL_TC, esAdmin: true };        // validador con permiso en TC sobre E2
const TALLER_OTRO: Como = { userId: U_TALLER, esAdmin: false, tallerId: TALLER + 1 }; // validador de otro taller

const ruta = (id: number, resto = "") => `/api/tyrecontrol/asistencias/${id}/ruedas/operaciones${resto}`;
const BANDEJA = "/api/tyrecontrol/ruedas/bandeja";

/** Crea una operación por la unidad 1, le pone fotos y la envía a validar. Devuelve la operación pendiente. */
async function pendiente(a: number, rol: "tractora" | "remolque", codigo: string, p: {
  tipo?: string; datos?: Record<string, unknown>; fotos?: string[] | null;
} = {}): Promise<Json> {
  // Fuera del ámbito la prepara quien tiene permiso en TC sobre esa empresa.
  const quien = a === AR ? VAL_TC : OFICINA;
  const tipo = p.tipo ?? "REPARACION";
  const datos = p.datos ?? (tipo === "REPARACION" ? { tipoReparacion: "pinchazo", resultado: "reparado" }
    : { motivoDesmontaje: "desgaste", destinoRetirado: "recogido_taller" });
  const c = await api(ruta(a), quien, { method: "POST", body: { clientOpId: randomUUID(), rol, codigoPosicion: codigo, tipo, datos } });
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  const op = c.body.operacion;
  const fotos = p.fotos === undefined ? (tipo === "REPARACION" ? ["tc_antes", "tc_despues"] : ["tc_antes", "tc_profundimetro"]) : p.fotos ?? [];
  await ponerFotos(op, fotos);
  const e = await api(ruta(a, `/${op.id}/enviar-validar`), quien, { method: "POST", body: { version: op.version } });
  expect(e.status, JSON.stringify(e.body)).toBe(200);
  return e.body.operacion;
}
async function ponerFotos(op: Json, kinds: string[]) {
  for (const k of kinds) {
    await db.query(
      `INSERT INTO asistencia_tc_evidencias (assistance_id, client_op_id, rol, kind, bucket, ruta, mime_type, tamano_bytes,
         tc_empresa_id, origen, subido_por, created_at_ms)
       VALUES ($1, $2, $3, $4, 'assist-tc-evidencias', $5, 'image/jpeg', 100, $6, 'panel', 'prueba', $7)`,
      [op.assistanceId, op.clientOpId, op.rol, k, `${op.assistanceId}/${op.clientOpId}/${k}_${randomUUID()}.jpg`, op.tcEmpresaId, Date.now()]);
  }
}
const fila = async (id: number) => (await db.query(`SELECT * FROM asistencia_tc_operaciones WHERE id = $1`, [id])).rows[0];
const acciones = async (id: number) => (await db.query(
  `SELECT accion FROM app_auditoria WHERE entidad = 'roadside_assistance_tc_op' AND entidad_id = $1 ORDER BY id`, [String(id)])).rows.map((x) => x.accion);
const validar = (op: Json, como: Como, version = op.version) =>
  api(ruta(op.assistanceId, `/${op.id}/validar`), como, { method: "POST", body: { version } });

let A = 0;   // tractora VT y remolque VR, de E1 (dentro del ámbito)
let AR = 0;  // remolque VR2 de E2, fuera del ámbito, vinculado por la oficina
let AT = 0;  // de un taller concreto: el validador de otro taller no la ve

describe.skipIf(!RUN)("F2 · unidad 5 · validación de oficina", () => {
  beforeAll(async () => {
    for (const k of ["TC_VINCULO_EMPRESA", "TC_RUEDAS_OPERACIONES", "TC_RUEDAS_EVIDENCIAS", "TC_RUEDAS_VALIDACION"]) process.env[k] = "1";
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
    SV = await import("./validacion.ts");
    F = await import("./facturacionTc.ts");
    await V.initVinculos();
    await (await import("./esquema.ts")).initRuedas();
    await (await import("../permisosRuedas.ts")).initPermisosRuedas();
    await (await import("../evidenciasTc.ts")).initEvidencias();
    await F.initPoliticaFacturacion();

    await db.query(`INSERT INTO tc_empresas (id, nombre) VALUES ($1, 'VALIDA UNO'), ($2, 'VALIDA DOS')`, [E1, E2]);
    await db.query(`INSERT INTO tc_tipos_vehiculo (id, nombre, configuracion_ejes) VALUES ($1, 'Tractora', NULL), ($2, 'Remolque', NULL)`, [TIPO_T, TIPO_R]);
    for (const [tipo, pref, lista] of [[TIPO_T, "T", POS_T], [TIPO_R, "R", POS_R]] as const) {
      for (const [i, c] of lista.entries()) {
        const r = await db.query(`INSERT INTO tc_posiciones_vehiculo (tipo_vehiculo_id, codigo_posicion, nombre, eje, lado, orden_visual)
          VALUES ($1, $2, $2, $3, $4, $5) RETURNING id`, [tipo, c, Number(c.match(/\d+/)![0]), c.includes("IZQ") ? "izq" : "der", i + 1]);
        idPos[`${pref}-${c}`] = String(r.rows[0].id);
      }
    }
    await db.query(`INSERT INTO tc_vehiculos (id, empresa_id, matricula, marca, modelo, tipo_vehiculo_id) VALUES
      ($1, $5, $2, 'MAN', 'TGX', $7), ($3, $5, $4, 'MAN', 'TGX', $7), ($8, $5, $9, 'Krone', NULL, $10), ($11, $6, $12, 'Krone', NULL, $10)`,
    [VT, M("VT1"), VT2, M("VT2"), E1, E2, TIPO_T, VR, M("VR1"), TIPO_R, VR2, M("VR2")]);
    for (const v of [VT, VT2]) for (const c of POS_T) await montar(v, idPos[`T-${c}`]);
    for (const v of [VR, VR2]) for (const c of POS_R) await montar(v, idPos[`R-${c}`], "Hankook");

    // Permisos: por usuario (assist_panel_users), por perfil (app_usuario_modulos) y en TC.
    const ahora = Date.now();
    for (const [u, admin, valid, taller] of [[U_VAL, true, true, null], [U_ADMIN, true, false, null], [U_VAL_TC, true, true, null],
      [U_TALLER, false, true, TALLER + 1]] as const) {
      await db.query(`INSERT INTO assist_panel_users ("userId", username, "esAdmin", "validadorNeumaticos", "tallerId", "updatedAtMs")
                      VALUES ($1, $2, $3, $4, $5, $6)`, [u, `v-${u.slice(0, 6)}`, admin, valid, taller, ahora]);
    }
    await db.query(`INSERT INTO app_usuario_modulos (user_id, modulo, rol) VALUES ($1, 'assist', 'validador_neumaticos')`, [U_PERF]);
    await db.query(`INSERT INTO tc_usuarios (id, rol) VALUES ($1, 'operador')`, [U_VAL_TC]);
    await db.query(`INSERT INTO tc_operador_empresas (usuario_id, empresa_id) VALUES ($1, $2)`, [U_VAL_TC, E2]);

    C1 = Number((await db.query(`INSERT INTO connect_clients (uuid, name, "createdAtMs", "updatedAtMs") VALUES ($1, $2, $3, $3) RETURNING id`,
      [randomUUID(), `Cliente validación ${suf}`, ahora])).rows[0].id);
    await db.query(`INSERT INTO integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, metadata, created_at_ms, updated_at_ms)
                    VALUES ('assist', 'customer', 'tyrecontrol', $1, $2, '{}', $3, $3)`, [E1, String(C1), ahora]);

    A = await crearAsistencia({ plate: M("VT1"), plateRemolque: M("VR1"), solicitanteClienteId: C1 });
    await V.recalcular(A);
    AR = await crearAsistencia({ plate: M("VT1"), plateRemolque: M("VR2"), solicitanteClienteId: C1 });
    await V.recalcular(AR);
    await db.query(`UPDATE asistencia_tc_vinculos SET estado = 'VINCULADO_OFICINA', motivo = NULL, tc_vehiculo_id = $2, tc_empresa_id = $3
                     WHERE assistance_id = $1 AND rol = 'remolque'`, [AR, VR2, E2]);
    AT = await crearAsistencia({ plate: M("VT2"), solicitanteClienteId: C1, tallerId: TALLER });
    await V.recalcular(AT);

    const { montarOperacionesRuedas } = await import("./router.ts");
    const { montarValidacionRuedas } = await import("./routerValidacion.ts");
    const deps = {
      guarda: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
      usuario: async (req: express.Request) => {
        const c = JSON.parse(String(req.headers["x-como"] ?? "null"));
        return c ? { userId: c.userId ?? null, username: "prueba", esAdmin: c.esAdmin === true, tallerId: c.tallerId ?? null } : null;
      },
    };
    const app = express();
    expect(montarOperacionesRuedas(app, deps)).toBe(true);
    expect(montarValidacionRuedas(app, deps)).toBe(true);
    servidor = app.listen(0);
    const app2 = express();
    montarOperacionesRuedas(app2, deps);
    expect(montarValidacionRuedas(app2, deps, { TC_VINCULO_EMPRESA: "1", TC_RUEDAS_OPERACIONES: "1", TC_RUEDAS_EVIDENCIAS: "1" })).toBe(false);
    apagado = app2.listen(0);
    await Promise.all([servidor, apagado].map((s) => new Promise<void>((ok) => s.once("listening", () => ok()))));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
    baseApagada = `http://127.0.0.1:${(apagado.address() as AddressInfo).port}`;
  }, 90_000);

  afterAll(async () => {
    if (!RUN) return;
    servidor?.close(); apagado?.close();
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [asis]).catch(() => {});
    await db.query(`DELETE FROM integration_mappings WHERE mobilink_id = $1`, [String(C1)]).catch(() => {});
    await db.query(`DELETE FROM tc_montajes_actuales WHERE vehiculo_id = ANY($1)`, [[VT, VT2, VR, VR2]]).catch(() => {});
    await db.query(`DELETE FROM tc_vehiculos WHERE empresa_id = ANY($1)`, [[E1, E2]]).catch(() => {});
    await db.query(`DELETE FROM tc_posiciones_vehiculo WHERE tipo_vehiculo_id = ANY($1)`, [[TIPO_T, TIPO_R]]).catch(() => {});
    await db.query(`DELETE FROM assist_panel_users WHERE "userId" = ANY($1)`, [[U_VAL, U_ADMIN, U_VAL_TC, U_TALLER]]).catch(() => {});
    await db.query(`DELETE FROM app_usuario_modulos WHERE user_id = $1`, [U_PERF]).catch(() => {});
    await db.query(`DELETE FROM tc_operador_empresas WHERE usuario_id = $1`, [U_VAL_TC]).catch(() => {});
    await db.query(`DELETE FROM tc_usuarios WHERE id = $1`, [U_VAL_TC]).catch(() => {});
    await db.query(`DELETE FROM tc_politica_facturacion WHERE tc_empresa_id = ANY($1)`, [[E1, E2]]).catch(() => {});
  });

  it("llave apagada: las rutas no existen (404)", async () => {
    const op = await pendiente(A, "tractora", "E1_IZQ");
    expect((await api(BANDEJA, VAL, { base: baseApagada })).status).toBe(404);
    const r = await api(ruta(A, `/${op.id}/validar`), VAL, { base: baseApagada, method: "POST", body: { version: op.version } });
    expect(r.status).toBe(404);
    expect(await fila(op.id)).toMatchObject({ estado: "PENDIENTE_VALIDAR", version: op.version });
  });

  describe("matriz de permisos de validar (D6)", () => {
    it("token clásico y admin de Assist sin el permiso: 403 y nada cambia", async () => {
      const op = await pendiente(A, "tractora", "E1_DER");
      for (const como of [ADMIN_TOKEN, ADMIN]) {
        const r = await validar(op, como);
        expect(r).toMatchObject({ status: 403, body: { error: "sin_permiso_validar" } });
        const r2 = await api(ruta(A, `/${op.id}/rechazar`), como, { method: "POST", body: { version: op.version, motivo: "no" } });
        expect(r2.status).toBe(403);
      }
      expect(await fila(op.id)).toMatchObject({ estado: "PENDIENTE_VALIDAR", version: op.version });
      expect(await acciones(op.id)).not.toContain("tc.rueda.validada");
    });

    it("validador por usuario y por perfil: VALIDADA con estado_sync SIMULADA y auditoría", async () => {
      for (const [como, codigo] of [[VAL, "E2_IZQ_EXT"], [PERF, "E2_IZQ_INT"]] as const) {
        const op = await pendiente(A, "tractora", codigo);
        const r = await validar(op, como);
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        expect(r.body.operacion).toMatchObject({ estado: "VALIDADA", estadoSync: "SIMULADA", version: op.version + 1, validadoPor: "prueba" });
        expect((await fila(op.id)).validado_user_id).toBe(como!.userId);
        expect(await acciones(op.id)).toEqual(["tc.rueda.creada", "tc.rueda.enviada_validar", "tc.rueda.validada"]);
      }
    });

    it("fuera del ámbito: sin permiso en TC no existe (404); con permiso en TC, se valida", async () => {
      const op = await pendiente(AR, "remolque", "E1_IZQ");
      expect((await validar(op, VAL)).status).toBe(404);
      expect((await api(ruta(AR, `/${op.id}/validacion`), VAL)).status).toBe(404);
      const ok = await validar(op, VAL_TC);
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body.operacion.estado).toBe("VALIDADA");
    });

    it("validador de otro taller: no ve la asistencia (404)", async () => {
      const op = await pendiente(AT, "tractora", "E1_IZQ");
      expect((await validar(op, TALLER_OTRO)).status).toBe(404);
      expect((await fila(op.id)).estado).toBe("PENDIENTE_VALIDAR");
    });
  });

  describe("bandeja", () => {
    it("solo validadores identificados; filtrada por ámbito (ni en el total), paginada y con las fotos", async () => {
      expect((await api(BANDEJA, ADMIN_TOKEN)).status).toBe(403);
      expect((await api(BANDEJA, ADMIN)).body.error).toBe("sin_permiso_validar");

      const antesVal = (await api(BANDEJA, VAL)).body.total;
      const antesTc = (await api(BANDEJA, VAL_TC)).body.total;
      const dentro = await pendiente(A, "remolque", "E2_IZQ", { fotos: ["tc_antes"] });
      const fuera = await pendiente(AR, "remolque", "E2_IZQ");
      const delTaller = await pendiente(AT, "tractora", "E2_DER_EXT");

      const v = await api(`${BANDEJA}?porPagina=100`, VAL);
      expect(v.status).toBe(200);
      expect(v.body.total).toBe(antesVal + 2); // la de dentro y la del taller; la de fuera no cuenta
      const ids = (b: Json) => b.data.map((x: Json) => x.operacion.id);
      expect(ids(v.body)).toEqual(expect.arrayContaining([dentro.id, delTaller.id]));
      expect(ids(v.body)).not.toContain(fuera.id);
      const d = v.body.data.find((x: Json) => x.operacion.id === dentro.id);
      expect(d).toMatchObject({ asistencia: { id: A, cliente: "Transportes Prueba", matricula: M("VR1") },
        fotos: { obligatorias: ["tc_antes", "tc_despues"], presentes: ["tc_antes"], faltan: ["tc_despues"] } });
      expect(v.body.contadores.PENDIENTE_VALIDAR).toBeGreaterThanOrEqual(2);

      const t = await api(`${BANDEJA}?porPagina=100`, VAL_TC);
      expect(t.body.total).toBe(antesTc + 3);
      expect(ids(t.body)).toContain(fuera.id);

      // Otro taller: solo lo de su taller (aquí, nada de esto).
      expect(ids((await api(`${BANDEJA}?porPagina=100`, TALLER_OTRO)).body)).not.toEqual(expect.arrayContaining([dentro.id]));

      // Paginación.
      const p1 = await api(`${BANDEJA}?porPagina=1&pagina=1`, VAL);
      const p2 = await api(`${BANDEJA}?porPagina=1&pagina=2`, VAL);
      expect(p1.body.data).toHaveLength(1);
      expect(p1.body.data[0].operacion.id).not.toBe(p2.body.data[0].operacion.id);
    });

    it("filtros CONFLICTO, VALIDADA y RECHAZADA", async () => {
      const op = await pendiente(A, "tractora", "E3_IZQ");
      await validar(op, VAL);
      await db.query(`UPDATE asistencia_tc_operaciones SET estado_sync = 'CONFLICTO' WHERE id = $1`, [op.id]);
      const c = await api(`${BANDEJA}?estado=CONFLICTO&porPagina=100`, VAL);
      expect(c.body.data.map((x: Json) => x.operacion.id)).toContain(op.id);
      const val = await api(`${BANDEJA}?estado=VALIDADA&porPagina=100`, VAL);
      expect(val.body.data.map((x: Json) => x.operacion.id)).not.toContain(op.id);
      await db.query(`UPDATE asistencia_tc_operaciones SET estado_sync = 'SIMULADA' WHERE id = $1`, [op.id]);
      expect((await api(`${BANDEJA}?estado=VALIDADA&porPagina=100`, VAL)).body.data.map((x: Json) => x.operacion.id)).toContain(op.id);
    });
  });

  describe("atomicidad (D9)", () => {
    it("dos validaciones a la vez: una gana y la otra 409, con una sola auditoría", async () => {
      const op = await pendiente(A, "tractora", "E3_DER");
      const rs = await Promise.all([validar(op, VAL), validar(op, PERF)]);
      expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(rs.find((r) => r.status === 409)!.body.error).toMatch(/version_obsoleta|transicion_no_permitida/);
      expect((await acciones(op.id)).filter((x) => x === "tc.rueda.validada")).toHaveLength(1);
      expect((await fila(op.id)).version).toBe(op.version + 1);
    });

    it("el montaje cambia en TC entre la carga y el validar: 409 conflicto_tc, vuelve a revisión y no se valida", async () => {
      const op = await pendiente(A, "tractora", "E4_IZQ");
      await montar(VT, idPos["T-E4_IZQ"], "Michelin");   // alguien cambió la rueda en TC
      const r = await validar(op, VAL);
      expect(r).toMatchObject({ status: 409, body: { error: "conflicto_tc", motivo: "montaje_cambiado", campo: "montajeEsperado" } });
      expect(r.body.operacion).toMatchObject({ estado: "BORRADOR", aviso: "montaje_cambiado", estadoSync: null });
      expect(await fila(op.id)).toMatchObject({ estado: "BORRADOR", aviso: "montaje_cambiado", validado_por: null, estado_sync: null });
      const aud = await acciones(op.id);
      expect(aud).toContain("tc.rueda.a_revision");
      expect(aud).not.toContain("tc.rueda.validada");
      // Recomprobar (unidad 1) quita el aviso y lo deja listo para reenviar y validar.
      const rc = await api(ruta(A, `/${op.id}/recomprobar`), OFICINA, { method: "POST", body: { version: r.body.operacion.version } });
      expect(rc.body.operacion.aviso).toBeNull();
      const env = await api(ruta(A, `/${op.id}/enviar-validar`), OFICINA, { method: "POST", body: { version: rc.body.operacion.version } });
      expect((await validar(env.body.operacion, VAL)).status).toBe(200);
    });

    it("el vínculo cambia de vehículo sin pasar por el oyente: vuelve a revisión con vehiculo_cambiado", async () => {
      const a = await crearAsistencia({ plate: M("VT1"), solicitanteClienteId: C1 });
      await V.recalcular(a);
      const op = await pendiente(a, "tractora", "E5_IZQ");
      await db.query(`UPDATE asistencia_tc_vinculos SET tc_vehiculo_id = $2 WHERE assistance_id = $1 AND rol = 'tractora'`, [a, VT2]);
      const r = await validar(op, VAL);
      expect(r).toMatchObject({ status: 409, body: { error: "vehiculo_cambiado" } });
      expect(await fila(op.id)).toMatchObject({ estado: "BORRADOR", aviso: "vehiculo_cambiado", estado_sync: null });
      expect(await acciones(op.id)).toContain("tc.rueda.a_revision");
    });

    it("el enganche de la cola corre dentro de la transacción: si falla, no se valida nada", async () => {
      const op = await pendiente(A, "tractora", "E5_DER");
      const quitar = SV.alValidar(async () => { throw new Error("cola caída"); });
      try {
        expect((await validar(op, VAL)).status).toBe(500);
      } finally { quitar(); }
      expect(await fila(op.id)).toMatchObject({ estado: "PENDIENTE_VALIDAR", version: op.version });
      const visto: number[] = [];
      const quitar2 = SV.alValidar(async (o) => { visto.push(o.id); });
      try { expect((await validar(op, VAL)).status).toBe(200); } finally { quitar2(); }
      expect(visto).toEqual([op.id]);
    });
  });

  describe("bloqueos: 422 no_validable sin cambiar nada", () => {
    it("sin foto obligatoria", async () => {
      const op = await pendiente(A, "tractora", "E6_IZQ", { fotos: ["tc_antes"] });
      const r = await validar(op, VAL);
      expect(r).toMatchObject({ status: 422, body: { error: "no_validable" } });
      expect(r.body.errores).toEqual([{ campo: "fotos", codigo: "fotos_obligatorias", faltan: ["tc_despues"] }]);
      expect(await fila(op.id)).toMatchObject({ estado: "PENDIENTE_VALIDAR", version: op.version });
      // Una foto de OTRO rol con el mismo clientOpId no cuenta.
      await ponerFotos({ ...op, rol: "remolque" }, ["tc_despues"]);
      expect((await validar(op, VAL)).status).toBe(422);
      // Ni una de OTRA empresa de TC (vehículo de antes de un cambio de vínculo): el mismo filtro que la hoja.
      await ponerFotos({ ...op, tcEmpresaId: E2 }, ["tc_despues"]);
      expect((await validar(op, VAL)).status).toBe(422);
      await ponerFotos(op, ["tc_despues"]);
      expect((await validar(op, VAL)).status).toBe(200);
    });

    it("la hoja (al enviar) y la validación (al validar y en la bandeja) aplican LA MISMA regla de fotos", async () => {
      const { comprobarFotos } = await import("./hoja.ts");
      const FO = await import("./fotosObligatorias.ts");
      expect(SV.FOTOS_OBLIGATORIAS).toBe(FO.FOTOS_OBLIGATORIAS);
      expect(SV.fotosQueFaltan).toBe(FO.fotosQueFaltan);
      expect(SV.clasesDeFoto).toBe(FO.clasesDeFoto);
      expect(SV.fotosPorOperacion).toBe(FO.clasesDeFotoPorOperacion);
      const rep = await pendiente(A, "tractora", "E7_DER", { fotos: ["tc_antes"] });
      await ponerFotos({ ...rep, tcEmpresaId: E2 }, ["tc_despues"]);
      await ponerFotos({ ...rep, rol: "remolque" }, ["tc_despues"]);
      const operacion = (await db.query(`SELECT * FROM asistencia_tc_operaciones WHERE id = $1`, [rep.id])).rows[0];
      const { aOperacion } = await import("./servicio.ts");
      const o = aOperacion(operacion);
      const deLaHoja = (await comprobarFotos(o, db)).map((e) => e.campo.replace(/^fotos\./, ""));
      const r = await validar(rep, VAL);
      expect(r.status).toBe(422);
      expect(r.body.errores[0].faltan).toEqual(deLaHoja);
      expect(deLaHoja).toEqual(["tc_despues"]);
      const det = await api(ruta(A, `/${rep.id}/validacion`), VAL);
      expect(det.body.fotos.faltan).toEqual(deLaHoja);
      const b = await api(`${BANDEJA}?estado=PENDIENTE_VALIDAR&porPagina=100`, VAL);
      expect(b.body.data.find((x: Json) => x.operacion.id === rep.id)?.fotos.faltan).toEqual(deLaHoja);
    });

    it("destino por confirmar (D3)", async () => {
      const op = await pendiente(A, "tractora", "E6_DER", { tipo: "DESMONTAJE" });
      await db.query(`UPDATE asistencia_tc_operaciones SET destino_por_confirmar = true WHERE id = $1`, [op.id]);
      const r = await validar(op, VAL);
      expect(r.status).toBe(422);
      expect(r.body.errores.map((x: Json) => x.codigo)).toEqual(["destino_por_confirmar"]);
      expect((await fila(op.id)).estado).toBe("PENDIENTE_VALIDAR");
    });

    it("vehiculo_cambiado sin recomprobar: 409 y sigue igual", async () => {
      const op = await pendiente(A, "tractora", "E7_IZQ");
      await db.query(`UPDATE asistencia_tc_operaciones SET aviso = 'vehiculo_cambiado' WHERE id = $1`, [op.id]);
      expect((await validar(op, VAL))).toMatchObject({ status: 409, body: { error: "vehiculo_cambiado" } });
      expect(await fila(op.id)).toMatchObject({ estado: "PENDIENTE_VALIDAR", version: op.version });
    });
  });

  describe("rechazar y revalidar", () => {
    it("rechazar exige motivo; deja RECHAZADA (terminal) y auditada", async () => {
      const op = await pendiente(A, "tractora", "E8_IZQ");
      const sin = await api(ruta(A, `/${op.id}/rechazar`), VAL, { method: "POST", body: { version: op.version, motivo: "  " } });
      expect(sin).toMatchObject({ status: 400, body: { error: "falta_motivo" } });
      const ok = await api(ruta(A, `/${op.id}/rechazar`), VAL, { method: "POST", body: { version: op.version, motivo: "Foto borrosa" } });
      expect(ok.body.operacion).toMatchObject({ estado: "RECHAZADA", motivoRechazo: "Foto borrosa", estadoSync: null });
      expect(await acciones(op.id)).toContain("tc.rueda.rechazada");
      expect((await validar(ok.body.operacion, VAL)).body.error).toBe("transicion_no_permitida");
    });

    it("revalidar solo desde CONFLICTO y con la misma comprobación", async () => {
      const op = await pendiente(A, "tractora", "E8_DER");
      const v = (await validar(op, VAL)).body.operacion;
      const rev = (o: Json) => api(ruta(A, `/${o.id}/revalidar`), VAL, { method: "POST", body: { version: o.version } });
      expect((await rev(v)).body).toMatchObject({ error: "transicion_no_permitida", motivo: "sin_conflicto" });
      await db.query(`UPDATE asistencia_tc_operaciones SET estado_sync = 'CONFLICTO' WHERE id = $1`, [v.id]);
      expect((await api(ruta(A, `/${v.id}/revalidar`), ADMIN, { method: "POST", body: { version: v.version } })).status).toBe(403);
      expect((await rev(v)).status).toBe(200);
      expect(await fila(v.id)).toMatchObject({ estado: "VALIDADA", estado_sync: "SIMULADA" });
      expect(await acciones(v.id)).toContain("tc.rueda.revalidada");

      // En CONFLICTO y con la rueda cambiada de verdad: vuelve a revisión.
      const f = await fila(v.id);
      await db.query(`UPDATE asistencia_tc_operaciones SET estado_sync = 'CONFLICTO' WHERE id = $1`, [v.id]);
      await montar(VT, idPos["T-E8_DER"], "Bridgestone");
      const r = await rev({ id: v.id, version: f.version });
      expect(r).toMatchObject({ status: 409, body: { error: "conflicto_tc" } });
      expect(await fila(v.id)).toMatchObject({ estado: "BORRADOR", aviso: "montaje_cambiado", estado_sync: null });
    });
  });

  it("detalle de la validación: bloqueos, fotos, evidencias e historial", async () => {
    const op = await pendiente(A, "remolque", "E3_IZQ", { fotos: ["tc_antes"] });
    const d = await api(ruta(A, `/${op.id}/validacion`), VAL);
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body).toMatchObject({
      operacion: { id: op.id, estado: "PENDIENTE_VALIDAR" },
      asistencia: { id: A, matricula: M("VR1") },
      bloqueos: [{ codigo: "fotos_obligatorias", faltan: ["tc_despues"] }],
      fotos: { presentes: ["tc_antes"], faltan: ["tc_despues"] },
      facturacion: { aplicado: false },
    });
    expect(d.body.evidencias).toHaveLength(1);
    expect(d.body.evidencias[0]).not.toHaveProperty("ruta");
    expect(d.body.historial.map((x: Json) => x.accion)).toEqual(["tc.rueda.creada", "tc.rueda.enviada_validar"]);
    expect(d.body.historial[0].detalle).not.toHaveProperty("porQuien");
    expect((await api(ruta(A, `/${op.id}/validacion`), ADMIN)).status).toBe(403);
  });

  it("validar no encola nada ni escribe en TC", async () => {
    const cola = (await db.query(`SELECT count(*)::int AS n FROM integration_operations WHERE correlation_id LIKE ANY($1)`,
      [asis.map((x) => `assist:${x}:%`)])).rows[0].n;
    expect(cola).toBe(0);
  });

  describe("D10 · facturación por política", () => {
    it("tras_validacion por defecto; requiere_confirmada por empresa; expuesto en la asistencia", async () => {
      const a = await crearAsistencia({ plate: M("VT2"), solicitanteClienteId: C1 });
      await V.recalcular(a);
      const fact = async () => (await api(`/api/tyrecontrol/asistencias/${a}/ruedas/facturacion`, OFICINA)).body.facturacion;
      expect(await fact()).toMatchObject({ estado: null, facturable: true, motivo: "sin_operaciones_tc", politica: "tras_validacion", aplicado: false });
      const op = await pendiente(a, "tractora", "E1_IZQ");
      expect(await fact()).toMatchObject({ estado: "sin_validar", facturable: false, motivo: "operaciones_sin_validar" });
      await validar(op, VAL);
      expect(await fact()).toMatchObject({ estado: "validada", facturable: true, motivo: "validada" });

      await db.query(`INSERT INTO tc_politica_facturacion (tc_empresa_id, politica, actualizado_por, updated_at_ms)
                      VALUES ($1, 'requiere_confirmada', 'prueba', $2)`, [E1, Date.now()]);
      expect(await fact()).toMatchObject({ politica: "requiere_confirmada", facturable: false, motivo: "falta_confirmacion_tc" });
      await db.query(`UPDATE asistencia_tc_operaciones SET estado_sync = 'ENVIADA' WHERE id = $1`, [op.id]);
      expect(await fact()).toMatchObject({ estado: "enviada", facturable: false });
      await db.query(`UPDATE asistencia_tc_operaciones SET estado_sync = 'CONFIRMADA' WHERE id = $1`, [op.id]);
      expect(await fact()).toMatchObject({ estado: "confirmada", facturable: true, motivo: "confirmada" });
      await db.query(`DELETE FROM tc_politica_facturacion WHERE tc_empresa_id = $1`, [E1]);

      // Sin la tabla (base sin migrar) la política es la de por defecto y nada se rompe.
      expect((await F.politicasDeEmpresas([E1])).get(E1)).toBe("tras_validacion");
    });

    it("migración versionada = DDL del servidor; RLS sin acceso público", async () => {
      const sql = readFileSync(new URL("../../../supabase/migrations/assist_tc_ruedas_f2_5.sql", import.meta.url), "utf8");
      expect(sql.replace(/\s+/g, " ")).toContain(F.DDL_POLITICA_FACTURACION.trim().replace(/\s+/g, " "));
      await db.query(sql); await db.query(sql);
      expect((await db.query(`SELECT relrowsecurity FROM pg_class WHERE relname = 'tc_politica_facturacion'`)).rows[0].relrowsecurity).toBe(true);
    });
  });
});
