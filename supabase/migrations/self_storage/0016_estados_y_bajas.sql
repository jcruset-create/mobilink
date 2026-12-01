-- =============================================================================
-- Mobilink Self Storage · 0016 · Situación del contrato, bajas e historial de estados
-- =============================================================================
--
-- El ciclo operativo del contrato (`status`) no cambia: de él dependen la
-- facturación, los accesos y la ocupación del trastero. Encima va la
-- SITUACIÓN (`stage`), que es lo que ve la gente:
--
--   draft               borrador
--   pending_signature   pendiente de firma
--   signed              firmado (paso: queda en el historial)
--   pending_payment     pendiente de pago
--   active              activo
--   ending              en proceso de baja (baja pedida, con fecha de fin)
--   in_arrears          en situación de impago (hay un impago abierto)
--   pending_return      pendiente de devolución del trastero (pasó la fecha de fin)
--   suspended           suspendido (seguridad, incidencia o manual)
--   terminated          finalizado
--   resolved            resuelto (lo resuelve la empresa por incumplimiento)
--   cancelled           cancelado (no llegó a empezar)
--
-- La situación la calcula la base a partir del propio contrato, así que no se
-- puede descuadrar; y cada cambio queda en un historial que no se modifica,
-- con su fecha, quién lo hizo y el motivo.
-- =============================================================================

