-- =============================================================================
-- Mobilink Self Storage · 0021 · Arrendamientos de los trabajos programados
-- =============================================================================
--
-- NO DESTRUCTIVA: sólo crea una tabla nueva. No toca datos ni columnas
-- existentes. Idempotente (se ejecuta en cada arranque del servidor).
--
-- Marcha atrás (a mano, sólo después de volver al código anterior):
--   DROP TABLE IF EXISTS self_storage_job_leases;
-- El código anterior no la usa, así que borrarla no rompe nada.
--
--   self_storage_job_leases
--     Una fila por trabajo del planificador (`server/self-storage/jobs/`).
--     Quien consigue poner su `holder` con un `expires_at` futuro es el único
--     que ejecuta ese trabajo hasta que lo suelta o caduca. Sustituye a los
--     cerrojos consultivos de sesión (727002001…727002007), que detrás del
--     pooler de Supabase en modo transacción se quedaban huérfanos.
--     La caducidad la decide el reloj de la base (clock_timestamp), no el de
--     cada instancia. Sin datos de clientes: sólo nombres de trabajo e
--     identificadores de proceso.
-- =============================================================================

CREATE TABLE IF NOT EXISTS self_storage_job_leases (
  job          text PRIMARY KEY,
  holder       text NOT NULL,
  expires_at   timestamptz NOT NULL,
  acquired_at  timestamptz NOT NULL DEFAULT now(),
  renewed_at   timestamptz NULL
);

-- Tabla interna del servidor: RLS activada y SIN políticas para clientes
-- (por PostgREST nadie la lee ni la escribe; el servidor usa su propio rol).
ALTER TABLE self_storage_job_leases ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON self_storage_job_leases FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON self_storage_job_leases FROM authenticated;
  END IF;
END $$;
