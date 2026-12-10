/**
 * F2-1 · Plano real de ruedas, contra PostgreSQL y por HTTP.
 *
 * TyreControl se simula con tablas `tc_*` SINTÉTICAS en la base de pruebas, y
 * el cliente de Supabase con un adaptador mínimo que traduce las consultas de
 * `planoTc`, `estadoDeVehiculo` y `cargarVehiculo` a SQL sobre esas tablas:
 * así se prueba el camino real (vínculo → vehículo → plano → estado → fusión).
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";

import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

/* ── Supabase → SQL (solo lo que usan las lecturas de este flujo) ───────── */

/** Parte por comas de primer nivel (respeta los paréntesis de los embebidos). */
function columnas(sel: string): string[] {
  const out: string[] = []; let nivel = 0; let actual = "";
  for (const ch of sel) {
    if (ch === "(") nivel++;
    if (ch === ")") nivel--;
    if (ch === "," && nivel === 0) { out.push(actual.trim()); actual = ""; } else actual += ch;
  }
  if (actual.trim()) out.push(actual.trim());
  return out;
}
const SEGURO = /^[a-z_][a-z0-9_]*$/;
function traducir(sel: string): string {
  return columnas(sel).map((c) => {
    const emb = c.match(/^(\w+):(\w+)\((.*)\)$/);
    if (emb) {
      const [, alias, tabla, cols] = emb;
      const lista = columnas(cols).filter((x) => SEGURO.test(x)).join(", ");
      return `(SELECT row_to_json(s) FROM (SELECT ${lista} FROM ${tabla} WHERE id = t.${alias}_id) s) AS ${alias}`;
    }
    if (!SEGURO.test(c)) throw new Error(`columna no admitida en la prueba: ${c}`);
    return `t.${c}`;
  }).join(", ");
}

vi.mock("../supabase.ts", () => {
  function from(tabla: string) {
    let sel = "*"; const donde: string[] = []; const vals: unknown[] = []; let orden = ""; let limite = "";
    const correr = async () => {
      const pg = (await import("../db.ts")).default;
      const sql = `SELECT ${sel === "*" ? "t.*" : traducir(sel)} FROM ${tabla} t ${donde.length ? `WHERE ${donde.join(" AND ")}` : ""} ${orden} ${limite}`;
      try { return { data: (await pg.query(sql, vals)).rows, error: null }; } catch (e) { return { data: null, error: { message: (e as Error).message } }; }
    };
    const api = {
      select: (s: string) => { sel = s; return api; },
      eq: (c: string, v: unknown) => { vals.push(String(v)); donde.push(`t.${c}::text = $${vals.length}`); return api; },
      in: (c: string, v: unknown[]) => { vals.push(v.map(String)); donde.push(`t.${c}::text = ANY($${vals.length}::text[])`); return api; },
      order: (c: string, o?: { ascending?: boolean }) => { orden = `ORDER BY t.${c} ${o?.ascending === false ? "DESC" : "ASC"}`; return api; },
      limit: (n: number) => { limite = `LIMIT ${Number(n)}`; return correr(); },
      maybeSingle: async () => { const r = await correr(); return { data: r.data?.[0] ?? null, error: r.error }; },
      then: (ok: (x: unknown) => unknown, ko?: (e: unknown) => unknown) => correr().then(ok, ko),
    };
    return api;
  }
  return { supabase: { from }, supabaseAnonAuth: {}, SUPABASE_STORAGE_BUCKET: "avatars", SUPABASE_ROADSIDE_BUCKET: "roadside" };
});

let db: typeof import("../db.ts").default;
let servidor: Server;
let base = "";
let servidorApagado: Server;
let baseApagado = "";

const suf = String(process.hrtime.bigint()).slice(-7);
const E1 = randomUUID(), E2 = randomUUID();          // E1: la del cliente; E2: otra empresa
const USU_E2 = randomUUID();                          // usuario de TC con permiso sobre E2
const TIPO_TRACTORA = randomUUID(), TIPO_REMOLQUE = randomUUID(), TIPO_SIN_POS = randomUUID();
const VT = randomUUID(), VR = randomUUID(), VS = randomUUID();
const TALLER = 7_700_000 + Number(suf.slice(-4));
const TECNICO = `Técnico ruedas ${suf}`;
let C1 = 0;
const asis: number[] = [];
let ID = 0;          // tractora (E1, dentro) + remolque (E2, fuera, por oficina)
let ID_SIN_POS = 0;  // tractora con un tipo sin posiciones en TC

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON de respuesta en una prueba
type Json = any;
type Como = { userId?: string | null; esAdmin?: boolean; tallerId?: number | null; tecnico?: string } | null;
async function api(b: string, ruta: string, como: Como) {
  const res = await fetch(`${b}${ruta}`, { headers: { "x-como": JSON.stringify(como) } });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Json };
}

