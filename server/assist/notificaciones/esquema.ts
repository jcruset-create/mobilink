/**
 * Avisos de WhatsApp de Assist · tablas.
 *
 * Solo tablas NUEVAS: no se añade ninguna columna a `roadside_assistances`.
 * Se crean al arrancar, y solo si el módulo no está en modo `legado` (ver
 * `config.ts`): en producción, mientras no se active, no existen.
 *
 *   · `assist_notificaciones`: el outbox y el histórico. Una fila por aviso.
 *   · `assist_notificacion_eventos`: todo lo que le pasa a un aviso (envío,
 *     callbacks —también los repetidos, tardíos o con firma inválida—,
 *     decisiones de una persona). Es la trazabilidad: nada se borra.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";

type Consultor = Pick<PoolClient, "query">;

export async function initNotificacionesAssist(c: Consultor = db): Promise<void> {
  await c.query(`
    CREATE TABLE IF NOT EXISTS assist_notificaciones (
      id SERIAL PRIMARY KEY,
      "asistenciaId" INTEGER NOT NULL,
      -- seguimiento | asignada | en_camino | finalizada
      tipo TEXT NOT NULL,
      -- Una sola fila por clave: es lo que impide encolar dos veces el mismo
      -- aviso (doble pulsación, dos rutas que lo disparan a la vez…).
      clave TEXT NOT NULL UNIQUE,
      -- El modo con el que se encoló. El worker en modo real solo envía filas
      -- encoladas en modo real: lo simulado nunca sale de verdad después.
      modo TEXT NOT NULL CHECK (modo IN ('simulado', 'real')),
      estado TEXT NOT NULL DEFAULT 'pendiente',
      motivo TEXT,
      -- El destinatario tal y como estaba cuando una persona autorizó el aviso
      -- (al crear la asistencia o al pulsar «enviar»). Se envía a ESTE número;
      -- si el de la asistencia cambia después, el aviso no sale (ver worker).
      "telefonoE164" TEXT,
      "autorizadoPor" TEXT,
      "plantillaVar" TEXT NOT NULL,
      "contentSid" TEXT,
      variables JSONB NOT NULL DEFAULT '{}',
      "urlEstado" TEXT,
      sid TEXT,
      "errorCode" TEXT,
      "errorTexto" TEXT,
      contradictorio BOOLEAN NOT NULL DEFAULT false,
      intentos INTEGER NOT NULL DEFAULT 0,
      "creadaAtMs" BIGINT NOT NULL,
      "vigenteHastaMs" BIGINT NOT NULL,
      "proximoIntentoAtMs" BIGINT NOT NULL,
      "reclamadaAtMs" BIGINT,
      -- Se marca JUSTO antes de llamar a Twilio. Si el proceso muere con el
      -- aviso «enviando», con esta marca no se sabe si Twilio lo recibió
      -- (incierta); sin ella, seguro que no (vuelve a la cola).
      "peticionAtMs" BIGINT,
      "enviadaAtMs" BIGINT,
      "estadoAtMs" BIGINT
    )
  `);
  await c.query(`CREATE UNIQUE INDEX IF NOT EXISTS assist_notificaciones_sid ON assist_notificaciones (sid) WHERE sid IS NOT NULL`);
  // Como mucho UN aviso de cada tipo «en curso» (pendiente, enviando o
  // incierto) por asistencia. Lo garantiza la base, no una consulta previa:
  // dos pulsaciones simultáneas de «reenviar seguimiento» pasarían las dos la
  // comprobación y, sin este índice, saldrían dos WhatsApp.
  await c.query(`CREATE UNIQUE INDEX IF NOT EXISTS assist_notificaciones_un_en_curso
    ON assist_notificaciones ("asistenciaId", tipo) WHERE estado IN ('pendiente', 'enviando', 'incierta')`);
  await c.query(`CREATE INDEX IF NOT EXISTS assist_notificaciones_asistencia ON assist_notificaciones ("asistenciaId")`);
  await c.query(`CREATE INDEX IF NOT EXISTS assist_notificaciones_cola ON assist_notificaciones (estado, "proximoIntentoAtMs")`);

  await c.query(`
    CREATE TABLE IF NOT EXISTS assist_notificacion_eventos (
      id SERIAL PRIMARY KEY,
      "notificacionId" INTEGER,
      sid TEXT,
      -- encolada | envio | callback | firma_invalida | resolucion | caducada | recuperada
      tipo TEXT NOT NULL,
      "estadoAntes" TEXT,
      "estadoDespues" TEXT,
      "estadoTwilio" TEXT,
      "errorCode" TEXT,
      "firmaValida" BOOLEAN,
      aplicado BOOLEAN NOT NULL DEFAULT false,
      contradictorio BOOLEAN NOT NULL DEFAULT false,
      actor TEXT,
      detalle JSONB,
      "atMs" BIGINT NOT NULL
    )
  `);
  await c.query(`CREATE INDEX IF NOT EXISTS assist_notificacion_eventos_notif ON assist_notificacion_eventos ("notificacionId")`);
  await c.query(`CREATE INDEX IF NOT EXISTS assist_notificacion_eventos_sid ON assist_notificacion_eventos (sid)`);
  // Solo las toca el servidor. En Supabase una tabla nueva de «public» puede
  // nacer abierta a la API pública (anon/authenticated) y aquí hay teléfonos:
  // se cierran. En una base sin esos roles, se ignora.
  for (const t of ["assist_notificaciones", "assist_notificacion_eventos"]) {
    await c.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
    await c.query(`DO $$ BEGIN REVOKE ALL ON ${t} FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$`);
  }
}
