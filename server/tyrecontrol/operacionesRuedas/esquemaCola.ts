/**
 * Fase 2 · Unidad 6 — Esquema de la cola de operaciones de ruedas.
 *
 * Junto a `asistencia_tc_operaciones` (unidad 1), sin cambiarla, añade:
 *   · `asistencia_tc_op_sync`: cuándo se envió y se confirmó, y la relectura
 *     (tabla aparte: la de la unidad 1 no se toca);
 *   · `asistencia_tc_op_eventos`: historial de la SINCRONIZACIÓN de cada
 *     operación (encolado, intentos, respuesta resumida, relectura). Las
 *     transiciones humanas siguen en `app_auditoria` (unidad 1); el historial
 *     las junta;
 *   · `asistencia_tc_rectificaciones`: lo ya enviado a TC que hay que
 *     rectificar (el vínculo cambió de vehículo, o TC no lo confirma). Solo
 *     registra para que la oficina decida: NUNCA envía nada.
 *
 * Se crea solo con `TC_RUEDAS_COLA=1` (y las llaves de la unidad 1). La misma
 * definición está en `supabase/migrations/assist_tc_ruedas_f2_6.sql` para
 * pegarla a mano (lo comprueba la prueba de integración).
 */

import db from "../../db.ts";
import { colaRuedasEncendida } from "./envio.ts";

export const DDL_COLA = `
-- Marcas de la sincronización, aparte para no tocar la tabla de la unidad 1.
CREATE TABLE IF NOT EXISTS asistencia_tc_op_sync (
  operacion_id      BIGINT PRIMARY KEY REFERENCES asistencia_tc_operaciones(id) ON DELETE CASCADE,
  enviado_at_ms     BIGINT,
  confirmado_at_ms  BIGINT,
  relectura_intentos INTEGER NOT NULL DEFAULT 0,
  relectura_at_ms   BIGINT
);

CREATE TABLE IF NOT EXISTS asistencia_tc_op_eventos (
  id                BIGSERIAL PRIMARY KEY,
  operacion_id      BIGINT NOT NULL REFERENCES asistencia_tc_operaciones(id) ON DELETE CASCADE,
  assistance_id     INTEGER NOT NULL,
  momento_ms        BIGINT NOT NULL,
  quien             TEXT NOT NULL,
  user_id           UUID,
  evento            TEXT NOT NULL,
  estado_sync_antes TEXT,
  estado_sync_despues TEXT,
  detalle           TEXT,
  intento           INTEGER,
  integration_operation_id INTEGER,
  -- Respuesta RESUMIDA de TC (ok, código, id): nunca argumentos ni identidad del neumático.
  respuesta         JSONB
);
CREATE INDEX IF NOT EXISTS idx_tc_op_eventos_op ON asistencia_tc_op_eventos (operacion_id, id);
CREATE INDEX IF NOT EXISTS idx_tc_op_eventos_asistencia ON asistencia_tc_op_eventos (assistance_id);

CREATE TABLE IF NOT EXISTS asistencia_tc_rectificaciones (
  id                BIGSERIAL PRIMARY KEY,
  operacion_id      BIGINT NOT NULL REFERENCES asistencia_tc_operaciones(id) ON DELETE CASCADE,
  assistance_id     INTEGER NOT NULL,
  rol               TEXT NOT NULL CHECK (rol IN ('tractora','remolque')),
  motivo            TEXT NOT NULL CHECK (motivo IN ('vehiculo_cambiado','no_confirmada')),
  estado            TEXT NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE','RESUELTA','DESCARTADA')),
  -- Lo que se mandó a TC tal como quedó (vehículo, posición, montaje, correlación, respuesta resumida).
  enviado           JSONB NOT NULL,
  -- Lo que ha cambiado después (vehículo nuevo del vínculo, lectura de TC…).
  contexto          JSONB NOT NULL DEFAULT '{}'::jsonb,
  creada_por        TEXT NOT NULL,
  creada_at_ms      BIGINT NOT NULL,
  resuelta_por      TEXT,
  resuelta_user_id  UUID,
  resuelta_at_ms    BIGINT,
  resolucion        TEXT,
  CONSTRAINT ck_tc_rect_resuelta CHECK ((estado = 'PENDIENTE') = (resuelta_at_ms IS NULL))
);
-- Una por operación y motivo: repetir el barrido o el aviso no la duplica.
CREATE UNIQUE INDEX IF NOT EXISTS uq_tc_rectificacion ON asistencia_tc_rectificaciones (operacion_id, motivo);
CREATE INDEX IF NOT EXISTS idx_tc_rectificacion_pendiente ON asistencia_tc_rectificaciones (assistance_id) WHERE estado = 'PENDIENTE';

ALTER TABLE asistencia_tc_op_sync ENABLE ROW LEVEL SECURITY;
ALTER TABLE asistencia_tc_op_eventos ENABLE ROW LEVEL SECURITY;
ALTER TABLE asistencia_tc_rectificaciones ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN REVOKE ALL ON asistencia_tc_op_sync FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN REVOKE ALL ON asistencia_tc_op_eventos FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN REVOKE ALL ON asistencia_tc_rectificaciones FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN REVOKE ALL ON SEQUENCE asistencia_tc_op_eventos_id_seq FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN REVOKE ALL ON SEQUENCE asistencia_tc_rectificaciones_id_seq FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$;
`;

/** Solo con la llave. Exige que `initRuedas()` (unidad 1) ya haya creado la tabla de operaciones. */
export async function initColaRuedas(env: Record<string, string | undefined> = process.env): Promise<void> {
  if (!colaRuedasEncendida(env)) return;
  await db.query(DDL_COLA);
}
