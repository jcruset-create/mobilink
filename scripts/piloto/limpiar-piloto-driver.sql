-- ⛔ SOLO PARA UN ENTORNO DE PRUEBAS. Borra lo que creó
-- semilla-piloto-driver.sql y las solicitudes de Mobilink Driver de esas
-- asistencias (con sus respuestas, fotos registradas y eventos, en cascada).
-- El taller de pruebas se conserva y la central se desactiva (ver abajo).
--
--   psql "$DATABASE_URL" -f scripts/piloto/limpiar-piloto-driver.sql
--
-- Los ficheros de las fotos en el almacén no se borran aquí: el barrido de
-- huérfanas del módulo los quita (o se vacía la carpeta del bucket de pruebas).

\set ON_ERROR_STOP on
do $$ begin
  if coalesce(current_setting('mobilink.entorno', true), '') <> 'pruebas' then
    raise exception 'Esta base no está marcada como entorno de pruebas (mobilink.entorno). No se borra nada.';
  end if;
end $$;

begin;

do $$ begin
  if to_regclass('public.driver_solicitudes') is not null then
    delete from driver_solicitudes
     where (sistema = 'assist' and "expedienteId" in (select id from roadside_assistances where "customerName" = 'PRUEBAS Conductor'))
        or (sistema = 'central' and "expedienteId" in (select id from connect_assistances where uuid = 'piloto-driver-asistencia'));
  end if;
end $$;

delete from roadside_assistance_events where "assistanceId" in (select id from roadside_assistances where "customerName" = 'PRUEBAS Conductor');
delete from roadside_assistances where "customerName" = 'PRUEBAS Conductor';
-- El taller de pruebas se conserva: así su id (DRIVER_ASSIST_TALLERES) no cambia al resembrar.

delete from connect_status_history where "assistanceId" in (select id from connect_assistances where uuid = 'piloto-driver-asistencia');
delete from connect_assistances where uuid = 'piloto-driver-asistencia';
delete from connect_users where email = 'operador.piloto@pruebas.invalid';
-- La central NO se borra: el servidor le cuelga filas en otras 25 tablas
-- (empresa propia, tarifas, calendarios…). Se deja desactivada y con el módulo
-- apagado; la semilla la reactiva si se vuelve a sembrar.
update connect_control_centers
   set status = 'inactive', settings = (coalesce(nullif(settings::text, '')::jsonb, '{}'::jsonb) || '{"mobilinkDriver": {"activo": false}}'::jsonb)::text
 where uuid = 'piloto-driver-central';

commit;

select 'limpio' as estado;
