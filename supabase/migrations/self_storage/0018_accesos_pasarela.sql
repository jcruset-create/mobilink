-- =============================================================================
-- Mobilink Self Storage · 0018 · Accesos por la pasarela del VPS, teléfonos
-- protegidos y cola de sincronización
-- =============================================================================
--
-- Los RUT241 están en la VPN de RMS; el servidor de Mobilink les habla a
-- través de la pasarela del VPS (mobilink-access-server). La app sólo guarda
-- CLAVES del registro de la pasarela, nunca IPs ni credenciales:
--
--   dispositivo.gateway_key      → «reus-puerta-01» en el registro del VPS
--   salida.gateway_door_key      → «reus-principal» (puerta = dispositivo + salida + impulso)
--
-- Teléfonos de cada dispositivo:
--   · los de clientes, personas autorizadas y temporales: CALCULADOS por el
--     motor (estado deseado, como hasta ahora);
--   · protegidos (accesos administrativos, centralitas verificadas) e
--     importados del router: REGISTRADOS aquí. Un protegido nunca se retira.
--
-- La cola distingue lo que la app quiere de lo que el router tiene de verdad
-- (sólo «synced» cuando la pasarela lo confirma releyendo el router).
-- =============================================================================

-- ── Conexión por la pasarela ────────────────────────────────────────────────
ALTER TABLE self_storage_devices DROP CONSTRAINT IF EXISTS self_storage_devices_connection_chk;
ALTER TABLE self_storage_devices ADD CONSTRAINT self_storage_devices_connection_chk
  CHECK (connection_type IN ('mock','direct_http','vpn_http','rms','gateway'));
ALTER TABLE self_storage_devices ADD COLUMN IF NOT EXISTS gateway_key text NULL;
DO $$ BEGIN
  ALTER TABLE self_storage_devices ADD CONSTRAINT self_storage_devices_gateway_key_chk
    CHECK (gateway_key IS NULL OR gateway_key ~ '^[a-z0-9][a-z0-9-]{1,62}$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE self_storage_devices ADD CONSTRAINT self_storage_devices_gateway_needs_key_chk
    CHECK (connection_type <> 'gateway' OR gateway_key IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS self_storage_devices_gateway_key_uq ON self_storage_devices (gateway_key) WHERE gateway_key IS NOT NULL;

ALTER TABLE self_storage_device_outputs ADD COLUMN IF NOT EXISTS gateway_door_key text NULL;
DO $$ BEGIN
  ALTER TABLE self_storage_device_outputs ADD CONSTRAINT self_storage_device_outputs_gateway_door_key_chk
    CHECK (gateway_door_key IS NULL OR gateway_door_key ~ '^[a-z0-9][a-z0-9-]{1,62}$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS self_storage_device_outputs_gateway_door_key_uq ON self_storage_device_outputs (gateway_door_key) WHERE gateway_door_key IS NOT NULL;

-- ── Teléfonos protegidos e importados ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS self_storage_device_phones (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id      uuid NOT NULL,
  device_id       uuid NOT NULL,
  -- E.164 (+34…) o, para una centralita verificada, sus cifras (3–8).
  phone           text NOT NULL,
  -- protected: acceso administrativo que nunca se retira.
  -- imported:  estaba en el router y nadie lo ha clasificado aún (se conserva).
  kind            text NOT NULL CHECK (kind IN ('protected','imported')),
  label           text NULL,
  short_verified  boolean NOT NULL DEFAULT false,
  active          boolean NOT NULL DEFAULT true,
  customer_id     uuid NULL,
  notes           text NULL,
  created_by      uuid NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT self_storage_device_phones_device_fk FOREIGN KEY (device_id, empresa_id)
    REFERENCES self_storage_devices (id, empresa_id) ON DELETE CASCADE,
  CONSTRAINT self_storage_device_phones_customer_fk FOREIGN KEY (customer_id, empresa_id)
    REFERENCES self_storage_customers (id, empresa_id) ON DELETE SET NULL (customer_id),
  CONSTRAINT self_storage_device_phones_phone_chk CHECK (phone ~ '^(\+[1-9][0-9]{6,14}|[0-9]{3,8})$'),
  -- Un número corto sólo si un administrador lo ha verificado.
  CONSTRAINT self_storage_device_phones_short_chk CHECK (phone LIKE '+%' OR short_verified)
);
CREATE UNIQUE INDEX IF NOT EXISTS self_storage_device_phones_active_uq ON self_storage_device_phones (device_id, phone) WHERE active;
DROP TRIGGER IF EXISTS self_storage_device_phones_touch ON self_storage_device_phones;
CREATE TRIGGER self_storage_device_phones_touch BEFORE UPDATE ON self_storage_device_phones
  FOR EACH ROW EXECUTE FUNCTION self_storage_touch_updated_at();

-- ── Cola de sincronización ──────────────────────────────────────────────────
--   pending        pendiente
--   processing     en curso con el dispositivo
--   synced         completado (el router lo confirma al releer)
--   failed         error; con next_attempt_at = reintento programado
--   manual_review  revisión manual (a medias, grupo equivocado, o demasiados fallos)
ALTER TABLE self_storage_device_syncs DROP CONSTRAINT IF EXISTS self_storage_device_syncs_status_chk;
ALTER TABLE self_storage_device_syncs ADD CONSTRAINT self_storage_device_syncs_status_chk
  CHECK (status IN ('pending','processing','synced','failed','manual_review'));
-- Lo último leído del router (en su formato) y lo que tiene sin registrar.
ALTER TABLE self_storage_device_syncs ADD COLUMN IF NOT EXISTS device_list jsonb NULL;
ALTER TABLE self_storage_device_syncs ADD COLUMN IF NOT EXISTS device_list_at timestamptz NULL;
ALTER TABLE self_storage_device_syncs ADD COLUMN IF NOT EXISTS unknown_on_device jsonb NOT NULL DEFAULT '[]'::jsonb;
-- Un teléfono retirado en Mobilink que el router aún tiene: puede abrir hasta sincronizar.
ALTER TABLE self_storage_device_syncs ADD COLUMN IF NOT EXISTS pending_removals jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE self_storage_device_syncs ADD COLUMN IF NOT EXISTS last_gateway_operation text NULL;

-- ── RLS: cerrado; sólo el servidor ──────────────────────────────────────────
ALTER TABLE self_storage_device_phones ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'REVOKE ALL ON self_storage_device_phones FROM anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'REVOKE ALL ON self_storage_device_phones FROM authenticated'; END IF;
END $$;
