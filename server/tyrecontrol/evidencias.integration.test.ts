/**
 * F2-2 — Permiso de validador (D6) y evidencias en bucket privado (D2), contra
 * PostgreSQL y por HTTP. Supabase Storage es un doble: nunca se llama al real.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";

import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AlmacenEvidencias } from "./evidenciasTc.ts";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let db: typeof import("../db.ts").default;
let V: typeof import("./vinculoEmpresa.ts");
let P: typeof import("./permisosRuedas.ts");
let servidor: Server;
let base = "";

const suf = String(process.hrtime.bigint()).slice(-7);
const E1 = randomUUID(), E2 = randomUUID();          // E1: la del cliente (ámbito); E2: fuera
const U_ADMIN = randomUUID(), U_VALID = randomUUID(), U_VALID_E2 = randomUUID(), U_PERFIL = randomUUID(), U_TALLER = randomUUID();
const TECNICO = `Técnico F22 ${suf}`, OTRO = `Otro técnico ${suf}`;
const OP = randomUUID(), OP2 = randomUUID();
const M = (x: string) => `${x}${suf}`;
const asis: number[] = [];
let A = 0, B = 0, C1 = 0;

/* ── Doble de Supabase Storage ───────────────────────────────────────────── */

const storage = {
  buckets: new Map<string, { public: boolean; opciones?: unknown }>(),
  objetos: new Map<string, number>(),
  llamadas: [] as { metodo: string; args: unknown[] }[],
  accesosProhibidos: [] as string[],
};
const cuenta = (m: string) => storage.llamadas.filter((x) => x.metodo === m).length;
const almacenReal: AlmacenEvidencias = {
  getBucket: async (id) => { storage.llamadas.push({ metodo: "getBucket", args: [id] }); const b = storage.buckets.get(id); return { data: b ? { public: b.public } : null, error: b ? null : { message: "Bucket not found" } }; },
  createBucket: async (id, o) => { storage.llamadas.push({ metodo: "createBucket", args: [id, o] }); storage.buckets.set(id, { public: o.public, opciones: o }); return { error: null }; },
  updateBucket: async (id, o) => { storage.llamadas.push({ metodo: "updateBucket", args: [id, o] }); storage.buckets.set(id, { public: o.public, opciones: o }); return { error: null }; },
  subir: async (b, r, cuerpo) => { storage.llamadas.push({ metodo: "subir", args: [b, r] }); storage.objetos.set(`${b}/${r}`, cuerpo.length); return { error: null }; },
  firmar: async (b, r, s) => { storage.llamadas.push({ metodo: "firmar", args: [b, r, s] }); return { url: `https://firmada.invalid/${b}/${r}?exp=${s}`, error: null }; },
  borrar: async (b, r) => { storage.llamadas.push({ metodo: "borrar", args: [b, r] }); storage.objetos.delete(`${b}/${r}`); return { error: null }; },
};
/** Cualquier método que no sea de la interfaz (getPublicUrl, from…) queda anotado. */
const almacen = new Proxy(almacenReal, {
  get(t, k) {
    if (typeof k === "string" && !(k in t) && k !== "then") storage.accesosProhibidos.push(k);
    return (t as Record<string | symbol, unknown>)[k];
  },
}) as AlmacenEvidencias & { getPublicUrl?: unknown };

/* ── HTTP ────────────────────────────────────────────────────────────────── */

type Como = { userId?: string | null; esAdmin?: boolean; tallerId?: number | null } | null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON de respuesta en una prueba
type Json = any;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);

async function pedir(ruta: string, h: Record<string, string>, opts: { method?: string; form?: FormData } = {}) {
  const res = await fetch(`${base}${ruta}`, { method: opts.method ?? "GET", headers: h, body: opts.form });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Json };
}
const comoTec = (n: string | null) => (n ? { "x-tec": encodeURIComponent(n) } : {}) as Record<string, string>;
const comoPanel = (c: Como) => ({ "x-como": JSON.stringify(c) });

