/**
 * F1-1 · piloto por cliente (`TC_VINCULO_CLIENTES`), contra PostgreSQL y por HTTP.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";

import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let db: typeof import("../db.ts").default;
let V: typeof import("./vinculoEmpresa.ts");
let servidor: Server;
let base = "";

const suf = String(process.hrtime.bigint()).slice(-7);
const E1 = randomUUID(), E2 = randomUUID();          // E1: la del cliente uno; E2: la del cliente dos
const USU_SUPER = randomUUID();                       // superadministrador de TC: si a él no se le enseña, a nadie
let C1 = 0, C2 = 0;                                   // C1 en el piloto; C2 fuera
const M = (x: string) => `P${x}${suf}`;
const asis: number[] = [];

async function crear(campos: Record<string, unknown>): Promise<number> {
  const cols = ["status", "priority", '"customerName"', '"customerPhone"', "address", '"trackingToken"', '"createdAtMs"', '"updatedAtMs"'];
  const vals: unknown[] = ["pendiente", "normal", "Prueba piloto", "000", "Calle", `pil-${suf}-${asis.length}`, Date.now(), Date.now()];
  for (const [k, v] of Object.entries(campos)) { cols.push(`"${k}"`); vals.push(v); }
  const r = await db.query(`INSERT INTO roadside_assistances (${cols.join(",")}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, vals);
  asis.push(Number(r.rows[0].id));
  return Number(r.rows[0].id);
}
const vinculo = async (id: number, rol: string) => (await V.leerVinculos(id)).find((x) => x.rol === rol);
const enCola = async (id: number) => (await db.query(`SELECT * FROM asistencia_tc_vinculos_cola WHERE assistance_id = $1`, [id])).rows[0];
const piloto = (valor: string | undefined) => {
  if (valor === undefined) delete process.env.TC_VINCULO_CLIENTES; else process.env.TC_VINCULO_CLIENTES = valor;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON de respuesta en una prueba
type Json = any;
async function api(ruta: string, opts: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${base}${ruta}`, {
    method: opts.method ?? "GET",
    headers: { "Content-Type": "application/json", "x-como": JSON.stringify({ userId: USU_SUPER, esAdmin: true }) },
    body: opts.body != null ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Json };
}

describe("F1-1 · piloto: lectura de TC_VINCULO_CLIENTES", () => {
  // La función es pura, pero el módulo abre la base al importarse: va con las de base.
  it.skipIf(!RUN)("vacía = todas; lista válida; mal formada = ninguna", async () => {
    const { pilotoVinculos, dentroDelPiloto } = await import("./vinculoEmpresa.ts");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(pilotoVinculos({})).toEqual({ activo: false });
      expect(pilotoVinculos({ TC_VINCULO_CLIENTES: "   " })).toEqual({ activo: false });
      const ok = pilotoVinculos({ TC_VINCULO_CLIENTES: " 12, 7 ,12" });
      expect(ok).toMatchObject({ activo: true, valido: true });
      expect([...(ok as { clientes: ReadonlySet<number> }).clientes].sort()).toEqual([12, 7].sort());
      expect(dentroDelPiloto(null, 7, ok)).toBe(true);
      expect(dentroDelPiloto(3, null, ok)).toBe(false);
      expect(dentroDelPiloto(3, 4, { activo: false })).toBe(true);
      for (const malo of ["12,abc", "1.5", "-3", "0", ",", "12;13", "1e3", "99999999999"]) {
        const p = pilotoVinculos({ TC_VINCULO_CLIENTES: malo });
        expect(p, malo).toMatchObject({ activo: true, valido: false });
        expect(dentroDelPiloto(12, 12, p), malo).toBe(false);
      }
      expect(error).toHaveBeenCalled();
      expect(String(error.mock.calls[0][0])).toContain("TC_VINCULO_CLIENTES mal formada");
    } finally { error.mockRestore(); }
  });
});

describe.skipIf(!RUN)("F1-1 · piloto por cliente", () => {
  beforeAll(async () => {
    process.env.TC_VINCULO_EMPRESA = "1";
    piloto(undefined);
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
    `);
    V = await import("./vinculoEmpresa.ts");
    await V.initVinculos();
    await db.query(`INSERT INTO tc_empresas (id, nombre) VALUES ($1, 'EMPRESA PILOTO'), ($2, 'EMPRESA AJENA')`, [E1, E2]);
    for (const [m, e] of [[M("T1"), E1], [M("T1B"), E1], [M("T2"), E2], [M("T2B"), E2]] as const) {
      await db.query(`INSERT INTO tc_vehiculos (empresa_id, matricula, marca, modelo) VALUES ($1, $2, 'MAN', 'TGX')`, [e, m]);
    }
    await db.query(`INSERT INTO tc_usuarios (id, rol, es_superadmin) VALUES ($1, 'administrador', true)`, [USU_SUPER]);
    const now = Date.now();
    for (const n of ["uno", "dos"]) {
      const r = await db.query(`INSERT INTO connect_clients (uuid, name, "createdAtMs", "updatedAtMs") VALUES ($1, $2, $3, $3) RETURNING id`,
        [randomUUID(), `Cliente piloto ${n} ${suf}`, now]);
      if (n === "uno") C1 = Number(r.rows[0].id); else C2 = Number(r.rows[0].id);
    }
    // Cada cliente con su empresa: así un vínculo fuera del piloto SÍ tendría datos que revelar.
    await db.query(`INSERT INTO integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, metadata, created_at_ms, updated_at_ms)
                    VALUES ('assist', 'customer', 'tyrecontrol', $1, $2, '{}', $5, $5), ('assist', 'customer', 'tyrecontrol', $3, $4, '{}', $5, $5)`,
    [E1, String(C1), E2, String(C2), now]);

    const { createVinculosRouter } = await import("./routerVinculos.ts");
    const app = express();
    app.use("/api/tyrecontrol", createVinculosRouter({
      guarda: (_req, _res, next) => next(),
      usuario: async (req) => {
        const c = JSON.parse(String(req.headers["x-como"] ?? "null"));
        return c ? { userId: c.userId ?? null, username: "prueba", esAdmin: c.esAdmin === true, tallerId: null } : null;
      },
    }));
    servidor = app.listen(0);
    await new Promise<void>((ok) => servidor.once("listening", () => ok()));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  }, 90_000);

  afterEach(() => piloto(undefined));

  afterAll(async () => {
    if (!RUN) return;
    piloto(undefined);
    servidor?.close();
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [asis]).catch(() => {});
    await db.query(`DELETE FROM asistencia_tc_vinculos_cola WHERE assistance_id = ANY($1)`, [asis]).catch(() => {});
    await db.query(`DELETE FROM integration_mappings WHERE mobilink_id = ANY($1)`, [[String(C1), String(C2)]]).catch(() => {});
    await db.query(`DELETE FROM tc_vehiculos WHERE empresa_id = ANY($1)`, [[E1, E2]]).catch(() => {});
  });

  it("sin piloto (variable vacía o ausente): se procesan todas, como siempre", async () => {
    for (const valor of [undefined, ""]) {
      piloto(valor);
      const a = await crear({ plate: M("T1"), solicitanteClienteId: C1 });
      const b = await crear({ plate: M("T2"), solicitanteClienteId: C2 });
      await V.procesarCola(500);
      expect(await vinculo(a, "tractora")).toMatchObject({ estado: "VINCULADO_AUTO", tc_empresa_id: E1 });
      expect(await vinculo(b, "tractora")).toMatchObject({ estado: "VINCULADO_AUTO", tc_empresa_id: E2 });
      expect(await enCola(a)).toBeUndefined();
      expect(await enCola(b)).toBeUndefined();
    }
  });

  it("con piloto: la asistencia del cliente piloto se vincula (por solicitante o por facturación)", async () => {
    piloto(` ${C1} `);
    const sol = await crear({ plate: M("T1"), solicitanteClienteId: C1 });
    const fac = await crear({ plate: M("T1"), solicitanteClienteId: C2, clienteFacturacionId: C1 });
    await V.procesarCola(500);
    expect(await vinculo(sol, "tractora")).toMatchObject({ estado: "VINCULADO_AUTO", tc_empresa_id: E1, permiso_origen: "solicitante" });
    expect(await vinculo(fac, "tractora")).toMatchObject({ estado: "VINCULADO_AUTO", tc_empresa_id: E1, permiso_origen: "facturacion" });
  });

  it("fuera del piloto: no crea vínculos, su entrada sale de la cola y los vínculos de antes no se tocan", async () => {
    piloto(String(C1));
    const nueva = await crear({ plate: M("T2"), solicitanteClienteId: C2 });
    expect(await enCola(nueva)).toBeTruthy();
    await V.procesarCola(500);
    expect(await enCola(nueva)).toBeUndefined();
    expect(await V.leerVinculos(nueva)).toEqual([]);
    const audNueva = await db.query(`SELECT 1 FROM app_auditoria WHERE entidad = 'roadside_assistance_tc' AND entidad_id LIKE $1`, [`${nueva}:%`]);
    expect(audNueva.rows).toHaveLength(0);

    // Vinculada antes de encender el piloto: al corregirle la matrícula ya no se recalcula.
    piloto(undefined);
    const vieja = await crear({ plate: M("T2"), solicitanteClienteId: C2 });
    await V.procesarCola(500);
    const antes = await vinculo(vieja, "tractora");
    expect(antes).toMatchObject({ estado: "VINCULADO_AUTO", matricula: M("T2") });
    piloto(String(C1));
    await db.query(`UPDATE roadside_assistances SET plate = $2 WHERE id = $1`, [vieja, M("T2B")]);
    expect(await enCola(vieja)).toBeTruthy();
    await V.procesarCola(500);
    expect(await enCola(vieja)).toBeUndefined();
    expect(await vinculo(vieja, "tractora")).toEqual(antes);
  });

  it("una edición que la mete en el piloto la procesa con normalidad", async () => {
    piloto(String(C1));
    const id = await crear({ plate: M("T1B"), solicitanteClienteId: C2 });
    await V.procesarCola(500);
    expect(await V.leerVinculos(id)).toEqual([]);
    await db.query(`UPDATE roadside_assistances SET "clienteFacturacionId" = $2 WHERE id = $1`, [id, C1]);
    expect(await enCola(id)).toBeTruthy();
    await V.procesarCola(500);
    expect(await vinculo(id, "tractora")).toMatchObject({ estado: "VINCULADO_AUTO", tc_empresa_id: E1, permiso_origen: "facturacion" });
  });

  it("HTTP fuera del piloto: las lecturas no revelan nada y lo que cambia algo da 409 fuera_de_piloto", async () => {
    // Con vínculo guardado de antes (y datos de TC detrás), para ver que no se escapa.
    piloto(undefined);
    const id = await crear({ plate: M("T2"), plateRemolque: M("T1"), solicitanteClienteId: C2 });
    await V.procesarCola(500);
    expect(await vinculo(id, "tractora")).toMatchObject({ estado: "VINCULADO_AUTO" });
    const antes = await V.leerVinculos(id);
    piloto(String(C1));

    const g = await api(`/api/tyrecontrol/asistencias/${id}/vinculos`);
    expect([g.status, g.body]).toEqual([200, { fueraDePiloto: true, vinculos: [], clientes: [] }]);
    for (const rol of ["tractora", "remolque"]) {
      const c = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/${rol}/candidatos`);
      expect([c.status, c.body]).toEqual([200, { fueraDePiloto: true, matricula: null, candidatos: [] }]);
    }
    const tcId = (await db.query(`SELECT id FROM tc_vehiculos WHERE matricula = $1`, [M("T1")])).rows[0].id;
    const put = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/remolque`, { method: "PUT", body: { tcVehiculoId: tcId, matricula: M("T1") } });
    const del = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/tractora`, { method: "DELETE", body: { motivo: "prueba", matricula: M("T2") } });
    const rec = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/recalcular`, { method: "POST" });
    for (const r of [put, del, rec]) expect([r.status, r.body]).toEqual([409, { error: "fuera_de_piloto" }]);
    // Ni con un rol inventado se distingue nada más.
    const rolMalo = await api(`/api/tyrecontrol/asistencias/${id}/vinculos/rueda`, { method: "PUT", body: {} });
    expect([rolMalo.status, rolMalo.body]).toEqual([409, { error: "fuera_de_piloto" }]);
    expect(await V.leerVinculos(id)).toEqual(antes);

    // Dentro del piloto, la misma ruta sigue funcionando.
    const dentro = await crear({ plate: M("T1"), solicitanteClienteId: C1 });
    await V.procesarCola(500);
    const gd = await api(`/api/tyrecontrol/asistencias/${dentro}/vinculos`);
    expect(gd.status).toBe(200);
    expect(gd.body.fueraDePiloto).toBeUndefined();
    expect(gd.body.vinculos[0]).toMatchObject({ rol: "tractora", estado: "VINCULADO_AUTO", empresa: "EMPRESA PILOTO" });
  });

  it("GET /vinculos/cola dice si hay piloto y cuántos clientes, sin ids", async () => {
    piloto(undefined);
    expect((await api(`/api/tyrecontrol/vinculos/cola`)).body.piloto).toEqual({ activo: false, valido: true, clientes: 0 });
    piloto(`${C1},${C2}`);
    const r = await api(`/api/tyrecontrol/vinculos/cola`);
    expect(r.body.piloto).toEqual({ activo: true, valido: true, clientes: 2 });
    expect(JSON.stringify(r.body)).not.toContain(String(C1));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      piloto(`${C1},x${suf}`);
      expect((await api(`/api/tyrecontrol/vinculos/cola`)).body.piloto).toEqual({ activo: true, valido: false, clientes: 0 });
    } finally { error.mockRestore(); }
  });

  it("la migración versionada es reejecutable y deja lo mismo que initVinculos()", async () => {
    const huella = async () => {
      const f = (await db.query(`SELECT proname, prosrc FROM pg_proc
        WHERE proname IN ('asistencia_tc_vinculos_apuntar', 'asistencia_tc_vinculos_por_cliente') ORDER BY 1`)).rows;
      const t = (await db.query(`SELECT tgname, pg_get_triggerdef(oid) AS def FROM pg_trigger
        WHERE tgname IN ('trg_asistencia_tc_vinculos_apuntar', 'trg_asistencia_tc_vinculos_por_cliente') ORDER BY 1`)).rows;
      const c = (await db.query(`SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_name IN ('asistencia_tc_vinculos', 'asistencia_tc_vinculos_cola') ORDER BY 1, 2`)).rows;
      const i = (await db.query(`SELECT indexname, indexdef FROM pg_indexes
        WHERE tablename IN ('asistencia_tc_vinculos', 'asistencia_tc_vinculos_cola') ORDER BY 1`)).rows;
      const r = (await db.query(`SELECT relname, relrowsecurity FROM pg_class
        WHERE relname IN ('asistencia_tc_vinculos', 'asistencia_tc_vinculos_cola') ORDER BY 1`)).rows;
      return { f, t, c, i, r };
    };
    await V.initVinculos();
    const esperado = await huella();
    expect(esperado.f).toHaveLength(2);
    expect(esperado.t).toHaveLength(2);
    const { readFile } = await import("node:fs/promises");
    const sql = await readFile(new URL("../../supabase/migrations/assist_tc_vinculos_f1_1.sql", import.meta.url), "utf8");
    await db.query(sql);
    await db.query(sql);
    expect(await huella()).toEqual(esperado);
  });

  it("valor mal formado: no se procesa nada (ni del cliente piloto), se avisa, y al corregirlo se procesa", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      piloto(`${C1},abc${suf}`);
      const id = await crear({ plate: M("T1"), solicitanteClienteId: C1 });
      expect(await V.procesarCola(500)).toBe(0);
      expect(await V.leerVinculos(id)).toEqual([]);
      // La entrada se queda esperando a que se corrija la variable.
      expect(await enCola(id)).toBeTruthy();
      expect(error.mock.calls.map((x) => String(x[0])).join(" ")).toContain("TC_VINCULO_CLIENTES mal formada");
      // Y las rutas, cerradas como fuera del piloto.
      expect((await api(`/api/tyrecontrol/asistencias/${id}/vinculos`)).body).toEqual({ fueraDePiloto: true, vinculos: [], clientes: [] });

      piloto(String(C1));
      await V.procesarCola(500);
      expect(await vinculo(id, "tractora")).toMatchObject({ estado: "VINCULADO_AUTO", tc_empresa_id: E1 });
    } finally { error.mockRestore(); }
  });
});
