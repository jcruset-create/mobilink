-- =============================================================================
-- Mobilink Self Storage · 0021 · Aclaración de aperturas con resultado incierto
-- =============================================================================
--
-- NO DESTRUCTIVA: sólo crea una tabla nueva y su índice. No toca datos ni
-- columnas existentes. Idempotente (se ejecuta en cada arranque del servidor).
--
-- Marcha atrás (si hiciera falta, a mano y sólo tras exportar la tabla):
--   DROP TABLE IF EXISTS self_storage_access_event_resolutions;
-- El código anterior no la usa, así que borrarla no rompe nada.
--
--   self_storage_access_event_resolutions
--     Una orden de apertura que quedó INCIERTA (sin respuesta del equipo,
--     interrumpida o sin confirmar el impulso) bloquea nuevas órdenes a esa
--     puerta hasta que se aclara. Aquí queda CÓMO se aclaró, una sola vez por
--     orden (event_id es la clave):
--       · executed / not_executed  → lo confirmó el equipo o la pasarela,
--                                    consultando en sólo lectura su registro
--       · checked_by_staff         → el personal comprobó la puerta (con nota)
--     Va en una tabla aparte porque self_storage_access_events es de sólo
--     inserción: su resultado no se reescribe nunca.
--     De sólo inserción también: ni se cambia ni se borra una aclaración.
-- =============================================================================

CREATE TABLE IF NOT EXISTS self_storage_access_event_resolutions (
  event_id       uuid PRIMARY KEY,
  empresa_id     uuid NOT NULL,
  door_id        uuid NULL,
  device_id      uuid NULL,
  state          text NOT NULL,
  resolved_by    text NOT NULL,
  operation_id   text NULL,
  code           text NULL,
  staff_user_id  uuid NULL,
  note           text NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT self_storage_access_event_resolutions_event_fk FOREIGN KEY (event_id)
    REFERENCES self_storage_access_events (id) ON DELETE RESTRICT,
  CONSTRAINT self_storage_access_event_resolutions_state_chk CHECK (state IN ('executed','not_executed','checked_by_staff')),
  CONSTRAINT self_storage_access_event_resolutions_by_chk CHECK (resolved_by IN ('device','staff')),
  CONSTRAINT self_storage_access_event_resolutions_staff_chk CHECK ((resolved_by = 'staff') = (staff_user_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS self_storage_access_event_resolutions_empresa_idx
  ON self_storage_access_event_resolutions (empresa_id, created_at DESC);

-- Sólo inserción: una aclaración no se cambia ni se borra.
CREATE OR REPLACE FUNCTION self_storage_access_event_resolutions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'self_storage_access_event_resolutions es de sólo inserción' USING ERRCODE = 'insufficient_privilege';
END $$;
DROP TRIGGER IF EXISTS self_storage_access_event_resolutions_guard ON self_storage_access_event_resolutions;
CREATE TRIGGER self_storage_access_event_resolutions_guard BEFORE UPDATE OR DELETE ON self_storage_access_event_resolutions
  FOR EACH ROW EXECUTE FUNCTION self_storage_access_event_resolutions_guard();

-- Tabla interna del personal: RLS activada y SIN políticas para clientes
-- (por PostgREST nadie la lee ni la escribe; el servidor usa su propio rol).
ALTER TABLE self_storage_access_event_resolutions ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON self_storage_access_event_resolutions FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON self_storage_access_event_resolutions FROM authenticated;
  END IF;
END $$;
