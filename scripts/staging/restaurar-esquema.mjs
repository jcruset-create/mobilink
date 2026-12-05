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
let marca = (await uno(`select coalesce(current_setting('mobilink.entorno', true), '') as m`)).m;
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
  try {
    await db.query(`alter database ${pg.escapeIdentifier(base)} set mobilink.entorno = 'pruebas'`);
  } catch {
    // En Supabase el rol de la conexión puede no ser dueño de la base: se marca el rol.
    await db.query(`alter role current_user set mobilink.entorno = 'pruebas'`);
  }
  await db.query(`set mobilink.entorno = 'pruebas'`);
  marca = "pruebas";
  console.log(`✔ base marcada como de pruebas (${base})`);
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
