-- =============================================================================
-- Mobilink Self Storage · 0014 · Firma por enlace seguro, evidencias y consentimientos
-- =============================================================================
--
-- El cliente firma desde un enlace que recibe por correo, sin iniciar sesión:
--
--   solicitud de firma   enlace de un solo uso, con caducidad (sólo el hash del token)
--   verificación         código de 6 dígitos enviado al MISMO correo al firmar
--   evidencias           fecha y hora, IP, navegador, nombre, método, versión y
--                        huella del documento, guardadas con el documento firmado
--   consentimientos      comunicaciones informativas y comerciales, cada uno por
--                        separado, voluntarios y SIN marcar; historial de cambios
--
-- Es una firma electrónica SIMPLE con verificación del correo del firmante. No
-- es una firma avanzada ni cualificada, y la aplicación no lo presenta así. El
-- diseño deja sitio para un proveedor externo (`provider`).
-- =============================================================================

CREATE TABLE IF NOT EXISTS self_storage_signature_requests (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id         uuid NOT NULL,
  contract_id        uuid NOT NULL,
  document_id        uuid NOT NULL REFERENCES self_storage_contract_documents (id),
  customer_id        uuid NOT NULL,
  provider           text NOT NULL DEFAULT 'interno',
  token_hash         text NOT NULL,
  email              text NOT NULL,
  expires_at         timestamptz NOT NULL,
  created_by         uuid NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  opened_at          timestamptz NULL,
  -- Código de verificación por correo (sólo su hash).
  otp_hash           text NULL,
  otp_expires_at     timestamptz NULL,
  otp_sent_count     integer NOT NULL DEFAULT 0,
  otp_failed         integer NOT NULL DEFAULT 0,
  signed_at          timestamptz NULL,
  revoked_at         timestamptz NULL,
  revoked_by         uuid NULL,
  CONSTRAINT self_storage_signature_requests_contract_fk FOREIGN KEY (contract_id, empresa_id)
    REFERENCES self_storage_contracts (id, empresa_id) ON DELETE RESTRICT,
  CONSTRAINT self_storage_signature_requests_customer_fk FOREIGN KEY (customer_id, empresa_id)
    REFERENCES self_storage_customers (id, empresa_id),
  CONSTRAINT self_storage_signature_requests_token_uq UNIQUE (token_hash),
  CONSTRAINT self_storage_signature_requests_provider_chk CHECK (provider ~ '^[a-z][a-z0-9_]{1,30}$')
);
CREATE INDEX IF NOT EXISTS self_storage_signature_requests_contract_idx ON self_storage_signature_requests (contract_id, created_at DESC);

-- Evidencias de la firma, con el documento (que ya no se puede modificar).
ALTER TABLE self_storage_contract_documents ADD COLUMN IF NOT EXISTS signature_method text NULL;
ALTER TABLE self_storage_contract_documents ADD COLUMN IF NOT EXISTS signature_evidence jsonb NULL;

-- Consentimientos del cliente: historial de sólo inserción (el vigente es el último de cada tipo).
CREATE TABLE IF NOT EXISTS self_storage_customer_consents (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id            uuid NOT NULL,
  customer_id           uuid NOT NULL,
  kind                  text NOT NULL CHECK (kind IN ('informative_communications','commercial_communications')),
  granted               boolean NOT NULL,
  source                text NOT NULL CHECK (source IN ('signature','portal','staff')),
  signature_request_id  uuid NULL REFERENCES self_storage_signature_requests (id),
  document_id           uuid NULL REFERENCES self_storage_contract_documents (id),
  ip                    text NULL,
  user_agent            text NULL,
  created_by            uuid NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT self_storage_customer_consents_customer_fk FOREIGN KEY (customer_id, empresa_id)
    REFERENCES self_storage_customers (id, empresa_id)
);
CREATE INDEX IF NOT EXISTS self_storage_customer_consents_customer_idx ON self_storage_customer_consents (customer_id, kind, created_at DESC);

CREATE OR REPLACE FUNCTION self_storage_customer_consents_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'El historial de consentimientos no se modifica: se añade uno nuevo'
    USING ERRCODE = 'insufficient_privilege';
END $$;
DROP TRIGGER IF EXISTS self_storage_customer_consents_guard ON self_storage_customer_consents;
CREATE TRIGGER self_storage_customer_consents_guard BEFORE UPDATE OR DELETE ON self_storage_customer_consents
  FOR EACH ROW EXECUTE FUNCTION self_storage_customer_consents_guard();

-- ── RLS: todo cerrado; sólo el servidor ─────────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['self_storage_signature_requests','self_storage_customer_consents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON %I FROM anon', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON %I FROM authenticated', t);
    END IF;
  END LOOP;
END $$;
