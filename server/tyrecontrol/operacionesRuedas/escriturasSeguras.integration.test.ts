/**
 * Fase 2 · Unidad 7 — Escrituras seguras en TyreControl, contra PostgreSQL de
 * verdad y con las RPC REALES de `tyrecontrol_assist_escrituras_seguras_f2_7.sql`.
 *
 *   · TC vive en una base DESECHABLE propia (`tc_f27_*`), creada y borrada aquí,
 *     con el TC mínimo de `tcFixtureSql.ts` y la migración aplicada dos veces.
 *   · A) Las RPC, directamente: D1 (cada destino), D2 (identidad del entrante),
 *     D3 (atomicidad con fallos inyectados), idempotencia, doble envío,
 *     cambio concurrente de montaje y permisos.
 *   · B) La cola de Assist (base de pruebas habitual) de punta a punta: el
 *     conector REAL (con su puerta) habla con un cliente falso que ejecuta las
 *     RPC reales en la base de TC, como haría PostgREST.
 *
 * Ninguna prueba llama a TC ni a Supabase reales. Solo con RUN_DB_TESTS=1 y
 * DATABASE_URL a una base DESECHABLE (y permiso para CREATE DATABASE).
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DDL_TC_SINTETICO } from "../supabaseSobreSql.ts";
import { ddlTcPruebas, MIGRACION_F2_7 } from "./tcFixtureSql.ts";

vi.mock("../../supabase.ts", async () => (await import("../supabaseSobreSql.ts")).moduloSupabaseSobreSql());

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;
const suf = String(process.hrtime.bigint()).slice(-7);
const BASE_TC = `tc_f27_${suf}`;

/* ── TC: base propia y llamadas como las haría PostgREST ─────────────────── */
let tc: pg.Pool;
type Res = { ok: true; datos: any } | { ok: false; mensaje: string }; // eslint-disable-line @typescript-eslint/no-explicit-any

/** `select fn(p_a => $1, …)` en una transacción con `auth.uid()` = `uid`. */
async function rpcTc(nombre: string, args: Record<string, unknown>, uid: string): Promise<Res> {
  if (!/^[a-z_]+$/.test(nombre)) throw new Error("nombre de RPC no válido");
  const claves = Object.keys(args).filter((k) => /^p_[a-z_]+$/.test(k));
  const vals = claves.map((k) => (args[k] != null && typeof args[k] === "object" ? JSON.stringify(args[k]) : args[k]));
  const c = await tc.connect();
  try {
    await c.query("BEGIN");
    await c.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]);
    const r = await c.query(`select ${nombre}(${claves.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`, vals);
    await c.query("COMMIT");
    return { ok: true, datos: r.rows[0].r };
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    return { ok: false, mensaje: (e as Error).message };
  } finally {
    c.release();
  }
}

/* ── El cliente falso del conector: ejecuta las RPC reales en la base de TC ─ */
let rpcs: { rpc: string; args: Record<string, unknown> }[] = [];
/** Lo que pasa con la respuesta de una escritura: llega, o se pierde DESPUÉS de aplicarse en TC. */
let respuesta: "llega" | "se_pierde" = "llega";
let usuarioConector = "";
vi.mock("../sesion.ts", () => ({
  olvidarSesionTc: () => {},
  clienteTyreControl: async () => ({
    rpc: async (rpc: string, args: Record<string, unknown>) => {
      if (rpc !== "tc_assist_aplicacion") rpcs.push({ rpc, args });
      const r = await rpcTc(rpc, args, usuarioConector);
      if (rpc !== "tc_assist_aplicacion" && respuesta === "se_pierde") return { data: null, error: { message: "fetch failed" } };
      return r.ok ? { data: r.datos, error: null } : { data: null, error: { message: (r as { mensaje: string }).mensaje } };
    },
  }),
}));

/* ── Datos de TC ─────────────────────────────────────────────────────────── */
const E1 = randomUUID(), E2 = randomUUID(), CLI_ALM = randomUUID();
const OPER = randomUUID(), OPER_SIN_FUERA = randomUUID(), OPER_E2 = randomUUID();
const TIPO = randomUUID();
const VT = randomUUID(), VOTRO = randomUUID(), VE2 = randomUUID();
const PROD = randomUUID();
const POS = ["E1_IZQ", "E1_DER", "E2_IZQ_EXT", "E2_IZQ_INT", "E2_DER_INT", "E2_DER_EXT"];
const idPos: Record<string, string> = {};
const MEDIDA = "315/70 R22.5";
let nSerie = 0;
const serie = () => `S${suf}-${++nSerie}`;

