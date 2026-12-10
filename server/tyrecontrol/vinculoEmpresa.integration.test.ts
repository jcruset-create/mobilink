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
let C1 = 0, C2 = 0;                                  // clientes de Assist
const M = (x: string) => `${x}${suf}`;               // matrículas únicas de esta ejecución
const asis: number[] = [];

async function crear(campos: Record<string, unknown>): Promise<number> {
  const cols = ["status", "priority", '"customerName"', '"customerPhone"', "address", '"trackingToken"', '"createdAtMs"', '"updatedAtMs"'];
  const vals: unknown[] = ["pendiente", "normal", "Prueba vínculo", "000", "Calle", `vin-${suf}-${asis.length}`, Date.now(), Date.now()];
  for (const [k, v] of Object.entries(campos)) { cols.push(`"${k}"`); vals.push(v); }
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
    const sin = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque/candidatos`, ADMIN_SIN_TC);
    expect(sin.body.candidatos).toEqual([]);
    const con = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque/candidatos`, OP_E2);
    expect(con.body.candidatos).toHaveLength(1);
    expect(con.body.candidatos[0]).toMatchObject({ dentroDelAmbito: false, empresa: "EMPRESA DOS", puedeRecordar: false });
    // Vincular fuera del ámbito sin permiso: el mismo 409 que un id inventado.
    const tcId = con.body.candidatos[0].tcVehiculoId;
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, ADMIN_SIN_TC, { method: "PUT", body: { tcVehiculoId: tcId } })).status).toBe(409);
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, ADMIN_SIN_TC, { method: "PUT", body: { tcVehiculoId: randomUUID() } })).status).toBe(409);
    // Con permiso sobre esa empresa en TC: sí.
    const ok = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, OP_E2, { method: "PUT", body: { tcVehiculoId: tcId } });
    expect(ok.status).toBe(200);
    expect(await vinculo(id, "remolque")).toMatchObject({ estado: "VINCULADO_OFICINA", tc_empresa_id: E2, permiso_origen: "oficina_con_permiso_tc" });
  });

  it("«Recordar para este cliente»: confirmación, permiso de flota, auditoría; la siguiente se vincula sola; se revoca desde administración", async () => {
    const id = await crear({ plate: M("T1"), plateRemolque: M("R2"), solicitanteClienteId: C1 });
    await V.recalcular(id);
    const tcId = (await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque/candidatos`, ADMIN_E2)).body.candidatos[0].tcVehiculoId;
    const cuerpo = (extra: object) => ({ method: "PUT", body: { tcVehiculoId: tcId, recordar: { clienteId: C1, ...extra } } });
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, ADMIN_E2, cuerpo({}))).status).toBe(400);
    // Operador de TC (no administrador): no puede crear relaciones permanentes.
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, OP_E2, cuerpo({ confirmar: true }))).status).toBe(403);
    // Administrador de Assist que no lo es: tampoco.
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, { ...ADMIN_E2, esAdmin: false }, cuerpo({ confirmar: true }))).status).toBe(403);
    const ok = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, ADMIN_E2, cuerpo({ confirmar: true }));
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
    expect((await api(`/api/tyrecontrol/flotas/${rel.id}`, ADMIN_E2, { method: "DELETE", body: { motivo: "prueba" } })).status).toBe(200);
    const tras = await crear({ plate: M("T1"), plateRemolque: M("R2"), solicitanteClienteId: C1 });
    await V.recalcular(tras);
    expect(await vinculo(tras, "remolque")).toMatchObject({ estado: "PENDIENTE_OFICINA", motivo: "sin_permiso" });
  });

  it("un usuario con taller fijo no ve las asistencias de otro taller (404) y descartar exige motivo", async () => {
    const id = await crear({ plate: M("T1"), solicitanteClienteId: C1, tallerId: 999_001 });
    await V.recalcular(id);
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos`, { userId: USU_SIN, esAdmin: false, tallerId: 999_002 })).status).toBe(404);
    expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos/tractora`, ADMIN_SIN_TC, { method: "DELETE", body: {} })).status).toBe(400);
    const d = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/tractora`, ADMIN_SIN_TC, { method: "DELETE", body: { motivo: "No es este camión" } });
    expect(d.status).toBe(200);
    await V.recalcular(id);
    expect((await vinculo(id, "tractora"))?.estado).toBe("DESCARTADO");
  });
});
