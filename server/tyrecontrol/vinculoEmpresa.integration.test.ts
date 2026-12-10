/**
 * F1-1 — Vínculo de cada vehículo con su empresa de TC, contra PostgreSQL y por HTTP.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";

import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let db: typeof import("../db.ts").default;
let V: typeof import("./vinculoEmpresa.ts");
let servidor: Server;
let base = "";

const suf = String(process.hrtime.bigint()).slice(-7);
const E1 = randomUUID(), E2 = randomUUID();         // E1: la del cliente; E2: otra empresa
const USU_SIN = randomUUID(), USU_OP_E2 = randomUUID(), USU_ADMIN_E2 = randomUUID();
const USU_NADA = randomUUID(), USU_SUPER = randomUUID();  // sin fila en TC; superadmin de TC
let C1 = 0, C2 = 0;                                  // clientes de Assist
const M = (x: string) => `${x}${suf}`;               // matrículas únicas de esta ejecución
const asis: number[] = [];

async function crear(campos: Record<string, unknown>): Promise<number> {
  const cols = ["status", "priority", '"customerName"', '"customerPhone"', "address", '"trackingToken"', '"createdAtMs"', '"updatedAtMs"'];
  const vals: unknown[] = ["pendiente", "normal", "Prueba vínculo", "000", "Calle", `vin-${suf}-${asis.length}`, Date.now(), Date.now()];
  for (const [k, v] of Object.entries(campos)) {
    if (k === "status") { vals[0] = v; continue; }
    cols.push(`"${k}"`); vals.push(v);
  }
  const r = await db.query(`INSERT INTO roadside_assistances (${cols.join(",")}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, vals);
  asis.push(Number(r.rows[0].id));
  return Number(r.rows[0].id);
}
const vinculo = async (id: number, rol: string) => (await V.leerVinculos(id)).find((x) => x.rol === rol);

type Como = { userId?: string | null; esAdmin?: boolean; tallerId?: number | null } | null;
/** Cuerpo JSON de una respuesta: en una prueba se lee campo a campo. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON de respuesta en una prueba
type Json = any;
async function api(ruta: string, como: Como, opts: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${base}${ruta}`, {
    method: opts.method ?? "GET",
    headers: { "Content-Type": "application/json", "x-como": JSON.stringify(como) },
    body: opts.body != null ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Json };
}
const ADMIN_SIN_TC: Como = { userId: USU_SIN, esAdmin: true };
const OP_E2: Como = { userId: USU_OP_E2, esAdmin: true };
const ADMIN_E2: Como = { userId: USU_ADMIN_E2, esAdmin: true };
/** Usuario ficticio con sesión de Supabase y sin ninguna fila en TyreControl. */
const SIN_NADA: Como = { userId: USU_NADA, esAdmin: false };
const SUPER_TC: Como = { userId: USU_SUPER, esAdmin: true };
const enCola = async (id: number) => (await db.query(`SELECT * FROM asistencia_tc_vinculos_cola WHERE assistance_id = $1`, [id])).rows[0];

