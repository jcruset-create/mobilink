#!/usr/bin/env node
/**
 * Carga en la base de PRUEBAS el esquema que saca esquema-por-catalogo.py.
 *
 *   DATABASE_URL=<la del proyecto de PRUEBAS> \
 *   node scripts/staging/restaurar-esquema.mjs <esquema.jsonl> [--marcar]
 *
 * Tres cerrojos, en este orden, y ninguno se salta:
 *   1. La conexión NO puede ser de producción: si el usuario o el host llevan
 *      la referencia del proyecto de producción, sale SIN conectarse.
 *   2. La base tiene que estar marcada `mobilink.entorno = 'pruebas'`. Con
 *      --marcar la pone, pero SOLO si la base está vacía (ninguna tabla en
 *      `public`) y sin marca: es el equivalente de 00-inicializar-destino.sh.
 *   3. Si `public` ya tiene tablas de la aplicación, no restaura (ya se hizo).
 *
 * Cómo restaura: cada sentencia en su propia transacción; las que fallan por
 * orden (una vista que usa otra, una función que devuelve una tabla…) se
 * reintentan en la pasada siguiente, hasta que no avanza más. Al final dice
 * cuántas entraron por fase y deja las que no en <esquema>.fallos.json.
 */

import { readFileSync, writeFileSync } from "node:fs";
import pg from "pg";

/** Proyecto de producción: aquí nunca se escribe. */
const REF_PRODUCCION = process.env.REF_PRODUCCION || "qhbtpebfkckzmtdcutvv";

const [fichero, ...opciones] = process.argv.slice(2);
const marcar = opciones.includes("--marcar");
const url = process.env.DATABASE_URL || "";
if (!fichero || !url) {
  console.error("Uso: DATABASE_URL=… node scripts/staging/restaurar-esquema.mjs <esquema.jsonl> [--marcar]");
  process.exit(2);
}

// ── Cerrojo 1: producción, ni conectarse ────────────────────────────────────
export function esProduccion(conexion, ref = REF_PRODUCCION) {
  return String(conexion).toLowerCase().includes(ref.toLowerCase());
}
if (esProduccion(url) || esProduccion(process.env.SUPABASE_URL || "")) {
  console.error(`⛔ La conexión apunta al proyecto de PRODUCCIÓN (${REF_PRODUCCION}). No se toca nada.`);
  process.exit(1);
}

const sentencias = readFileSync(fichero, "utf8")
  .split("\n")
  .filter((l) => l.trim() && !l.startsWith("--"))
  .map((l) => JSON.parse(l));

const db = new pg.Client({ connectionString: url, ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false } });
await db.connect();
const uno = async (sql) => (await db.query(sql)).rows[0];

// ── Cerrojo 2: la marca ─────────────────────────────────────────────────────
/*
 * La marca puede vivir en dos sitios:
 *  · el parámetro `mobilink.entorno` de la base o del rol (Postgres local,
 *    donde quien restaura es superusuario);
 *  · la tabla `mobilink_meta.entorno`, porque en Supabase el rol `postgres`
 *    NO es superusuario y desde Postgres 15 no puede guardar parámetros
 *    propios ni en la base ni en el rol («permission denied to set parameter»).
 * Va en un esquema propio, no en `public`, para no contar como «tabla de la
 * aplicación» en el cerrojo 2.
 */
async function leerMarca() {
  const p = (await uno(`select coalesce(current_setting('mobilink.entorno', true), '') as m`)).m;
  if (p === "pruebas") return p;
  const t = (await uno(`select to_regclass('mobilink_meta.entorno') is not null as hay`)).hay;
  if (!t) return p;
  return (await uno(`select coalesce((select valor from mobilink_meta.entorno limit 1), '') as m`)).m;
}
let marca = await leerMarca();
const tablas = Number((await uno(`select count(*)::int as n from pg_tables where schemaname = 'public'`)).n);
if (marca !== "pruebas") {
  if (!marcar) {
    console.error("⛔ La base no está marcada como de pruebas. Si es un proyecto NUEVO de pruebas, repite con --marcar.");
    process.exit(1);
  }
  if (tablas > 0) {
    console.error(`⛔ --marcar solo vale en una base vacía y esta tiene ${tablas} tablas en public. No se marca nada.`);
    process.exit(1);
  }
  const base = (await uno(`select current_database() as d`)).d;
  let donde = "";
  try {
    await db.query(`alter database ${pg.escapeIdentifier(base)} set mobilink.entorno = 'pruebas'`);
    donde = "parámetro de la base";
  } catch {
    try {
      await db.query(`alter role current_user set mobilink.entorno = 'pruebas'`);
      donde = "parámetro del rol";
    } catch {
      // Supabase: ni la base ni el rol admiten el parámetro. Tabla propia.
      await db.query(`create schema if not exists mobilink_meta`);
      await db.query(`create table if not exists mobilink_meta.entorno (
                        valor text not null check (valor = 'pruebas'),
                        marcado_at timestamptz not null default now())`);
      await db.query(`insert into mobilink_meta.entorno (valor) select 'pruebas'
                       where not exists (select 1 from mobilink_meta.entorno)`);
      await db.query(`revoke all on schema mobilink_meta from public`);
      donde = "tabla mobilink_meta.entorno";
    }
  }
  await db.query(`set mobilink.entorno = 'pruebas'`);
  marca = "pruebas";
  console.log(`✔ base marcada como de pruebas (${base}, ${donde})`);
}

// ── Cerrojo 3: ya restaurada ────────────────────────────────────────────────
const yaHay = Number((await uno(`select count(*)::int as n from pg_tables where schemaname = 'public' and tablename in ('roadside_assistances','connect_assistances','app_usuarios')`)).n);
if (yaHay > 0) {
  console.log("La base ya tiene las tablas de la aplicación: no se restaura otra vez.");
  await db.end();
  process.exit(0);
}

// Extensiones que usa el esquema (las de un proyecto Supabase, en `extensions`).
await db.query(`create schema if not exists extensions`);
for (const ext of ["pgcrypto", "uuid-ossp", "postgis"]) {
  try {
    await db.query(`create extension if not exists ${pg.escapeIdentifier(ext)} schema extensions`);
  } catch (e) {
    console.warn(`aviso: extensión ${ext}: ${e.message}`);
  }
}
await db.query(`set check_function_bodies = off`);
await db.query(`set search_path = public, extensions`);

let pendientes = sentencias;
const errores = new Map();
for (let pasada = 1; pasada <= 8 && pendientes.length; pasada++) {
  const siguen = [];
  for (const s of pendientes) {
    try {
      await db.query(s.ddl);
      errores.delete(s.n);
    } catch (e) {
      errores.set(s.n, e.message);
      siguen.push(s);
    }
  }
  console.log(`pasada ${pasada}: entran ${pendientes.length - siguen.length}, quedan ${siguen.length}`);
  if (siguen.length === pendientes.length) break;
  pendientes = siguen;
}

const porFase = {};
for (const s of sentencias) {
  porFase[s.fase] ??= { total: 0, fallan: 0 };
  porFase[s.fase].total++;
  if (errores.has(s.n)) porFase[s.fase].fallan++;
}
console.table(porFase);
const fallos = sentencias.filter((s) => errores.has(s.n)).map((s) => ({ fase: s.fase, nombre: s.nombre, error: errores.get(s.n) }));
writeFileSync(`${fichero}.fallos.json`, JSON.stringify(fallos, null, 1));
console.log(`${sentencias.length - fallos.length} de ${sentencias.length} sentencias aplicadas. Fallos: ${fichero}.fallos.json`);
await db.end();
