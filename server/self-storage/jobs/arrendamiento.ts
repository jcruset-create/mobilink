/**
 * Arrendamientos (leases) de los trabajos programados de Self Storage.
 *
 * Por qué no un cerrojo consultivo:
 *
 *   · De SESIÓN (lo que había): detrás del pooler de Supabase en modo
 *     transacción el `pg_advisory_unlock` cae en otra conexión, falla y el
 *     cerrojo se queda huérfano en una conexión del pooler (727002006 y
 *     727002007 llevan así en producción); y el pooler puede dar esa misma
 *     conexión a otra instancia, que lo «coge» también porque son reentrantes.
 *   · De TRANSACCIÓN: exigiría tener una transacción abierta todo lo que dura
 *     el trabajo, y los trabajos hacen sus consultas por el pool (otra
 *     conexión) y llaman a servicios externos (correo, Stripe, dispositivos de
 *     acceso) que pueden tardar minutos. Sería una conexión del pooler ocupada
 *     e «idle in transaction» por trabajo, y con
 *     `idle_in_transaction_session_timeout = 0` en producción, si algo la deja
 *     colgada nadie la cierra: el mismo bloqueo para siempre que queremos
 *     evitar.
 *
 * Un arrendamiento es una fila con dueño y caducidad. Cogerlo, renovarlo y
 * soltarlo son una sentencia cada uno, así que da igual a qué conexión vaya
 * cada una (vale con cualquier pooler o con PostgreSQL directo) y no hay que
 * retener ninguna. Si el proceso muere a mitad, la fila caduca sola y la
 * siguiente vuelta de otra instancia lo retoma. Mientras el trabajo corre se
 * renueva cada tercio de la duración, así que uno largo no lo pierde.
 *
 * Si aun así dos ejecuciones llegaran a solaparse (renovación perdida por una
 * caída larga de la base), no pasa nada grave: todos los trabajos son
 * idempotentes. El arrendamiento evita trabajo duplicado; la idempotencia
 * garantiza que no haya efectos duplicados.
 */

import crypto from "node:crypto";
import os from "node:os";

/** Lo mínimo de un `Pool` o `PoolClient` de pg que hace falta aquí. */
export interface Ejecutor {
  query: (sql: string, valores?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
}

/** Identificador de este proceso como dueño de arrendamientos. */
export const TITULAR_PROCESO = `${os.hostname()}:${process.pid}:${crypto.randomUUID()}`;

/** Duración por defecto: dos vueltas del planificador (cada 5 min). */
export const DURACION_POR_DEFECTO_MS = 10 * 60_000;

/**
 * Coge el arrendamiento de `trabajo` si está libre o caducado. Una sola
 * sentencia: si dos instancias lo intentan a la vez, PostgreSQL serializa el
 * conflicto de la clave primaria y sólo una ve su fila devuelta.
 */
export async function tomarArrendamiento(e: Ejecutor, trabajo: string, titular: string, duracionMs: number): Promise<boolean> {
  const { rows } = await e.query(
    `INSERT INTO self_storage_job_leases AS l (job, holder, expires_at, acquired_at, renewed_at)
     VALUES ($1, $2, clock_timestamp() + $3 * interval '1 millisecond', clock_timestamp(), NULL)
     ON CONFLICT (job) DO UPDATE
        SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at,
            acquired_at = EXCLUDED.acquired_at, renewed_at = NULL
      WHERE l.expires_at < clock_timestamp()
     RETURNING l.holder`,
    [trabajo, titular, duracionMs]
  );
  return rows.length === 1;
}

/** Alarga el arrendamiento si sigue siendo nuestro. `false` = lo hemos perdido. */
export async function renovarArrendamiento(e: Ejecutor, trabajo: string, titular: string, duracionMs: number): Promise<boolean> {
  const { rows } = await e.query(
    `UPDATE self_storage_job_leases
        SET expires_at = clock_timestamp() + $3 * interval '1 millisecond', renewed_at = clock_timestamp()
      WHERE job = $1 AND holder = $2
     RETURNING job`,
    [trabajo, titular, duracionMs]
  );
  return rows.length === 1;
}

/** Lo deja caducado ya, sólo si sigue siendo nuestro (no pisa al siguiente dueño). */
export async function soltarArrendamiento(e: Ejecutor, trabajo: string, titular: string): Promise<void> {
  await e.query(
    `UPDATE self_storage_job_leases SET expires_at = '-infinity'
      WHERE job = $1 AND holder = $2`,
    [trabajo, titular]
  );
}

export type ResultadoArrendado<T> = { ejecutado: false } | { ejecutado: true; resultado: T };

/**
 * Ejecuta `fn` sólo si se consigue el arrendamiento de `trabajo`; si lo tiene
 * otro (vigente), no espera: devuelve `{ ejecutado: false }`. Lo renueva
 * mientras `fn` corre y lo suelta al acabar, también si `fn` lanza.
 */
export async function conArrendamiento<T>(
  e: Ejecutor,
  trabajo: string,
  fn: () => Promise<T>,
  {
    duracionMs = DURACION_POR_DEFECTO_MS,
    renovarCadaMs = Math.max(1, Math.floor(duracionMs / 3)),
    titular = TITULAR_PROCESO,
  }: { duracionMs?: number; renovarCadaMs?: number; titular?: string } = {}
): Promise<ResultadoArrendado<T>> {
  if (!(await tomarArrendamiento(e, trabajo, titular, duracionMs))) return { ejecutado: false };
  // La renovación en vuelo se espera antes de soltar: si llegara después del
  // soltado, volvería a alargar un arrendamiento ya terminado.
  let renovacion: Promise<unknown> = Promise.resolve();
  const renovador = setInterval(() => {
    renovacion = renovarArrendamiento(e, trabajo, titular, duracionMs)
      .then((sigue) => {
        if (!sigue) console.warn(`[Self Storage] el trabajo ${trabajo} ha perdido su arrendamiento mientras corría (es idempotente; sigue).`);
      })
      .catch((err) => console.warn(`[Self Storage] no se pudo renovar el arrendamiento de ${trabajo}:`, (err as Error)?.message));
  }, renovarCadaMs);
  renovador.unref?.();
  try {
    return { ejecutado: true, resultado: await fn() };
  } finally {
    clearInterval(renovador);
    await renovacion;
    // Si no se puede soltar (base caída), caducará sola.
    await soltarArrendamiento(e, trabajo, titular).catch(() => {});
  }
}
