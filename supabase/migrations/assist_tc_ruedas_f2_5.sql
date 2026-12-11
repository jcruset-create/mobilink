-- ============================================================
-- Mobilink Assist × TyreControl — Fase 2 · F2-5
-- Política de facturación por empresa de TyreControl (decisión D10).
--
-- Idempotente: se puede pegar varias veces. El servidor hace lo mismo al
-- arrancar, pero SOLO con las llaves de la validación encendidas
-- (TC_VINCULO_EMPRESA, TC_RUEDAS_OPERACIONES, TC_RUEDAS_EVIDENCIAS y
-- TC_RUEDAS_VALIDACION). No cambia nada de lo que funciona hoy: la tabla
-- nace vacía (= todas las empresas con la política por defecto) y la
-- facturación actual NO la consulta todavía.
--
--   tras_validacion      (por defecto) se factura tras la validación de oficina,
--                        sin depender de TyreControl.
--   requiere_confirmada  hace falta que TyreControl confirme cada operación.
--
-- Para exigir confirmación a una empresa:
--   INSERT INTO tc_politica_facturacion (tc_empresa_id, politica, actualizado_por, updated_at_ms)
--   VALUES ('<uuid de la empresa en TC>', 'requiere_confirmada', '<quién>', (extract(epoch from now())*1000)::bigint)
--   ON CONFLICT (tc_empresa_id) DO UPDATE SET politica = EXCLUDED.politica,
--     actualizado_por = EXCLUDED.actualizado_por, updated_at_ms = EXCLUDED.updated_at_ms;
-- ============================================================

CREATE TABLE IF NOT EXISTS tc_politica_facturacion (
  tc_empresa_id   UUID PRIMARY KEY,
  politica        TEXT NOT NULL DEFAULT 'tras_validacion'
                  CHECK (politica IN ('tras_validacion','requiere_confirmada')),
  actualizado_por TEXT,
  updated_at_ms   BIGINT NOT NULL
);
ALTER TABLE tc_politica_facturacion ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN REVOKE ALL ON tc_politica_facturacion FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$;
