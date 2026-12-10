/**
 * Captura WhatsApp v2 · tablas. Solo se crean con `ASSIST_CAPTURA_V2=1`.
 *
 * Todo es aditivo. Lo único que toca una tabla existente es ampliar el CHECK
 * de estado de `whatsapp_capture_sessions` con 'V2' (ver `ampliarEstadoV2`):
 * ninguna fila cambia, y el código v1 y el de Central Pro solo buscan
 * 'ACTIVE' o 'CLOSED', así que no ven las capturas v2 abiertas.
 *
 * Lo propio de la v2 va en tablas propias, no en columnas nuevas de las
 * tablas compartidas: `whatsapp_capture_messages` y `whatsapp_capture_sessions`
 * no ganan ninguna columna.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";

type Consultor = Pick<PoolClient, "query">;

const CHECK = "whatsapp_capture_sessions_status_check";

/** Definición del CHECK que deja el arranque de siempre (`server/db.ts`). */
function esElDeSiempre(def: string): boolean {
  const valores = [...def.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
  return valores.length === 2 && valores[0] === "ACTIVE" && valores[1] === "CLOSED";
}

function yaTieneV2(def: string): boolean {
  const valores = [...def.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
  return valores.join(",") === "ACTIVE,CLOSED,V2";
}

/**
 * Amplía el CHECK de estado a ('ACTIVE','CLOSED','V2'), comprobando antes que
 * es el que se conoce. Si alguien lo hubiera cambiado por otra cosa, NO se
 * toca y la v2 no arranca: es mejor quedarse sin la v2 que pisar una
 * restricción que otro ha puesto con algún motivo.
 */
export async function ampliarEstadoV2(c: Consultor = db): Promise<"ya" | "ampliado"> {
  const r = await c.query(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'whatsapp_capture_sessions'::regclass AND conname = $1`,
    [CHECK],
  );
  const def = String(r.rows[0]?.def ?? "");
  if (def && yaTieneV2(def)) return "ya";
  if (!def || !esElDeSiempre(def)) {
    throw new Error(`El CHECK ${CHECK} no es el esperado (${def || "no existe"}): la captura v2 no se activa`);
  }
  const cliente = await db.connect();
  try {
    await cliente.query("BEGIN");
    // Bloqueo corto: la tabla es pequeña y la comprobación del CHECK nuevo es inmediata.
    await cliente.query(`SET LOCAL lock_timeout = '5s'`);
    await cliente.query(`ALTER TABLE whatsapp_capture_sessions DROP CONSTRAINT ${CHECK}`);
    await cliente.query(
      `ALTER TABLE whatsapp_capture_sessions ADD CONSTRAINT ${CHECK} CHECK (status IN ('ACTIVE','CLOSED','V2'))`,
    );
    await cliente.query("COMMIT");
  } catch (e) {
    await cliente.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    cliente.release();
  }
  return "ampliado";
}

export async function initCapturaV2(): Promise<void> {
  await ampliarEstadoV2();
  await db.query(`
    -- Registro de accesos y cambios (quién, qué, cuándo). Sin datos personales:
    -- ni teléfonos completos, ni códigos, ni enlaces.
    CREATE TABLE IF NOT EXISTS assist_capturav2_registro (
      id BIGSERIAL PRIMARY KEY,
      "atMs" BIGINT NOT NULL,
      usuario TEXT NOT NULL,
      ambito TEXT NOT NULL,
      accion TEXT NOT NULL,
      recurso TEXT NOT NULL,
      "recursoId" TEXT,
      detalle JSONB
    );
    CREATE INDEX IF NOT EXISTS assist_capturav2_registro_recurso ON assist_capturav2_registro (recurso, "recursoId");

    -- Teléfonos desde los que cada operador reenvía. Un teléfono es de UN
    -- operador mientras no se revoque (índice único parcial).
    CREATE TABLE IF NOT EXISTS assist_telefonos_reenvio (
      id SERIAL PRIMARY KEY,
      usuario TEXT NOT NULL,
      ambito TEXT NOT NULL,
      telefono TEXT NOT NULL,
      etiqueta TEXT,
      estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','verificado','revocado')),
      "codigoHash" TEXT,
      "codigoCaducaAtMs" BIGINT,
      "codigoIntentos" INTEGER NOT NULL DEFAULT 0,
      "creadoAtMs" BIGINT NOT NULL,
      "verificadoAtMs" BIGINT,
      "revocadoAtMs" BIGINT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS assist_telefonos_reenvio_uno
      ON assist_telefonos_reenvio (telefono) WHERE estado <> 'revocado';

    -- El alta en preparación. Su clave de alta es la de A2: crear la
    -- asistencia desde el borrador es idempotente.
    CREATE TABLE IF NOT EXISTS assist_borradores_alta (
      id TEXT PRIMARY KEY,
      usuario TEXT NOT NULL,
      ambito TEXT NOT NULL,
      "claveAlta" TEXT NOT NULL UNIQUE,
      datos JSONB NOT NULL DEFAULT '{}'::jsonb,
      revision INTEGER NOT NULL DEFAULT 1,
      -- abierto → enviando → convertido; abierto → caducado → (recuperado) | purgado;
      -- abierto | caducado → descartado → purgado. 'enviando' NUNCA caduca solo.
      estado TEXT NOT NULL DEFAULT 'abierto'
        CHECK (estado IN ('abierto','enviando','convertido','caducado','descartado','purgado')),
      "asistenciaId" INTEGER,
      "creadoAtMs" BIGINT NOT NULL,
      "actualizadoAtMs" BIGINT NOT NULL,
      "caducaAtMs" BIGINT NOT NULL,
      "finAtMs" BIGINT,
      "purgadoAtMs" BIGINT
    );
    CREATE INDEX IF NOT EXISTS assist_borradores_alta_usuario ON assist_borradores_alta (usuario, ambito, estado);

    -- Lo propio de la v2 sobre una sesión de whatsapp_capture_sessions. Que
    -- exista la fila es lo que marca la sesión como de Assist v2, también
    -- después de cerrarse.
    CREATE TABLE IF NOT EXISTS assist_capturas (
      "sesionId" INTEGER PRIMARY KEY REFERENCES whatsapp_capture_sessions(id) ON DELETE CASCADE,
      "borradorId" TEXT REFERENCES assist_borradores_alta(id),
      "asistenciaId" INTEGER,
      usuario TEXT NOT NULL,
      ambito TEXT NOT NULL,
      estado TEXT NOT NULL CHECK (estado IN ('activa','pausada','cerrada')),
      "creadaAtMs" BIGINT NOT NULL,
      "ultimoMensajeAtMs" BIGINT,
      "estadoAtMs" BIGINT NOT NULL,
      -- Paso de lo recibido a la asistencia: no_aplica (sin asistencia),
      -- pendiente, completo o con_errores (reintentable a mano).
      archivado TEXT NOT NULL DEFAULT 'no_aplica'
        CHECK (archivado IN ('no_aplica','pendiente','completo','con_errores')),
      "archivadoIntentos" INTEGER NOT NULL DEFAULT 0,
      "archivadoError" TEXT,
      "archivandoAtMs" BIGINT,
      "purgadaAtMs" BIGINT
    );
    CREATE INDEX IF NOT EXISTS assist_capturas_borrador ON assist_capturas ("borradorId");
    CREATE INDEX IF NOT EXISTS assist_capturas_archivado ON assist_capturas (archivado) WHERE archivado = 'pendiente';

    -- Qué teléfono alimenta qué captura y DESDE/HASTA cuándo. Es historia: una
    -- fila no se reabre, se crea otra. Un teléfono solo tiene una abierta.
    CREATE TABLE IF NOT EXISTS assist_captura_autorizaciones (
      id SERIAL PRIMARY KEY,
      "sesionId" INTEGER NOT NULL REFERENCES assist_capturas("sesionId") ON DELETE CASCADE,
      telefono TEXT NOT NULL,
      "desdeMs" BIGINT NOT NULL,
      "hastaMs" BIGINT,
      "motivoFin" TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS assist_captura_autorizaciones_una
      ON assist_captura_autorizaciones (telefono) WHERE "hastaMs" IS NULL;
    CREATE INDEX IF NOT EXISTS assist_captura_autorizaciones_tel ON assist_captura_autorizaciones (telefono, "desdeMs");

    -- Lo propio de la v2 de cada mensaje capturado (sin tocar la tabla v1).
    CREATE TABLE IF NOT EXISTS assist_captura_mensajes (
      "mensajeId" INTEGER PRIMARY KEY REFERENCES whatsapp_capture_messages(id) ON DELETE CASCADE,
      "sesionId" INTEGER NOT NULL,
      "messageSid" TEXT NOT NULL UNIQUE,
      -- Teléfono del operador que reenvía (el From). NUNCA es el del conductor.
      "telefonoReenvio" TEXT NOT NULL,
      -- Quién lo escribió de verdad, solo si se puede saber. WhatsApp no lo
      -- dice al reenviar, así que normalmente es null.
      "remitenteOriginal" TEXT,
      reenviado BOOLEAN NOT NULL DEFAULT false,
      "mediaSha256" TEXT,
      "repetidoDe" INTEGER,
      asignacion TEXT NOT NULL CHECK (asignacion IN ('automatica','manual','movido')),
      "asignadoPor" TEXT,
      "asignadoAtMs" BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS assist_captura_mensajes_sesion ON assist_captura_mensajes ("sesionId");

    -- Mensajes de un teléfono de reenvío que no se pueden asignar sin una persona.
    CREATE TABLE IF NOT EXISTS assist_captura_sin_asignar (
      "messageSid" TEXT PRIMARY KEY,
      "whatsappMessageId" INTEGER,
      telefono TEXT NOT NULL,
      "recibidoAtMs" BIGINT NOT NULL,
      motivo TEXT NOT NULL,
      candidatas INTEGER[] NOT NULL DEFAULT '{}',
      payload JSONB NOT NULL,
      "mediaStoredUrl" TEXT,
      "mediaError" TEXT,
      "mediaSha256" TEXT,
      estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','asignado','descartado','purgado')),
      "resueltoAtMs" BIGINT,
      "resueltoPor" TEXT,
      "sesionDestino" INTEGER
    );
    CREATE INDEX IF NOT EXISTS assist_captura_sin_asignar_tel ON assist_captura_sin_asignar (telefono, estado);

    CREATE TABLE IF NOT EXISTS assist_captura_movimientos (
      id SERIAL PRIMARY KEY,
      "messageSid" TEXT NOT NULL,
      "deSesion" INTEGER,
      "aSesion" INTEGER,
      usuario TEXT NOT NULL,
      "atMs" BIGINT NOT NULL,
      motivo TEXT NOT NULL
    );

    -- Qué ya pasó a la asistencia. La clave primaria impide duplicar al
    -- repetir el archivado (reintento, caída a mitad, reapertura).
    CREATE TABLE IF NOT EXISTS assist_captura_archivados (
      "asistenciaId" INTEGER NOT NULL,
      "messageSid" TEXT NOT NULL,
      tipo TEXT NOT NULL CHECK (tipo IN ('fichero','nota','repetido','sin_contenido')),
      "ficheroId" INTEGER,
      "atMs" BIGINT NOT NULL,
      PRIMARY KEY ("asistenciaId", "messageSid")
    );

    -- Cada análisis con IA, con la huella de los mensajes analizados: repetir
    -- con los mismos mensajes no crea sugerencias nuevas.
    CREATE TABLE IF NOT EXISTS assist_captura_analisis (
      id SERIAL PRIMARY KEY,
      "borradorId" TEXT NOT NULL REFERENCES assist_borradores_alta(id),
      huella TEXT NOT NULL,
      estado TEXT NOT NULL CHECK (estado IN ('pendiente','hecho','error')),
      resultado JSONB,
      error TEXT,
      "creadoAtMs" BIGINT NOT NULL,
      "terminadoAtMs" BIGINT,
      UNIQUE ("borradorId", huella)
    );
  `);
  // Solo las toca el servidor. En Supabase una tabla nueva de «public» puede
  // nacer abierta a la API pública (anon/authenticated): aquí hay teléfonos y
  // mensajes, así que se cierran. En una base sin esos roles, se ignora.
  for (const t of TABLAS_V2) {
    await db.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
    await db.query(`DO $$ BEGIN REVOKE ALL ON ${t} FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$`);
  }
}

export const TABLAS_V2 = [
  "assist_capturav2_registro", "assist_telefonos_reenvio", "assist_borradores_alta", "assist_capturas",
  "assist_captura_autorizaciones", "assist_captura_mensajes", "assist_captura_sin_asignar",
  "assist_captura_movimientos", "assist_captura_archivados", "assist_captura_analisis",
] as const;
