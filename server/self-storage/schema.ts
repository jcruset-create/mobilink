/**
 * Esquema de Self Storage: aplica, en orden, los .sql de
 * `supabase/migrations/self_storage/`.
 *
 * Una sola fuente: los mismos ficheros que se pegarían en el SQL Editor de
 * Supabase son los que ejecuta el servidor al arrancar (`prepararEsquema`,
 * ARCHITECTURE.md §14). Son idempotentes porque se ejecutan en CADA arranque.
 *
 * Cada fichero va en su propia transacción: si uno falla, no queda a medias.
 * Esa misma transacción coge un cerrojo consultivo DE TRANSACCIÓN
 * (`conCerrojoTransaccional`, `server/cerrojos.ts`) para que dos instancias no
 * apliquen el mismo fichero a la vez. Antes era un cerrojo de sesión cogido
 * una vez para todos los ficheros; detrás del pooler de Supabase en modo
 * transacción su unlock caía en otra conexión y el cerrojo podía quedarse
 * huérfano. El de transacción se suelta solo con el COMMIT o el ROLLBACK.
 *
 * Que el cerrojo sea por fichero y no por la tanda entera no cambia nada: los
 * ficheros son idempotentes y se aplican en orden; si dos instancias arrancan
 * a la vez, se turnan fichero a fichero y la segunda los encuentra aplicados.
 * La espera es por sondeo y acotada (como `server/connect/schema.ts`): un
 * `pg_advisory_lock` que espera sin límite chocó allí con el statement_timeout
 * y dejó el servicio en un bucle de arranques fallidos.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pool from "../db.ts";
import { conCerrojoTransaccional } from "../cerrojos.ts";

export const DIRECTORIO_MIGRACIONES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../supabase/migrations/self_storage");

/** Clave del cerrojo consultivo (arbitraria, fija para este módulo). */
const CERROJO = 727_001_001;

export function ficherosDeMigracion(): string[] {
  return fs
    .readdirSync(DIRECTORIO_MIGRACIONES)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
}

export async function initSelfStorage(): Promise<void> {
  for (const f of ficherosDeMigracion()) {
    const sql = fs.readFileSync(path.join(DIRECTORIO_MIGRACIONES, f), "utf8");
    let r;
    try {
      r = await conCerrojoTransaccional(pool, CERROJO, (c) => c.query(sql));
    } catch (e) {
      throw new Error(`Self Storage: falló la migración ${f}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
    if (!r.cogido) {
      // Otro proceso lleva más de un minuto aplicando estas mismas migraciones idempotentes.
      console.warn("Self Storage: el esquema lo está aplicando otro proceso; se continúa sin repetirlo.");
      return;
    }
  }
}
