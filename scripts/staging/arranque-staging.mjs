#!/usr/bin/env node
/**
 * Arranque del servicio de PRUEBAS (Mobilink Staging), antes de `npm start`.
 *
 *   Comando de arranque en Render:  node scripts/staging/arranque-staging.mjs && npm start
 *
 * En cada arranque, y en este orden:
 *   1. Exige MOBILINK_ENTORNO=staging. En cualquier otro servicio, sale con
 *      error y no toca nada: así no puede ejecutarse en producción ni por error.
 *   2. Se niega si DATABASE_URL o SUPABASE_URL son de producción.
 *   3. Solo la primera vez (base vacía): carga el esquema desde el fichero
 *      secreto del servicio (`/etc/secrets/esquema-produccion.jsonl.gz.b64`,
 *      el que sale de esquema-por-catalogo.py, comprimido) con
 *      restaurar-esquema.mjs, que además marca la base como de pruebas.
 *   4. Siembra los datos ficticios (idempotente): el catálogo de TyreControl
 *      (semilla-staging.sql) y los de Assist, Central y los usuarios
 *      (semilla-mobilink-staging.sql) y la empresa MOBILINK TEST de TyreControl
 *      (semilla-tyrecontrol-staging.sql).
 * Si algo falla, el servicio NO arranca: mejor caído que a medias.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import pg from "pg";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const REF_PRODUCCION = "qhbtpebfkckzmtdcutvv";
const FICHERO_ESQUEMA = process.env.STAGING_ESQUEMA || "/etc/secrets/esquema-produccion.jsonl.gz.b64";

function parar(msg) {
  console.error(`[STAGING] ⛔ ${msg}`);
  process.exit(1);
}

if (process.env.MOBILINK_ENTORNO !== "staging") parar("MOBILINK_ENTORNO no es «staging»: este arranque solo es para el servicio de pruebas.");
for (const clave of ["DATABASE_URL", "SUPABASE_URL", "VITE_SUPABASE_URL"]) {
  if (String(process.env[clave] ?? "").toLowerCase().includes(REF_PRODUCCION)) parar(`${clave} apunta a PRODUCCIÓN.`);
}
const url = process.env.DATABASE_URL;
if (!url) parar("Falta DATABASE_URL.");

const ssl = /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false };
const db = new pg.Client({ connectionString: url, ssl });
await db.connect();
const n = Number((await db.query(
  `select count(*)::int as n from pg_tables where schemaname = 'public' and tablename in ('roadside_assistances','connect_assistances','app_usuarios')`,
)).rows[0].n);
await db.end();

// 3. Esquema, solo con la base vacía.
if (n === 0) {
  if (!existsSync(FICHERO_ESQUEMA)) parar(`La base está vacía y no está el fichero del esquema (${FICHERO_ESQUEMA}).`);
  const jsonl = gunzipSync(Buffer.from(readFileSync(FICHERO_ESQUEMA, "utf8").trim(), "base64"));
  const tmp = path.join(tmpdir(), "esquema-produccion.jsonl");
  writeFileSync(tmp, jsonl);
  console.log(`[STAGING] base vacía: se carga el esquema (${jsonl.length} bytes)`);
  execFileSync(process.execPath, [path.join(AQUI, "restaurar-esquema.mjs"), tmp, "--marcar"], { stdio: "inherit" });
} else {
  console.log("[STAGING] el esquema ya está cargado");
}

// 4. Semillas (cada una se niega si la base no está marcada como de pruebas).
const db2 = new pg.Client({ connectionString: url, ssl });
await db2.connect();
// La marca: parámetro de la base o del rol, o la tabla mobilink_meta.entorno
// (Supabase, ver restaurar-esquema.mjs). Con la tabla, se fija en ESTA sesión
// para que las semillas, que miran current_setting, la vean.
let marca = (await db2.query(`select coalesce(current_setting('mobilink.entorno', true), '') as m`)).rows[0].m;
if (marca !== "pruebas") {
  const hay = (await db2.query(`select to_regclass('mobilink_meta.entorno') is not null as h`)).rows[0].h;
  if (hay) {
    marca = (await db2.query(`select coalesce((select valor from mobilink_meta.entorno limit 1), '') as m`)).rows[0].m;
    if (marca === "pruebas") await db2.query(`set mobilink.entorno = 'pruebas'`);
  }
}
if (marca !== "pruebas") parar("La base no está marcada como de pruebas: no se siembra ni se arranca.");
for (const f of ["semilla-staging.sql", "semilla-mobilink-staging.sql", "semilla-tyrecontrol-staging.sql"]) {
  // Sin las líneas de psql (\set …): aquí se ejecuta con el driver.
  const sql = readFileSync(path.join(AQUI, f), "utf8").split("\n").filter((l) => !l.startsWith("\\")).join("\n");
  try {
    await db2.query(sql);
    console.log(`[STAGING] semilla aplicada: ${f}`);
  } catch (e) {
    await db2.end();
    parar(`La semilla ${f} ha fallado: ${e.message}`);
  }
}
// Buckets de almacenamiento: los mismos nombres y la misma configuración que
// en producción (solo la configuración: ningún fichero), en el proyecto de
// PRUEBAS. Si ya existen, no se tocan.
const BUCKETS = [
  ["almacen-documentos", false, 10485760, null], ["avatars", true, null, null], ["cash-documents", false, null, null],
  ["core-documentos", false, 10485760, ["image/jpeg", "image/png", "image/webp"]], ["or-manuales-documentos", false, null, null],
  ["recepciones-documentos", false, null, null], ["roadside", true, null, null], ["safety-docs", true, 10000000, null],
  ["self-storage", false, null, null], ["tacografos-documents", false, null, null], ["tc-chasis", true, null, null],
  ["tc-documentos", false, null, null], ["tc-marcas", true, null, null], ["tc-modelos-neumatico", true, null, null],
  ["tc-operaciones", true, null, null], ["tc-revisiones-fotos", true, null, null], ["therefore-documents", false, null, null],
  ["toolcontrol-fotos", true, null, null],
];
try {
  for (const [id, publico, limite, tipos] of BUCKETS) {
    await db2.query(
      `insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
       values ($1, $1, $2, $3, $4) on conflict (id) do nothing`,
      [id, publico, limite, tipos],
    );
  }
  console.log(`[STAGING] buckets de almacenamiento: ${BUCKETS.length} comprobados`);
} catch (e) {
  console.warn(`[STAGING] aviso: no se han podido crear los buckets (${e.message}). Créalos en Supabase → Storage.`);
}

const resumen = (await db2.query(
  `select (select id from assist_talleres where nombre = 'PRUEBAS Taller Norte') as taller,
          (select count(*)::int from app_usuarios where username in ('admin.staging','operador.assist','operador.central')) as usuarios`,
)).rows[0];
console.log(`[STAGING] taller Norte = ${resumen.taller} · usuarios enlazados: ${resumen.usuarios} de 3`);
await db2.end();
