-- =============================================================================
-- Mobilink Self Storage · 0015 · Fianzas: estados, movimientos y justificantes
-- =============================================================================
--
-- La fianza se cobra en la primera factura (línea `deposit`, separada de la
-- renta) y se lleva aparte de los ingresos: cada contrato con fianza tiene su
-- ficha y su historial de movimientos.
--
--   pending_collection   pendiente de cobro (la primera factura sin pagar)
--   collected            cobrada (al pagarse la factura que la incluye)
--   held                 retenida (revisión, daños o discrepancia)
--   pending_refund       pendiente de devolución (contrato acabado)
--   partially_refunded   devuelta parcialmente
--   refunded             devuelta totalmente
--   applied_to_debt      aplicada a cantidades adeudadas, sin devolución
--
-- Las deducciones se justifican (motivo y, si hay, fotos, documentos o
-- facturas) y el historial no se modifica: se añade un movimiento nuevo.
-- =============================================================================

-- Pagos aplicados con la fianza (sin dinero nuevo: sale del saldo de la fianza).
ALTER TYPE self_storage_payment_method ADD VALUE IF NOT EXISTS 'deposit';
-- Lo registra siempre una persona (al liquidar la fianza). Se compara como
-- texto: el valor nuevo del enum no se puede usar en la misma transacción.
ALTER TABLE self_storage_payments DROP CONSTRAINT IF EXISTS self_storage_payments_origin_chk;
ALTER TABLE self_storage_payments ADD CONSTRAINT self_storage_payments_origin_chk CHECK (
  (payment_method::text IN ('card','sepa') AND (stripe_payment_intent_id IS NOT NULL OR stripe_invoice_id IS NOT NULL))
  OR (payment_method::text IN ('bank_transfer','cash','deposit') AND recorded_by IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS self_storage_deposits (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id         uuid NOT NULL,
  contract_id        uuid NOT NULL,
  customer_id        uuid NOT NULL,
  -- Lo pactado en el contrato.
  amount             numeric(12,2) NOT NULL CHECK (amount >= 0),
  status             text NOT NULL DEFAULT 'pending_collection' CHECK (status IN
                       ('pending_collection','collected','held','pending_refund','partially_refunded','refunded','applied_to_debt')),
  -- Lo cobrado de verdad y lo que ha salido después.
  collected_amount   numeric(12,2) NOT NULL DEFAULT 0 CHECK (collected_amount >= 0),
  deducted_amount    numeric(12,2) NOT NULL DEFAULT 0 CHECK (deducted_amount >= 0),
  applied_amount     numeric(12,2) NOT NULL DEFAULT 0 CHECK (applied_amount >= 0),
  refunded_amount    numeric(12,2) NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0),
  collected_at       timestamptz NULL,
  collected_invoice_id uuid NULL,
  -- Desde cuándo se cuenta el plazo de devolución y hasta cuándo hay.
  returned_unit_at   date NULL,
  refund_due_date    date NULL,
  -- De dónde vino la retención, para volver allí al levantarla.
  held_from          text NULL,
  hold_reason        text NULL,
  settled_at         timestamptz NULL,
  statement_sent_at  timestamptz NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT self_storage_deposits_contract_uq UNIQUE (contract_id),
  CONSTRAINT self_storage_deposits_id_empresa_uq UNIQUE (id, empresa_id),
  CONSTRAINT self_storage_deposits_contract_fk FOREIGN KEY (contract_id, empresa_id)
    REFERENCES self_storage_contracts (id, empresa_id) ON DELETE CASCADE,
  CONSTRAINT self_storage_deposits_customer_fk FOREIGN KEY (customer_id, empresa_id)
    REFERENCES self_storage_customers (id, empresa_id),
  -- Nunca sale más de lo que entró.
  CONSTRAINT self_storage_deposits_saldo_chk CHECK (deducted_amount + applied_amount + refunded_amount <= collected_amount)
);
CREATE INDEX IF NOT EXISTS self_storage_deposits_empresa_status_idx ON self_storage_deposits (empresa_id, status);

CREATE TABLE IF NOT EXISTS self_storage_deposit_movements (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id       uuid NOT NULL,
  deposit_id       uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN
                     ('collected','contract_ended','held','released','deduction','applied_to_debt','refund','statement_sent')),
  amount           numeric(12,2) NULL CHECK (amount IS NULL OR amount > 0),
  status_before    text NULL,
  status_after     text NULL,
  -- Deducciones: a qué responde (cláusula 4 del contrato modelo).
  category         text NULL CHECK (category IS NULL OR category IN ('damage','cleaning','access_device','legal_costs','other')),
  description      text NULL,
  -- Factura y pago de la empresa (el servidor lo comprueba): sin clave externa
  -- para que el historial no impida rectificar ni limpie nada al borrar.
  invoice_id       uuid NULL,
  payment_id       uuid NULL,
  refund_method    text NULL CHECK (refund_method IS NULL OR refund_method IN ('bank_transfer','cash','card')),
  refund_reference text NULL,
  created_by       uuid NULL,
  actor_type       text NOT NULL DEFAULT 'staff',
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT self_storage_deposit_movements_deposit_fk FOREIGN KEY (deposit_id, empresa_id)
    REFERENCES self_storage_deposits (id, empresa_id) ON DELETE CASCADE,
  CONSTRAINT self_storage_deposit_movements_deduccion_chk CHECK (kind <> 'deduction' OR (category IS NOT NULL AND amount IS NOT NULL AND description IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS self_storage_deposit_movements_deposit_idx ON self_storage_deposit_movements (deposit_id, created_at);

CREATE TABLE IF NOT EXISTS self_storage_deposit_attachments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id    uuid NOT NULL,
  deposit_id    uuid NOT NULL,
  movement_id   uuid NULL REFERENCES self_storage_deposit_movements (id) ON DELETE CASCADE,
  file_name     text NOT NULL,
  content_type  text NOT NULL,
  size_bytes    integer NOT NULL CHECK (size_bytes > 0),
  sha256        text NOT NULL,
  storage_path  text NOT NULL,
  description   text NULL,
  created_by    uuid NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT self_storage_deposit_attachments_deposit_fk FOREIGN KEY (deposit_id, empresa_id)
    REFERENCES self_storage_deposits (id, empresa_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS self_storage_deposit_attachments_deposit_idx ON self_storage_deposit_attachments (deposit_id, created_at);

-- Historial y justificantes: sólo se añaden. Lo único que los borra es la
-- cascada al borrar el contrato entero (que la aplicación no hace: sólo las
-- bases de pruebas), y eso llega desde otro disparador (profundidad > 1).
CREATE OR REPLACE FUNCTION self_storage_deposit_history_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'El historial de la fianza no se modifica: se añade un movimiento nuevo'
    USING ERRCODE = 'insufficient_privilege';
END $$;
DROP TRIGGER IF EXISTS self_storage_deposit_movements_guard ON self_storage_deposit_movements;
CREATE TRIGGER self_storage_deposit_movements_guard BEFORE UPDATE OR DELETE ON self_storage_deposit_movements
  FOR EACH ROW EXECUTE FUNCTION self_storage_deposit_history_guard();
DROP TRIGGER IF EXISTS self_storage_deposit_attachments_guard ON self_storage_deposit_attachments;
CREATE TRIGGER self_storage_deposit_attachments_guard BEFORE UPDATE OR DELETE ON self_storage_deposit_attachments
  FOR EACH ROW EXECUTE FUNCTION self_storage_deposit_history_guard();

-- ── La ficha de la fianza sigue al contrato ─────────────────────────────────
-- Se crea con el contrato y, mientras no se haya cobrado, sigue el importe
-- pactado (si pasa a 0 y no hay nada cobrado, desaparece).
CREATE OR REPLACE FUNCTION self_storage_contract_deposit_sync() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.deposit_amount > 0 THEN
    INSERT INTO self_storage_deposits (empresa_id, contract_id, customer_id, amount)
    VALUES (NEW.empresa_id, NEW.id, NEW.customer_id, NEW.deposit_amount)
    ON CONFLICT (contract_id) DO UPDATE SET amount = EXCLUDED.amount, updated_at = now()
      WHERE self_storage_deposits.status = 'pending_collection';
  ELSE
    DELETE FROM self_storage_deposits
     WHERE contract_id = NEW.id AND status = 'pending_collection' AND collected_amount = 0;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS self_storage_contract_deposit_sync ON self_storage_contracts;
CREATE TRIGGER self_storage_contract_deposit_sync AFTER INSERT OR UPDATE OF deposit_amount ON self_storage_contracts
  FOR EACH ROW EXECUTE FUNCTION self_storage_contract_deposit_sync();

-- ── Contratos que ya existían ───────────────────────────────────────────────
-- Cobrada si se pagó la factura que la incluye; pendiente de cobro si no.
INSERT INTO self_storage_deposits (empresa_id, contract_id, customer_id, amount, status, collected_amount, collected_at, collected_invoice_id)
SELECT x.empresa_id, x.id, x.customer_id, x.deposit_amount,
       CASE WHEN x.factura IS NOT NULL THEN 'collected' ELSE 'pending_collection' END,
       coalesce((SELECT sum(it.total) FROM self_storage_invoice_items it WHERE it.invoice_id = x.factura AND it.item_type = 'deposit'), 0),
       (SELECT i.paid_at FROM self_storage_invoices i WHERE i.id = x.factura),
       x.factura
  FROM (
    SELECT k.empresa_id, k.id, k.customer_id, k.deposit_amount,
           (SELECT i.id FROM self_storage_invoices i
             WHERE i.contract_id = k.id AND i.status = 'paid'
               AND EXISTS (SELECT 1 FROM self_storage_invoice_items it WHERE it.invoice_id = i.id AND it.item_type = 'deposit')
             ORDER BY i.paid_at LIMIT 1) AS factura
      FROM self_storage_contracts k
     WHERE k.deposit_amount > 0
  ) x
ON CONFLICT (contract_id) DO NOTHING;

-- ── RLS: todo cerrado; sólo el servidor ─────────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['self_storage_deposits','self_storage_deposit_movements','self_storage_deposit_attachments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON %I FROM anon', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON %I FROM authenticated', t);
    END IF;
  END LOOP;
END $$;
