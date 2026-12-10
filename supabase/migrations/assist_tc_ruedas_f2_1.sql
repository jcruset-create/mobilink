-- Fase 2 · Unidad 1 — Operaciones de neumáticos dentro de una asistencia (Assist).
-- Tabla `asistencia_tc_operaciones`: N operaciones por asistencia, una por rueda,
-- rol (tractora/remolque) y tipo, con estado de validación y de sincronización
-- separados (D10), procedencia del entrante (D4), destino del retirado (D5) y
-- kilometraje opcional con su origen (D8).
--
-- Para pegar A MANO en la base de Assist. Idempotente: se puede ejecutar dos veces.
-- Es la MISMA definición que `initRuedas()` (server/tyrecontrol/operacionesRuedas/esquema.ts),
-- que el servidor solo ejecuta con TC_VINCULO_EMPRESA=1 y TC_RUEDAS_OPERACIONES=1.
-- No escribe en TyreControl, no toca `roadside_assistances` ni la cola.
--
-- Requisitos: `roadside_assistances`, `asistencia_tc_vinculos` (F1-1) e
-- `integration_operations` (Integration Hub).
--
-- Reversión (solo si no hay datos que conservar):
--   DROP TABLE IF EXISTS asistencia_tc_operaciones;

DO $$
BEGIN
  IF to_regclass('public.asistencia_tc_vinculos') IS NULL THEN
    RAISE EXCEPTION 'Falta asistencia_tc_vinculos (F1-1): arranca antes el servidor con TC_VINCULO_EMPRESA=1 o aplica su esquema';
  END IF;
  IF to_regclass('public.integration_operations') IS NULL THEN
    RAISE EXCEPTION 'Falta integration_operations (Integration Hub)';
  END IF;
END $$;
-- ── Inicio del DDL (idéntico a DDL_RUEDAS) ──
CREATE TABLE IF NOT EXISTS asistencia_tc_operaciones (
  id                BIGSERIAL PRIMARY KEY,
  assistance_id     INTEGER NOT NULL REFERENCES roadside_assistances(id) ON DELETE CASCADE,
  -- El vínculo puede desaparecer (se quita la matrícula): la operación se queda
  -- con su copia de vehículo y empresa.
  vinculo_id        BIGINT REFERENCES asistencia_tc_vinculos(id) ON DELETE SET NULL,
  rol               TEXT NOT NULL CHECK (rol IN ('tractora','remolque')),
  tc_vehiculo_id    UUID NOT NULL,
  tc_empresa_id     UUID NOT NULL,
  posicion_id       UUID,
  codigo_posicion   TEXT NOT NULL CHECK (codigo_posicion ~ '^[A-Z0-9][A-Z0-9_]{0,39}$'),
  tipo              TEXT NOT NULL CHECK (tipo IN ('REPARACION','SUSTITUCION','DESMONTAJE')),
  -- Testigo de cambio (D9) y foto del neumático que había según TC.
  montaje_esperado  UUID,
  neumatico_esperado UUID,
  saliente          JSONB,
  profundidad_mm    NUMERIC(4,1) CHECK (profundidad_mm IS NULL OR (profundidad_mm >= 0 AND profundidad_mm <= 30)),
  datos             JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Copias de datos para filtrar (D4 y D5). La verdad está en datos.
  procedencia_entrante TEXT CHECK (procedencia_entrante IN ('almacen_empresa_tc','stock_taller','aportado_cliente','proveedor_externo')),
  destino_retirado  TEXT CHECK (destino_retirado IN ('almacen_cliente','recogido_taller','entregado_cliente','reciclaje_desecho','recauchutado','pendiente')),
  -- D8: kilometraje opcional, nunca inventado, con su origen.
  km                INTEGER CHECK (km IS NULL OR km >= 0),
  km_origen         TEXT CHECK (km_origen IN ('manual','foto_cuadro')),
  km_registrado_at_ms BIGINT,
  observaciones     TEXT,
  -- D10: validación y sincronización, separadas.
  estado            TEXT NOT NULL DEFAULT 'BORRADOR'
                    CHECK (estado IN ('BORRADOR','PENDIENTE_VALIDAR','VALIDADA','RECHAZADA','ANULADA')),
  estado_sync       TEXT CHECK (estado_sync IN ('SIMULADA','PENDIENTE','ENVIADA','CONFIRMADA','ERROR','CONFLICTO')),
  sync_detalle      TEXT,
  aviso             TEXT,
  simulacro         JSONB,
  correlation_id    TEXT NOT NULL,
  integration_operation_id INTEGER REFERENCES integration_operations(id) ON DELETE SET NULL,
  client_op_id      UUID NOT NULL UNIQUE,
  origen            TEXT NOT NULL CHECK (origen IN ('apk','panel','fase0')),
  -- Copia literal de la marca de Fase 0 de la que salió (D7). Solo origen fase0.
  fase0             JSONB,
  creado_por        TEXT NOT NULL,
  creado_user_id    UUID,
  enviado_validar_at_ms BIGINT,
  validado_por      TEXT,
  validado_user_id  UUID,
  validado_at_ms    BIGINT,
  motivo_rechazo    TEXT,
  anulado_por       TEXT,
  anulado_at_ms     BIGINT,
  motivo_anulacion  TEXT,
  version           INTEGER NOT NULL DEFAULT 1,
  created_at_ms     BIGINT NOT NULL,
  updated_at_ms     BIGINT NOT NULL,
  CONSTRAINT ck_tc_op_km CHECK ((km IS NULL) = (km_origen IS NULL)),
  CONSTRAINT ck_tc_op_sync_solo_validada CHECK (estado_sync IS NULL OR estado = 'VALIDADA'),
  CONSTRAINT ck_tc_op_fase0 CHECK ((origen = 'fase0') = (fase0 IS NOT NULL))
);
-- Una operación viva por rueda y tipo (reparar y, si no se puede, sustituir: dos filas).
CREATE UNIQUE INDEX IF NOT EXISTS uq_tc_op_rueda_viva
  ON asistencia_tc_operaciones (assistance_id, rol, codigo_posicion, tipo)
  WHERE estado NOT IN ('RECHAZADA','ANULADA');
CREATE INDEX IF NOT EXISTS idx_tc_op_asistencia ON asistencia_tc_operaciones (assistance_id);
CREATE INDEX IF NOT EXISTS idx_tc_op_bandeja ON asistencia_tc_operaciones (enviado_validar_at_ms)
  WHERE estado = 'PENDIENTE_VALIDAR';
CREATE INDEX IF NOT EXISTS idx_tc_op_sync ON asistencia_tc_operaciones (estado_sync)
  WHERE estado_sync IN ('PENDIENTE','ERROR','CONFLICTO');
CREATE INDEX IF NOT EXISTS idx_tc_op_correlacion ON asistencia_tc_operaciones (correlation_id);
ALTER TABLE asistencia_tc_operaciones ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN REVOKE ALL ON asistencia_tc_operaciones FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN REVOKE ALL ON SEQUENCE asistencia_tc_operaciones_id_seq FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$;
-- ── Fin del DDL ──
