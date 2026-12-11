-- =============================================================================
-- Mobilink Self Storage · 0020 · Historial de incidencias de accesos
-- =============================================================================
--
-- NO DESTRUCTIVA: sólo crea una tabla nueva y sus índices. No toca datos ni
-- columnas existentes. Idempotente (se ejecuta en cada arranque del servidor).
--
-- Marcha atrás (si hiciera falta, a mano y sólo tras exportar la tabla):
--   DROP TABLE IF EXISTS self_storage_access_incidents;
-- El código anterior no la usa, así que borrarla no rompe nada.
--
--   self_storage_access_incidents
--     Un EPISODIO por fila: desde que algo empieza a fallar (started_at) hasta
--     que se recupera (resolved_at). Las repeticiones del mismo fallo mientras
--     sigue abierto no crean filas nuevas: suben `occurrences` y
--     `last_occurrence_at` (agrupación de episodios). Así se distingue:
--       · estado ACTUAL del dispositivo      → self_storage_devices.status
--       · ÚLTIMO error (histórico)          → self_storage_devices.last_error
--       · incidencia ACTIVA                 → state = 'open'
--       · incidencia RESUELTA               → state = 'resolved'
--       · inicio, recuperación y duración   → started_at, resolved_at
--       · última comprobación correcta      → self_storage_devices.last_seen_at
--     Aislada por empresa (empresa_id) como el resto de tablas self_storage_*.
--     Sin teléfonos ni datos personales: sólo códigos y textos técnicos.
-- =============================================================================

CREATE TABLE IF NOT EXISTS self_storage_access_incidents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id          uuid NOT NULL,
  center_id           uuid NULL,
  device_id           uuid NULL,
  door_id             uuid NULL,
  kind                text NOT NULL,
  code                text NULL,
  layer               text NULL,
  certainty           text NULL,
  severity            text NOT NULL DEFAULT 'medium',
  state               text NOT NULL DEFAULT 'open',
  detail              text NULL,
  started_at          timestamptz NOT NULL DEFAULT now(),
  last_occurrence_at  timestamptz NOT NULL DEFAULT now(),
  last_check_at       timestamptz NULL,
  resolved_at         timestamptz NULL,
  occurrences         integer NOT NULL DEFAULT 1,
  correlation_id      text NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT self_storage_access_incidents_state_chk CHECK (state IN ('open','resolved')),
  CONSTRAINT self_storage_access_incidents_severity_chk CHECK (severity IN ('high','medium','low')),
  CONSTRAINT self_storage_access_incidents_resolved_chk CHECK ((state = 'resolved') = (resolved_at IS NOT NULL)),
  CONSTRAINT self_storage_access_incidents_occ_chk CHECK (occurrences >= 1)
);

-- Un solo episodio ABIERTO por dispositivo y tipo: las repeticiones se agrupan en él.
CREATE UNIQUE INDEX IF NOT EXISTS self_storage_access_incidents_open_uq
  ON self_storage_access_incidents (device_id, kind) WHERE state = 'open' AND device_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS self_storage_access_incidents_empresa_idx
  ON self_storage_access_incidents (empresa_id, started_at DESC);
CREATE INDEX IF NOT EXISTS self_storage_access_incidents_device_idx
  ON self_storage_access_incidents (device_id, started_at DESC);

-- Tabla interna del personal: RLS activada y SIN políticas para clientes
-- (por PostgREST nadie la lee ni la escribe; el servidor usa su propio rol).
ALTER TABLE self_storage_access_incidents ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON self_storage_access_incidents FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON self_storage_access_incidents FROM authenticated;
  END IF;
END $$;
