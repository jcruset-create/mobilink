-- Verificación de la migración 0021_accesos_aclaraciones (SOLO LECTURA).
--   bash scripts/consulta-prod.sh mobilink-access-server/docs/sql/verificar-0021.sql
-- Funciona también ANTES de migrar (todo a false): sirve de comprobación previa.
WITH c AS (
  SELECT
    to_regclass('public.self_storage_access_event_resolutions') IS NOT NULL AS tabla_ok,
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'self_storage_access_event_resolutions_state_chk') AS chk_estado_ok,
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'self_storage_access_event_resolutions_staff_chk') AS chk_personal_ok,
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'self_storage_access_event_resolutions_event_fk') AS fk_evento_ok,
    EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'self_storage_access_event_resolutions_guard' AND NOT tgisinternal) AS solo_insercion_ok,
    COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.self_storage_access_event_resolutions')), false) AS rls_ok,
    (SELECT count(*) FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid
      WHERE x.relname LIKE 'self_storage_access_event_resolutions%' AND NOT i.indisvalid) AS indices_invalidos,
    to_regclass('public.self_storage_access_incidents') IS NOT NULL AS tabla_0020_ok
)
SELECT json_build_object(
  'todo_ok', tabla_ok AND chk_estado_ok AND chk_personal_ok AND fk_evento_ok AND solo_insercion_ok AND rls_ok AND indices_invalidos = 0 AND tabla_0020_ok,
  'tabla', tabla_ok, 'restriccion_estado', chk_estado_ok, 'restriccion_personal', chk_personal_ok, 'fk_evento', fk_evento_ok,
  'solo_insercion', solo_insercion_ok, 'rls', rls_ok, 'indices_invalidos', indices_invalidos, 'tabla_0020', tabla_0020_ok
) AS verificacion FROM c;
