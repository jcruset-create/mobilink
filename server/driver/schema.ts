/**
 * Mobilink Driver · tablas.
 *
 * Se crean al arrancar con `prepararEsquema`, como todo lo demás. Son tablas
 * NUEVAS y solo nuevas: no se añade ninguna columna a `roadside_assistances`
 * ni a `connect_assistances`. La solicitud apunta al expediente con
 * (`sistema`, `expedienteId`) y el tenant se copia en el momento de crearla
 * —sacado del propio expediente, nunca de lo que mande nadie—, para poder
 * filtrar por él sin cruzar tablas de dos productos distintos.
 */

import db from "../db.ts";

export async function initDriver(): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS driver_solicitudes (
      id SERIAL PRIMARY KEY,
      "tokenHash" TEXT NOT NULL UNIQUE,
      sistema TEXT NOT NULL CHECK (sistema IN ('assist', 'central')),
      "expedienteId" INTEGER NOT NULL,
      -- tallerId (Assist) o controlCenterId (Central), copiado del expediente.
      "tenantId" INTEGER,
      campos JSONB NOT NULL DEFAULT '[]',
      permisos JSONB NOT NULL DEFAULT '[]',
      telefono TEXT,
      "nombreContacto" TEXT,
      idioma TEXT NOT NULL DEFAULT 'es',
      canal TEXT NOT NULL DEFAULT 'copiar',
      mensaje TEXT,
      estado TEXT NOT NULL DEFAULT 'pendiente',
      "creadaPor" TEXT,
      "creadaPorId" TEXT,
      "creadaAtMs" BIGINT NOT NULL,
      "expiraAtMs" BIGINT NOT NULL,
      "abiertaAtMs" BIGINT,
      "respondidaAtMs" BIGINT,
      "incorporadaAtMs" BIGINT,
      "revocadaAtMs" BIGINT,
      "revocadaPor" TEXT,
      -- simulado | enviado | fallido | copiado
      "envioEstado" TEXT,
      "envioSid" TEXT,
      "envioError" TEXT,
      "envioAtMs" BIGINT,
      -- Cada «reenviar» cambia el token: el enlace anterior deja de valer.
      "versionToken" INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_driver_solicitudes_expediente
      ON driver_solicitudes (sistema, "expedienteId", "creadaAtMs" DESC);
    CREATE INDEX IF NOT EXISTS idx_driver_solicitudes_tenant
      ON driver_solicitudes (sistema, "tenantId", estado);

    CREATE TABLE IF NOT EXISTS driver_respuestas (
      id SERIAL PRIMARY KEY,
      "solicitudId" INTEGER NOT NULL UNIQUE REFERENCES driver_solicitudes(id) ON DELETE CASCADE,
      "idempotencyKey" TEXT NOT NULL,
      datos JSONB NOT NULL,
      ignorados JSONB NOT NULL DEFAULT '[]',
      "recibidaAtMs" BIGINT NOT NULL,
      decisiones JSONB,
      "incorporadaPor" TEXT,
      "incorporadaAtMs" BIGINT
    );

    -- Lo que el conductor añade después de enviar (campos que dejó en blanco):
    -- [{ clave, campos, atMs }]. Su número es la «versión» de la respuesta.
    ALTER TABLE driver_respuestas ADD COLUMN IF NOT EXISTS complementos JSONB NOT NULL DEFAULT '[]';

    CREATE TABLE IF NOT EXISTS driver_archivos (
      id SERIAL PRIMARY KEY,
      "solicitudId" INTEGER NOT NULL REFERENCES driver_solicitudes(id) ON DELETE CASCADE,
      ruta TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      "creadoAtMs" BIGINT NOT NULL,
      UNIQUE ("solicitudId", sha256)
    );

    -- Vida de cada enlace: creado, enviado, abierto, reenviado, revocado...
    -- Append-only. El hito que importa al expediente va además al diario
    -- común (assistance_events).
    CREATE TABLE IF NOT EXISTS driver_eventos (
      id SERIAL PRIMARY KEY,
      "solicitudId" INTEGER NOT NULL REFERENCES driver_solicitudes(id) ON DELETE CASCADE,
      tipo TEXT NOT NULL,
      actor TEXT,
      detalle JSONB,
      "atMs" BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_driver_eventos_solicitud ON driver_eventos ("solicitudId", id);
  `);
}
