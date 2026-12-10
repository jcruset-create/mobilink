/**
 * Alta idempotente · tabla. Solo se crea con el interruptor encendido.
 */

import db from "../../db.ts";

export async function initAltaIdempotente(): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS assist_altas_idempotentes (
      -- La clave es por usuario: (usuario, clave) y no solo clave.
      usuario TEXT NOT NULL,
      clave TEXT NOT NULL,
      -- Taller (o «sin_taller», «panel») de quien la usó. La recuperación
      -- exige el mismo usuario Y el mismo ámbito.
      ambito TEXT NOT NULL,
      huella TEXT NOT NULL,
      -- Se rellena en la MISMA transacción que el INSERT de la asistencia: o
      -- hay reserva con asistencia, o no hay nada.
      "asistenciaId" INTEGER,
      "creadaAtMs" BIGINT NOT NULL,
      -- Cuando la petición que creó la asistencia terminó también lo que va
      -- después del COMMIT (taller, diario, push…).
      "completadaAtMs" BIGINT,
      PRIMARY KEY (usuario, clave)
    )
  `);
  await db.query(`CREATE INDEX IF NOT EXISTS assist_altas_idempotentes_creada ON assist_altas_idempotentes ("creadaAtMs")`);
}
