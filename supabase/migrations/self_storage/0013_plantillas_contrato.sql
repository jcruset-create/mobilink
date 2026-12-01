-- =============================================================================
-- Mobilink Self Storage · 0013 · Plantillas de contrato versionadas
-- =============================================================================
--
-- Las condiciones generales dejan de ser un único texto en la configuración:
-- cada empresa (y, si quiere, cada centro) tiene VERSIONES de su plantilla.
--
--   borrador  → se edita libremente; no se usa en ningún contrato
--   publicada → ya no se puede tocar; rige desde su fecha de entrada en vigor
--   archivada → retirada; no se usa en contratos nuevos
--
-- Al generar un contrato se usa la publicada con la fecha de entrada en vigor
-- más reciente que ya haya llegado (la del centro gana a la de la empresa). Si
-- no hay ninguna, se sigue usando el texto de la configuración (lo de antes).
-- Cada documento guarda qué plantilla usó; su texto, ya relleno, va en la
-- instantánea del documento y no cambia nunca.
-- =============================================================================

CREATE TABLE IF NOT EXISTS self_storage_contract_templates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id      uuid NOT NULL,
  center_id       uuid NULL,
  version_label   text NOT NULL,
  name            text NOT NULL DEFAULT 'Condiciones generales',
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  body            text NOT NULL,
  -- Desde cuándo rige (sólo publicadas). Puede ser futura: se programa.
  effective_from  date NULL,
  notes           text NULL,
  body_sha256     text NULL,           -- huella del texto al publicar
  created_by      uuid NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz NULL,
  published_by    uuid NULL,
  archived_at     timestamptz NULL,
  archived_by     uuid NULL,
  CONSTRAINT self_storage_contract_templates_center_fk FOREIGN KEY (center_id, empresa_id)
    REFERENCES self_storage_centers (id, empresa_id) ON DELETE RESTRICT,
  CONSTRAINT self_storage_contract_templates_id_empresa_uq UNIQUE (id, empresa_id),
  CONSTRAINT self_storage_contract_templates_label_chk CHECK (version_label ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
  CONSTRAINT self_storage_contract_templates_body_chk CHECK (length(btrim(body)) BETWEEN 1 AND 100000),
  CONSTRAINT self_storage_contract_templates_published_chk CHECK (
    status = 'draft' OR (effective_from IS NOT NULL AND published_at IS NOT NULL AND body_sha256 IS NOT NULL)
  )
);

-- La etiqueta de versión no se repite dentro de la empresa y el ámbito (empresa o centro).
CREATE UNIQUE INDEX IF NOT EXISTS self_storage_contract_templates_label_uq
  ON self_storage_contract_templates (empresa_id, coalesce(center_id, '00000000-0000-0000-0000-000000000000'::uuid), version_label);
-- Dos publicadas del mismo ámbito no pueden entrar en vigor el mismo día: no se sabría cuál rige.
CREATE UNIQUE INDEX IF NOT EXISTS self_storage_contract_templates_vigor_uq
  ON self_storage_contract_templates (empresa_id, coalesce(center_id, '00000000-0000-0000-0000-000000000000'::uuid), effective_from)
  WHERE status = 'published';
CREATE INDEX IF NOT EXISTS self_storage_contract_templates_empresa_idx
  ON self_storage_contract_templates (empresa_id, status, effective_from DESC);

-- Una publicada o archivada no cambia de texto, de etiqueta ni de fecha: sólo
-- se puede archivar (y nunca volver a borrador). Tampoco se borra.
CREATE OR REPLACE FUNCTION self_storage_contract_templates_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'Una plantilla publicada no se borra: archívala'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'self_storage_contract_templates_inmutable';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' THEN
    IF NEW.body IS DISTINCT FROM OLD.body OR NEW.version_label IS DISTINCT FROM OLD.version_label
       OR NEW.effective_from IS DISTINCT FROM OLD.effective_from OR NEW.center_id IS DISTINCT FROM OLD.center_id
       OR NEW.body_sha256 IS DISTINCT FROM OLD.body_sha256 OR NEW.status = 'draft'
       OR (OLD.status = 'archived' AND NEW.status <> 'archived') THEN
      RAISE EXCEPTION 'Una plantilla publicada no se modifica: crea una versión nueva'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'self_storage_contract_templates_inmutable';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS self_storage_contract_templates_guard ON self_storage_contract_templates;
CREATE TRIGGER self_storage_contract_templates_guard
  BEFORE UPDATE OR DELETE ON self_storage_contract_templates
  FOR EACH ROW EXECUTE FUNCTION self_storage_contract_templates_guard();

-- De qué plantilla salió cada documento (NULL: del texto de la configuración, como antes).
ALTER TABLE self_storage_contract_documents ADD COLUMN IF NOT EXISTS template_id uuid NULL;
DO $$ BEGIN
  ALTER TABLE self_storage_contract_documents
    ADD CONSTRAINT self_storage_contract_documents_template_fk
    FOREIGN KEY (template_id, empresa_id) REFERENCES self_storage_contract_templates (id, empresa_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── RLS: todo cerrado; sólo el servidor ─────────────────────────────────────
DO $$
BEGIN
  ALTER TABLE self_storage_contract_templates ENABLE ROW LEVEL SECURITY;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON self_storage_contract_templates FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON self_storage_contract_templates FROM authenticated;
  END IF;
END $$;
