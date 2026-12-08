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

export async function asegurarIndiceUnicoCola(): Promise<void> {
  const estado = await db.query(
    `SELECT i.indisvalid FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
      WHERE c.relname = $1`, [INDICE_UNICO_COLA]);
  if (estado.rows[0]?.indisvalid === true) return;
  if (estado.rows.length) await db.query(`DROP INDEX CONCURRENTLY IF EXISTS ${INDICE_UNICO_COLA}`);
  try {
    await db.query(
      `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ${INDICE_UNICO_COLA}
         ON integration_operations (operation_type, correlation_id)
         WHERE operation_type LIKE 'TC\\_%' AND status <> 'CANCELLED'`);
  } catch (e: unknown) {
    console.error(`[TyreControl] no se pudo crear ${INDICE_UNICO_COLA}:`, (e as Error)?.message);
    await db.query(`DROP INDEX CONCURRENTLY IF EXISTS ${INDICE_UNICO_COLA}`).catch(() => {});
  }
}