ALTER TABLE self_storage_contracts ADD COLUMN IF NOT EXISTS stage text NOT NULL DEFAULT 'draft';
ALTER TABLE self_storage_contracts ADD COLUMN IF NOT EXISTS cancellation_requested_at timestamptz NULL;
ALTER TABLE self_storage_contracts ADD COLUMN IF NOT EXISTS return_pending_since date NULL;
ALTER TABLE self_storage_contracts ADD COLUMN IF NOT EXISTS in_arrears_since timestamptz NULL;
ALTER TABLE self_storage_contracts ADD COLUMN IF NOT EXISTS termination_kind text NULL;
DO $$ BEGIN
  ALTER TABLE self_storage_contracts ADD CONSTRAINT self_storage_contracts_termination_kind_chk
    CHECK (termination_kind IS NULL OR termination_kind IN ('ended','resolved'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE self_storage_contracts ADD CONSTRAINT self_storage_contracts_stage_chk CHECK (stage IN
    ('draft','pending_signature','pending_payment','active','ending','in_arrears','pending_return','suspended','terminated','resolved','cancelled'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS self_storage_contracts_stage_idx ON self_storage_contracts (empresa_id, stage);

CREATE OR REPLACE FUNCTION self_storage_contract_stage(
  p_status self_storage_contract_status, p_kind text, p_return date, p_arrears timestamptz, p_cancel timestamptz
) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_status = 'draft' THEN 'draft'
    WHEN p_status = 'pending_signature' THEN 'pending_signature'
    WHEN p_status = 'pending_payment' THEN 'pending_payment'
    WHEN p_status = 'cancelled' THEN 'cancelled'
    WHEN p_status = 'terminated' THEN CASE WHEN p_kind = 'resolved' THEN 'resolved' ELSE 'terminated' END
    WHEN p_return IS NOT NULL THEN 'pending_return'
    WHEN p_arrears IS NOT NULL THEN 'in_arrears'
    WHEN p_cancel IS NOT NULL THEN 'ending'
    WHEN p_status = 'suspended' THEN 'suspended'
    ELSE 'active'
  END
$$;

-- ── Historial de estados ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS self_storage_contract_status_history (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq          bigserial NOT NULL,
  empresa_id   uuid NOT NULL,
  contract_id  uuid NOT NULL,
  from_stage   text NULL,
  to_stage     text NOT NULL,
  changed_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Quién y por qué: lo completa la auditoría de la MISMA transacción.
  actor_type   text NULL,
  actor_id     uuid NULL,
  actor_name   text NULL,
  reason       text NULL,
  txid         bigint NOT NULL DEFAULT txid_current(),
  CONSTRAINT self_storage_contract_status_history_contract_fk FOREIGN KEY (contract_id, empresa_id)
    REFERENCES self_storage_contracts (id, empresa_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS self_storage_contract_status_history_contract_idx ON self_storage_contract_status_history (contract_id, seq);
CREATE INDEX IF NOT EXISTS self_storage_contract_status_history_txid_idx ON self_storage_contract_status_history (txid);

-- No se modifica. Dos excepciones: completar «quién y por qué» dentro de la
-- transacción que hizo el cambio, y la cascada al borrar el contrato entero
-- (que la aplicación no hace: sólo las bases de pruebas).
CREATE OR REPLACE FUNCTION self_storage_contract_status_history_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.txid = txid_current()
     AND NEW.id = OLD.id AND NEW.seq = OLD.seq AND NEW.empresa_id = OLD.empresa_id AND NEW.contract_id = OLD.contract_id
     AND NEW.from_stage IS NOT DISTINCT FROM OLD.from_stage AND NEW.to_stage = OLD.to_stage
     AND NEW.changed_at = OLD.changed_at AND NEW.txid = OLD.txid
     AND (OLD.actor_type IS NULL OR NEW.actor_type = OLD.actor_type)
     AND (OLD.reason IS NULL OR NEW.reason = OLD.reason) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'El historial de estados del contrato no se modifica'
    USING ERRCODE = 'insufficient_privilege';
END $$;
DROP TRIGGER IF EXISTS self_storage_contract_status_history_guard ON self_storage_contract_status_history;
CREATE TRIGGER self_storage_contract_status_history_guard BEFORE UPDATE OR DELETE ON self_storage_contract_status_history
  FOR EACH ROW EXECUTE FUNCTION self_storage_contract_status_history_guard();

-- ── La situación se calcula sola y cada cambio se apunta ────────────────────
CREATE OR REPLACE FUNCTION self_storage_contract_stage_set() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.stage := self_storage_contract_stage(NEW.status, NEW.termination_kind, NEW.return_pending_since, NEW.in_arrears_since, NEW.cancellation_requested_at);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS self_storage_contract_stage_set ON self_storage_contracts;
CREATE TRIGGER self_storage_contract_stage_set BEFORE INSERT OR UPDATE ON self_storage_contracts
  FOR EACH ROW EXECUTE FUNCTION self_storage_contract_stage_set();

CREATE OR REPLACE FUNCTION self_storage_contract_stage_log() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  desde text := NULL;
  motivo text := NULL;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.stage = OLD.stage THEN
      RETURN NEW;
    END IF;
    desde := OLD.stage;
  END IF;
  -- «Firmado» dura un instante (al firmar pasa a pendiente de pago), pero es
  -- un hito del contrato: queda apuntado.
  IF desde = 'pending_signature' AND NEW.stage IN ('pending_payment','active') THEN
    INSERT INTO self_storage_contract_status_history (empresa_id, contract_id, from_stage, to_stage)
    VALUES (NEW.empresa_id, NEW.id, desde, 'signed');
    desde := 'signed';
  END IF;
  -- Los cambios que vienen de un impago no los decide nadie en ese momento:
  -- llevan su explicación de serie.
  IF NEW.stage = 'in_arrears' THEN
    motivo := 'Hay un impago abierto';
  ELSIF desde = 'in_arrears' AND NEW.stage IN ('active','ending','suspended','pending_return') THEN
    motivo := 'Impago regularizado';
  END IF;
  INSERT INTO self_storage_contract_status_history (empresa_id, contract_id, from_stage, to_stage, reason)
  VALUES (NEW.empresa_id, NEW.id, desde, NEW.stage, motivo);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS self_storage_contract_stage_log ON self_storage_contracts;

-- ── Contratos que ya existían ───────────────────────────────────────────────
-- Se pone la situación que les toca ANTES de activar el apunte automático: su
-- primera línea del historial es la de partida, no un cambio inventado.
UPDATE self_storage_contracts k
   SET in_arrears_since = (SELECT min(d.opened_at) FROM self_storage_dunning_cases d WHERE d.contract_id = k.id AND d.status = 'open')
 WHERE k.in_arrears_since IS DISTINCT FROM
       (SELECT min(d.opened_at) FROM self_storage_dunning_cases d WHERE d.contract_id = k.id AND d.status = 'open');
UPDATE self_storage_contracts k SET stage = stage
 WHERE k.stage <> self_storage_contract_stage(k.status, k.termination_kind, k.return_pending_since, k.in_arrears_since, k.cancellation_requested_at);
UPDATE self_storage_contracts k SET termination_kind = 'ended' WHERE k.status = 'terminated' AND k.termination_kind IS NULL;
CREATE TRIGGER self_storage_contract_stage_log AFTER INSERT OR UPDATE ON self_storage_contracts
  FOR EACH ROW EXECUTE FUNCTION self_storage_contract_stage_log();

-- Los que no tienen ninguna línea (creados antes de esta migración): la de partida.
INSERT INTO self_storage_contract_status_history (empresa_id, contract_id, from_stage, to_stage, actor_type, actor_name, reason)
SELECT k.empresa_id, k.id, NULL, k.stage, 'system', 'Sistema', 'Situación al activarse el historial de estados'
  FROM self_storage_contracts k
 WHERE NOT EXISTS (SELECT 1 FROM self_storage_contract_status_history h WHERE h.contract_id = k.id);


-- ── En situación de impago: mientras haya un impago abierto ─────────────────
CREATE OR REPLACE FUNCTION self_storage_dunning_arrears_sync() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.contract_id IS NOT NULL THEN
    UPDATE self_storage_contracts k
       SET in_arrears_since = (SELECT min(d.opened_at) FROM self_storage_dunning_cases d WHERE d.contract_id = k.id AND d.status = 'open')
     WHERE k.id = NEW.contract_id
       AND k.in_arrears_since IS DISTINCT FROM
           (SELECT min(d.opened_at) FROM self_storage_dunning_cases d WHERE d.contract_id = k.id AND d.status = 'open');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS self_storage_dunning_arrears_sync ON self_storage_dunning_cases;
CREATE TRIGGER self_storage_dunning_arrears_sync AFTER INSERT OR UPDATE ON self_storage_dunning_cases
  FOR EACH ROW EXECUTE FUNCTION self_storage_dunning_arrears_sync();

-- ── Solicitudes de baja ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS self_storage_cancellation_requests (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id          uuid NOT NULL,
  contract_id         uuid NOT NULL,
  customer_id         uuid NOT NULL,
  source              text NOT NULL CHECK (source IN ('staff','portal')),
  status              text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','withdrawn','completed')),
  requested_at        timestamptz NOT NULL DEFAULT now(),
  requested_by        uuid NULL,
  requested_by_name   text NULL,
  -- Lo que pidió, el preaviso vigente ese día y la fecha que resulta.
  desired_end_date    date NULL,
  notice_days         integer NOT NULL CHECK (notice_days >= 0),
  earliest_end_date   date NOT NULL,
  effective_end_date  date NOT NULL,
  notice_waived       boolean NOT NULL DEFAULT false,
  waiver_reason       text NULL,
  reason              text NULL,
  withdrawn_at        timestamptz NULL,
  withdrawn_by        uuid NULL,
  withdrawal_reason   text NULL,
  completed_at        timestamptz NULL,
  CONSTRAINT self_storage_cancellation_requests_contract_fk FOREIGN KEY (contract_id, empresa_id)
    REFERENCES self_storage_contracts (id, empresa_id) ON DELETE CASCADE,
  CONSTRAINT self_storage_cancellation_requests_customer_fk FOREIGN KEY (customer_id, empresa_id)
    REFERENCES self_storage_customers (id, empresa_id),
  CONSTRAINT self_storage_cancellation_requests_waiver_chk CHECK (NOT notice_waived OR waiver_reason IS NOT NULL)
);
-- Una sola baja en curso por contrato.
CREATE UNIQUE INDEX IF NOT EXISTS self_storage_cancellation_requests_scheduled_uq
  ON self_storage_cancellation_requests (contract_id) WHERE status = 'scheduled';
CREATE INDEX IF NOT EXISTS self_storage_cancellation_requests_contract_idx ON self_storage_cancellation_requests (contract_id, requested_at DESC);

-- ── RLS: todo cerrado; sólo el servidor ─────────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['self_storage_contract_status_history','self_storage_cancellation_requests'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON %I FROM anon', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON %I FROM authenticated', t);
    END IF;
  END LOOP;
END $$;
