-- ⛔ SOLO PARA UN ENTORNO DE PRUEBAS. No es una migración.
--
-- Datos SINTÉTICOS para probar Mobilink Driver a mano desde un móvil:
--   · un taller de Assist «PRUEBAS Mobilink Driver» y una asistencia suya;
--   · una central de Central Pro «PRUEBAS Mobilink Driver», con el módulo
--     activado solo para ella, y una asistencia suya;
--   · opcional, con `-v operador_uid=<uuid>` (un usuario del proyecto Supabase
--     de PRUEBAS, creado con el correo `piloto@usuarios.sea`): el operador de
--     Central de pruebas y el usuario «piloto» del acceso unificado.
--
--   psql "$DATABASE_URL" -v operador_uid=<uuid del usuario de pruebas> \
--        -f scripts/piloto/semilla-piloto-driver.sql
--
-- Se niega a ejecutarse en una base que no esté marcada como de pruebas
-- (`mobilink.entorno = 'pruebas'`, la misma marca que pone
-- scripts/staging/00-inicializar-destino.sh). El teléfono es 000000000, que no existe: los
-- envíos reales están apagados y el canal del piloto es «Copiar enlace».
--
-- Repetible: si ya existen, no duplica. Se borra todo con
-- scripts/piloto/limpiar-piloto-driver.sql.

\set ON_ERROR_STOP on
\if :{?operador_uid}
\else
  \set operador_uid ''
\endif

do $$ begin
  if coalesce(current_setting('mobilink.entorno', true), '') <> 'pruebas' then
    raise exception 'Esta base no está marcada como entorno de pruebas (mobilink.entorno). No se siembra nada.';
  end if;
end $$;

begin;

-- Assist: taller y asistencia
insert into assist_talleres (nombre, telefono, activo, "createdAtMs", "updatedAtMs")
select 'PRUEBAS Mobilink Driver', null, true,
       (extract(epoch from now()) * 1000)::bigint, (extract(epoch from now()) * 1000)::bigint
 where not exists (select 1 from assist_talleres where nombre = 'PRUEBAS Mobilink Driver');

insert into roadside_assistances ("trackingToken", "createdAtMs", "updatedAtMs", status, plate,
                                  "customerName", "customerPhone", address, "tallerId")
select 'piloto-driver-' || md5(random()::text),
       (extract(epoch from now()) * 1000)::bigint, (extract(epoch from now()) * 1000)::bigint,
       'pendiente', '0000PIL', 'PRUEBAS Conductor', '000000000', 'AP-7, prueba del piloto',
       (select id from assist_talleres where nombre = 'PRUEBAS Mobilink Driver')
 where not exists (select 1 from roadside_assistances where "customerName" = 'PRUEBAS Conductor');

-- Central Pro: central con el módulo activado solo para ella, y su asistencia
insert into connect_control_centers (uuid, name, status, settings, "createdAtMs", "updatedAtMs")
select 'piloto-driver-central', 'PRUEBAS Mobilink Driver', 'active',
       '{"mobilinkDriver": {"activo": true}}'::jsonb,
       (extract(epoch from now()) * 1000)::bigint, (extract(epoch from now()) * 1000)::bigint
 where not exists (select 1 from connect_control_centers where uuid = 'piloto-driver-central');
-- Si la limpieza la dejó desactivada, se reactiva.
update connect_control_centers
   set status = 'active', settings = (coalesce(nullif(settings::text, '')::jsonb, '{}'::jsonb) || '{"mobilinkDriver": {"activo": true}}'::jsonb)::text
 where uuid = 'piloto-driver-central';

insert into connect_assistances (uuid, "controlCenterId", status, "customerName", "customerPhone",
                                 address, "createdAtMs", "updatedAtMs")
select 'piloto-driver-asistencia', (select id from connect_control_centers where uuid = 'piloto-driver-central'),
       'pending', 'PRUEBAS Conductor', '000000000', 'AP-7, prueba del piloto',
       (extract(epoch from now()) * 1000)::bigint, (extract(epoch from now()) * 1000)::bigint
 where not exists (select 1 from connect_assistances where uuid = 'piloto-driver-asistencia');

-- Operador de Central de pruebas (solo si se pasa operador_uid)
insert into connect_users ("controlCenterId", "supabaseUserId", email, name, role, active, "createdAtMs", "updatedAtMs")
select (select id from connect_control_centers where uuid = 'piloto-driver-central'),
       :'operador_uid', 'operador.piloto@pruebas.invalid', 'PRUEBAS Operador', 'cc_admin', true,
       (extract(epoch from now()) * 1000)::bigint, (extract(epoch from now()) * 1000)::bigint
 where :'operador_uid' <> ''
   and not exists (select 1 from connect_users where "supabaseUserId" = :'operador_uid');

commit;

-- Usuario del acceso unificado (/acceso) para el mismo UID: solo en un proyecto
-- Supabase con el esquema de la aplicación (tabla app_usuarios). Entra con el
-- usuario «piloto». Es superadministrador SOLO de este entorno de pruebas.
select (to_regclass('public.app_usuarios') is not null and :'operador_uid' <> '') as hay_usuarios \gset
\if :hay_usuarios
insert into app_usuarios (id, username, nombre, activo, es_superadmin)
values (:'operador_uid'::uuid, 'piloto', 'PRUEBAS Piloto', true, true)
on conflict (id) do nothing;
\endif

-- Lo que hay que apuntar: el id del taller va a DRIVER_ASSIST_TALLERES.
select 'taller Assist (DRIVER_ASSIST_TALLERES)' as que, id::text as valor from assist_talleres where nombre = 'PRUEBAS Mobilink Driver'
union all
select 'asistencia Assist', id::text from roadside_assistances where "customerName" = 'PRUEBAS Conductor'
union all
select 'central de pruebas', id::text from connect_control_centers where uuid = 'piloto-driver-central'
union all
select 'asistencia Central', id::text from connect_assistances where uuid = 'piloto-driver-asistencia'
union all
select 'operador Central', coalesce((select email from connect_users where "supabaseUserId" = :'operador_uid'), '(no creado: falta operador_uid)');