async function crearAsistencia(campos: Record<string, unknown>): Promise<number> {
  const cols = ["status", "priority", '"customerName"', '"customerPhone"', "address", '"trackingToken"', '"createdAtMs"', '"updatedAtMs"'];
  const vals: unknown[] = ["pendiente", "normal", "Prueba ruedas", "000", "Calle", `rue-${suf}-${asis.length}`, Date.now(), Date.now()];
  for (const [k, v] of Object.entries(campos)) { cols.push(`"${k}"`); vals.push(v); }
  const r = await db.query(`INSERT INTO roadside_assistances (${cols.join(",")}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, vals);
  asis.push(Number(r.rows[0].id));
  return Number(r.rows[0].id);
}
async function vincular(id: number, rol: string, matricula: string, estado: string, vehiculo: string, empresa: string) {
  await db.query(`DELETE FROM asistencia_tc_vinculos WHERE assistance_id = $1 AND rol = $2`, [id, rol]);
  await db.query(
    `INSERT INTO asistencia_tc_vinculos (assistance_id, rol, matricula, estado, tc_vehiculo_id, tc_empresa_id, permiso_origen, created_at_ms, updated_at_ms)
     VALUES ($1, $2, $3, $4, $5, $6, 'oficina', $7, $7)`, [id, rol, matricula, estado, vehiculo, empresa, Date.now()]);
}

describe.skipIf(!RUN)("F2-1 · plano real de ruedas", () => {
  beforeAll(async () => {
    process.env.TC_VINCULO_EMPRESA = "1";
    db = (await import("../db.ts")).default;
    const { initDb } = await import("../db.ts");
    const { initAuditoria } = await import("../core/auditoriaSchema.ts");
    const { initConnect } = await import("../connect/schema.ts");
    const { initIntegrationHub } = await import("../integration-hub/index.ts");
    await initDb(); await initAuditoria(); await initConnect(); await initIntegrationHub();
    // TyreControl sintético (en la base real ya existe). Otras pruebas crean
    // versiones más simples de algunas tablas: se completan con lo que se usa.
    await db.query(`
      CREATE TABLE IF NOT EXISTS tc_empresas (id uuid PRIMARY KEY);
      ALTER TABLE tc_empresas ADD COLUMN IF NOT EXISTS nombre text;
      CREATE TABLE IF NOT EXISTS tc_vehiculos (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      ALTER TABLE tc_vehiculos ADD COLUMN IF NOT EXISTS empresa_id uuid, ADD COLUMN IF NOT EXISTS matricula text,
        ADD COLUMN IF NOT EXISTS marca text, ADD COLUMN IF NOT EXISTS modelo text, ADD COLUMN IF NOT EXISTS tipo_vehiculo_id uuid,
        ADD COLUMN IF NOT EXISTS activo boolean DEFAULT true, ADD COLUMN IF NOT EXISTS km_actual double precision,
        ADD COLUMN IF NOT EXISTS origen_km text, ADD COLUMN IF NOT EXISTS updated_at timestamptz, ADD COLUMN IF NOT EXISTS config_ejes_id uuid;
      CREATE TABLE IF NOT EXISTS tc_usuarios (id uuid PRIMARY KEY);
      ALTER TABLE tc_usuarios ADD COLUMN IF NOT EXISTS empresa_id uuid, ADD COLUMN IF NOT EXISTS rol text,
        ADD COLUMN IF NOT EXISTS activo boolean DEFAULT true, ADD COLUMN IF NOT EXISTS es_superadmin boolean DEFAULT false;
      CREATE TABLE IF NOT EXISTS tc_operador_empresas (usuario_id uuid, empresa_id uuid);
      CREATE TABLE IF NOT EXISTS tc_tipos_vehiculo (id uuid PRIMARY KEY, nombre text, configuracion_ejes text, imagen_chasis_url text, activo boolean DEFAULT true);
      CREATE TABLE IF NOT EXISTS tc_config_ejes (id uuid PRIMARY KEY, imagen_chasis_url text);
      CREATE TABLE IF NOT EXISTS tc_posiciones_vehiculo (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tipo_vehiculo_id uuid,
        codigo_posicion text, nombre text, eje int, lado text, interior_exterior text, orden_visual int, activo boolean DEFAULT true,
        pos_x double precision, pos_y double precision, pos_w double precision, pos_h double precision);
      CREATE TABLE IF NOT EXISTS tc_neumaticos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), marca text, modelo text, medida text,
        dot text, numero_serie text, rfid_epc text, estado text, profundidad_actual_mm double precision, reesculturado boolean, girado_en_llanta boolean);
      CREATE TABLE IF NOT EXISTS tc_montajes_actuales (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vehiculo_id uuid, posicion_id uuid,
        neumatico_id uuid, fecha_montaje text, km_montaje double precision);
      CREATE TABLE IF NOT EXISTS tc_vehiculo_ejes (vehiculo_id uuid, eje int, ruedas int, medida_id uuid, tipo_llanta_id uuid);
      CREATE TABLE IF NOT EXISTS tc_cat_medidas_neumatico (id uuid PRIMARY KEY, nombre text);
      CREATE TABLE IF NOT EXISTS revisiones_vehiculo (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vehiculo_id uuid, fecha_revision text,
        km_vehiculo double precision, estado_revision text);
      CREATE TABLE IF NOT EXISTS revisiones_neumaticos_detalle (revision_id uuid, posicion_id uuid, profundidad_mm double precision,
        presion_bar double precision, estado_visual text, alerta_generada boolean, no_accesible boolean, neumatico_ausente boolean, foto_url text);
    `);
    const V = await import("./vinculoEmpresa.ts");
    await V.initVinculos();

    await db.query(`INSERT INTO tc_empresas (id, nombre) VALUES ($1, 'FLOTA UNO'), ($2, 'FLOTA DOS')`, [E1, E2]);
    await db.query(`INSERT INTO tc_usuarios (id, empresa_id, rol) VALUES ($1, $2, 'operador')`, [USU_E2, E2]);
    await db.query(`INSERT INTO tc_tipos_vehiculo (id, nombre, configuracion_ejes, imagen_chasis_url) VALUES
      ($1, 'Tractora 4x2', '2x4', 'https://img.invalid/tractora.png'),
      ($2, 'Semirremolque 3 ejes', '2x2x2', NULL),
      ($3, 'Tipo sin plano', '2x2', NULL)`, [TIPO_TRACTORA, TIPO_REMOLQUE, TIPO_SIN_POS]);
    // Tractora calibrada; remolque SIN coordenadas (sale de la configuración).
    const posT = [["E1_IZQ", 1, "izq", null, 7, 10], ["E1_DER", 1, "der", null, 79, 10],
      ["E2_IZQ_EXT", 2, "izq", "ext", 0, 76], ["E2_IZQ_INT", 2, "izq", "int", 14, 76],
      ["E2_DER_INT", 2, "der", "int", 72, 76], ["E2_DER_EXT", 2, "der", "ext", 86, 76]] as const;
    const idPos: Record<string, string> = {};
    for (const [i, [c, eje, lado, ie, x, y]] of posT.entries()) {
      const r = await db.query(`INSERT INTO tc_posiciones_vehiculo (tipo_vehiculo_id, codigo_posicion, nombre, eje, lado, interior_exterior, orden_visual, pos_x, pos_y, pos_w, pos_h)
        VALUES ($1,$2,$2,$3,$4,$5,$6,$7,$8,14,14) RETURNING id`, [TIPO_TRACTORA, c, eje, lado, ie, i + 1, x, y]);
      idPos[`T-${c}`] = String(r.rows[0].id);
    }
    for (const [i, c] of ["E1_IZQ", "E1_DER", "E2_IZQ", "E2_DER", "E3_IZQ", "E3_DER"].entries()) {
      const r = await db.query(`INSERT INTO tc_posiciones_vehiculo (tipo_vehiculo_id, codigo_posicion, nombre, eje, lado, orden_visual)
        VALUES ($1,$2,$2,$3,$4,$5) RETURNING id`, [TIPO_REMOLQUE, c, Number(c[1]), c.includes("IZQ") ? "izq" : "der", i + 1]);
      idPos[`R-${c}`] = String(r.rows[0].id);
    }
    await db.query(`INSERT INTO tc_vehiculos (id, empresa_id, matricula, marca, modelo, tipo_vehiculo_id) VALUES
      ($1, $2, $3, 'Volvo', 'FH', $4), ($5, $6, $7, 'Lecitrailer', NULL, $8), ($9, $2, $10, 'MAN', 'TGX', $11)`,
    [VT, E1, `T${suf}`, TIPO_TRACTORA, VR, E2, `R${suf}`, TIPO_REMOLQUE, VS, `S${suf}`, TIPO_SIN_POS]);

    const montar = async (veh: string, pos: string, marca: string, mm: number) => {
      const n = await db.query(`INSERT INTO tc_neumaticos (marca, modelo, medida, dot, numero_serie, rfid_epc, estado, profundidad_actual_mm)
        VALUES ($1, 'KMAX', '315/70R22.5', '2423', $2, 'E2801160', 'montado', $3) RETURNING id`, [marca, `SER-${marca}`, mm]);
      await db.query(`INSERT INTO tc_montajes_actuales (vehiculo_id, posicion_id, neumatico_id) VALUES ($1, $2, $3)`, [veh, pos, n.rows[0].id]);
    };
    await montar(VT, idPos["T-E1_IZQ"], "Goodyear", 6.5);
    await montar(VT, idPos["T-E2_IZQ_INT"], "Michelin", 2.4);
    await montar(VR, idPos["R-E2_IZQ"], "Hankook", 4.1);
    const rev = await db.query(`INSERT INTO revisiones_vehiculo (vehiculo_id, fecha_revision, estado_revision) VALUES ($1, '2026-12-02', 'completada') RETURNING id`, [VT]);
    await db.query(`INSERT INTO revisiones_neumaticos_detalle (revision_id, posicion_id, profundidad_mm, presion_bar, alerta_generada)
      VALUES ($1, $2, 6.1, 8.5, true)`, [rev.rows[0].id, idPos["T-E1_IZQ"]]);

    const now = Date.now();
    C1 = Number((await db.query(`INSERT INTO connect_clients (uuid, name, "createdAtMs", "updatedAtMs") VALUES ($1, $2, $3, $3) RETURNING id`,
      [randomUUID(), `Cliente ruedas ${suf}`, now])).rows[0].id);
    await db.query(`INSERT INTO integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, metadata, created_at_ms, updated_at_ms)
                    VALUES ('assist', 'customer', 'tyrecontrol', $1, $2, '{}', $3, $3)`, [E1, String(C1), now]);

    ID = await crearAsistencia({ plate: `T${suf}`, plateRemolque: `R${suf}`, solicitanteClienteId: C1, tallerId: TALLER, assignedTechName: TECNICO });
    await vincular(ID, "tractora", `T${suf}`, "VINCULADO_AUTO", VT, E1);
    await vincular(ID, "remolque", `R${suf}`, "VINCULADO_OFICINA", VR, E2);
    ID_SIN_POS = await crearAsistencia({ plate: `S${suf}`, solicitanteClienteId: C1, assignedTechName: TECNICO });
    await vincular(ID_SIN_POS, "tractora", `S${suf}`, "VINCULADO_AUTO", VS, E1);

    const { montarRuedas } = await import("./routerRuedas.ts");
    const deps = {
      guardaPanel: ((_req, _res, next) => next()) as express.RequestHandler,
      usuario: async (req: express.Request) => {
        const c = JSON.parse(String(req.headers["x-como"] ?? "null"));
        return c ? { userId: c.userId ?? null, esAdmin: c.esAdmin === true, tallerId: c.tallerId ?? null } : null;
      },
      guardaOperador: ((req, res, next) => {
        const c = JSON.parse(String(req.headers["x-como"] ?? "null"));
        if (!c?.tecnico) return res.status(401).json({ error: "Operario no autorizado" });
        (req as express.Request & { roadsideOperator?: unknown }).roadsideOperator = { techName: c.tecnico };
        next();
      }) as express.RequestHandler,
    };
    const app = express();
    expect(montarRuedas(app, deps, { TC_VINCULO_EMPRESA: "1", TC_RUEDAS: "1" })).toBe(true);
    servidor = app.listen(0);
    await new Promise<void>((ok) => servidor.once("listening", () => ok()));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;

    // La misma app con la llave TC_RUEDAS apagada.
    const apagada = express();
    expect(montarRuedas(apagada, deps, { TC_VINCULO_EMPRESA: "1" })).toBe(false);
    servidorApagado = apagada.listen(0);
    await new Promise<void>((ok) => servidorApagado.once("listening", () => ok()));
    baseApagado = `http://127.0.0.1:${(servidorApagado.address() as AddressInfo).port}`;
  }, 90_000);

  afterAll(async () => {
    if (!RUN) return;
    servidor?.close(); servidorApagado?.close();
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [asis]).catch(() => {});
    await db.query(`DELETE FROM integration_mappings WHERE mobilink_id = $1`, [String(C1)]).catch(() => {});
    await db.query(`DELETE FROM tc_montajes_actuales WHERE vehiculo_id = ANY($1)`, [[VT, VR, VS]]).catch(() => {});
    await db.query(`DELETE FROM tc_vehiculos WHERE id = ANY($1)`, [[VT, VR, VS]]).catch(() => {});
    await db.query(`DELETE FROM tc_posiciones_vehiculo WHERE tipo_vehiculo_id = ANY($1)`, [[TIPO_TRACTORA, TIPO_REMOLQUE, TIPO_SIN_POS]]).catch(() => {});
    await db.query(`DELETE FROM tc_tipos_vehiculo WHERE id = ANY($1)`, [[TIPO_TRACTORA, TIPO_REMOLQUE, TIPO_SIN_POS]]).catch(() => {});
    await db.query(`DELETE FROM tc_usuarios WHERE id = $1`, [USU_E2]).catch(() => {});
    await db.query(`DELETE FROM tc_empresas WHERE id = ANY($1)`, [[E1, E2]]).catch(() => {});
  });

  it("con TC_RUEDAS apagada las rutas no existen", async () => {
    expect((await api(baseApagado, `/api/tyrecontrol/asistencias/${ID}/ruedas`, { esAdmin: true })).status).toBe(404);
    expect((await api(baseApagado, `/api/roadside-operator/assistances/${ID}/ruedas`, { tecnico: TECNICO })).status).toBe(404);
  });

  it("panel: la tractora del ámbito con su plano calibrado y lo montado en cada posición", async () => {
    const { status, body } = await api(base, `/api/tyrecontrol/asistencias/${ID}/ruedas`, { esAdmin: true });
    expect(status).toBe(200);
    expect(body.operaciones).toEqual([]);
    const t = body.vehiculos.find((v: Json) => v.rol === "tractora");
    expect(t.vinculo).toEqual({ estado: "VINCULADO_AUTO", restringido: false });
    expect(t.vehiculo).toMatchObject({ marca: "Volvo", modelo: "FH" });
    expect(t.plano).toMatchObject({ imagenUrl: "https://img.invalid/tractora.png", configuracion: "2x4", calibrado: true, cuadra: true, coordenadas: "tc" });
    expect(t.plano.posiciones).toHaveLength(6);
    const e1 = t.plano.posiciones.find((p: Json) => p.codigo === "E1_IZQ");
    expect(e1).toMatchObject({ x: 7, y: 10, eje: 1 });
    expect(e1.montajeActualId).toBeTruthy();
    expect(e1.neumatico).toMatchObject({ marca: "Goodyear", modelo: "KMAX", medida: "315/70R22.5", dot: "2423", serie: "SER-Goodyear", profActualMm: 6.5 });
    expect(e1.revision).toMatchObject({ profMm: 6.1, presionBar: 8.5, alerta: true, fecha: "2026-12-02" });
    expect(t.plano.posiciones.find((p: Json) => p.codigo === "E2_IZQ_INT").neumatico.profActualMm).toBe(2.4);
    expect(t.plano.posiciones.find((p: Json) => p.codigo === "E1_DER").neumatico).toBeNull();
  });

  it("panel: el remolque de una empresa fuera del ámbito aparece «vinculado» sin plano ni nada de TC", async () => {
    const { body } = await api(base, `/api/tyrecontrol/asistencias/${ID}/ruedas`, { esAdmin: true });
    const r = body.vehiculos.find((v: Json) => v.rol === "remolque");
    expect(r).toEqual({ rol: "remolque", matricula: `R${suf}`, vinculo: { estado: "VINCULADO_OFICINA", restringido: true }, vehiculo: null, plano: null });
    expect(JSON.stringify(body)).not.toContain("Hankook");
    expect(JSON.stringify(body)).not.toContain("FLOTA DOS");
  });

  it("panel: con permiso en TC sobre esa empresa, el remolque se ve, con el plano de la configuración", async () => {
    const { body } = await api(base, `/api/tyrecontrol/asistencias/${ID}/ruedas`, { userId: USU_E2, esAdmin: true });
    const r = body.vehiculos.find((v: Json) => v.rol === "remolque");
    expect(r.vinculo.restringido).toBe(false);
    expect(r.plano).toMatchObject({ configuracion: "2x2x2", calibrado: false, coordenadas: "configuracion", cuadra: true });
    expect(r.plano.posiciones.map((p: Json) => p.codigo)).toEqual(["E1_IZQ", "E1_DER", "E2_IZQ", "E2_DER", "E3_IZQ", "E3_DER"]);
    expect(r.plano.posiciones.find((p: Json) => p.codigo === "E2_IZQ").neumatico.marca).toBe("Hankook");
  });

  it("panel: un tipo sin posiciones en TC da el plano geométrico de su configuración", async () => {
    const { body } = await api(base, `/api/tyrecontrol/asistencias/${ID_SIN_POS}/ruedas`, { esAdmin: true });
    const t = body.vehiculos[0];
    expect(t.plano.posiciones.map((p: Json) => p.codigo)).toEqual(["E1_IZQ", "E1_DER", "E2_IZQ", "E2_DER"]); // «2x2»: dos ejes de rueda simple
    expect(t.plano.posiciones.every((p: Json) => p.neumatico === null && p.posicionId === null)).toBe(true);
  });

  it("panel: 404 si no se ve la asistencia (taller distinto) o no existe", async () => {
    expect((await api(base, `/api/tyrecontrol/asistencias/${ID}/ruedas`, { esAdmin: false, tallerId: TALLER + 1 })).status).toBe(404);
    expect((await api(base, `/api/tyrecontrol/asistencias/${ID}/ruedas`, { esAdmin: false, tallerId: TALLER })).status).toBe(200);
    expect((await api(base, `/api/tyrecontrol/asistencias/999999999/ruedas`, { esAdmin: true })).status).toBe(404);
  });

  it("panel: un vínculo pendiente o descartado no se pinta", async () => {
    await vincular(ID_SIN_POS, "tractora", `S${suf}`, "VINCULADO_AUTO", VS, E1);
    await db.query(`UPDATE asistencia_tc_vinculos SET estado = 'PENDIENTE_OFICINA', motivo = 'varias' WHERE assistance_id = $1`, [ID_SIN_POS]);
    const { body } = await api(base, `/api/tyrecontrol/asistencias/${ID_SIN_POS}/ruedas`, { esAdmin: true });
    expect(body.vehiculos).toEqual([]);
    await vincular(ID_SIN_POS, "tractora", `S${suf}`, "VINCULADO_AUTO", VS, E1);
  });

  it("técnico: solo la lista blanca de D3 y nada de la empresa", async () => {
    const { status, body } = await api(base, `/api/roadside-operator/assistances/${ID}/ruedas`, { tecnico: TECNICO });
    expect(status).toBe(200);
    const t = body.vehiculos.find((v: Json) => v.rol === "tractora");
    expect(Object.keys(t).sort()).toEqual(["matricula", "plano", "rol"]);
    const e1 = t.plano.posiciones.find((p: Json) => p.codigo === "E1_IZQ");
    expect(e1.neumatico).toEqual({ marca: "Goodyear", modelo: "KMAX", medida: "315/70R22.5", dot: "2423",
      identificacion: { serie: "SER-Goodyear", rfid: "E2801160" } });
    expect(e1.ultimaProfundidad).toEqual({ mm: 6.5, origen: "tc", fecha: null });
    const texto = JSON.stringify(body);
    for (const prohibido of ["FLOTA", E1, E2, VT, VR, "presion", "alerta", "montajeActualId", "posicionId", "8.5"]) {
      expect(texto).not.toContain(prohibido);
    }
    // El remolque es de una empresa fuera del ámbito: geometría, sin goma.
    const r = body.vehiculos.find((v: Json) => v.rol === "remolque");
    expect(r.plano.posiciones).toHaveLength(6);
    expect(r.plano.posiciones.every((p: Json) => p.neumatico === null && p.ultimaProfundidad === null)).toBe(true);
    expect(texto).not.toContain("Hankook");
  });

  it("técnico: 404 si la asistencia no es suya; 401 sin sesión de operario", async () => {
    expect((await api(base, `/api/roadside-operator/assistances/${ID}/ruedas`, { tecnico: "Otro técnico" })).status).toBe(404);
    expect((await api(base, `/api/roadside-operator/assistances/${ID}/ruedas`, null)).status).toBe(401);
  });
});
