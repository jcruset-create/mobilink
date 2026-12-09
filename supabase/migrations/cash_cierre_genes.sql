-- ============================================================
-- Mobilink Cash — el cierre de Genes adjunto a cada jornada
--
--   El PDF del cierre de caja que saca Genes se guarda como un documento de
--   la jornada (operation_id NULL) marcado con clase = 'CIERRE_ERP'. Así sale
--   en su columna del histórico y en su sitio del informe de cierre, detrás
--   del arqueo, y no revuelto entre los justificantes.
--
--   Uno vivo por jornada: sustituirlo anula el anterior.
--
-- NOTA: esta migración también se aplica sola al arrancar el servidor
-- (server/cash/schema.ts). Se conserva aquí para pegar en el SQL Editor de
-- Supabase y para entornos sin ese arranque. Idempotente.
-- ============================================================

alter table cash_operation_documents
  add column if not exists clase text;

create unique index if not exists cash_docs_cierre_erp_uq
  on cash_operation_documents(session_id)
  where clase = 'CIERRE_ERP' and not anulado;
