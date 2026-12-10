/**
 * Lo que Assist necesita guardar para sincronizar una reparación.
 *
 * Son columnas en `roadside_assistances` y no una tabla aparte porque describen
 * ESA asistencia: qué operación fue y sobre qué rueda. Una tabla con una fila
 * por asistencia es una columna con pasos de más.
 *
 * Todas admiten nulo: una asistencia que no toca neumáticos —la mayoría— las
 * deja vacías y no cambia nada para ella.
 */

import db from "../db.ts";

export async function initTyreControlAssist(): Promise<void> {
  await db.query(`
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcOperacion" TEXT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcTipoReparacion" TEXT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcResultadoReparacion" TEXT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcPosicionCodigo" TEXT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcNeumaticoId" TEXT;
  `);

  /*
   * El resultado de la sincronización, para que la oficina lo vea sin cruzar
   * tablas en cada listado. La verdad está en `integration_operations`; esto es
   * una copia de conveniencia, como el rastro del despacho externo.
   */
  await db.query(`
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcSyncEstado" TEXT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcSyncMotivo" TEXT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcSyncAtMs" BIGINT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcOperacionTcId" TEXT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcIncidenciaId" TEXT;
  `);

  /*
   * Sustitución de neumático.
   *
   * El entrante NO se guarda como un id de ficha de TyreControl: TC no acepta
   * uno. Lo que pide es un PRODUCTO del almacén más la condición (nuevo/usado)
   * y, si se conoce, la identidad de la unidad (RFID o número de serie). Estas
   * columnas guardan exactamente eso y nada más, para no inventar una forma de
   * elegir neumático que al llegar al RPC no existiría.
   */
  await db.query(`
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcProductoAlmacenId" TEXT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcCondicion" TEXT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcDestinoRetirado" TEXT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcMotivoDesmontaje" TEXT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcRfidEntrante" TEXT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcSerieEntrante" TEXT;
    ALTER TABLE roadside_assistances
      ADD COLUMN IF NOT EXISTS "tcDotEntrante" TEXT;
  `);

  await asegurarIndiceUnicoCola();
}

/**
 * Idempotencia de la cola garantizada por la base: una sola operación no
 * cancelada por (tipo, correlación) para los tipos de TyreControl, INCLUIDAS
 * las completadas. Ver `outbox.ts`.
 *
 * Se crea CONCURRENTLY para no bloquear las escrituras del Integration Hub
 * mientras se construye. Una creación concurrente interrumpida deja el índice
 * INVÁLIDO, y `IF NOT EXISTS` ya no lo rehace: por eso se mira su validez y,
 * si no vale, se borra y se vuelve a crear.
 *
 * Si ya hubiera duplicados (no debería: la cola nunca ha escrito en
 * producción), la creación falla, se avisa en el log y el arranque sigue: la
 * cola conserva las otras dos barreras (comprobación previa y cerrojo).
 */
export const INDICE_UNICO_COLA = "ihop_tc_correlacion_unica";

/**
 * Cuánto puede esperar la creación del índice a que terminen las transacciones
 * abiertas. CONCURRENTLY no bloquea escrituras, pero sí ESPERA a las
 * transacciones que ya estaban en marcha; una transacción olvidada podría
 * retener el arranque. Con este límite, si no se consigue, se arranca igual
 * (la cola conserva la comprobación previa y el cerrojo) y se vuelve a
 * intentar en el siguiente arranque.
 */
function esperaIndiceMs(): number {
  const v = Number(process.env.TC_INDICE_ESPERA_MS);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 15_000;
}

export type ResultadoIndice = "ya_estaba" | "creado" | "no_creado";

export async function asegurarIndiceUnicoCola(): Promise<ResultadoIndice> {
  const c = await db.connect();
  try {
    // Solo para ESTA conexión, que se devuelve al pool como estaba.
    const espera = esperaIndiceMs();
    await c.query(`SET lock_timeout = ${espera}`);
    await c.query(`SET statement_timeout = ${espera * 4}`);
    const estado = await c.query(
      `SELECT i.indisvalid FROM pg_class k JOIN pg_index i ON i.indexrelid = k.oid
        WHERE k.relname = $1`, [INDICE_UNICO_COLA]);
    if (estado.rows[0]?.indisvalid === true) return "ya_estaba";
    if (estado.rows.length) await c.query(`DROP INDEX CONCURRENTLY IF EXISTS ${INDICE_UNICO_COLA}`);
    try {
      await c.query(
        `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ${INDICE_UNICO_COLA}
           ON integration_operations (operation_type, correlation_id)
           WHERE operation_type LIKE 'TC\\_%' AND status <> 'CANCELLED'`);
      return "creado";
    } catch (e: unknown) {
      console.error(`[TyreControl] no se pudo crear ${INDICE_UNICO_COLA} (se reintentará en el próximo arranque):`,
        (e as Error)?.message);
      await c.query(`DROP INDEX CONCURRENTLY IF EXISTS ${INDICE_UNICO_COLA}`).catch(() => {});
      return "no_creado";
    }
  } finally {
    await c.query("RESET lock_timeout").catch(() => {});
    await c.query("RESET statement_timeout").catch(() => {});
    c.release();
  }
}
