-- =============================================================================
-- Mobilink Self Storage · 0012 · Stripe Connect: una cuenta de Stripe por empresa
-- =============================================================================
--
-- Cada empresa (Laser Boxes, TLC…) cobra en SU cuenta de Stripe, conectada a
-- la plataforma (Mobilink Solutions) con OAuth. Los cobros son directos: el
-- dinero va de su cliente a su cuenta. Mobilink no guarda ninguna clave de la
-- empresa: sólo el id de su cuenta (`acct_…`).
--
--   cuenta conectada de cada empresa      self_storage_stripe_accounts
--   estados de la conexión OAuth (CSRF)   self_storage_stripe_oauth_states
--   de qué cuenta es cada objeto Stripe   customers / contracts .stripe_account_id
-- =============================================================================

CREATE TABLE IF NOT EXISTS self_storage_stripe_accounts (
  empresa_id          uuid PRIMARY KEY,
  stripe_account_id   text NOT NULL,
  livemode            boolean NOT NULL,
  -- Lo que dice Stripe de la cuenta (se refresca con `account.updated`).
  charges_enabled     boolean NOT NULL DEFAULT false,
  details_submitted   boolean NOT NULL DEFAULT false,
  card_payments       text NULL,   -- active | pending | inactive | NULL
  sepa_debit_payments text NULL,
  display_name        text NULL,
  connected_by        uuid NULL,
  connected_at        timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  -- Una cuenta de Stripe sirve a UNA empresa: si no, sus eventos no sabrían de quién son.
  CONSTRAINT self_storage_stripe_accounts_account_uq UNIQUE (stripe_account_id),
  CONSTRAINT self_storage_stripe_accounts_account_chk CHECK (stripe_account_id ~ '^acct_[A-Za-z0-9]+$')
);

-- Un `state` por intento de conexión: sólo su hash, de un uso y con caducidad.
CREATE TABLE IF NOT EXISTS self_storage_stripe_oauth_states (
  state_hash  text PRIMARY KEY,
  empresa_id  uuid NOT NULL,
  user_id     uuid NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS self_storage_stripe_oauth_states_expires_idx ON self_storage_stripe_oauth_states (expires_at);

-- El cliente de Stripe (`cus_…`) y la suscripción (`sub_…`) existen en UNA
-- cuenta. Si la empresa conecta otra cuenta, los de la anterior no sirven.
ALTER TABLE self_storage_customers ADD COLUMN IF NOT EXISTS stripe_account_id text NULL;
ALTER TABLE self_storage_contracts ADD COLUMN IF NOT EXISTS stripe_account_id text NULL;

-- ── RLS: todo cerrado; sólo el servidor ─────────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['self_storage_stripe_accounts','self_storage_stripe_oauth_states'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON %I FROM anon', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON %I FROM authenticated', t);
    END IF;
  END LOOP;
END $$;