describe.skipIf(!RUN)("F1-1 · vínculo por empresa del vehículo", () => {
  beforeAll(async () => {
    process.env.TC_VINCULO_EMPRESA = "1";
    db = (await import("../db.ts")).default;
    const { initDb } = await import("../db.ts");
    const { initAuditoria } = await import("../core/auditoriaSchema.ts");
    const { initConnect } = await import("../connect/schema.ts");
    const { initIntegrationHub } = await import("../integration-hub/index.ts");
    await initDb(); await initAuditoria(); await initConnect(); await initIntegrationHub();
    // Tablas mínimas de TyreControl (en la base real ya existen).
    await db.query(`
      CREATE TABLE IF NOT EXISTS tc_empresas (id uuid PRIMARY KEY, nombre text, activo boolean DEFAULT true);
      CREATE TABLE IF NOT EXISTS tc_vehiculos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), empresa_id uuid, matricula text,
        marca text, modelo text, tipo_vehiculo_id uuid, activo boolean DEFAULT true);
      CREATE TABLE IF NOT EXISTS tc_usuarios (id uuid PRIMARY KEY, empresa_id uuid, rol text, activo boolean DEFAULT true, es_superadmin boolean DEFAULT false);
      CREATE TABLE IF NOT EXISTS tc_operador_empresas (usuario_id uuid, empresa_id uuid);
      -- Otras pruebas crean una tc_usuarios más simple: se completa con lo que se usa aquí.
      ALTER TABLE tc_usuarios ADD COLUMN IF NOT EXISTS es_superadmin boolean DEFAULT false;
      ALTER TABLE tc_usuarios ADD COLUMN IF NOT EXISTS activo boolean DEFAULT true;
    `);
    V = await import("./vinculoEmpresa.ts");
    await V.initVinculos();
    await db.query(`INSERT INTO tc_empresas (id, nombre) VALUES ($1, 'EMPRESA UNO'), ($2, 'EMPRESA DOS')`, [E1, E2]);
    for (const [m, e] of [[M("T1"), E1], [M("R1"), E1], [M("T2"), E2], [M("R2"), E2], [M("AMB"), E1], [M("AMB"), E2], [M("X1"), E1], [M("X2"), E1]] as const) {
      await db.query(`INSERT INTO tc_vehiculos (empresa_id, matricula, marca, modelo) VALUES ($1, $2, 'MAN', 'TGX')`, [e, m]);
    }
    // Usuarios de TC: sin nada; operador con E2; administrador con E2.
    await db.query(`INSERT INTO tc_usuarios (id, rol) VALUES ($1, 'operador')`, [USU_SIN]);
    await db.query(`INSERT INTO tc_usuarios (id, rol) VALUES ($1, 'operador')`, [USU_OP_E2]);
    await db.query(`INSERT INTO tc_usuarios (id, empresa_id, rol) VALUES ($1, $2, 'administrador')`, [USU_ADMIN_E2, E2]);
    await db.query(`INSERT INTO tc_usuarios (id, rol, es_superadmin) VALUES ($1, 'administrador', true)`, [USU_SUPER]);
    await db.query(`INSERT INTO tc_operador_empresas (usuario_id, empresa_id) VALUES ($1, $2)`, [USU_OP_E2, E2]);
    const now = Date.now();
    for (const n of ["uno", "dos"]) {
      const r = await db.query(`INSERT INTO connect_clients (uuid, name, "createdAtMs", "updatedAtMs") VALUES ($1, $2, $3, $3) RETURNING id`,
        [randomUUID(), `Cliente ${n} ${suf}`, now]);
      if (n === "uno") C1 = Number(r.rows[0].id); else C2 = Number(r.rows[0].id);
    }
    // Cliente uno ↔ EMPRESA UNO (el enlace de siempre).
    await db.query(`INSERT INTO integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, metadata, created_at_ms, updated_at_ms)
                    VALUES ('assist', 'customer', 'tyrecontrol', $1, $2, '{}', $3, $3)`, [E1, String(C1), now]);

    const { createVinculosRouter } = await import("./routerVinculos.ts");
    const app = express();
    app.use("/api/tyrecontrol", createVinculosRouter({
      guarda: (_req, _res, next) => next(),
      usuario: async (req) => {
        const c = JSON.parse(String(req.headers["x-como"] ?? "null"));
        return c ? { userId: c.userId ?? null, username: "prueba", esAdmin: c.esAdmin === true, tallerId: c.tallerId ?? null } : null;
      },
    }));
    servidor = app.listen(0);
    await new Promise<void>((ok) => servidor.once("listening", () => ok()));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  }, 90_000);

  afterAll(async () => {
    if (!RUN) return;
    servidor?.close();
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [asis]).catch(() => {});
    await db.query(`DELETE FROM integration_mappings WHERE mobilink_id = ANY($1)`, [[String(C1), String(C2)]]).catch(() => {});
    await db.query(`DELETE FROM tc_vehiculos WHERE empresa_id = ANY($1)`, [[E1, E2]]).catch(() => {});
    await db.query(`DROP TRIGGER IF EXISTS trg_prueba_fallo_vinculo ON asistencia_tc_vinculos`).catch(() => {});
  });

  it("decidir: la tabla de la regla", () => {
    const amb = new Map([[E1, "solicitante" as const]]);
    expect(V.decidir([], amb)).toEqual({ estado: "NO_REGISTRADO" });
    expect(V.decidir([{ vehiculoId: "a", empresaId: E1 }], amb)).toMatchObject({ estado: "VINCULADO_AUTO", empresaId: E1, permiso: "solicitante" });
    expect(V.decidir([{ vehiculoId: "a", empresaId: E2 }], amb)).toEqual({ estado: "PENDIENTE_OFICINA", motivo: "sin_permiso" });
    expect(V.decidir([{ vehiculoId: "a", empresaId: E1 }, { vehiculoId: "b", empresaId: E2 }], amb)).toMatchObject({ estado: "VINCULADO_AUTO" });
    const dos = new Map([[E1, "solicitante" as const], [E2, "facturacion" as const]]);
    expect(V.decidir([{ vehiculoId: "a", empresaId: E1 }, { vehiculoId: "b", empresaId: E2 }], dos)).toEqual({ estado: "PENDIENTE_OFICINA", motivo: "varias" });
  });

  it("alta sin facturación: tractora del cliente → automático; remolque de otra empresa → pendiente sin datos de ella", async () => {
    const id = await crear({ plate: M("T1"), plateRemolque: M("R2"), solicitanteClienteId: C1 });
    // El disparador la ha apuntado; la cola la procesa (el alta no espera).
    expect((await db.query(`SELECT 1 FROM asistencia_tc_vinculos_cola WHERE assistance_id = $1`, [id])).rows.length).toBe(1);
    await V.procesarCola(500);
    expect(await vinculo(id, "tractora")).toMatchObject({ estado: "VINCULADO_AUTO", tc_empresa_id: E1, permiso_origen: "solicitante" });
    const rem = await vinculo(id, "remolque");
    expect(rem).toMatchObject({ estado: "PENDIENTE_OFICINA", motivo: "sin_permiso", tc_empresa_id: null, tc_vehiculo_id: null });
    // Ni la auditoría lleva nada de la otra empresa.
    const aud = await db.query(`SELECT detalle::text AS d FROM app_auditoria WHERE entidad = 'roadside_assistance_tc' AND entidad_id = $1`, [`${id}:remolque`]);
    expect(aud.rows.map((x) => x.d).join(" ")).not.toContain(E2);
  });

  it("la misma matrícula en dos empresas: el ámbito deshace el empate; con las dos autorizadas, varias", async () => {
    const a = await crear({ plate: M("AMB"), solicitanteClienteId: C1 });
    await V.recalcular(a);
    expect(await vinculo(a, "tractora")).toMatchObject({ estado: "VINCULADO_AUTO", tc_empresa_id: E1 });
    await db.query(`INSERT INTO integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, metadata, created_at_ms, updated_at_ms)
                    VALUES ('assist', 'customer', 'tyrecontrol', $1, $2, '{}', 0, 0)`, [E2, String(C2)]);
    const b = await crear({ plate: M("AMB"), solicitanteClienteId: C1, clienteFacturacionId: C2 });
    await V.recalcular(b);
    expect(await vinculo(b, "tractora")).toMatchObject({ estado: "PENDIENTE_OFICINA", motivo: "varias" });
    await db.query(`DELETE FROM integration_mappings WHERE entity_type = 'customer' AND mobilink_id = $1`, [String(C2)]);
  });

  it("sin cliente: todo lo encontrado va a la oficina; lo que no está en TC, no registrado", async () => {
    const id = await crear({ plate: M("T1"), plateRemolque: `ZZ${suf}` });
    await V.recalcular(id);
    expect(await vinculo(id, "tractora")).toMatchObject({ estado: "PENDIENTE_OFICINA", motivo: "sin_permiso" });
    expect(await vinculo(id, "remolque")).toMatchObject({ estado: "NO_REGISTRADO" });
  });

  it("corrección de matrícula (APK, OCR, WhatsApp, panel): se recalcula; lo validado por la oficina se respeta si la matrícula no cambia", async () => {
    const id = await crear({ plate: M("X1"), solicitanteClienteId: C1 });
    await V.recalcular(id);
    await db.query(`UPDATE asistencia_tc_vinculos SET estado = 'VINCULADO_OFICINA', validado_por = 'oficina' WHERE assistance_id = $1 AND rol = 'tractora'`, [id]);
    await V.recalcular(id);
    expect((await vinculo(id, "tractora"))?.estado).toBe("VINCULADO_OFICINA");
    await db.query(`UPDATE roadside_assistances SET plate = $2 WHERE id = $1`, [id, M("X2")]);
    expect((await db.query(`SELECT 1 FROM asistencia_tc_vinculos_cola WHERE assistance_id = $1`, [id])).rows.length).toBe(1);
    await V.procesarCola(500);
    expect(await vinculo(id, "tractora")).toMatchObject({ estado: "VINCULADO_AUTO", matricula: M("X2"), validado_por: null });
  });

  it("HTTP: quien no tiene permiso en TC no ve candidatos de fuera; quien lo tiene, sí", async () => {
    const id = await crear({ plate: M("T1"), plateRemolque: M("R2"), solicitanteClienteId: C1 });
    await V.recalcular(id);
    const g = await api(`/api/tyrecontrol/asistencias/${id}/vinculos`, ADMIN_SIN_TC);
    expect(g.status).toBe(200);
    expect(JSON.stringify(g.body)).not.toContain("EMPRESA DOS");
    expect(g.body.vinculos.find((v: Json) => v.rol === "tractora")).toMatchObject({ estado: "VINCULADO_AUTO", empresa: "EMPRESA UNO" });
    // Sin permiso sobre la otra empresa, «pendiente sin permiso» no se distingue de «no está».
    expect(g.body.vinculos.find((v: Json) => v.rol === "remolque")).toMatchObject({ estado: "SIN_COINCIDENCIA", motivo: null, empresa: null });
    const sin = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque/candidatos`, ADMIN_SIN_TC);
    expect(sin.body.candidatos).toEqual([]);
    const con = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque/candidatos`, OP_E2);
    expect(con.body.candidatos).toHaveLength(1);
    expect(con.body.candidatos[0]).toMatchObject({ dentroDelAmbito: false, empresa: "EMPRESA DOS", puedeRecordar: false });
    // Vincular fuera del ámbito sin permiso: el mismo 409 que un id inventado.
    const tcId = con.body.candidatos[0].tcVehiculoId;
    const ajeno = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, ADMIN_SIN_TC, { method: "PUT", body: { tcVehiculoId: tcId, matricula: M("R2") } });
    const inventado = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, ADMIN_SIN_TC, { method: "PUT", body: { tcVehiculoId: randomUUID(), matricula: M("R2") } });
    expect([ajeno.status, ajeno.body]).toEqual([409, { error: "no_es_candidato" }]);
    expect([inventado.status, inventado.body]).toEqual([409, { error: "no_es_candidato" }]);
    // Sin decir qué matrícula se vio, no se aplica nada.
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, OP_E2, { method: "PUT", body: { tcVehiculoId: tcId } })).status).toBe(400);
    // Con permiso sobre esa empresa en TC: sí.
    const ok = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, OP_E2, { method: "PUT", body: { tcVehiculoId: tcId, matricula: M("R2") } });
    expect(ok.status).toBe(200);
    expect(await vinculo(id, "remolque")).toMatchObject({ estado: "VINCULADO_OFICINA", tc_empresa_id: E2, permiso_origen: "oficina_con_permiso_tc" });

    // Quien no puede consultar EMPRESA DOS ve que está vinculado, pero no con qué.
    const otro = await api(`/api/tyrecontrol/asistencias/${id}/vinculos`, ADMIN_SIN_TC);
    expect(otro.body.vinculos.find((v: Json) => v.rol === "remolque")).toMatchObject({ estado: "VINCULADO_OFICINA", restringido: true, empresa: null, vehiculo: null, permiso: null });
    expect(JSON.stringify(otro.body)).not.toContain("EMPRESA DOS");
    // Revocación del permiso en TC: el mismo operador deja de ver la empresa y sus candidatos.
    await db.query(`DELETE FROM tc_operador_empresas WHERE usuario_id = $1`, [USU_OP_E2]);
    const revocado = await api(`/api/tyrecontrol/asistencias/${id}/vinculos`, OP_E2);
    expect(revocado.body.vinculos.find((v: Json) => v.rol === "remolque")).toMatchObject({ restringido: true, empresa: null });
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque/candidatos`, OP_E2)).body.candidatos).toEqual([]);
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, OP_E2, { method: "PUT", body: { tcVehiculoId: tcId, matricula: M("R2") } })).status).toBe(409);
    await db.query(`INSERT INTO tc_operador_empresas (usuario_id, empresa_id) VALUES ($1, $2)`, [USU_OP_E2, E2]);
  });

  it("«Recordar para este cliente»: confirmación, permiso de flota, auditoría; la siguiente se vincula sola; se revoca desde administración", async () => {
    const id = await crear({ plate: M("T1"), plateRemolque: M("R2"), solicitanteClienteId: C1 });
    await V.recalcular(id);
    const cand = (await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque/candidatos`, ADMIN_E2)).body.candidatos[0];
    const tcId = cand.tcVehiculoId;
    // La confirmación dice cuántos vehículos abre la flota completa (EMPRESA DOS tiene 3).
    expect(cand).toMatchObject({ puedeRecordar: true, vehiculosDeLaFlota: 3 });
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque/candidatos`, OP_E2)).body.candidatos[0]).toMatchObject({ puedeRecordar: false, vehiculosDeLaFlota: null });
    const cuerpo = (extra: object) => ({ method: "PUT", body: { tcVehiculoId: tcId, matricula: M("R2"), recordar: { clienteId: C1, ...extra } } });
    const flota = { confirmar: true, alcance: "flota_completa" };
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, ADMIN_E2, cuerpo({}))).status).toBe(400);
    // Confirmar sin decir que es la flota completa: tampoco.
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, ADMIN_E2, cuerpo({ confirmar: true }))).status).toBe(400);
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, ADMIN_E2, cuerpo({ confirmar: true, alcance: "vehiculo" }))).status).toBe(400);
    // Operador de TC (no administrador): no puede crear relaciones permanentes.
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, OP_E2, cuerpo(flota))).status).toBe(403);
    // Administrador de Assist que no lo es: tampoco.
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, { ...ADMIN_E2, esAdmin: false }, cuerpo(flota))).status).toBe(403);
    const ok = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, ADMIN_E2, cuerpo(flota));
    expect(ok.status).toBe(200);
    const aud = await db.query(`SELECT accion FROM app_auditoria WHERE entidad = 'roadside_assistance_tc' AND entidad_id = $1 ORDER BY id`, [`${id}:remolque`]);
    expect(aud.rows.map((x) => x.accion)).toEqual(expect.arrayContaining(["tc.vinculo.validado", "tc.flota.creada"]));

    const otra = await crear({ plate: M("T1"), plateRemolque: M("R2"), solicitanteClienteId: C1 });
    await V.recalcular(otra);
    expect(await vinculo(otra, "remolque")).toMatchObject({ estado: "VINCULADO_AUTO", tc_empresa_id: E2, permiso_origen: "flota_solicitante" });

    const lista = await api(`/api/tyrecontrol/flotas`, ADMIN_E2);
    const rel = lista.body.relaciones.find((x: Json) => x.clienteId === C1 && x.empresa === "EMPRESA DOS");
    expect(rel).toMatchObject({ activa: true, puedeRevocar: true });
    expect((await api(`/api/tyrecontrol/flotas`, ADMIN_SIN_TC)).body.relaciones ?? []).toEqual([]);
    expect((await api(`/api/tyrecontrol/flotas/${rel.id}`, ADMIN_E2, { method: "DELETE", body: {} })).status).toBe(400);
    // Una asistencia CERRADA del cliente no se toca al revocar; las abiertas, sí.
    const cerrada = await crear({ plate: M("T1"), plateRemolque: M("R2"), solicitanteClienteId: C1, status: "llegada_taller" });
    await V.recalcular(cerrada);
    await db.query(`DELETE FROM asistencia_tc_vinculos_cola WHERE assistance_id = ANY($1)`, [[otra, cerrada]]);
    expect((await api(`/api/tyrecontrol/flotas/${rel.id}`, ADMIN_E2, { method: "DELETE", body: { motivo: "prueba" } })).status).toBe(200);
    expect(await enCola(otra)).toMatchObject({ motivo: "cliente" });
    expect(await enCola(cerrada)).toBeUndefined();
    await V.procesarCola(500);
    expect(await vinculo(otra, "remolque")).toMatchObject({ estado: "PENDIENTE_OFICINA", motivo: "sin_permiso", tc_empresa_id: null });
    expect(await vinculo(cerrada, "remolque")).toMatchObject({ estado: "VINCULADO_AUTO", permiso_origen: "flota_solicitante" });
    const tras = await crear({ plate: M("T1"), plateRemolque: M("R2"), solicitanteClienteId: C1 });
    await V.recalcular(tras);
    expect(await vinculo(tras, "remolque")).toMatchObject({ estado: "PENDIENTE_OFICINA", motivo: "sin_permiso" });
  });

  it("un usuario con taller fijo no ve las asistencias de otro taller (404) y descartar exige motivo", async () => {
    const id = await crear({ plate: M("T1"), solicitanteClienteId: C1, tallerId: 999_001 });
    await V.recalcular(id);
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos`, { userId: USU_SIN, esAdmin: false, tallerId: 999_002 })).status).toBe(404);
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/tractora`, ADMIN_SIN_TC, { method: "DELETE", body: {} })).status).toBe(400);
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/tractora`, ADMIN_SIN_TC, { method: "DELETE", body: { motivo: "No es este camión" } })).status).toBe(400);
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/tractora`, ADMIN_SIN_TC, { method: "DELETE", body: { motivo: "No es este camión", matricula: "OTRA1" } })).status).toBe(409);
    const d = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/tractora`, ADMIN_SIN_TC, { method: "DELETE", body: { motivo: "No es este camión", matricula: M("T1") } });
    expect(d.status).toBe(200);
    await V.recalcular(id);
    expect((await vinculo(id, "tractora"))?.estado).toBe("DESCARTADO");
  });

  it("usuario ficticio con sesión y sin nada en TyreControl: ni candidatos ni vínculos fuera, ni forma de deducir que existen", async () => {
    // Tractora: existe en EMPRESA UNO pero la asistencia no tiene cliente → fuera de ámbito.
    // Remolque: no existe en ninguna empresa.
    const id = await crear({ plate: M("T1"), plateRemolque: `NOEXISTE${suf}` });
    await V.recalcular(id);
    expect(await vinculo(id, "tractora")).toMatchObject({ estado: "PENDIENTE_OFICINA", motivo: "sin_permiso" });
    expect(await vinculo(id, "remolque")).toMatchObject({ estado: "NO_REGISTRADO" });
    for (const como of [SIN_NADA, ADMIN_SIN_TC]) {
      const g = await api(`/api/tyrecontrol/asistencias/${id}/vinculos`, como);
      expect(g.status).toBe(200);
      const [t, r] = ["tractora", "remolque"].map((rol) => g.body.vinculos.find((v: Json) => v.rol === rol));
      // Las dos respuestas son iguales salvo el papel y la matrícula.
      const sinCaso = (v: Json) => ({ ...v, rol: undefined, matricula: undefined });
      expect(sinCaso(t)).toEqual(sinCaso(r));
      expect(t).toMatchObject({ estado: "SIN_COINCIDENCIA", motivo: null, empresa: null, vehiculo: null });
      for (const rol of ["tractora", "remolque"]) {
        const c = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/${rol}/candidatos`, como);
        expect(c.body.candidatos).toEqual([]);
      }
      const tcReal = (await db.query(`SELECT id FROM tc_vehiculos WHERE matricula = $1`, [M("T1")])).rows[0].id;
      const a = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/tractora`, como, { method: "PUT", body: { tcVehiculoId: tcReal, matricula: M("T1") } });
      const b = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, como, { method: "PUT", body: { tcVehiculoId: tcReal, matricula: `NOEXISTE${suf}` } });
      expect([a.status, a.body]).toEqual([409, { error: "no_es_candidato" }]);
      expect([b.status, b.body]).toEqual([409, { error: "no_es_candidato" }]);
      // Ni flotas ni estado de la cola.
      expect((await api(`/api/tyrecontrol/flotas`, como)).status).toBe(403);
    }
    expect((await api(`/api/tyrecontrol/vinculos/cola`, SIN_NADA)).status).toBe(403);
    // El superadministrador de TC sí ve la diferencia y el candidato.
    const s = await api(`/api/tyrecontrol/asistencias/${id}/vinculos`, SUPER_TC);
    expect(s.body.vinculos.find((v: Json) => v.rol === "tractora")).toMatchObject({ estado: "PENDIENTE_OFICINA", motivo: "sin_permiso" });
    expect(s.body.vinculos.find((v: Json) => v.rol === "remolque")).toMatchObject({ estado: "NO_REGISTRADO" });
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/tractora/candidatos`, SUPER_TC)).body.candidatos).toHaveLength(1);
  });

  it("matrícula corregida mientras se valida: una elección vieja nunca pisa la matrícula nueva", async () => {
    const id = await crear({ plate: M("X1"), solicitanteClienteId: C1 });
    await V.recalcular(id);
    const candX1 = (await api(`/api/tyrecontrol/asistencias/${id}/vinculos/tractora/candidatos`, ADMIN_SIN_TC)).body.candidatos[0].tcVehiculoId;
    const put = (tc: string, matricula: string) =>
      api(`/api/tyrecontrol/asistencias/${id}/vinculos/tractora`, ADMIN_SIN_TC, { method: "PUT", body: { tcVehiculoId: tc, matricula } });

    // 1) Corregida (APK/OCR/WhatsApp/panel) y el worker aún no ha pasado.
    await db.query(`UPDATE roadside_assistances SET plate = $2 WHERE id = $1`, [id, M("X2")]);
    expect((await put(candX1, M("X1"))).body).toEqual({ error: "matricula_cambiada" });
    expect((await put(candX1, M("X2"))).body).toEqual({ error: "matricula_cambiada" }); // el vínculo aún es de la vieja
    expect(await vinculo(id, "tractora")).toMatchObject({ matricula: M("X1"), estado: "VINCULADO_AUTO" });

    // 2) El worker recalcula: la elección hecha para la vieja tampoco entra.
    await V.procesarCola(500);
    expect(await vinculo(id, "tractora")).toMatchObject({ matricula: M("X2"), estado: "VINCULADO_AUTO" });
    expect((await put(candX1, M("X1"))).status).toBe(409);
    expect(await vinculo(id, "tractora")).toMatchObject({ matricula: M("X2"), estado: "VINCULADO_AUTO", validado_por: null });

    // 3) A la vez: alguien tiene la asistencia bloqueada y cambia la matrícula
    //    mientras la oficina valida. La validación espera su turno y se rechaza.
    const candX2 = (await api(`/api/tyrecontrol/asistencias/${id}/vinculos/tractora/candidatos`, ADMIN_SIN_TC)).body.candidatos[0].tcVehiculoId;
    const otro = await db.connect();
    try {
      await otro.query("BEGIN");
      await otro.query(`SELECT 1 FROM roadside_assistances WHERE id = $1 FOR UPDATE`, [id]);
      const pendiente = put(candX2, M("X2"));
      await new Promise((ok) => setTimeout(ok, 300));
      await otro.query(`UPDATE roadside_assistances SET plate = $2 WHERE id = $1`, [id, M("X1")]);
      await otro.query("COMMIT");
      expect((await pendiente).body).toEqual({ error: "matricula_cambiada" });
    } finally { otro.release(); }
    expect((await vinculo(id, "tractora"))?.estado).toBe("VINCULADO_AUTO");
    await V.procesarCola(500);
    expect(await vinculo(id, "tractora")).toMatchObject({ matricula: M("X1"), estado: "VINCULADO_AUTO" });

    // 4) Y con la matrícula de ahora, sí.
    const candOk = (await api(`/api/tyrecontrol/asistencias/${id}/vinculos/tractora/candidatos`, ADMIN_SIN_TC)).body.candidatos[0].tcVehiculoId;
    expect((await put(candOk, M("X1"))).status).toBe(200);
    expect(await vinculo(id, "tractora")).toMatchObject({ matricula: M("X1"), estado: "VINCULADO_OFICINA" });
  });

  it("cola: no se pierde con un error ni si la vuelven a apuntar mientras se procesa; espera creciente y estado", async () => {
    expect([1, 2, 3, 20].map(V.esperaReintento)).toEqual([30_000, 60_000, 120_000, 3_600_000]);
    // Reapuntada mientras se procesa: se queda en la cola para la siguiente pasada.
    const id = await crear({ plate: M("T1"), solicitanteClienteId: C1 });
    await db.query(`UPDATE asistencia_tc_vinculos_cola SET apuntada_at_ms = 1 WHERE assistance_id = $1`, [id]);
    await db.query(`UPDATE roadside_assistances SET "plateRemolque" = $2 WHERE id = $1`, [id, M("R1")]);
    await V.recalcular(id, "sistema", { apuntadaMs: 1 });
    expect(await enCola(id)).toBeTruthy();
    await V.procesarCola(500);
    expect(await enCola(id)).toBeUndefined();

    // Un error: la entrada sigue, con intento, error y espera; no bloquea a las demás.
    await db.query(`
      CREATE OR REPLACE FUNCTION prueba_fallo_vinculo() RETURNS TRIGGER AS $f$
      BEGIN IF NEW.matricula LIKE 'FALLA%' THEN RAISE EXCEPTION 'fallo simulado'; END IF; RETURN NEW; END $f$ LANGUAGE plpgsql;
      DROP TRIGGER IF EXISTS trg_prueba_fallo_vinculo ON asistencia_tc_vinculos;
      CREATE TRIGGER trg_prueba_fallo_vinculo BEFORE INSERT OR UPDATE ON asistencia_tc_vinculos FOR EACH ROW EXECUTE FUNCTION prueba_fallo_vinculo();`);
    const mala = await crear({ plate: `FALLA${suf}`, solicitanteClienteId: C1 });
    const buena = await crear({ plate: M("T1"), solicitanteClienteId: C1 });
    const ahora = Date.now();
    await V.procesarCola(500, ahora);
    expect(await enCola(mala)).toMatchObject({ intentos: 1, ultimo_error: expect.stringContaining("fallo simulado") });
    expect(Number((await enCola(mala)).proximo_ms)).toBeGreaterThan(ahora);
    expect(await enCola(buena)).toBeUndefined();
    expect((await vinculo(buena, "tractora"))?.estado).toBe("VINCULADO_AUTO");
    // Antes de su hora no se reintenta.
    await V.procesarCola(500, ahora);
    expect((await enCola(mala)).intentos).toBe(1);
    const est = await api(`/api/tyrecontrol/vinculos/cola`, ADMIN_SIN_TC);
    expect(est.status).toBe(200);
    expect(est.body.conError).toBeGreaterThanOrEqual(1);
    // Arreglado el problema (simula un reinicio: la entrada sigue en la base), entra a su hora.
    await db.query(`DROP TRIGGER trg_prueba_fallo_vinculo ON asistencia_tc_vinculos`);
    await V.procesarCola(500, Date.now() + V.esperaReintento(1) + 1000);
    expect(await enCola(mala)).toBeUndefined();
    expect((await vinculo(mala, "tractora"))?.estado).toBe("NO_REGISTRADO");
  });

  it("llave apagada: no queda ningún disparador y nada se apunta; al encenderla vuelve", async () => {
    const disparadores = async () => (await db.query(
      `SELECT tgname FROM pg_trigger WHERE tgname IN ('trg_asistencia_tc_vinculos_apuntar', 'trg_asistencia_tc_vinculos_por_cliente') ORDER BY 1`)).rows.map((x) => x.tgname);
    expect(await disparadores()).toEqual(["trg_asistencia_tc_vinculos_apuntar", "trg_asistencia_tc_vinculos_por_cliente"]);
    await V.apagarVinculos();
    try {
      expect(await disparadores()).toEqual([]);
      const id = await crear({ plate: M("T1"), solicitanteClienteId: C1 });
      await db.query(`UPDATE roadside_assistances SET plate = $2 WHERE id = $1`, [id, M("T2")]);
      await db.query(`INSERT INTO integration_mappings (tenant_id, entity_type, system, account_key, external_code, external_id, mobilink_id, metadata, created_at_ms, updated_at_ms)
                      VALUES ('assist', 'customer_fleet', 'tyrecontrol', 'flota', $1, $2, $3, '{}', 0, 0)`, [`${C1}:apagada:${suf}`, E2, String(C1)]);
      expect(await enCola(id)).toBeUndefined();
      // Las tablas siguen cerradas al público.
      const rls = (await db.query(`SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('asistencia_tc_vinculos', 'asistencia_tc_vinculos_cola') ORDER BY 1`)).rows;
      expect(rls.every((x) => x.relrowsecurity === true)).toBe(true);
    } finally {
      await db.query(`DELETE FROM integration_mappings WHERE external_code = $1`, [`${C1}:apagada:${suf}`]);
      await V.initVinculos();
    }
    expect(await disparadores()).toEqual(["trg_asistencia_tc_vinculos_apuntar", "trg_asistencia_tc_vinculos_por_cliente"]);
  });
});
