-- Verificación de la migración 0019_accesos_laboratorio (SOLO LECTURA).
-- Se puede pegar en el SQL Editor de Supabase o pasar por
--   bash scripts/consulta-prod.sh mobilink-access-server/docs/sql/verificar-0019.sql
-- Devuelve una fila con «todo_ok» y el detalle de cada comprobación. Funciona
-- también ANTES de migrar (todo a false): sirve de comprobación previa.
WITH c AS (
  SELECT
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'self_storage_devices' AND column_name = 'stage'
              AND data_type = 'text' AND is_nullable = 'NO' AND column_default LIKE '''lab''%') AS stage_ok,
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'self_storage_devices' AND column_name = 'last_latency_ms'
              AND data_type = 'integer' AND is_nullable = 'YES') AS latencia_ok,
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'self_storage_access_events' AND column_name = 'client_request_id'
              AND data_type = 'uuid' AND is_nullable = 'YES') AS request_id_ok,
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'self_storage_devices_stage_chk') AS chk_stage_ok,
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'self_storage_devices_latency_chk') AS chk_latencia_ok,
    EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'self_storage_access_events_client_request_uq'
              AND indexdef LIKE 'CREATE UNIQUE INDEX%(empresa_id, client_request_id)%WHERE (client_request_id IS NOT NULL)%') AS indice_unico_ok,
    EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'self_storage_access_events_fallos_idx') AS indice_fallos_ok,
    (SELECT count(*) FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid
      WHERE x.relname IN ('self_storage_access_events_client_request_uq', 'self_storage_access_events_fallos_idx') AND NOT i.indisvalid) AS indices_invalidos,
    (SELECT count(*) FROM self_storage_devices d WHERE to_jsonb(d) ->> 'stage' = 'production') AS dispositivos_en_produccion,
    (SELECT count(*) FROM self_storage_devices) AS dispositivos
)
SELECT json_build_object(
  'todo_ok', stage_ok AND latencia_ok AND request_id_ok AND chk_stage_ok AND chk_latencia_ok AND indice_unico_ok AND indice_fallos_ok AND indices_invalidos = 0,
  'stage', stage_ok, 'last_latency_ms', latencia_ok, 'client_request_id', request_id_ok,
  'restriccion_stage', chk_stage_ok, 'restriccion_latencia', chk_latencia_ok,
  'indice_unico', indice_unico_ok, 'indice_fallos', indice_fallos_ok, 'indices_invalidos', indices_invalidos,
  'dispositivos', dispositivos, 'dispositivos_en_produccion', dispositivos_en_produccion
) AS verificacion FROM c;
