-- Verificación de la migración 0020_accesos_incidencias (SOLO LECTURA).
-- Se puede pegar en el SQL Editor de Supabase o pasar por
--   bash scripts/consulta-prod.sh mobilink-access-server/docs/sql/verificar-0020.sql
-- Devuelve una fila con «todo_ok». Funciona también ANTES de migrar (todo a
-- false): sirve de comprobación previa.
WITH c AS (
  SELECT
    to_regclass('public.self_storage_access_incidents') IS NOT NULL AS tabla_ok,
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'self_storage_access_incidents_state_chk') AS chk_estado_ok,
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'self_storage_access_incidents_severity_chk') AS chk_gravedad_ok,
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'self_storage_access_incidents_resolved_chk') AS chk_resuelta_ok,
    EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'self_storage_access_incidents_open_uq'
              AND indexdef LIKE 'CREATE UNIQUE INDEX%(device_id, kind)%WHERE%') AS indice_abiertas_ok,
    COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.self_storage_access_incidents')), false) AS rls_ok,
    (SELECT count(*) FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid
      WHERE x.relname LIKE 'self_storage_access_incidents%' AND NOT i.indisvalid) AS indices_invalidos,
    -- Antes de 0020 la columna «stage» de 0019 ya tiene que estar (la regla de laboratorio la usa).
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'self_storage_devices' AND column_name = 'stage') AS stage_0019_ok
)
SELECT json_build_object(
  'todo_ok', tabla_ok AND chk_estado_ok AND chk_gravedad_ok AND chk_resuelta_ok AND indice_abiertas_ok AND rls_ok AND indices_invalidos = 0 AND stage_0019_ok,
  'tabla', tabla_ok, 'restriccion_estado', chk_estado_ok, 'restriccion_gravedad', chk_gravedad_ok, 'restriccion_resuelta', chk_resuelta_ok,
  'indice_abiertas', indice_abiertas_ok, 'rls', rls_ok, 'indices_invalidos', indices_invalidos, 'stage_0019', stage_0019_ok
) AS verificacion FROM c;