type Montado = { montaje: string; neumatico: string };
/** Monta en TC una goma nueva (o la dada) en `veh`/`codigo`, quitando lo que hubiera. */
async function montarTc(veh: string, codigo: string, extra: Record<string, unknown> = {}, empresa = E1): Promise<Montado> {
  const pos = idPos[codigo];
  const prev = (await tc.query(`delete from tc_montajes_actuales where vehiculo_id = $1 and posicion_id = $2 returning neumatico_id`, [veh, pos])).rows[0];
  if (prev) await tc.query(`update tc_neumaticos set estado = 'almacen', vehiculo_id = null, posicion_id = null where id = $1`, [prev.neumatico_id]);
  const n = (await tc.query(
    `insert into tc_neumaticos (empresa_id, marca, medida, dot, numero_serie, rfid_epc, estado, vehiculo_id, posicion_id, control_individual, numero_interno)
     values ($1, $2, $3, $4, $5, $6, 'montado', $7, $8, true, $9) returning id`,
    [empresa, extra.marca ?? "Michelin", extra.medida ?? MEDIDA, extra.dot ?? "2423", extra.numero_serie ?? serie(), extra.rfid_epc ?? null,
     veh, pos, `NT-${suf}-${++nSerie}`])).rows[0].id;
  const m = (await tc.query(`insert into tc_montajes_actuales (empresa_id, vehiculo_id, neumatico_id, posicion_id) values ($1, $2, $3, $4) returning id`,
    [empresa, veh, n, pos])).rows[0].id;
  return { montaje: m, neumatico: n };
}
/** Una goma suelta (no montada) en TC. */
async function suelta(o: Record<string, unknown>): Promise<string> {
  return (await tc.query(
    `insert into tc_neumaticos (empresa_id, marca, medida, dot, numero_serie, rfid_epc, estado, activo, numero_interno)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [o.empresa ?? E1, o.marca ?? "Michelin", o.medida ?? MEDIDA, o.dot ?? null, o.numero_serie ?? null, o.rfid_epc ?? null,
     o.estado ?? "almacen", o.activo ?? true, `NT-${suf}-${++nSerie}`])).rows[0].id;
}
/** Foto de todo lo que una escritura de Assist puede tocar en TC. */
async function foto() {
  const q = async (sql: string) => (await tc.query(sql)).rows;
  return {
    neumaticos: await q(`select id, estado, vehiculo_id, posicion_id, activo, ubicacion_fisica, destino_previsto, numero_serie, rfid_epc from tc_neumaticos order by id`),
    montajes: await q(`select id, vehiculo_id, posicion_id, neumatico_id from tc_montajes_actuales order by id`),
    historial: await q(`select count(*)::int n from tc_historial_montajes`),
    operaciones: await q(`select count(*)::int n from operaciones_neumaticos`),
    autorizaciones: await q(`select count(*)::int n from autorizaciones_operaciones`),
    aplicaciones: await q(`select correlacion from tc_assist_aplicaciones order by correlacion`),
    stock: await q(`select count(*)::int n from movimientos_stock`),
  };
}
/** Stock de USADOS del producto según la función real de TC (Decisión 1: fichas en almacén). */
async function usados(): Promise<number> {
  const c = await tc.connect();
  try {
    await c.query("BEGIN");
    await c.query(`select set_config('request.jwt.claim.sub', $1, true)`, [OPER]);
    const x = (await c.query(`select usado from tc_stock_almacen_empresa($1) where producto_id = $2`, [E1, PROD])).rows[0];
    await c.query("COMMIT");
    return Number(x?.usado ?? 0);
  } finally { c.release(); }
}
const corr = () => `assist:f27:${suf}:${randomUUID().slice(0, 8)}`;
const RETIRADA = { p_estado_retirado: "desmontado", p_ubicacion_retirado: "taller", p_destino_previsto_retirado: null };
const ENTRANTE = { marca: "Michelin", medida: "315/70R22.5", dot: "2424" };
function sustituirFuera(m: Montado, c: string, entrante: Record<string, unknown> = ENTRANTE, extra: Record<string, unknown> = {}) {
  return {
    p_correlacion: c, p_montaje: m.montaje, p_vehiculo: VT, p_posicion: idPos.E1_IZQ, p_neumatico: m.neumatico,
    p_entrante: entrante, p_motivo: "Assist · stock del taller · condición nuevo", p_km: 100_000, p_motivo_desmontaje: "desgaste",
    ...RETIRADA, p_control_individual: null, p_obs: "Assist · prueba", ...extra,
  };
}
const codigo = (r: Res) => (r.ok ? "OK" : String((r as { mensaje: string }).mensaje).split(":")[0]);

describe.skipIf(!RUN)("F2 · unidad 7 · escrituras seguras en TC (RPC reales)", () => {
  let adm: pg.Client;

  beforeAll(async () => {
    adm = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await adm.connect();
    await adm.query(`drop database if exists ${BASE_TC}`);
    await adm.query(`create database ${BASE_TC}`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${BASE_TC}`;
    tc = new pg.Pool({ connectionString: url.toString(), max: 8 });
    await tc.query(ddlTcPruebas());
    const sql = readFileSync(MIGRACION_F2_7, "utf8");
    await tc.query(sql);
    await tc.query(sql);   // idempotente

    await tc.query(`insert into tc_empresas (id, nombre, cliente_almacen_id) values ($1, 'MOBILINK TEST', $3), ($2, 'PRUEBAS · OTRA', null)`, [E1, E2, CLI_ALM]);
    await tc.query(`insert into tc_usuarios (id, empresa_id, rol, puede_montar_fuera_almacen) values
      ($1, null, 'operador', true), ($2, null, 'operador', false), ($3, null, 'operador', true)`, [OPER, OPER_SIN_FUERA, OPER_E2]);
    await tc.query(`insert into tc_operador_empresas (usuario_id, empresa_id) values ($1, $4), ($2, $4), ($3, $5)`, [OPER, OPER_SIN_FUERA, OPER_E2, E1, E2]);
    await tc.query(`insert into tc_tipos_vehiculo (id, nombre) values ($1, 'Tractora')`, [TIPO]);
    for (const c of POS) idPos[c] = (await tc.query(`insert into tc_posiciones_vehiculo (tipo_vehiculo_id, codigo_posicion) values ($1, $2) returning id`, [TIPO, c])).rows[0].id;
    await tc.query(`insert into tc_vehiculos (id, empresa_id, matricula, tipo_vehiculo_id) values ($1, $4, $5, $7), ($2, $4, $6, $7), ($3, $8, 'E2-0001', $7)`,
      [VT, VOTRO, VE2, E1, `F7${suf}`, `OT${suf}`, TIPO, E2]);
    await tc.query(`insert into productos_neumaticos (id, empresa_id, marca, modelo, medida) values ($1, $2, 'Michelin', 'X Multi', '315/70R22.5')`, [PROD, E1]);
    // Fallos inyectables en TC: a mitad (al montar el entrante) y al final (al registrar la aplicación).
    await tc.query(`
      create table pruebas_fallos (punto text primary key);
      create function pruebas_fallar() returns trigger language plpgsql as $$
      begin
        if exists (select 1 from pruebas_fallos where punto = tg_argv[0]) then raise exception 'FALLO_INYECTADO en %', tg_argv[0]; end if;
        return new;
      end $$;
      create trigger pruebas_fallo_montaje before insert on tc_montajes_actuales for each row execute function pruebas_fallar('montaje');
      create trigger pruebas_fallo_final before insert on tc_assist_aplicaciones for each row execute function pruebas_fallar('final');`);
    usuarioConector = OPER;
  }, 120_000);

  afterAll(async () => {
    await tc?.end().catch(() => {});
    if (adm) {
      await adm.query(`drop database if exists ${BASE_TC} with (force)`).catch(() => {});
      await adm.end();
    }
  });

  beforeEach(async () => { await tc.query(`delete from pruebas_fallos`); });

  /* ── A · Las RPC directamente ──────────────────────────────────────────── */

  describe("migración", () => {
    it("CHECK de estado ampliado de forma compatible: conserva los 20 estados y añade solo «desmontado»", async () => {
      const def = (await tc.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'tc_neumaticos_estado_check'`)).rows[0].d as string;
      const vals = [...def.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
      expect(vals).toHaveLength(21);
      for (const e of ["almacen", "montado", "pendiente_reciclaje", "pendiente_recauchutado", "en_recauchutado", "descartado", "pendiente_clasificacion", "desmontado"]) {
        expect(vals).toContain(e);
      }
      await expect(tc.query(`insert into tc_neumaticos (empresa_id, estado) values ($1, 'inventado')`, [E1])).rejects.toMatchObject({ code: "23514" });
      await expect(tc.query(`insert into tc_neumaticos (empresa_id, estado, ubicacion_fisica) values ($1, 'desmontado', 'luna')`, [E1])).rejects.toMatchObject({ code: "23514" });
    });

    it("los ayudantes internos no se pueden llamar sueltos (sin EXECUTE para PUBLIC)", async () => {
      const rol = `tc_f27_rol_${suf}`;
      await tc.query(`create role ${rol} nologin`);
      try {
        const puede = async (f: string) => (await tc.query(`select has_function_privilege($1, $2, 'execute') p`, [rol, f])).rows[0].p;
        expect(await puede("tc_assist_retirar(tc_montajes_actuales,text,numeric,text,text,text,text,text)")).toBe(false);
        expect(await puede("tc_assist_identificar_entrante(uuid,jsonb,uuid)")).toBe(false);
        expect(await puede("tc_assist_testigo(uuid,uuid,uuid,uuid)")).toBe(false);
      } finally {
        await tc.query(`drop role ${rol}`);
      }
    });
  });

  describe("D1 · destino del retirado: estado + ubicación + destino previsto, y stock", () => {
    const CASOS: [string, string, string | null, boolean][] = [
      ["almacen", "almacen_empresa", null, true],
      ["desmontado", "transito", "almacen", false],
      ["pendiente_recauchutado", "taller", "recauchutado", false],
      ["en_recauchutado", "recauchutador", "recauchutado", false],
      ["desmontado", "taller", null, false],
      ["desmontado", "cliente", null, false],
      ["pendiente_reciclaje", "taller", "reciclaje", false],
      ["descartado", "gestor_residuos", null, false],
      ["desmontado", "sin_determinar", null, false],
    ];
    for (const [estado, ubicacion, destino, tocaStock] of CASOS) {
      it(`${estado} · ${ubicacion} · ${destino ?? "—"}: ${tocaStock ? "entra en stock de usados" : "NO toca el stock"}`, async () => {
        const m = await montarTc(VT, "E1_DER");
        const antes = await usados();
        const movAntes = (await foto()).stock;
        const r = await rpcTc("tc_assist_desmontar_neumatico", {
          p_correlacion: corr(), p_montaje: m.montaje, p_vehiculo: VT, p_posicion: idPos.E1_DER, p_neumatico: m.neumatico,
          p_km: 5, p_motivo: "desgaste", p_estado: estado, p_ubicacion: ubicacion, p_destino_previsto: destino, p_obs: "Assist · prueba",
        }, OPER);
        expect(codigo(r)).toBe("OK");
        const n = (await tc.query(`select * from tc_neumaticos where id = $1`, [m.neumatico])).rows[0];
        expect(n).toMatchObject({ estado, ubicacion_fisica: ubicacion, destino_previsto: destino, vehiculo_id: null, posicion_id: null,
          activo: estado !== "descartado" });
        expect((await tc.query(`select 1 from tc_montajes_actuales where id = $1`, [m.montaje])).rows).toHaveLength(0);
        expect((await tc.query(`select count(*)::int n from tc_historial_montajes where neumatico_id = $1`, [m.neumatico])).rows[0].n).toBe(1);
        expect((await tc.query(`select tipo_operacion, estado_nuevo from operaciones_neumaticos where neumatico_id = $1`, [m.neumatico])).rows)
          .toEqual([{ tipo_operacion: "desmontaje", estado_nuevo: estado }]);
        expect(await usados()).toBe(antes + (tocaStock ? 1 : 0));
        expect((await foto()).stock).toEqual(movAntes);   // ningún movimiento de almacén ficticio
      });
    }

    it("una combinación que no está en D1 se rechaza y no se aplica nada", async () => {
      const m = await montarTc(VT, "E1_DER");
      const antes = await foto();
      for (const [e, u, d] of [["vendido", "cliente", null], ["almacen", "taller", null], ["desmontado", null, null], ["pendiente_reciclaje", "taller", null]]) {
        const r = await rpcTc("tc_assist_desmontar_neumatico", {
          p_correlacion: corr(), p_montaje: m.montaje, p_vehiculo: VT, p_posicion: idPos.E1_DER, p_neumatico: m.neumatico,
          p_motivo: "desgaste", p_estado: e, p_ubicacion: u, p_destino_previsto: d,
        }, OPER);
        expect(codigo(r), `${e}/${u}/${d}`).toBe("RETIRADA_NO_VALIDA");
      }
      expect(await foto()).toEqual(antes);
    });

    it("si después otra vía cambia el estado sin decir dónde está, la ubicación deja de afirmarse", async () => {
      const m = await montarTc(VT, "E1_DER");
      await rpcTc("tc_assist_desmontar_neumatico", { p_correlacion: corr(), p_montaje: m.montaje, p_vehiculo: VT, p_posicion: idPos.E1_DER,
        p_neumatico: m.neumatico, p_motivo: "desgaste", p_estado: "desmontado", p_ubicacion: "cliente", p_destino_previsto: null }, OPER);
      await tc.query(`update tc_neumaticos set estado = 'stock_usado' where id = $1`, [m.neumatico]);   // p. ej. desde el panel
      expect((await tc.query(`select estado, ubicacion_fisica, destino_previsto from tc_neumaticos where id = $1`, [m.neumatico])).rows[0])
        .toEqual({ estado: "stock_usado", ubicacion_fisica: null, destino_previsto: null });
    });
  });

  describe("idempotencia y doble envío", () => {
    it("desmontaje: la segunda llamada con la misma correlación devuelve lo aplicado y no repite nada", async () => {
      const m = await montarTc(VT, "E1_DER");
      const c = corr();
      const args = { p_correlacion: c, p_montaje: m.montaje, p_vehiculo: VT, p_posicion: idPos.E1_DER, p_neumatico: m.neumatico,
        p_motivo: "desgaste", p_estado: "pendiente_reciclaje", p_ubicacion: "taller", p_destino_previsto: "reciclaje" };
      const r1 = await rpcTc("tc_assist_desmontar_neumatico", args, OPER);
      const despues = await foto();
      const r2 = await rpcTc("tc_assist_desmontar_neumatico", args, OPER);
      expect(r1).toMatchObject({ ok: true, datos: { ya_aplicada: false, correlacion: c } });
      expect(r2).toMatchObject({ ok: true, datos: { ya_aplicada: true, correlacion: c, neumatico_saliente_id: m.neumatico } });
      expect(await foto()).toEqual(despues);
      // Misma correlación con otro hecho: no se aplica.
      const otro = await montarTc(VT, "E1_IZQ");
      const r3 = await rpcTc("tc_assist_desmontar_neumatico", { ...args, p_montaje: otro.montaje, p_posicion: idPos.E1_IZQ, p_neumatico: otro.neumatico }, OPER);
      expect(codigo(r3)).toBe("CORRELACION_REUTILIZADA");
      expect((await tc.query(`select 1 from tc_montajes_actuales where id = $1`, [otro.montaje])).rows).toHaveLength(1);
    });

    it("doble envío A LA VEZ de una sustitución: una sola se aplica; la otra recibe lo aplicado", async () => {
      const m = await montarTc(VT, "E1_IZQ");
      const antes = await foto();
      const c = corr();
      const rs = await Promise.all([1, 2, 3].map(() => rpcTc("tc_sustituir_fuera_almacen_atomica", sustituirFuera(m, c), OPER)));
      expect(rs.every((r) => r.ok)).toBe(true);
      expect(rs.filter((r) => r.ok && r.datos.ya_aplicada === false)).toHaveLength(1);
      const entrantes = new Set(rs.map((r) => (r as { datos: { neumatico_entrante_id: string } }).datos.neumatico_entrante_id));
      expect(entrantes.size).toBe(1);
      const d = await foto();
      expect(d.neumaticos.length).toBe(antes.neumaticos.length + 1);
      expect(d.historial[0].n).toBe(antes.historial[0].n + 1);
      expect(d.operaciones[0].n).toBe(antes.operaciones[0].n + 2);
      expect(d.aplicaciones.length).toBe(antes.aplicaciones.length + 1);
    });
  });

  describe("D3 · sustitución fuera de almacén atómica", () => {
    it("todo en una: desmonta, da de alta, monta, historial, operaciones y autorización; sin tocar el stock", async () => {
      const m = await montarTc(VT, "E1_IZQ");
      const antes = await foto();
      const u0 = await usados();
      const r = await rpcTc("tc_sustituir_fuera_almacen_atomica", sustituirFuera(m, corr(), { ...ENTRANTE, numero_serie: serie() }), OPER);
      expect(r).toMatchObject({ ok: true, datos: { ya_aplicada: false, entrante_reutilizado: false, estado_retirado: "desmontado" } });
      const a = (r as { datos: Record<string, string> }).datos;
      expect((await tc.query(`select neumatico_id from tc_montajes_actuales where vehiculo_id = $1 and posicion_id = $2`, [VT, idPos.E1_IZQ])).rows[0].neumatico_id)
        .toBe(a.neumatico_entrante_id);
      expect((await tc.query(`select estado, origen, control_individual from tc_neumaticos where id = $1`, [a.neumatico_entrante_id])).rows[0])
        .toEqual({ estado: "montado", origen: "montaje_directo_cliente", control_individual: true });
      expect((await tc.query(`select estado, ubicacion_fisica from tc_neumaticos where id = $1`, [m.neumatico])).rows[0]).toEqual({ estado: "desmontado", ubicacion_fisica: "taller" });
      const d = await foto();
      expect(d.historial[0].n).toBe(antes.historial[0].n + 1);
      expect(d.operaciones[0].n).toBe(antes.operaciones[0].n + 2);
      expect(d.autorizaciones[0].n).toBe(antes.autorizaciones[0].n + 1);
      expect(d.stock).toEqual(antes.stock);
      expect(await usados()).toBe(u0);
    });

    for (const punto of ["montaje", "final"]) {
      it(`fallo ${punto === "montaje" ? "ENTRE el desmontaje y el montaje" : "en el último paso"}: no queda NADA aplicado; el reintento lo aplica una sola vez`, async () => {
        const m = await montarTc(VT, "E1_IZQ");
        const antes = await foto();
        const c = corr();
        await tc.query(`insert into pruebas_fallos values ($1)`, [punto]);
        const r = await rpcTc("tc_sustituir_fuera_almacen_atomica", sustituirFuera(m, c), OPER);
        expect(codigo(r)).toBe("FALLO_INYECTADO en " + punto);
        expect(await foto()).toEqual(antes);   // ni desmontado, ni alta, ni historial, ni aplicación
        expect((await rpcTc("tc_assist_aplicacion", { p_correlacion: c }, OPER))).toEqual({ ok: true, datos: null });
        // Reintento tras el fallo (o tras reiniciar): misma correlación, se aplica entera.
        await tc.query(`delete from pruebas_fallos`);
        const r2 = await rpcTc("tc_sustituir_fuera_almacen_atomica", sustituirFuera(m, c), OPER);
        expect(r2).toMatchObject({ ok: true, datos: { ya_aplicada: false } });
        const r3 = await rpcTc("tc_sustituir_fuera_almacen_atomica", sustituirFuera(m, c), OPER);
        expect(r3).toMatchObject({ ok: true, datos: { ya_aplicada: true } });
        const d = await foto();
        expect(d.neumaticos.length).toBe(antes.neumaticos.length + 1);
        expect(d.historial[0].n).toBe(antes.historial[0].n + 1);
        expect(d.aplicaciones.length).toBe(antes.aplicaciones.length + 1);
      });
    }

    it("cambio CONCURRENTE de montaje: la RPC espera al cerrojo y, si la rueda cambió, no aplica nada", async () => {
      const m = await montarTc(VT, "E1_IZQ");
      const apk = await tc.connect();
      try {
        await apk.query("BEGIN");
        await apk.query(`delete from tc_montajes_actuales where id = $1`, [m.montaje]);   // la APK desmonta, sin confirmar aún
        const antes = await foto();   // (no ve lo de la APK)
        const pendiente = rpcTc("tc_sustituir_fuera_almacen_atomica", sustituirFuera(m, corr()), OPER);
        await new Promise((ok) => setTimeout(ok, 300));
        await apk.query("COMMIT");
        const r = await pendiente;
        expect(codigo(r)).toBe("MONTAJE_CAMBIADO");
        const d = await foto();
        expect(d.neumaticos).toEqual(antes.neumaticos);
        expect(d.historial).toEqual(antes.historial);
        expect(d.aplicaciones).toEqual(antes.aplicaciones);
      } finally { apk.release(); }
    });

    it("testigo: si el montaje sigue pero con OTRO neumático, vehículo o posición, MONTAJE_CAMBIADO sin aplicar nada", async () => {
      const m = await montarTc(VT, "E1_IZQ");
      const antes = await foto();
      for (const extra of [{ p_neumatico: randomUUID() }, { p_vehiculo: VOTRO }, { p_posicion: idPos.E1_DER }]) {
        expect(codigo(await rpcTc("tc_sustituir_fuera_almacen_atomica", sustituirFuera(m, corr(), ENTRANTE, extra), OPER))).toBe("MONTAJE_CAMBIADO");
      }
      expect(await foto()).toEqual(antes);
    });

    it("permisos: sin permiso para montar fuera de almacén o de otra empresa, no se aplica nada", async () => {
      const m = await montarTc(VT, "E1_IZQ");
      const antes = await foto();
      expect((await rpcTc("tc_sustituir_fuera_almacen_atomica", sustituirFuera(m, corr()), OPER_SIN_FUERA)).ok).toBe(false);
      expect(codigo(await rpcTc("tc_sustituir_fuera_almacen_atomica", sustituirFuera(m, corr()), OPER_E2))).toBe("Sin permiso");
      expect(await foto()).toEqual(antes);
    });
  });

  describe("D2 · neumático aportado por el cliente", () => {
    async function intentar(entrante: Record<string, unknown>) {
      const m = await montarTc(VT, "E1_IZQ");
      const antes = await foto();
      const r = await rpcTc("tc_sustituir_fuera_almacen_atomica", sustituirFuera(m, corr(), { ...ENTRANTE, ...entrante }), OPER);
      return { r, antes, despues: await foto(), m };
    }
    const CONFLICTOS: [string, () => Promise<Record<string, unknown>>, string][] = [
      ["RFID de una goma montada en OTRO vehículo", async () => {
        const rfid = `E28-${serie()}`; await montarTc(VOTRO, "E1_IZQ", { rfid_epc: rfid }); return { rfid_epc: rfid };
      }, "IDENTIDAD_YA_MONTADA"],
      ["RFID de una goma de OTRA empresa", async () => {
        const rfid = `E28-${serie()}`; await suelta({ empresa: E2, rfid_epc: rfid }); return { rfid_epc: rfid };
      }, "IDENTIDAD_OTRA_EMPRESA"],
      ["nº de serie que solo existe en OTRA empresa (misma marca)", async () => {
        const s = serie(); await suelta({ empresa: E2, numero_serie: s }); return { numero_serie: s };
      }, "IDENTIDAD_OTRA_EMPRESA"],
      ["RFID de una goma y nº de serie de OTRA", async () => {
        const rfid = `E28-${serie()}`; const s = serie();
        await suelta({ rfid_epc: rfid }); await suelta({ numero_serie: s }); return { rfid_epc: rfid, numero_serie: s };
      }, "IDENTIDAD_DISCREPANTE"],
      ["misma serie pero OTRA medida", async () => {
        const s = serie(); await suelta({ numero_serie: s, medida: "385/65R22.5" }); return { numero_serie: s };
      }, "IDENTIDAD_DISCREPANTE"],
      ["misma serie pero OTRO DOT", async () => {
        const s = serie(); await suelta({ numero_serie: s, dot: "1119" }); return { numero_serie: s, dot: "2424" };
      }, "IDENTIDAD_DISCREPANTE"],
      ["goma dada de baja", async () => {
        const s = serie(); await suelta({ numero_serie: s, estado: "descartado", activo: false }); return { numero_serie: s };
      }, "IDENTIDAD_DE_BAJA"],
      ["goma en reparación (no está libre)", async () => {
        const s = serie(); await suelta({ numero_serie: s, estado: "en_reparacion" }); return { numero_serie: s };
      }, "IDENTIDAD_ESTADO_NO_REUTILIZABLE"],
      ["goma «montada» sin montaje vigente (descuadrada)", async () => {
        const s = serie(); await suelta({ numero_serie: s, estado: "montado" }); return { numero_serie: s };
      }, "IDENTIDAD_DESCUADRADA"],
    ];
    for (const [nombre, preparar, esperado] of CONFLICTOS) {
      it(`${nombre} → ${esperado}, sin escribir nada y sin duplicar`, async () => {
        const entrante = await preparar();
        const { r, antes, despues } = await intentar(entrante);
        expect(codigo(r)).toBe(esperado);
        expect(despues).toEqual(antes);
      });
    }

    it("el entrante es el mismo neumático que se desmonta → IDENTIDAD_ES_EL_SALIENTE", async () => {
      const s = serie();
      const m = await montarTc(VT, "E1_IZQ", { numero_serie: s });
      const antes = await foto();
      expect(codigo(await rpcTc("tc_sustituir_fuera_almacen_atomica", sustituirFuera(m, corr(), { ...ENTRANTE, numero_serie: s, dot: "2423" }), OPER)))
        .toBe("IDENTIDAD_ES_EL_SALIENTE");
      expect(await foto()).toEqual(antes);
    });

    it("existe en la empresa y está libre: se REUTILIZA su identidad (no se duplica) y conserva su historia", async () => {
      const s = serie();
      const id = await suelta({ numero_serie: s, dot: "DOT 2424", estado: "desmontado" });
      await tc.query(`update tc_neumaticos set ubicacion_fisica = 'cliente' where id = $1`, [id]);
      const { r, antes, despues } = await intentar({ numero_serie: s, dot: "2424", rfid_epc: `E28-${s}` });
      expect(r).toMatchObject({ ok: true, datos: { entrante_reutilizado: true, neumatico_entrante_id: id } });
      expect(despues.neumaticos.length).toBe(antes.neumaticos.length);   // ninguna ficha nueva
      expect((await tc.query(`select estado, vehiculo_id, ubicacion_fisica, rfid_epc, numero_serie from tc_neumaticos where id = $1`, [id])).rows[0])
        .toEqual({ estado: "montado", vehiculo_id: VT, ubicacion_fisica: null, rfid_epc: `E28-${s}`, numero_serie: s });
      expect((await tc.query(`select count(*)::int n from tc_neumaticos where numero_serie = $1`, [s])).rows[0].n).toBe(1);
    });

    it("reutilizar una goma que estaba en el almacén la saca del stock de usados (es la misma ficha)", async () => {
      const s = serie();
      await suelta({ numero_serie: s, estado: "almacen" });
      const m = await montarTc(VT, "E1_IZQ");
      const u0 = await usados();
      const r = await rpcTc("tc_sustituir_fuera_almacen_atomica", sustituirFuera(m, corr(), { ...ENTRANTE, numero_serie: s }), OPER);
      expect(r).toMatchObject({ ok: true, datos: { entrante_reutilizado: true } });
      expect(await usados()).toBe(u0 - 1);
    });

    it("el DOT NO identifica: con solo DOT se da de alta una goma nueva aunque otra tenga ese DOT", async () => {
      await suelta({ dot: "0101", estado: "almacen" });
      const { r, antes, despues } = await intentar({ dot: "0101" });
      expect(r).toMatchObject({ ok: true, datos: { entrante_reutilizado: false } });
      expect(despues.neumaticos.length).toBe(antes.neumaticos.length + 1);
    });
  });

  describe("sustitución desde almacén (envoltorio)", () => {
    it("atómica e idempotente, con la ubicación del retirado; si TC falla no queda nada", async () => {
      const m = await montarTc(VT, "E2_IZQ_EXT");
      const antes = await foto();
      const args = { p_correlacion: corr(), p_montaje: m.montaje, p_vehiculo: VT, p_posicion: idPos.E2_IZQ_EXT, p_neumatico: m.neumatico,
        p_producto_almacen: randomUUID(), p_datos: {}, p_motivo_desmontaje: "desgaste", p_estado_retirado: "desmontado",
        p_ubicacion_retirado: "cliente", p_destino_previsto_retirado: null, p_condicion: "nuevo" };
      expect((await rpcTc("tc_assist_sustituir_desde_almacen", args, OPER)).ok).toBe(false);   // producto inexistente
      expect(await foto()).toEqual(antes);
      const ok = { ...args, p_producto_almacen: PROD };
      expect(await rpcTc("tc_assist_sustituir_desde_almacen", ok, OPER)).toMatchObject({ ok: true, datos: { ya_aplicada: false } });
      expect(await rpcTc("tc_assist_sustituir_desde_almacen", ok, OPER)).toMatchObject({ ok: true, datos: { ya_aplicada: true } });
      expect((await tc.query(`select estado, ubicacion_fisica from tc_neumaticos where id = $1`, [m.neumatico])).rows[0]).toEqual({ estado: "desmontado", ubicacion_fisica: "cliente" });
      expect((await foto()).stock[0].n).toBe(antes.stock[0].n + 1);   // una SALIDA del almacén, una sola vez
    });
  });

  describe("tc_assist_aplicacion", () => {
    it("devuelve la aplicación a quien ve la empresa; a otra empresa, no", async () => {
      const m = await montarTc(VT, "E1_DER");
      const c = corr();
      await rpcTc("tc_assist_desmontar_neumatico", { p_correlacion: c, p_montaje: m.montaje, p_vehiculo: VT, p_posicion: idPos.E1_DER,
        p_neumatico: m.neumatico, p_motivo: "desgaste", p_estado: "desmontado", p_ubicacion: "taller", p_destino_previsto: null }, OPER);
      expect(await rpcTc("tc_assist_aplicacion", { p_correlacion: c }, OPER)).toMatchObject({ ok: true, datos: { correlacion: c, tipo: "desmontaje" } });
      expect(codigo(await rpcTc("tc_assist_aplicacion", { p_correlacion: c }, OPER_E2))).toBe("Sin permiso");
      expect(await rpcTc("tc_assist_aplicacion", { p_correlacion: "no-existe" }, OPER)).toEqual({ ok: true, datos: null });
    });
  });

  /* ── B · La cola de Assist de punta a punta, contra las RPC reales ──────── */

  describe("cola de Assist → RPC reales", () => {
    let db: typeof import("../../db.ts").default;
    let V: typeof import("../vinculoEmpresa.ts");
    let S: typeof import("./servicio.ts");
    let K: typeof import("./cola.ts");
    let C1 = 0, A = 0;
    const LLAVES: Record<string, string> = {
      TC_VINCULO_EMPRESA: "1", TC_RUEDAS_OPERACIONES: "1", TC_RUEDAS_COLA: "1", TYRE_CONTROL_WRITE_ENABLED: "true",
      TYRE_CONTROL_REPLACEMENT_SYNC_ENABLED: "true", TYRE_CONTROL_REMOVAL_SYNC_ENABLED: "true",
      TYRE_CONTROL_SYNC_COMPANIES: E1, TC_ESCRITURA_EMPRESAS: E1, SUPABASE_URL: "https://ficticio-staging.supabase.co",
    };
    const AUTOR = { nombre: "prueba f2-7", userId: null };

    /** El plano que lee Assist (tablas sintéticas) = lo que hay ahora en TC. */
    async function espejo() {
      await db.query(`DELETE FROM tc_montajes_actuales WHERE vehiculo_id = $1`, [VT]);
      for (const x of (await tc.query(`select m.id, m.posicion_id, m.neumatico_id, n.marca, n.medida from tc_montajes_actuales m
          join tc_neumaticos n on n.id = m.neumatico_id where m.vehiculo_id = $1`, [VT])).rows) {
        await db.query(`INSERT INTO tc_neumaticos (id, marca, medida, estado) SELECT $1::uuid, $2, $3, 'montado'
          WHERE NOT EXISTS (SELECT 1 FROM tc_neumaticos WHERE id = $1::uuid)`, [x.neumatico_id, x.marca, x.medida]);
        await db.query(`INSERT INTO tc_montajes_actuales (id, vehiculo_id, posicion_id, neumatico_id) VALUES ($1, $2, $3, $4)`, [x.id, VT, x.posicion_id, x.neumatico_id]);
      }
    }
    /** Lo que lee la cola de TC antes de enviar: la base de TC de verdad. */
    const leerRueda = async (o: { codigoPosicion: string }) => {
      const r = (await tc.query(`select m.id, m.neumatico_id from tc_montajes_actuales m where m.vehiculo_id = $1 and m.posicion_id = $2`,
        [VT, idPos[o.codigoPosicion]])).rows[0];
      return { posicionId: idPos[o.codigoPosicion], montajeActualId: r?.id ?? null, neumaticoId: r?.neumatico_id ?? null, kmTc: null };
    };
    async function validada(cod: string, tipo: "SUSTITUCION" | "DESMONTAJE", datos: Record<string, unknown>) {
      await espejo();
      const { operacion } = await S.crearOperacion({ assistanceId: A, autor: AUTOR, origen: "panel", rolVisible: () => true,
        cuerpo: { clientOpId: randomUUID(), rol: "tractora", codigoPosicion: cod, tipo, datos } });
      await db.query(`UPDATE asistencia_tc_operaciones SET estado = 'VALIDADA', estado_sync = 'PENDIENTE', validado_por = 'oficina', validado_at_ms = $2 WHERE id = $1`,
        [operacion.id, Date.now()]);
      return operacion.id;
    }
    const op = async (id: number) => (await db.query(`SELECT * FROM asistencia_tc_operaciones WHERE id = $1`, [id])).rows[0];
    const colaDe = async (id: number) => (await db.query(`SELECT q.* FROM integration_operations q JOIN asistencia_tc_operaciones o
      ON o.integration_operation_id = q.id WHERE o.id = $1`, [id])).rows[0];
    const vencer = () => db.query(`UPDATE integration_operations SET updated_at_ms = 0 WHERE source_system = 'assist-ruedas' AND work_order_id = $1 AND status = 'RETRY_PENDING'`, [String(A)]);
    const ciclo = (dd: Parameters<typeof K.cicloRuedas>[1] = {}) => K.cicloRuedas(5, { leerRueda, ...dd });
    const SUST = (entrante: Record<string, unknown> = {}) => ({ motivoDesmontaje: "desgaste", destinoRetirado: "recogido_taller",
      entrante: { procedencia: "aportado_cliente", marca: "Michelin", medida: "315/70R22.5", condicion: "usado", ...entrante } });
    const aplicacionesDe = async (c: string) => (await tc.query(`select * from tc_assist_aplicaciones where correlacion = $1`, [c])).rows;

    beforeAll(async () => {
      Object.assign(process.env, LLAVES);
      db = (await import("../../db.ts")).default;
      const { initDb } = await import("../../db.ts");
      const { initAuditoria } = await import("../../core/auditoriaSchema.ts");
      const { initConnect } = await import("../../connect/schema.ts");
      const { initIntegrationHub } = await import("../../integration-hub/index.ts");
      const { initTyreControlAssist } = await import("../schema.ts");
      await initDb(); await initAuditoria(); await initConnect(); await initIntegrationHub(); await initTyreControlAssist();
      await db.query(DDL_TC_SINTETICO);
      V = await import("../vinculoEmpresa.ts");
      S = await import("./servicio.ts");
      K = await import("./cola.ts");
      await V.initVinculos();
      await (await import("./esquema.ts")).initRuedas();
      await (await import("./esquemaCola.ts")).initColaRuedas();
      // El mismo vehículo, con los mismos ids, en las tablas sintéticas que lee Assist.
      await db.query(`INSERT INTO tc_empresas (id, nombre) VALUES ($1, 'MOBILINK TEST F27')`, [E1]);
      await db.query(`INSERT INTO tc_tipos_vehiculo (id, nombre) VALUES ($1, 'Tractora')`, [TIPO]);
      for (const [i, c] of POS.entries()) {
        await db.query(`INSERT INTO tc_posiciones_vehiculo (id, tipo_vehiculo_id, codigo_posicion, nombre, eje, lado, orden_visual) VALUES ($1, $2, $3, $3, $4, $5, $6)`,
          [idPos[c], TIPO, c, Number(c.match(/\d+/)![0]), c.includes("IZQ") ? "izq" : "der", i + 1]);
      }
      await db.query(`INSERT INTO tc_vehiculos (id, empresa_id, matricula, marca, modelo, tipo_vehiculo_id) VALUES ($1, $2, $3, 'MAN', 'TGX', $4)`, [VT, E1, `F7${suf}`, TIPO]);
      for (const c of POS) await montarTc(VT, c);
      await espejo();
      const now = Date.now();
      C1 = Number((await db.query(`INSERT INTO connect_clients (uuid, name, "createdAtMs", "updatedAtMs") VALUES ($1, $2, $3, $3) RETURNING id`,
        [randomUUID(), `Cliente f27 ${suf}`, now])).rows[0].id);
      await db.query(`INSERT INTO integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, metadata, created_at_ms, updated_at_ms)
                      VALUES ('assist', 'customer', 'tyrecontrol', $1, $2, '{}', $3, $3)`, [E1, String(C1), now]);
      A = Number((await db.query(`INSERT INTO roadside_assistances (status, priority, "customerName", "customerPhone", address, "trackingToken",
        "createdAtMs", "updatedAtMs", plate, "solicitanteClienteId") VALUES ('pendiente','normal','F27','000','Calle',$1,$2,$2,$3,$4) RETURNING id`,
        [`f27-${suf}`, now, `F7${suf}`, C1])).rows[0].id);
      await V.recalcular(A);
      expect((await db.query(`SELECT estado, tc_vehiculo_id FROM asistencia_tc_vinculos WHERE assistance_id = $1 AND rol = 'tractora'`, [A])).rows[0])
        .toMatchObject({ estado: "VINCULADO_AUTO", tc_vehiculo_id: VT });
    }, 90_000);

    afterAll(async () => {
      if (!db) return;
      await db.query(`DELETE FROM integration_operations WHERE work_order_id = $1 AND source_system = 'assist-ruedas'`, [String(A)]).catch(() => {});
      await db.query(`DELETE FROM roadside_assistances WHERE id = $1`, [A]).catch(() => {});
      await db.query(`DELETE FROM integration_mappings WHERE mobilink_id = $1`, [String(C1)]).catch(() => {});
      await db.query(`DELETE FROM tc_montajes_actuales WHERE vehiculo_id = $1`, [VT]).catch(() => {});
      await db.query(`DELETE FROM tc_vehiculos WHERE id = $1`, [VT]).catch(() => {});
      await db.query(`DELETE FROM tc_posiciones_vehiculo WHERE tipo_vehiculo_id = $1`, [TIPO]).catch(() => {});
      for (const k of Object.keys(LLAVES)) delete process.env[k];
    });

    beforeEach(async () => {
      Object.assign(process.env, LLAVES);
      rpcs = []; respuesta = "llega"; usuarioConector = OPER;
      await db.query(`DELETE FROM integration_operations WHERE source_system = 'assist-ruedas' AND work_order_id = $1`, [String(A)]);
      await db.query(`UPDATE asistencia_tc_operaciones SET estado = 'ANULADA', estado_sync = NULL, anulado_at_ms = 1 WHERE assistance_id = $1 AND estado <> 'ANULADA'`, [A]);
      for (const c of POS) await montarTc(VT, c);
    });

    it("sustitución fuera de almacén: UNA RPC atómica → ENVIADA → CONFIRMADA solo por la aplicación registrada en TC", async () => {
      const id = await validada("E1_IZQ", "SUSTITUCION", SUST({ identidad: { numeroSerie: serie() } }));
      const o = await op(id);
      await ciclo();
      expect(rpcs.map((x) => x.rpc)).toEqual(["tc_sustituir_fuera_almacen_atomica"]);
      expect(await op(id)).toMatchObject({ estado_sync: "CONFIRMADA" });
      const [a] = await aplicacionesDe(o.correlation_id);
      expect(a).toMatchObject({ tipo: "sustitucion_fuera_almacen", neumatico_saliente_id: o.neumatico_esperado, estado_retirado: "desmontado", ubicacion_retirado: "taller" });
      expect((await leerRueda({ codigoPosicion: "E1_IZQ" })).neumaticoId).toBe(a.neumatico_entrante_id);
    });

    it("fallo entre desmontaje y montaje en TC: nada aplicado, ERROR (nunca ENVIADA ni CONFIRMADA); el reintento lo aplica una vez", async () => {
      const id = await validada("E1_IZQ", "SUSTITUCION", SUST());
      const o = await op(id);
      const antes = await foto();
      await tc.query(`insert into pruebas_fallos values ('montaje')`);
      await ciclo();
      expect(await foto()).toEqual(antes);
      expect(await op(id)).toMatchObject({ estado_sync: "ERROR" });
      expect((await colaDe(id)).status).toBe("FAILED");
      await K.releerEnviadas(20, { leerRueda });
      expect((await op(id)).estado_sync).toBe("ERROR");
      await tc.query(`delete from pruebas_fallos`);
      expect(await K.reintentarOperacion({ opId: id, assistanceId: A, autor: AUTOR })).toEqual({ ok: true });
      await ciclo();
      expect((await op(id)).estado_sync).toBe("CONFIRMADA");
      expect(await aplicacionesDe(o.correlation_id)).toHaveLength(1);
    });

    it("respuesta perdida DESPUÉS de aplicar: reintento sin repetir (testigo cambiado + aplicación registrada = ya hecho)", async () => {
      const id = await validada("E1_IZQ", "SUSTITUCION", SUST());
      const o = await op(id);
      respuesta = "se_pierde";
      await ciclo();
      expect(await op(id)).toMatchObject({ estado_sync: "ERROR", sync_detalle: "REINTENTO" });
      const tras1 = await foto();
      respuesta = "llega"; rpcs = [];
      await vencer(); await ciclo();
      expect(rpcs).toEqual([]);   // no vuelve a escribir
      expect(await foto()).toEqual(tras1);
      expect((await op(id)).estado_sync).toBe("CONFIRMADA");
      expect(await aplicacionesDe(o.correlation_id)).toHaveLength(1);
    });

    it("el worker muere DESPUÉS de que TC aplique (reinicio): el siguiente ciclo encuentra la aplicación y no duplica", async () => {
      const { llamarRpc } = await import("../conector.ts");
      const id = await validada("E1_IZQ", "SUSTITUCION", SUST());
      const o = await op(id);
      const muere: typeof llamarRpc = async (...a) => { await llamarRpc(...a); throw new Error("worker caído"); };
      await ciclo({ llamar: muere });
      expect((await colaDe(id))).toMatchObject({ status: "RETRY_PENDING", error_code: "tc_recuperada" });
      const tras1 = await foto();
      rpcs = [];
      await vencer(); await ciclo();
      expect(rpcs).toEqual([]);
      expect(await foto()).toEqual(tras1);
      expect((await op(id)).estado_sync).toBe("CONFIRMADA");
      expect(await aplicacionesDe(o.correlation_id)).toHaveLength(1);
    });

    it("doble envío: tres workers a la vez → una sola aplicación en TC", async () => {
      const id = await validada("E1_IZQ", "SUSTITUCION", SUST());
      const antes = await foto();
      await Promise.all([ciclo(), ciclo(), ciclo()]);
      expect(rpcs).toHaveLength(1);
      expect((await foto()).neumaticos.length).toBe(antes.neumaticos.length + 1);
      expect((await op(id)).estado_sync).toBe("CONFIRMADA");
    });

    it("D2: RFID de una goma montada en otro vehículo → CONFLICTO REVISION_IDENTIDAD, nada escrito, sin duplicar", async () => {
      const rfid = `E28-${serie()}`;
      await montarTc(VOTRO, "E1_DER", { rfid_epc: rfid });
      const id = await validada("E1_IZQ", "SUSTITUCION", SUST({ identidad: { rfidEpc: rfid } }));
      const antes = await foto();
      await ciclo();
      expect(await foto()).toEqual(antes);
      expect(await op(id)).toMatchObject({ estado_sync: "CONFLICTO", sync_detalle: "REVISION_IDENTIDAD" });
      expect(await colaDe(id)).toMatchObject({ status: "FAILED", error_code: "tc_identidad_revision" });
      expect((await K.historialOperacion(id)).some((x) => x.evento === "cola.revision_identidad")).toBe(true);
      expect((await tc.query(`select count(*)::int n from tc_neumaticos where rfid_epc = $1`, [rfid])).rows[0].n).toBe(1);
    });

    it("cambio de montaje en TC después del testigo de Assist: TC lo rechaza (MONTAJE_CAMBIADO) → CONFLICTO, nada aplicado", async () => {
      const id = await validada("E1_IZQ", "SUSTITUCION", SUST());
      const o = await op(id);
      // Assist lee el testigo de antes; en TC alguien ya ha cambiado la rueda.
      const leerViejo = async () => ({ posicionId: idPos.E1_IZQ, montajeActualId: o.montaje_esperado, neumaticoId: o.neumatico_esperado, kmTc: null });
      await montarTc(VT, "E1_IZQ");
      const antes = await foto();
      await ciclo({ leerRueda: leerViejo });
      expect(await foto()).toEqual(antes);
      expect(await op(id)).toMatchObject({ estado_sync: "CONFLICTO", sync_detalle: "MONTAJE_CAMBIADO" });
    });

    it("D1 por la cola: los seis destinos llegan a TC con su estado, ubicación y destino previsto", async () => {
      const casos: [string, Record<string, unknown>, string, string, string | null][] = [
        ["E1_IZQ", { destinoRetirado: "almacen_cliente", confirmaAlmacenCliente: true }, "almacen", "almacen_empresa", null],
        ["E1_DER", { destinoRetirado: "recauchutado" }, "pendiente_recauchutado", "taller", "recauchutado"],
        ["E2_IZQ_EXT", { destinoRetirado: "recogido_taller" }, "desmontado", "taller", null],
        ["E2_IZQ_INT", { destinoRetirado: "entregado_cliente" }, "desmontado", "cliente", null],
        ["E2_DER_INT", { destinoRetirado: "reciclaje_desecho", confirmaDestino: true }, "descartado", "gestor_residuos", null],
        ["E2_DER_EXT", { destinoRetirado: "pendiente" }, "desmontado", "sin_determinar", null],
      ];
      const ids: number[] = [];
      for (const [cod, d] of casos) ids.push(await validada(cod, "DESMONTAJE", { motivoDesmontaje: "desgaste", ...d }));
      await ciclo(); await ciclo();
      for (const [i, [cod, , estado, ubicacion, destino]] of casos.entries()) {
        const o = await op(ids[i]);
        expect(o.estado_sync, cod).toBe("CONFIRMADA");
        expect((await tc.query(`select estado, ubicacion_fisica, destino_previsto from tc_neumaticos where id = $1`, [o.neumatico_esperado])).rows[0], cod)
          .toEqual({ estado, ubicacion_fisica: ubicacion, destino_previsto: destino });
      }
    });
  });
});
