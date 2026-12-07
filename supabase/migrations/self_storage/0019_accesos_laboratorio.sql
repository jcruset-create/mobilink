-- =============================================================================
-- Mobilink Self Storage · 0019 · Laboratorio/producción, latencia y aperturas
-- sin duplicados
-- =============================================================================
--
-- NO DESTRUCTIVA: sólo añade columnas con valor por defecto, una restricción
-- nueva y un índice. Idempotente (se puede ejecutar más de una vez).
--
--   self_storage_devices.stage            'lab' | 'production'
--       Un dispositivo en LABORATORIO no abre para clientes, personas
--       autorizadas ni accesos temporales (motivo DEVICE_IN_LAB), no recibe
--       sus teléfonos y la cola automática no le escribe: sólo el personal,
--       a mano, desde el panel. Por defecto 'lab': un equipo recién dado de
--       alta no queda abierto a clientes hasta que alguien lo pasa a
--       producción a propósito (con su auditoría).
--
--   self_storage_devices.last_latency_ms  última latencia medida (ms) de una
--       consulta o apertura completa (servidor → pasarela → router → vuelta).
--
--   self_storage_access_events.client_request_id
--       identificador que manda el portal con cada pulsación. La misma
--       pulsación repetida (doble clic, reintento de red) devuelve el
--       resultado de la primera y NUNCA manda una segunda orden al router.
-- =============================================================================

ALTER TABLE self_storage_devices ADD COLUMN IF NOT EXISTS stage text NOT NULL DEFAULT 'lab';
DO $$ BEGIN
  ALTER TABLE self_storage_devices ADD CONSTRAINT self_storage_devices_stage_chk CHECK (stage IN ('lab','production'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE self_storage_devices ADD COLUMN IF NOT EXISTS last_latency_ms integer NULL;
DO $$ BEGIN
  ALTER TABLE self_storage_devices ADD CONSTRAINT self_storage_devices_latency_chk CHECK (last_latency_ms IS NULL OR last_latency_ms BETWEEN 0 AND 600000);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE self_storage_access_events ADD COLUMN IF NOT EXISTS client_request_id uuid NULL;
CREATE UNIQUE INDEX IF NOT EXISTS self_storage_access_events_client_request_uq
  ON self_storage_access_events (empresa_id, client_request_id) WHERE client_request_id IS NOT NULL;

-- Las incidencias del panel filtran por empresa y fecha: índice para las aperturas fallidas.
CREATE INDEX IF NOT EXISTS self_storage_access_events_fallos_idx
  ON self_storage_access_events (empresa_id, requested_at DESC) WHERE execution_status IN ('failed','timeout');
