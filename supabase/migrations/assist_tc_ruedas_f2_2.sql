-- ============================================================
-- Mobilink Assist × TyreControl — Fase 2 · F2-2
-- Permiso «validador de neumáticos» y evidencias en bucket PRIVADO.
--
-- Idempotente: se puede pegar varias veces. El servidor hace lo mismo al
-- arrancar, pero SOLO con las llaves encendidas (TC_VINCULO_EMPRESA=1 y, para
-- las evidencias, TC_RUEDAS_EVIDENCIAS=1); con las llaves apagadas esta
-- migración es la única forma de tenerlo creado de antemano, y no cambia nada
-- de lo que funciona hoy.
--
-- Qué hace:
--   1) assist_panel_users."validadorNeumaticos": permiso por usuario (D6).
--      El otro camino, el perfil `validador_neumaticos` del módulo `assist`
--      en app_usuario_modulos, no necesita DDL (el rol es texto libre).
--   2) asistencia_tc_evidencias: metadatos de las fotos de neumáticos (D2).
--      Tabla propia y no roadside_assistance_files: esa la leen la galería,
--      la APK, las estadísticas y el registro de documentos, y una evidencia
--      privada aparecería en todos esos sitios. Se enlaza con la operación
--      por client_op_id (UUID), sin clave ajena: la tabla de operaciones es
--      de otra unidad (asistencia_tc_operaciones) y una foto de la cola
--      offline puede llegar antes que su operación.
--   3) El bucket PRIVADO `assist-tc-evidencias` en Supabase Storage
--      (privado, solo imágenes, 10 MB). Si storage.buckets no existe (base que
--      no es de Supabase), se avisa y se sigue: el servidor lo crea al
--      arrancar con la llave encendida (evidenciasTc.ts · asegurarBucket).
--
-- NO toca el bucket `roadside` ni ninguna foto existente.
-- ============================================================

-- ── 1) Permiso por usuario ───────────────────────────────────
do $permiso$
begin
  if to_regclass('public.assist_panel_users') is null then
    raise notice 'Sin assist_panel_users: se creará al arrancar el servidor; vuelve a pegar esta migración después.';
    return;
  end if;
  alter table assist_panel_users
    add column if not exists "validadorNeumaticos" boolean not null default false;
end
$permiso$;

-- ── 2) Evidencias ────────────────────────────────────────────
create table if not exists asistencia_tc_evidencias (
  id               bigserial primary key,
  assistance_id    integer not null references roadside_assistances(id) on delete cascade,
  client_op_id     uuid    not null,
  rol              text    not null check (rol in ('tractora','remolque')),
  kind             text    not null check (kind in ('tc_antes','tc_despues','tc_dot','tc_profundimetro','tc_serie','tc_dano','tc_km')),
  bucket           text    not null check (bucket <> 'roadside'),
  ruta             text    not null,          -- <assistanceId>/<clientOpId>/<kind>_<ts>.<ext>
  mime_type        text    not null,
  tamano_bytes     integer not null check (tamano_bytes > 0),
  tc_empresa_id    uuid,                      -- empresa de TC del vehículo al subir (permiso para firmar)
  origen           text    not null check (origen in ('apk','panel')),
  subido_por       text    not null,
  client_action_id text,                      -- idempotencia de reenvíos de la cola offline
  capturada_at_ms  bigint,
  created_at_ms    bigint  not null,
  unique (bucket, ruta)
);
create unique index if not exists uq_tc_evid_client_action
  on asistencia_tc_evidencias (client_action_id) where client_action_id is not null;
create index if not exists idx_tc_evid_op on asistencia_tc_evidencias (assistance_id, client_op_id);

-- Cerrada a la API pública: solo el servidor (igual que asistencia_tc_vinculos).
alter table asistencia_tc_evidencias enable row level security;
do $rls$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on asistencia_tc_evidencias from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on asistencia_tc_evidencias from authenticated;
  end if;
end
$rls$;

-- ── 3) Bucket privado ────────────────────────────────────────
do $bucket$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'Sin storage.buckets: el bucket privado lo crea el servidor al arrancar con TC_RUEDAS_EVIDENCIAS=1.';
    return;
  end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('assist-tc-evidencias', 'assist-tc-evidencias', false, 10485760,
          array['image/jpeg','image/png','image/webp','image/heic'])
  on conflict (id) do update
    set public = false,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;
  -- Sin políticas sobre storage.objects para este bucket: ni anon ni
  -- authenticated pueden leerlo ni escribirlo. Solo la clave de servicio del
  -- servidor sube y firma.
end
$bucket$;

-- Comprobación (solo lectura):
--   select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'assist-tc-evidencias';
--   → public = false
--   select column_name from information_schema.columns
--    where table_name = 'assist_panel_users' and column_name = 'validadorNeumaticos';
