/**
 * Esquema de Telemática: versión esperada, comprobación y aplicación.
 *
 * Las migraciones viven en `supabase/migrations/telematica/`, numeradas. En
 * producción se pegan a mano, como el resto; este módulo sirve para dos cosas:
 *
 *  - `comprobarEsquema`: lo llama el receptor al arrancar. Si la base va por
 *    detrás de lo que el código espera, se niega a funcionar y dice qué falta.
 *    Un receptor que arranca contra un esquema viejo falla a medias, que es
 *    peor que no arrancar.
 *
 *  - `aplicarMigraciones`: para las pruebas y para staging. Aplica en orden,
 *    cada fichero en su transacción, con un cerrojo para que dos procesos no
 *    lo hagan a la vez. NUNCA lo llama el receptor: su usuario no tiene
 *    permisos para crear tablas, y así debe seguir.
 *
 * No importa `server/db.ts` a propósito: el receptor es un proceso aparte.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Última migración que este código necesita aplicada. */
export const ESQUEMA_REQUERIDO = 5;


/**
 * Carpeta de las migraciones. Es una función, y no una constante, para que el
 * receptor empaquetado —que no lleva los .sql ni los necesita— no intente
 * resolver esta ruta al cargarse.
 */
export function directorioDeMigraciones(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../supabase/migrations/telematica");
}

/** Clave del cerrojo consultivo (arbitraria, fija para este módulo). */
const CERROJO = 727_003_000;

type Consultable = { query: (texto: string, valores?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

export class ErrorDeEsquema extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "ErrorDeEsquema";
  }
}

export function ficherosDeMigracion(directorio = directorioDeMigraciones()): string[] {
  return fs
    .readdirSync(directorio)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
}

/** Versiones aplicadas, en orden. Vacío si ni siquiera existe el registro. */
export async function versionesAplicadas(c: Consultable): Promise<number[]> {
  const existe = await c.query("select to_regclass('public.tel_migraciones') is not null as ok");
  if (!existe.rows[0]?.ok) return [];
  const { rows } = await c.query("select version from tel_migraciones order by version");
  return rows.map((r) => Number(r.version));
}

/**
 * Lanza `ErrorDeEsquema` si falta alguna migración de la 1 a la requerida.
 * Una versión más nueva que la esperada se acepta: las migraciones son
 * aditivas y un receptor antiguo puede seguir funcionando durante un
 * despliegue.
 */
export async function comprobarEsquema(c: Consultable, requerido = ESQUEMA_REQUERIDO): Promise<number> {
  const aplicadas = new Set(await versionesAplicadas(c));
  const faltan: number[] = [];
  for (let v = 1; v <= requerido; v++) if (!aplicadas.has(v)) faltan.push(v);
  if (faltan.length) {
    throw new ErrorDeEsquema(
      `El esquema de Telemática no está al día: faltan las migraciones ${faltan.join(", ")} ` +
        `de supabase/migrations/telematica/. Aplícalas en orden antes de arrancar el receptor.`,
    );
  }
  return Math.max(...aplicadas);
}

type Conexion = Consultable & { release?: () => void };
type Fuente = { connect: () => Promise<Conexion> };

/**
 * Aplica todas las migraciones de la carpeta. Para pruebas y staging, con un
 * usuario que pueda crear tablas y roles. Devuelve los ficheros aplicados.
 */
export async function aplicarMigraciones(fuente: Fuente, directorio = directorioDeMigraciones()): Promise<string[]> {
  const c = await fuente.connect();
  const aplicados: string[] = [];
  let conCerrojo = false;
  try {
    const limite = Date.now() + 60_000;
    for (;;) {
      const { rows } = await c.query("select pg_try_advisory_lock($1) as ok", [CERROJO]);
      if (rows[0]?.ok) {
        conCerrojo = true;
        break;
      }
      if (Date.now() >= limite) throw new ErrorDeEsquema("Otro proceso está aplicando las migraciones de Telemática");
      await new Promise((r) => setTimeout(r, 500));
    }
    for (const f of ficherosDeMigracion(directorio)) {
      const sql = fs.readFileSync(path.join(directorio, f), "utf8");
      try {
        await c.query("begin");
        await c.query(sql);
        await c.query("commit");
        aplicados.push(f);
      } catch (e) {
        await c.query("rollback").catch(() => {});
        throw new ErrorDeEsquema(`Falló la migración ${f}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return aplicados;
  } finally {
    if (conCerrojo) await c.query("select pg_advisory_unlock($1)", [CERROJO]).catch(() => {});
    c.release?.();
  }
}
