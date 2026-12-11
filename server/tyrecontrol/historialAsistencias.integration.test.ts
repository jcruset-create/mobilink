/**
 * Historial de asistencias de un vehículo de TC, contra PostgreSQL y por HTTP.
 * Matriz de permisos: quién ve el historial y quién recibe 404.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";

import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let db: typeof import("../db.ts").default;
let servidor: Server;
let base = "";
let encendida = true;

const suf = String(process.hrtime.bigint()).slice(-7);
const E1 = randomUUID(), E2 = randomUUID();          // E1: la del vehículo; E2: otra empresa
const D1 = randomUUID(), D2 = randomUUID();          // delegaciones de E1
const V1 = randomUUID(), V2 = randomUUID(), VX = randomUUID(); // V1 y V2 de E1 (D1 y D2); VX de E2
const U = {
  super: randomUUID(), adminE1: randomUUID(), opE1: randomUUID(), opE2: randomUUID(), clienteE1: randomUUID(),
  clienteE2: randomUUID(), jefeD1: randomUUID(), jefeD2: randomUUID(), jefeSin: randomUUID(), inactivo: randomUUID(),
  sinPanel: randomUUID(), sinTc: randomUUID(),
};
let T1 = 0, T2 = 0, LUGAR = 0;
const asis: number[] = [];
const A: Record<string, number> = {};
const usuarioTc = vi.fn();

async function crear(campos: Record<string, unknown>): Promise<number> {
  const cols = ["status", "priority", '"customerName"', '"customerPhone"', "address", '"trackingToken"', '"createdAtMs"', '"updatedAtMs"', "plate"];
  const vals: unknown[] = ["llegada_taller", "normal", "CLIENTE SECRETO SL", "600111222", "Calle Mayor 3, 43001 Tarragona, España",
    `hist-${suf}-${asis.length}`, Date.now(), Date.now(), `H${suf}`];
  for (const [k, v] of Object.entries(campos)) {
    const i = cols.indexOf(`"${k}"`) >= 0 ? cols.indexOf(`"${k}"`) : cols.indexOf(k);
    if (i >= 0) { vals[i] = v; continue; }
    cols.push(`"${k}"`); vals.push(v);
  }
  const r = await db.query(`INSERT INTO roadside_assistances (${cols.join(",")}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, vals);
  asis.push(Number(r.rows[0].id));
  return Number(r.rows[0].id);
}
async function vincular(id: number, rol: string, estado: string, vehiculo: string | null, empresa: string | null) {
  await db.query(
    `INSERT INTO asistencia_tc_vinculos (assistance_id, rol, matricula, estado, tc_vehiculo_id, tc_empresa_id, created_at_ms, updated_at_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
     ON CONFLICT (assistance_id, rol) DO UPDATE SET estado = EXCLUDED.estado, tc_vehiculo_id = EXCLUDED.tc_vehiculo_id, tc_empresa_id = EXCLUDED.tc_empresa_id`,
    [id, rol, `H${suf}`, estado, vehiculo, empresa, Date.now()]);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON de respuesta en una prueba
type Json = any;
async function api(vehiculo: string, como: { tc?: string | null; assist?: string | null } = {}, qs = "") {
  const res = await fetch(`${base}/api/tyrecontrol/vehiculos/${vehiculo}/asistencias${qs}`, {
    headers: { "x-tc": como.tc ?? "", "x-assist": como.assist ?? "" },
  });
  return { status: res.status, texto: await res.clone().text(), body: (await res.json().catch(() => ({}))) as Json };
}

describe.skipIf(!RUN)("historial de asistencias en la ficha de un vehículo de TC", () => {
  beforeAll(async () => {
    process.env.TC_VINCULO_EMPRESA = "1";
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
      ALTER TABLE tc_usuarios ADD COLUMN IF NOT EXISTS acceso_panel boolean DEFAULT false;
      ALTER TABLE tc_usuarios ADD COLUMN IF NOT EXISTS perfil_cliente text;
      ALTER TABLE tc_usuarios ADD COLUMN IF NOT EXISTS delegacion_id uuid;
      ALTER TABLE tc_vehiculos ADD COLUMN IF NOT EXISTS delegacion_id uuid;
    `);
    const V = await import("./vinculoEmpresa.ts");
    await V.initVinculos();
    const H = await import("./historialAsistencias.ts");
    await H.initHistorialAsistencias();

    await db.query(`INSERT INTO tc_empresas (id, nombre) VALUES ($1, 'EMPRESA UNO'), ($2, 'EMPRESA DOS')`, [E1, E2]);
    await db.query(`INSERT INTO tc_vehiculos (id, empresa_id, matricula, delegacion_id) VALUES ($1, $2, $5, $3), ($4, $2, 'OTRA', $6), ($7, $8, 'DE-E2', NULL)`,
      [V1, E1, D1, V2, `H${suf}`, D2, VX, E2]);
    const usu = (id: string, empresa: string | null, rol: string, extra: Record<string, unknown> = {}) => db.query(
      `INSERT INTO tc_usuarios (id, empresa_id, rol, es_superadmin, activo, acceso_panel, perfil_cliente, delegacion_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, empresa, rol, extra.superadmin === true, extra.activo !== false, extra.panel !== false, extra.perfil ?? null, extra.deleg ?? null]);
    await usu(U.super, null, "administrador", { superadmin: true, panel: false }); // superadmin entra sin acceso_panel
    await usu(U.adminE1, E1, "administrador");
    await usu(U.opE1, null, "operador");
    await usu(U.opE2, null, "operador");
    await usu(U.clienteE1, E1, "cliente", { perfil: "flota" });
    await usu(U.clienteE2, E2, "cliente", { perfil: "flota" });
    await usu(U.jefeD1, E1, "cliente", { perfil: "delegacion", deleg: D1 });
    await usu(U.jefeD2, E1, "cliente", { perfil: "delegacion", deleg: D2 });
    await usu(U.jefeSin, E1, "cliente", { perfil: "delegacion" });
    await usu(U.inactivo, E1, "administrador", { activo: false });
    await usu(U.sinPanel, E1, "administrador", { panel: false });
    await db.query(`INSERT INTO tc_operador_empresas (usuario_id, empresa_id) VALUES ($1, $2), ($3, $4)`, [U.opE1, E1, U.opE2, E2]);

    const ahora = Date.now();
    T1 = Number((await db.query(`INSERT INTO assist_talleres (nombre, activo, "createdAtMs", "updatedAtMs") VALUES ($1, true, $2, $2) RETURNING id`, [`Taller Uno ${suf}`, ahora])).rows[0].id);
    T2 = Number((await db.query(`INSERT INTO assist_talleres (nombre, activo, "createdAtMs", "updatedAtMs") VALUES ($1, true, $2, $2) RETURNING id`, [`Taller Dos ${suf}`, ahora])).rows[0].id);
    // El nombre de un lugar conocido suele ser la campa de un cliente: no sale.
    LUGAR = Number((await db.query(
      `INSERT INTO roadside_known_places (nombre, direccion, lat, lng, "clientName", "createdAtMs", "updatedAtMs")
       VALUES ($1, 'Av. de la Pau 2, 43204 Reus, Tarragona', 41.1, 1.1, 'CLIENTE SECRETO SL', $2, $2) RETURNING id`,
      [`Campa Secreta ${suf}`, ahora])).rows[0].id);

    // Confirmadas: a1 (tractora, auto) y a2 (remolque, oficina, más reciente).
    A.a1 = await crear({ createdAtMs: ahora - 86_400_000 * 3, tallerId: T1, descripcionAveria: "Pinchazo eje 2", trabajosARealizar: "Cambio de rueda" });
    A.a2 = await crear({ createdAtMs: ahora - 86_400_000, tallerId: T2, knownPlaceId: LUGAR, tipo: "asistencia" });
    await vincular(A.a1, "tractora", "VINCULADO_AUTO", V1, E1);
    await vincular(A.a1, "remolque", "VINCULADO_AUTO", VX, E2);   // el otro vehículo, de otra empresa
    await vincular(A.a2, "remolque", "VINCULADO_OFICINA", V1, E1);
    // No confirmadas o de otra empresa: no salen.
    A.pend = await crear({ createdAtMs: ahora }); await vincular(A.pend, "tractora", "PENDIENTE_OFICINA", V1, E1);
    A.desc = await crear({ createdAtMs: ahora }); await vincular(A.desc, "tractora", "DESCARTADO", V1, E1);
    A.noreg = await crear({ createdAtMs: ahora }); await vincular(A.noreg, "tractora", "NO_REGISTRADO", null, null);
    A.otraEmp = await crear({ createdAtMs: ahora }); await vincular(A.otraEmp, "tractora", "VINCULADO_AUTO", V1, E2);

    const { createHistorialAsistenciasRouter } = await import("./routerHistorialAsistencias.ts");
    usuarioTc.mockImplementation(async (req: express.Request) => H.usuarioConPanelTc(String(req.headers["x-tc"] ?? "") || null));
    const app = express();
    app.use("/api/tyrecontrol/vehiculos", createHistorialAsistenciasRouter({
      encendido: () => encendida,
      usuarioTc,
      alcanceAssist: async (req) => {
        const a = String(req.headers["x-assist"] ?? "");
        if (a === "interno") return { tipo: "interno" };
        if (a.startsWith("taller:")) return { tipo: "taller", tallerId: Number(a.slice(7)) };
        return null;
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
    await db.query(`DELETE FROM asistencia_tc_vinculos_cola WHERE assistance_id = ANY($1)`, [asis]).catch(() => {});
    await db.query(`DELETE FROM assist_talleres WHERE id = ANY($1)`, [[T1, T2]]).catch(() => {});
    await db.query(`DELETE FROM roadside_known_places WHERE id = $1`, [LUGAR]).catch(() => {});
    await db.query(`DELETE FROM tc_vehiculos WHERE id = ANY($1)`, [[V1, V2, VX]]).catch(() => {});
    await db.query(`DELETE FROM tc_operador_empresas WHERE usuario_id = ANY($1)`, [Object.values(U)]).catch(() => {});
    await db.query(`DELETE FROM tc_usuarios WHERE id = ANY($1)`, [Object.values(U)]).catch(() => {});
    await db.query(`DELETE FROM tc_empresas WHERE id = ANY($1)`, [[E1, E2]]).catch(() => {});
  });

  it("con la llave apagada: 404 antes de mirar la sesión, también para un superadmin", async () => {
    encendida = false;
    usuarioTc.mockClear();
    try {
      const r = await api(V1, { tc: U.super });
      expect(r.status).toBe(404);
      expect(usuarioTc).not.toHaveBeenCalled();
    } finally { encendida = true; }
  });

  it("solo los vínculos confirmados del vehículo, de su empresa, más recientes primero", async () => {
    const r = await api(V1, { tc: U.adminE1 });
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(2);
    expect(r.body.asistencias.map((x: Json) => [x.asistenciaId, x.rol, x.estadoVinculo])).toEqual([
      [A.a2, "remolque", "VINCULADO_OFICINA"],
      [A.a1, "tractora", "VINCULADO_AUTO"],
    ]);
    const [a2, a1] = r.body.asistencias;
    expect(a1).toMatchObject({ taller: `Taller Uno ${suf}`, ubicacion: "Tarragona", descripcion: "Pinchazo eje 2", trabajos: "Cambio de rueda", estado: "llegada_taller" });
    expect(a2).toMatchObject({ taller: `Taller Dos ${suf}`, ubicacion: "Reus, Tarragona", tipoServicio: "asistencia" });
  });

  it("nada del cliente, del solicitante, de importes ni de la otra empresa", async () => {
    const r = await api(V1, { tc: U.super, assist: "interno" });
    expect(r.status).toBe(200);
    for (const prohibido of ["CLIENTE SECRETO", "600111222", "Calle Mayor", "43001", "customer", "importe", "factur", "solicitante", E2, VX, "EMPRESA DOS", "latitude", "Campa Secreta", "Av. de la Pau"]) {
      expect(r.texto).not.toContain(prohibido);
    }
  });

  it("paginado", async () => {
    const p1 = await api(V1, { tc: U.adminE1 }, "?porPagina=1");
    const p2 = await api(V1, { tc: U.adminE1 }, "?porPagina=1&pagina=2");
    const p3 = await api(V1, { tc: U.adminE1 }, "?porPagina=1&pagina=3");
    expect([p1.body.total, p1.body.pagina, p1.body.porPagina]).toEqual([2, 1, 1]);
    expect(p1.body.asistencias.map((x: Json) => x.asistenciaId)).toEqual([A.a2]);
    expect(p2.body.asistencias.map((x: Json) => x.asistenciaId)).toEqual([A.a1]);
    expect(p3.body.asistencias).toEqual([]);
  });

  describe("matriz de permisos", () => {
    const casos: [string, () => string | null, string, number][] = [
      ["superadmin de TC", () => U.super, V1, 200],
      ["administrador de la empresa", () => U.adminE1, V1, 200],
      ["operador con la empresa asignada", () => U.opE1, V1, 200],
      ["cliente (responsable de flota) de la empresa", () => U.clienteE1, V1, 200],
      ["jefe de base de la delegación del vehículo", () => U.jefeD1, V1, 200],
      ["operador de otra empresa", () => U.opE2, V1, 404],
      ["cliente de otra empresa", () => U.clienteE2, V1, 404],
      ["jefe de base de otra delegación", () => U.jefeD2, V1, 404],
      ["jefe de base sin delegación", () => U.jefeSin, V1, 404],
      ["usuario de TC desactivado", () => U.inactivo, V1, 404],
      ["usuario de TC sin acceso al panel", () => U.sinPanel, V1, 404],
      ["sesión sin usuario de TC", () => U.sinTc, V1, 404],
      ["sin sesión", () => null, V1, 404],
      ["jefe de base D2 en un vehículo de D2", () => U.jefeD2, V2, 200],
      ["jefe de base D1 en un vehículo de D2", () => U.jefeD1, V2, 404],
      ["administrador de E1 en un vehículo de E2", () => U.adminE1, VX, 404],
    ];
    for (const [nombre, quien, vehiculo, esperado] of casos) {
      it(`${nombre} → ${esperado}`, async () => {
        const r = await api(vehiculo, { tc: quien() });
        expect(r.status).toBe(esperado);
        if (esperado === 404) expect(r.body).toEqual({ error: "Vehículo no encontrado" });
      });
    }

    it("404 idéntico para un vehículo que no existe, un id inválido y uno sin permiso", async () => {
      const inexistente = await api(randomUUID(), { tc: U.super });
      const invalido = await api("no-es-un-uuid", { tc: U.super });
      const sinPermiso = await api(V1, { tc: U.opE2 });
      expect(inexistente).toMatchObject({ status: 404 });
      expect(invalido.texto).toBe(inexistente.texto);
      expect(sinPermiso.texto).toBe(inexistente.texto);
    });
  });

  describe("enlace a Assist", () => {
    it("sin acceso a Assist: ninguno", async () => {
      const r = await api(V1, { tc: U.adminE1 });
      expect(r.body.asistencias.every((x: Json) => x.enlaceAssist === null)).toBe(true);
    });
    it("alcance interno: todas", async () => {
      const r = await api(V1, { tc: U.adminE1, assist: "interno" });
      expect(r.body.asistencias.map((x: Json) => x.enlaceAssist)).toEqual([`/vehiculo?plate=H${suf}`, `/vehiculo?plate=H${suf}`]);
    });
    it("taller fijo: solo las de su taller", async () => {
      const r = await api(V1, { tc: U.adminE1, assist: `taller:${T1}` });
      const porId = new Map(r.body.asistencias.map((x: Json) => [x.asistenciaId, x.enlaceAssist]));
      expect(porId.get(A.a1)).toBe(`/vehiculo?plate=H${suf}`);
      expect(porId.get(A.a2)).toBeNull();
    });
  });

  it("no escribe nada: ni vínculos ni asistencias cambian al consultar", async () => {
    const antes = (await db.query(`SELECT count(*)::int n, max(updated_at_ms) m FROM asistencia_tc_vinculos WHERE assistance_id = ANY($1)`, [asis])).rows[0];
    const antesA = (await db.query(`SELECT max("updatedAtMs") m FROM roadside_assistances WHERE id = ANY($1)`, [asis])).rows[0];
    await api(V1, { tc: U.super, assist: "interno" });
    const despues = (await db.query(`SELECT count(*)::int n, max(updated_at_ms) m FROM asistencia_tc_vinculos WHERE assistance_id = ANY($1)`, [asis])).rows[0];
    const despuesA = (await db.query(`SELECT max("updatedAtMs") m FROM roadside_assistances WHERE id = ANY($1)`, [asis])).rows[0];
    expect(despues).toEqual(antes);
    expect(despuesA).toEqual(antesA);
  });
});
