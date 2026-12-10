-- Fase 2 · Unidad 1 — Operaciones de neumáticos dentro de una asistencia (Assist).
-- Tabla `asistencia_tc_operaciones`: N operaciones por asistencia, con identidad
-- propia y número de secuencia por rueda (asistencia, rol, posición), una VIVA
-- por rueda y grupo (reparación / retirada), estado de validación y de
-- sincronización separados (D10), procedencia del entrante (D4), destino del
-- retirado (D5), kilometraje opcional con su origen (D8), marca de rectificación
-- si el vínculo cambia de vehículo tras enviarla (D4 de 10/12) y destino
-- propuesto por confirmar (D3 de 10/12).
--
-- Vale para una base SIN la tabla y para una que ya la tenía de la versión
-- anterior de este PR (staging): las columnas nuevas van con ALTER, las filas
-- existentes se numeran y su correlación gana la secuencia, y el índice de
-- vivas por rueda y tipo se sustituye por el de rueda y grupo.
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
-- Comprobación después de pegarla (solo lectura):
--   SELECT count(*) FILTER (WHERE secuencia IS NULL) AS sin_secuencia,
--          count(*) FILTER (WHERE correlation_id !~ ':[0-9]+$') AS correlacion_sin_secuencia
--     FROM asistencia_tc_operaciones;   -- los dos a 0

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
-- ── D1, D3 y D4 (10/12/2026). Columnas añadidas con ALTER para que el mismo
-- DDL valga en una base nueva y en una que ya tenía la tabla (staging).
--   secuencia               n.º de la operación en su rueda (asistencia, rol, posición): 1, 2, 3…
--   requiere_rectificacion  ya aplicada en TC y el vínculo cambió de vehículo (D4): la rectifica la unidad 6
--   destino_por_confirmar   destino del retirado PROPUESTO por la conversión de Fase 0 (D3): bloquea el envío
ALTER TABLE asistencia_tc_operaciones ADD COLUMN IF NOT EXISTS secuencia INTEGER;
ALTER TABLE asistencia_tc_operaciones ADD COLUMN IF NOT EXISTS requiere_rectificacion BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE asistencia_tc_operaciones ADD COLUMN IF NOT EXISTS destino_por_confirmar BOOLEAN NOT NULL DEFAULT false;
-- Filas anteriores a D1: se numeran por orden de creación dentro de su rueda
-- y su correlación (sin secuencia) gana la suya. Solo las que no han ido a la cola.
UPDATE asistencia_tc_operaciones o SET secuencia = s.n + COALESCE(b.maximo, 0)
  FROM (SELECT id, assistance_id, rol, codigo_posicion,
               row_number() OVER (PARTITION BY assistance_id, rol, codigo_posicion ORDER BY id) AS n
          FROM asistencia_tc_operaciones WHERE secuencia IS NULL) s
  LEFT JOIN (SELECT assistance_id, rol, codigo_posicion, max(secuencia) AS maximo
               FROM asistencia_tc_operaciones GROUP BY assistance_id, rol, codigo_posicion) b
    ON b.assistance_id = s.assistance_id AND b.rol = s.rol AND b.codigo_posicion = s.codigo_posicion
 WHERE o.id = s.id;
UPDATE asistencia_tc_operaciones SET correlation_id = correlation_id || ':' || secuencia
 WHERE integration_operation_id IS NULL
   AND correlation_id ~ '^(assist|central):[^:]+:tc:(repair|replace|remove):(tractora|remolque):[A-Z0-9][A-Z0-9_]*$';
ALTER TABLE asistencia_tc_operaciones ALTER COLUMN secuencia SET NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'ck_tc_op_secuencia' AND conrelid = 'asistencia_tc_operaciones'::regclass) THEN
    ALTER TABLE asistencia_tc_operaciones ADD CONSTRAINT ck_tc_op_secuencia CHECK (secuencia >= 1);
  END IF;
END $$;
-- D1: una VIVA por rueda y grupo. Viva = ni rechazada ni anulada ni ya
-- aplicada en TC (ENVIADA/CONFIRMADA). Grupos: la reparación, y la retirada
-- (sustitución y desmontaje, excluyentes entre sí). Sustituye al índice
-- anterior por rueda y tipo, que no dejaba operaciones sucesivas.
DROP INDEX IF EXISTS uq_tc_op_rueda_viva;
CREATE UNIQUE INDEX IF NOT EXISTS uq_tc_op_rueda_viva_grupo
  ON asistencia_tc_operaciones (assistance_id, rol, codigo_posicion,
                                (CASE WHEN tipo = 'REPARACION' THEN 'REPARACION' ELSE 'RETIRADA' END))
  WHERE estado NOT IN ('RECHAZADA','ANULADA')
    AND (estado_sync IS NULL OR estado_sync NOT IN ('ENVIADA','CONFIRMADA'));
-- D1: identidad propia. Cada operación tiene su número en la rueda, su
-- correlación (que lleva la secuencia) y, como mucho, UN movimiento en la cola.
CREATE UNIQUE INDEX IF NOT EXISTS uq_tc_op_secuencia ON asistencia_tc_operaciones (assistance_id, rol, codigo_posicion, secuencia);
DROP INDEX IF EXISTS idx_tc_op_correlacion;
CREATE UNIQUE INDEX IF NOT EXISTS uq_tc_op_correlacion ON asistencia_tc_operaciones (correlation_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_tc_op_integracion ON asistencia_tc_operaciones (integration_operation_id)
  WHERE integration_operation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tc_op_rectificar ON asistencia_tc_operaciones (assistance_id) WHERE requiere_rectificacion;
CREATE INDEX IF NOT EXISTS idx_tc_op_asistencia ON asistencia_tc_operaciones (assistance_id);
CREATE INDEX IF NOT EXISTS idx_tc_op_bandeja ON asistencia_tc_operaciones (enviado_validar_at_ms)
  WHERE estado = 'PENDIENTE_VALIDAR';
CREATE INDEX IF NOT EXISTS idx_tc_op_sync ON asistencia_tc_operaciones (estado_sync)
  WHERE estado_sync IN ('PENDIENTE','ERROR','CONFLICTO');
ALTER TABLE asistencia_tc_operaciones ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN REVOKE ALL ON asistencia_tc_operaciones FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN REVOKE ALL ON SEQUENCE asistencia_tc_operaciones_id_seq FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$;
-- ── Fin del DDL ──
