-- =============================================================================
-- Mobilink Self Storage · 0017 · Flujo de deuda, tareas y comunicaciones
-- =============================================================================
--
-- El motor de impagos pasa de «dos avisos y bloqueo» a un flujo completo, con
-- días configurables contados desde el impago (día 0):
--
--   día 1    aviso de impago                      correo al cliente
--   día 5    recordatorio                         correo al cliente
--   día 10   requerimiento de pago                correo al cliente
--   día 10   bloqueo del acceso                   automático (como hasta ahora)
--   día 20   aviso formal                         correo al cliente
--   día 30   revisión para posible resolución     TAREA para una persona
--   día 45   valoración de reclamación legal      TAREA para una persona
--
-- Lo que tiene consecuencias jurídicas (resolver el contrato, reclamar) NO se
-- automatiza: el sistema crea la tarea y decide una persona. Nada de esto
-- abre un trastero ni dispone de lo que hay dentro.
-- =============================================================================

ALTER TABLE self_storage_dunning_cases ADD COLUMN IF NOT EXISTS demand_notice_at timestamptz NULL;
ALTER TABLE self_storage_dunning_cases ADD COLUMN IF NOT EXISTS formal_notice_at timestamptz NULL;
ALTER TABLE self_storage_dunning_cases ADD COLUMN IF NOT EXISTS resolution_review_at timestamptz NULL;
ALTER TABLE self_storage_dunning_cases ADD COLUMN IF NOT EXISTS legal_review_at timestamptz NULL;

-- ── Tareas pendientes de una persona ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS self_storage_tasks (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id        uuid NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('dunning_resolution_review','dunning_legal_review','unit_return_pending')),
  title             text NOT NULL,
  description       text NULL,
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','dismissed','obsolete')),
  customer_id       uuid NULL,
  contract_id       uuid NULL,
  invoice_id        uuid NULL,
  dunning_case_id   uuid NULL REFERENCES self_storage_dunning_cases (id) ON DELETE CASCADE,
  -- Una sola tarea viva de cada tipo por asunto (caso de impago o contrato).
  dedupe_key        text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  closed_at         timestamptz NULL,
  closed_by         uuid NULL,
  closed_by_name    text NULL,
  -- Qué se decidió y por qué (obligatorio al cerrarla una persona).
  outcome           text NULL,
  notes             text NULL,
  CONSTRAINT self_storage_tasks_dedupe_uq UNIQUE (empresa_id, dedupe_key),
  CONSTRAINT self_storage_tasks_customer_fk FOREIGN KEY (customer_id, empresa_id)
    REFERENCES self_storage_customers (id, empresa_id) ON DELETE CASCADE,
  CONSTRAINT self_storage_tasks_contract_fk FOREIGN KEY (contract_id, empresa_id)
    REFERENCES self_storage_contracts (id, empresa_id) ON DELETE CASCADE,
  CONSTRAINT self_storage_tasks_closed_chk CHECK ((status = 'open') = (closed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS self_storage_tasks_open_idx ON self_storage_tasks (empresa_id, status, created_at);
CREATE INDEX IF NOT EXISTS self_storage_tasks_contract_idx ON self_storage_tasks (contract_id);

-- ── Comunicaciones con el cliente apuntadas a mano ──────────────────────────
-- Los correos automáticos ya quedan en `self_storage_notifications`. Aquí va
-- lo que no pasa por el sistema: una llamada, una carta, un burofax, una
-- conversación en el mostrador. Sólo se añade.
CREATE TABLE IF NOT EXISTS self_storage_communications (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id       uuid NOT NULL,
  customer_id      uuid NOT NULL,
  contract_id      uuid NULL,
  dunning_case_id  uuid NULL REFERENCES self_storage_dunning_cases (id) ON DELETE CASCADE,
  channel          text NOT NULL CHECK (channel IN ('phone','email','letter','registered_letter','in_person','sms','other')),
  direction        text NOT NULL DEFAULT 'outbound' CHECK (direction IN ('outbound','inbound')),
  summary          text NOT NULL,
  occurred_at      timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NULL,
  created_by_name  text NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT self_storage_communications_customer_fk FOREIGN KEY (customer_id, empresa_id)
    REFERENCES self_storage_customers (id, empresa_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS self_storage_communications_case_idx ON self_storage_communications (dunning_case_id, occurred_at);
CREATE INDEX IF NOT EXISTS self_storage_communications_customer_idx ON self_storage_communications (customer_id, occurred_at);

CREATE OR REPLACE FUNCTION self_storage_communications_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'El historial de comunicaciones no se modifica: se añade una nueva'
    USING ERRCODE = 'insufficient_privilege';
END $$;
DROP TRIGGER IF EXISTS self_storage_communications_guard ON self_storage_communications;
CREATE TRIGGER self_storage_communications_guard BEFORE UPDATE OR DELETE ON self_storage_communications
  FOR EACH ROW EXECUTE FUNCTION self_storage_communications_guard();

-- ── RLS: todo cerrado; sólo el servidor ─────────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['self_storage_tasks','self_storage_communications'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON %I FROM anon', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON %I FROM authenticated', t);
    END IF;
  END LOOP;
END $$;
