/**
 * Cerrojos consultivos que funcionan detrás de un pooler en modo TRANSACCIÓN.
 *
 * Producción entra en PostgreSQL por el pooler de Supabase (Supavisor) en modo
 * transacción: fuera de un BEGIN … COMMIT, cada sentencia puede ir a una
 * conexión de servidor distinta, aunque en Node se use el mismo `PoolClient`.
 * Con eso, un cerrojo DE SESIÓN (`pg_advisory_lock` / `pg_try_advisory_lock`)
 * no sirve:
 *
 *   · el `pg_advisory_unlock` cae en otra conexión, falla en silencio y el
 *     cerrojo se queda huérfano en una conexión del pooler hasta que éste la
 *     recicle (en producción ha pasado: 727002006 y 727002007);
 *   · y el pooler puede dar ESA conexión a otra instancia, que «coge» el mismo
 *     cerrojo sin esperar (los de sesión son reentrantes): no hay exclusión.
 *
 * Un cerrojo DE TRANSACCIÓN (`pg_try_advisory_xact_lock`) vive lo que la
 * transacción, y durante una transacción el pooler mantiene la misma conexión
 * de servidor para este cliente. Se suelta solo con COMMIT o ROLLBACK, y
 * también si el proceso muere (la conexión se corta, PostgreSQL aborta la
 * transacción). No hay nada que soltar a mano, así que no puede quedar
 * huérfano. Funciona igual con el pooler en modo sesión o contra PostgreSQL
 * directo.
 */

import type { Pool, PoolClient } from "pg";

export type ResultadoCerrojo<T> = { cogido: false } | { cogido: true; resultado: T };

/**
 * Abre una transacción, espera (sin bloquearse en la base) a coger el cerrojo
 * transaccional `clave` y ejecuta `fn` DENTRO de esa transacción. COMMIT al
 * acabar; ROLLBACK y relanza si `fn` falla.
 *
 * La espera es un bucle de `pg_try_advisory_xact_lock` con pausa de
 * `pausaMs`: vuelve en el acto, así que nunca la corta el `statement_timeout`
 * de la base, y si en `esperaMaximaMs` no lo consigue devuelve
 * `{ cogido: false }` (otro proceso está haciendo lo mismo) en vez de fallar.
 *
 * `fn` recibe el cliente de la transacción. Lo que haga con él queda dentro de
 * la transacción (y se deshace si falla). Si hace consultas por el pool
 * general, éstas van fuera, pero la exclusión sigue valiendo mientras `fn` no
 * haya terminado: el cerrojo lo retiene la transacción abierta.
 */
export async function conCerrojoTransaccional<T>(
  pool: Pick<Pool, "connect">,
  clave: number,
  fn: (c: PoolClient) => Promise<T>,
  { esperaMaximaMs = 60_000, pausaMs = 1_000 }: { esperaMaximaMs?: number; pausaMs?: number } = {}
): Promise<ResultadoCerrojo<T>> {
  const c = await pool.connect();
  let roto = false;
  // Mientras la tenemos, una caída de la conexión emite «error» en el cliente;
  // sin oyente tumbaría el proceso. El fallo ya llega por la consulta en curso.
  const alCaer = () => {
    roto = true;
  };
  c.on("error", alCaer);
  try {
    await c.query("BEGIN");
    const limite = Date.now() + esperaMaximaMs;
    for (;;) {
      const { rows } = await c.query("SELECT pg_try_advisory_xact_lock($1) AS ok", [clave]);
      if (rows[0]?.ok) break;
      if (Date.now() >= limite) {
        await c.query("ROLLBACK");
        return { cogido: false };
      }
      await new Promise((r) => setTimeout(r, pausaMs));
    }
    const resultado = await fn(c);
    await c.query("COMMIT");
    return { cogido: true, resultado };
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {
      roto = true;
    });
    throw e;
  } finally {
    // Si la conexión se ha caído o ni el ROLLBACK ha ido, no vuelve al pool.
    c.off("error", alCaer);
    c.release(roto || undefined);
  }
}