function formulario(campos: Record<string, string>, fichero: Buffer | null = JPEG, tipo = "image/jpeg") {
  const f = new FormData();
  for (const [k, v] of Object.entries(campos)) f.append(k, v);
  if (fichero) f.append("file", new Blob([new Uint8Array(fichero)], { type: tipo }), "foto.jpg");
  return f;
}

async function crearAsistencia(campos: Record<string, unknown>): Promise<number> {
  const cols = ["status", "priority", '"customerName"', '"customerPhone"', "address", '"trackingToken"', '"createdAtMs"', '"updatedAtMs"'];
  const vals: unknown[] = ["asignada", "normal", "Prueba F2-2", "000", "Calle", `f22-${suf}-${asis.length}`, Date.now(), Date.now()];
  for (const [k, v] of Object.entries(campos)) { cols.push(`"${k}"`); vals.push(v); }
  const r = await db.query(`INSERT INTO roadside_assistances (${cols.join(",")}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, vals);
  asis.push(Number(r.rows[0].id));
  return Number(r.rows[0].id);
}

describe.skipIf(!RUN)("F2-2 · permisos de validador y evidencias privadas", () => {
  beforeAll(async () => {
    process.env.TC_VINCULO_EMPRESA = "1";
    process.env.TC_RUEDAS_EVIDENCIAS = "1";
    db = (await import("../db.ts")).default;
    const { initDb } = await import("../db.ts");
    const { initAuditoria } = await import("../core/auditoriaSchema.ts");
    const { initConnect } = await import("../connect/schema.ts");
    const { initIntegrationHub } = await import("../integration-hub/index.ts");
    await initDb(); await initAuditoria(); await initConnect(); await initIntegrationHub();
    await db.query(`
      CREATE TABLE IF NOT EXISTS tc_empresas (id uuid PRIMARY KEY, nombre text, activo boolean DEFAULT true);
      CREATE TABLE IF NOT EXISTS tc_vehiculos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), empresa_id uuid, matricula text,
        marca text, modelo text, tipo_vehiculo_id uuid, activo boolean DEFAULT true);
      CREATE TABLE IF NOT EXISTS tc_usuarios (id uuid PRIMARY KEY, empresa_id uuid, rol text, activo boolean DEFAULT true, es_superadmin boolean DEFAULT false);
      CREATE TABLE IF NOT EXISTS tc_operador_empresas (usuario_id uuid, empresa_id uuid);
      ALTER TABLE tc_usuarios ADD COLUMN IF NOT EXISTS es_superadmin boolean DEFAULT false;
      ALTER TABLE tc_usuarios ADD COLUMN IF NOT EXISTS activo boolean DEFAULT true;
      CREATE TABLE IF NOT EXISTS app_usuario_modulos (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, modulo text NOT NULL,
        rol text, pantallas text[], empresa_id uuid, centro_id uuid, UNIQUE (user_id, modulo));
    `);
    V = await import("./vinculoEmpresa.ts");
    P = await import("./permisosRuedas.ts");
    await V.initVinculos();
    await P.initPermisosRuedas();
    await (await import("./evidenciasTc.ts")).initEvidencias();
    (await import("./evidenciasTc.ts"))._olvidarBucketAsegurado();

    await db.query(`INSERT INTO tc_empresas (id, nombre) VALUES ($1, 'EMPRESA F22 UNO'), ($2, 'EMPRESA F22 DOS')`, [E1, E2]);
    await db.query(`INSERT INTO tc_vehiculos (empresa_id, matricula) VALUES ($1, $2), ($3, $4)`, [E1, M("T1"), E2, M("R2")]);
    // TC: U_VALID_E2 es operador de E2; los demás no son usuarios de TC.
    await db.query(`INSERT INTO tc_usuarios (id, rol) VALUES ($1, 'operador')`, [U_VALID_E2]);
    await db.query(`INSERT INTO tc_operador_empresas (usuario_id, empresa_id) VALUES ($1, $2)`, [U_VALID_E2, E2]);
    // Permiso de validador: por usuario (assist_panel_users) o por perfil (app_usuario_modulos).
    const ahora = Date.now();
    for (const [u, admin, valid] of [[U_ADMIN, true, false], [U_VALID, true, true], [U_VALID_E2, false, true]] as const) {
      await db.query(`INSERT INTO assist_panel_users ("userId", username, "esAdmin", "validadorNeumaticos", "updatedAtMs") VALUES ($1, $2, $3, $4, $5)`,
        [u, `u-${u.slice(0, 4)}`, admin, valid, ahora]);
    }
    await db.query(`INSERT INTO app_usuario_modulos (user_id, modulo, rol) VALUES ($1, 'assist', 'validador_neumaticos')`, [U_PERFIL]);
    await db.query(`INSERT INTO techs (name) VALUES ($1), ($2) ON CONFLICT DO NOTHING`, [TECNICO, OTRO]).catch(() => {});

    const r = await db.query(`INSERT INTO connect_clients (uuid, name, "createdAtMs", "updatedAtMs") VALUES ($1, $2, $3, $3) RETURNING id`,
      [randomUUID(), `Cliente F22 ${suf}`, ahora]);
    C1 = Number(r.rows[0].id);
    await db.query(`INSERT INTO integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, metadata, created_at_ms, updated_at_ms)
                    VALUES ('assist', 'customer', 'tyrecontrol', $1, $2, '{}', $3, $3)`, [E1, String(C1), ahora]);

    // A: tractora de E1 (ámbito) y remolque de E2 vinculado por oficina (fuera).
    A = await crearAsistencia({ plate: M("T1"), plateRemolque: M("R2"), solicitanteClienteId: C1, assignedTechName: TECNICO, tallerId: 1 });
    B = await crearAsistencia({ plate: M("T1"), solicitanteClienteId: C1, assignedTechName: OTRO, tallerId: 1 });
    await V.procesarCola(500);
    const veh2 = (await db.query(`SELECT id FROM tc_vehiculos WHERE matricula = $1`, [M("R2")])).rows[0].id;
    await db.query(`UPDATE asistencia_tc_vinculos SET estado = 'VINCULADO_OFICINA', tc_vehiculo_id = $2, tc_empresa_id = $3, motivo = NULL
                     WHERE assistance_id = $1 AND rol = 'remolque'`, [A, veh2, E2]);

    const { createEvidenciasRouter } = await import("./routerEvidencias.ts");
    const { evidenciasEncendidas } = await import("./evidenciasTc.ts");
    const app = express();
    // Igual que index.ts: solo se monta con las llaves.
    if (evidenciasEncendidas()) {
      app.use("/api", createEvidenciasRouter({
        guardaSupervisor: (req, res, next) => (req.headers["x-como"] ? next() : res.status(401).json({ error: "no" })),
        usuario: async (req) => {
          const c = JSON.parse(String(req.headers["x-como"] ?? "null"));
          return c ? { userId: c.userId ?? null, username: "prueba", esAdmin: c.esAdmin === true, tallerId: c.tallerId ?? null } : null;
        },
        operador: async (req) => (req.headers["x-tec"] ? { techName: decodeURIComponent(String(req.headers["x-tec"])) } : null),
        almacen: async () => almacen,
      }));
    }
    servidor = app.listen(0);
    await new Promise<void>((ok) => servidor.once("listening", () => ok()));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  }, 90_000);

  afterAll(async () => {
    if (!RUN) return;
    servidor?.close();
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [asis]).catch(() => {});
    await db.query(`DELETE FROM integration_mappings WHERE mobilink_id = $1`, [String(C1)]).catch(() => {});
    await db.query(`DELETE FROM tc_vehiculos WHERE empresa_id = ANY($1)`, [[E1, E2]]).catch(() => {});
    await db.query(`DELETE FROM assist_panel_users WHERE "userId" = ANY($1)`, [[U_ADMIN, U_VALID, U_VALID_E2, U_TALLER]]).catch(() => {});
    await db.query(`DELETE FROM app_usuario_modulos WHERE user_id = $1`, [U_PERFIL]).catch(() => {});
    delete process.env.TC_RUEDAS_EVIDENCIAS;
  });

  /* ── D6 contra la base ─────────────────────────────────────────────────── */

  it("D6 · el permiso sale del usuario (assist_panel_users) o del perfil del módulo Assist; ser admin no lo da", async () => {
    expect(await P.esValidadorNeumaticos(U_ADMIN)).toBe(false);
    expect(await P.esValidadorNeumaticos(U_VALID)).toBe(true);
    expect(await P.esValidadorNeumaticos(U_PERFIL)).toBe(true);
    expect(await P.esValidadorNeumaticos(null)).toBe(false);
  });

  it("D6 · validar = ver la asistencia Y permiso Y empresa autorizada", async () => {
    const como = (userId: string | null, esAdmin = true, tallerId: number | null = null) => ({ userId, esAdmin, tallerId });
    // Admin de Assist sin el permiso: ni dentro del ámbito.
    expect(await P.puedeValidarEnAsistencia(como(U_ADMIN), A, E1)).toBe(false);
    // Token clásico (sin usuario): nunca.
    expect(await P.puedeValidarEnAsistencia(null, A, E1)).toBe(false);
    // Validador sin permiso en TC: dentro sí, fuera no.
    expect(await P.puedeValidarEnAsistencia(como(U_VALID), A, E1)).toBe(true);
    expect(await P.puedeValidarEnAsistencia(como(U_VALID), A, E2)).toBe(false);
    // Validador por perfil: igual.
    expect(await P.puedeValidarEnAsistencia(como(U_PERFIL), A, E1)).toBe(true);
    expect(await P.puedeValidarEnAsistencia(como(U_PERFIL), A, E2)).toBe(false);
    // Validador con permiso en TC sobre E2: fuera también.
    expect(await P.puedeValidarEnAsistencia(como(U_VALID_E2, false), A, E2)).toBe(true);
    // Validador de otro taller: no ve la asistencia.
    expect(await P.puedeValidarEnAsistencia(como(U_VALID_E2, false, 999), A, E2)).toBe(false);
    // Sin empresa: nada que validar.
    expect(await P.puedeValidarEnAsistencia(como(U_VALID), A, null)).toBe(false);
  });

  it("D6 · asignar el permiso a un usuario existente deja auditoría (sin crear cuentas)", async () => {
    await db.query(`INSERT INTO assist_panel_users ("userId", username, "updatedAtMs") VALUES ($1, 'taller', $2)`, [U_TALLER, Date.now()]);
    expect(await P.asignarValidadorNeumaticos(U_TALLER, true, { nombre: "admin", userId: U_ADMIN })).toBe(true);
    expect(await P.esValidadorNeumaticos(U_TALLER)).toBe(true);
    expect(await P.asignarValidadorNeumaticos(randomUUID(), true, { nombre: "admin", userId: U_ADMIN })).toBe(false);
    const aud = (await db.query(`SELECT accion FROM app_auditoria WHERE entidad = 'assist_panel_users' AND entidad_id = $1`, [U_TALLER])).rows;
    expect(aud.map((x) => x.accion)).toEqual(["tc.validador.concedido"]);
    // Repetirlo no ensucia la auditoría.
    await P.asignarValidadorNeumaticos(U_TALLER, true, { nombre: "admin", userId: U_ADMIN });
    expect((await db.query(`SELECT 1 FROM app_auditoria WHERE entidad = 'assist_panel_users' AND entidad_id = $1`, [U_TALLER])).rows.length).toBe(1);
  });

  /* ── D2 por HTTP ───────────────────────────────────────────────────────── */

  let evTractora = 0, evRemolque = 0;

  it("técnico asignado sube: bucket privado creado, ruta <id>/<op>/<kind>_<ts>.<ext>, nunca roadside", async () => {
    const r = await pedir(`/api/roadside-operator/assistances/${A}/tc-evidencias`, comoTec(TECNICO),
      { method: "POST", form: formulario({ clientOpId: OP, kind: "tc_dot", rol: "tractora", clientActionId: `ca-${suf}` }) });
    expect(r.status).toBe(201);
    expect(r.body.evidencia).toMatchObject({ clientOpId: OP, kind: "tc_dot", rol: "tractora", origen: "apk", subidoPor: TECNICO });
    expect(r.body.evidencia).not.toHaveProperty("ruta");
    expect(r.body.evidencia).not.toHaveProperty("bucket");
    evTractora = r.body.evidencia.id;
    const crear = storage.llamadas.find((x) => x.metodo === "createBucket");
    expect(crear?.args[0]).toBe("assist-tc-evidencias");
    expect(crear?.args[1]).toMatchObject({ public: false });
    const fila = (await db.query(`SELECT * FROM asistencia_tc_evidencias WHERE id = $1`, [evTractora])).rows[0];
    expect(fila.bucket).toBe("assist-tc-evidencias");
    expect(fila.ruta).toMatch(new RegExp(`^${A}/${OP}/tc_dot_\\d+\\.jpg$`));
    expect(fila.tc_empresa_id).toBe(E1);
    expect(storage.llamadas.filter((x) => x.metodo === "subir").every((x) => x.args[0] !== "roadside")).toBe(true);
    // Nada en la tabla de fotos públicas de siempre.
    expect((await db.query(`SELECT 1 FROM roadside_assistance_files WHERE "assistanceId" = $1`, [A])).rows.length).toBe(0);
  });

  it("reenvío offline con el mismo clientActionId: misma evidencia, sin volver a subir", async () => {
    const antes = cuenta("subir");
    const r = await pedir(`/api/roadside-operator/assistances/${A}/tc-evidencias`, comoTec(TECNICO),
      { method: "POST", form: formulario({ clientOpId: OP, kind: "tc_dot", rol: "tractora", clientActionId: `ca-${suf}` }) });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ deduplicada: true, evidencia: { id: evTractora } });
    expect(cuenta("subir")).toBe(antes);
  });

  it("el técnico sube la del remolque (empresa fuera del ámbito); la tiene la empresa E2", async () => {
    const r = await pedir(`/api/roadside-operator/assistances/${A}/tc-evidencias`, comoTec(TECNICO),
      { method: "POST", form: formulario({ clientOpId: OP2, kind: "tc_antes", rol: "remolque" }) });
    expect(r.status).toBe(201);
    evRemolque = r.body.evidencia.id;
    expect((await db.query(`SELECT tc_empresa_id FROM asistencia_tc_evidencias WHERE id = $1`, [evRemolque])).rows[0].tc_empresa_id).toBe(E2);
  });

  it("validaciones de la subida: tipo, firma de bytes, campos y tamaño", async () => {
    const url = `/api/roadside-operator/assistances/${A}/tc-evidencias`;
    const ok = { clientOpId: OP, kind: "tc_dot", rol: "tractora" };
    expect((await pedir(url, comoTec(TECNICO), { method: "POST", form: formulario(ok, Buffer.from("%PDF-1.7 hola"), "image/jpeg") })).status).toBe(415);
    expect((await pedir(url, comoTec(TECNICO), { method: "POST", form: formulario(ok, Buffer.from("%PDF-1.7"), "application/pdf") })).status).toBe(415);
    expect((await pedir(url, comoTec(TECNICO), { method: "POST", form: formulario({ ...ok, clientOpId: "../roadside" }) })).status).toBe(422);
    expect((await pedir(url, comoTec(TECNICO), { method: "POST", form: formulario({ ...ok, kind: "firma" }) })).status).toBe(422);
    expect((await pedir(url, comoTec(TECNICO), { method: "POST", form: formulario({ ...ok, rol: "dolly" }) })).status).toBe(422);
    expect((await pedir(url, comoTec(TECNICO), { method: "POST", form: formulario(ok, null) })).status).toBe(400);
    const grande = Buffer.concat([JPEG, Buffer.alloc(10 * 1024 * 1024)]);
    expect((await pedir(url, comoTec(TECNICO), { method: "POST", form: formulario(ok, grande) })).status).toBe(413);
  });

  it("técnico NO asignado o sin credencial: 404/401 y no se sube ni se firma nada", async () => {
    const subidas = cuenta("subir"), firmas = cuenta("firmar");
    const f = formulario({ clientOpId: OP, kind: "tc_dot", rol: "tractora" });
    expect((await pedir(`/api/roadside-operator/assistances/${A}/tc-evidencias`, comoTec(OTRO), { method: "POST", form: f })).status).toBe(404);
    expect((await pedir(`/api/roadside-operator/assistances/${A}/tc-evidencias`, comoTec(null), { method: "POST", form: f })).status).toBe(401);
    expect((await pedir(`/api/roadside-operator/assistances/${A}/tc-evidencias`, comoTec(OTRO))).status).toBe(404);
    expect((await pedir(`/api/roadside-operator/assistances/${A}/tc-evidencias/${evTractora}/url`, comoTec(OTRO))).status).toBe(404);
    // Una asistencia que no existe da lo mismo que una ajena.
    expect((await pedir(`/api/roadside-operator/assistances/99999999/tc-evidencias/${evTractora}/url`, comoTec(OTRO))).status).toBe(404);
    // El técnico de B no saca por B una evidencia de A.
    expect((await pedir(`/api/roadside-operator/assistances/${B}/tc-evidencias/${evTractora}/url`, comoTec(OTRO))).status).toBe(404);
    expect(cuenta("subir")).toBe(subidas);
    expect(cuenta("firmar")).toBe(firmas);
  });

  it("técnico asignado: lista y URL firmada de vida corta", async () => {
    const l = await pedir(`/api/roadside-operator/assistances/${A}/tc-evidencias?clientOpId=${OP}`, comoTec(TECNICO));
    expect(l.status).toBe(200);
    expect(l.body.evidencias.map((x: Json) => x.id)).toEqual([evTractora]);
    const u = await pedir(`/api/roadside-operator/assistances/${A}/tc-evidencias/${evRemolque}/url`, comoTec(TECNICO));
    expect(u.status).toBe(200);
    expect(u.body.url).toMatch(/^https:\/\/firmada\.invalid\/assist-tc-evidencias\//);
    expect(u.body.caducaEnS).toBeLessThanOrEqual(600);
    const firma = storage.llamadas.filter((x) => x.metodo === "firmar").at(-1)!;
    expect(firma.args[0]).toBe("assist-tc-evidencias");
    expect(Number(firma.args[2])).toBeLessThanOrEqual(600);
  });

  it("supervisor interno sin permiso en TC: firma la de la empresa del ámbito; la de fuera no existe (ni en la lista)", async () => {
    const yo: Como = { userId: U_ADMIN, esAdmin: true };
    const firmas = cuenta("firmar");
    expect((await pedir(`/api/tyrecontrol/asistencias/${A}/evidencias/${evTractora}/url`, comoPanel(yo))).status).toBe(200);
    const fuera = await pedir(`/api/tyrecontrol/asistencias/${A}/evidencias/${evRemolque}/url`, comoPanel(yo));
    expect(fuera.status).toBe(404);
    expect(fuera.body).toEqual({ error: "No encontrada" });
    // Mismo cuerpo que una que no existe.
    expect((await pedir(`/api/tyrecontrol/asistencias/${A}/evidencias/99999999/url`, comoPanel(yo))).body).toEqual(fuera.body);
    expect(cuenta("firmar")).toBe(firmas + 1);
    const l = await pedir(`/api/tyrecontrol/asistencias/${A}/evidencias`, comoPanel(yo));
    expect(l.body.evidencias.map((x: Json) => x.id)).toEqual([evTractora]);
  });

  it("supervisor con permiso en TC sobre la empresa de fuera: también la ve y la firma", async () => {
    const yo: Como = { userId: U_VALID_E2, esAdmin: false };
    expect((await pedir(`/api/tyrecontrol/asistencias/${A}/evidencias/${evRemolque}/url`, comoPanel(yo))).status).toBe(200);
    const l = await pedir(`/api/tyrecontrol/asistencias/${A}/evidencias`, comoPanel(yo));
    expect(l.body.evidencias.map((x: Json) => x.id).sort()).toEqual([evTractora, evRemolque].sort());
  });

  it("supervisor de otro taller: 404 en todo y no se firma nada", async () => {
    const yo: Como = { userId: U_VALID_E2, esAdmin: false, tallerId: 999 };
    const firmas = cuenta("firmar"), subidas = cuenta("subir");
    expect((await pedir(`/api/tyrecontrol/asistencias/${A}/evidencias/${evTractora}/url`, comoPanel(yo))).status).toBe(404);
    expect((await pedir(`/api/tyrecontrol/asistencias/${A}/evidencias`, comoPanel(yo))).status).toBe(404);
    expect((await pedir(`/api/tyrecontrol/asistencias/${A}/evidencias`, comoPanel(yo),
      { method: "POST", form: formulario({ clientOpId: OP, kind: "tc_dot", rol: "tractora" }) })).status).toBe(404);
    expect(cuenta("firmar")).toBe(firmas);
    expect(cuenta("subir")).toBe(subidas);
  });

  it("supervisor que ve la asistencia sube desde el panel", async () => {
    const r = await pedir(`/api/tyrecontrol/asistencias/${A}/evidencias`, comoPanel({ userId: U_ADMIN, esAdmin: true }),
      { method: "POST", form: formulario({ clientOpId: OP, kind: "tc_despues", rol: "tractora" }) });
    expect(r.status).toBe(201);
    expect(r.body.evidencia).toMatchObject({ origen: "panel", kind: "tc_despues" });
  });

  it("si el vínculo cambia a una empresa fuera del ámbito, la foto deja de firmarse a quien no tiene permiso sobre ella", async () => {
    const veh2 = (await db.query(`SELECT id FROM tc_vehiculos WHERE matricula = $1`, [M("R2")])).rows[0].id;
    await db.query(`UPDATE asistencia_tc_vinculos SET estado = 'VINCULADO_OFICINA', tc_vehiculo_id = $2, tc_empresa_id = $3 WHERE assistance_id = $1 AND rol = 'tractora'`, [A, veh2, E2]);
    try {
      expect((await pedir(`/api/tyrecontrol/asistencias/${A}/evidencias/${evTractora}/url`, comoPanel({ userId: U_ADMIN, esAdmin: true }))).status).toBe(404);
    } finally {
      await V.recalcular(A);
    }
  });

  it("nunca se pide una URL pública, ni ningún método fuera de la interfaz privada", () => {
    expect(storage.accesosProhibidos).toEqual([]);
    expect(storage.llamadas.some((x) => x.metodo === "getPublicUrl")).toBe(false);
    expect([...storage.buckets.values()].every((b) => b.public === false)).toBe(true);
  });

  it("con la llave apagada las rutas no existen (404)", async () => {
    const { evidenciasEncendidas } = await import("./evidenciasTc.ts");
    const { createEvidenciasRouter } = await import("./routerEvidencias.ts");
    const app = express();
    const env = { TC_VINCULO_EMPRESA: "1" };
    if (evidenciasEncendidas(env)) app.use("/api", createEvidenciasRouter({} as never));
    const s = app.listen(0);
    await new Promise<void>((ok) => s.once("listening", () => ok()));
    try {
      const b = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
      expect((await fetch(`${b}/api/roadside-operator/assistances/${A}/tc-evidencias/${evTractora}/url`, { headers: comoTec(TECNICO) })).status).toBe(404);
      expect((await fetch(`${b}/api/tyrecontrol/asistencias/${A}/evidencias`)).status).toBe(404);
    } finally { s.close(); }
  });
});
