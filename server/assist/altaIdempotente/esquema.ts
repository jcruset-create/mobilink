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
  // Columnas de la segunda revisión (recuperación, anulación, seguimiento).
  await db.query(`
    ALTER TABLE assist_altas_idempotentes
      -- reservada (con o sin asistencia) | anulada (descartada por el usuario:
      -- una petición que llegue tarde con esta clave NO crea nada).
      ADD COLUMN IF NOT EXISTS estado TEXT NOT NULL DEFAULT 'reservada',
      -- Lo que necesita el final del alta, para terminarla si el proceso cae.
      ADD COLUMN IF NOT EXISTS contexto JSONB,
      -- Pasos que solo pueden hacerse una vez (el push al operario).
      ADD COLUMN IF NOT EXISTS pasos JSONB NOT NULL DEFAULT '{}'::jsonb,
      -- Quién se quedó el envío del seguimiento por WhatsApp en modo legado.
      ADD COLUMN IF NOT EXISTS "seguimientoClienteAtMs" BIGINT,
      -- Recuperación en curso (para que dos procesos no la hagan a la vez).
      ADD COLUMN IF NOT EXISTS "recuperandoAtMs" BIGINT,
      ADD COLUMN IF NOT EXISTS "recuperadaAtMs" BIGINT
  `);
  await db.query(`CREATE INDEX IF NOT EXISTS assist_altas_idempotentes_creada ON assist_altas_idempotentes ("creadaAtMs")`);
  await db.query(`
    CREATE INDEX IF NOT EXISTS assist_altas_idempotentes_incompletas
      ON assist_altas_idempotentes ("creadaAtMs")
      WHERE "completadaAtMs" IS NULL AND "asistenciaId" IS NOT NULL
  `);
  // Solo la toca el servidor: guarda el cuerpo del alta (datos del cliente).
  // En Supabase una tabla nueva de «public» puede nacer abierta a la API
  // pública; se cierra. En una base sin esos roles, se ignora.
  await db.query(`ALTER TABLE assist_altas_idempotentes ENABLE ROW LEVEL SECURITY`);
  await db.query(`DO $$ BEGIN REVOKE ALL ON assist_altas_idempotentes FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$`);
}

