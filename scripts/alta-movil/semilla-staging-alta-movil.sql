-- Alta móvil y WhatsApp · semilla de STAGING (encima de la del #877).
--
-- Añade un segundo operador de Assist para probar el aislamiento entre
-- operadores (cada uno ve solo sus borradores, capturas y teléfonos).
--
-- Antes, a mano y en el Supabase de PRUEBAS (nunca en el de producción):
--   Authentication → Users → Add user → «operador.assist2@usuarios.sea»,
--   contraseña propia seguida de «#SEA», «Auto Confirm User» marcado.
--
-- Además, para probar el alta completa con Webfleet SIMULADO (WEBFLEET_SIMULADO=1):
--   · las furgonetas «PRUEBAS Furgoneta 1..3» reciben un identificador
--     Webfleet ficticio «SIM-0001..3» (solo si no tienen ninguno);
--   · los técnicos «PRUEBAS Técnico …» quedan aptos para carretera.
-- Nada de esto existe en Webfleet: las posiciones las da el simulador.
--
-- La ejecuta sola el servidor de STAGING al arrancar con ALTA_SIMULADOR=1
-- (server/assist/simulador/semilla.ts). También se puede pegar a mano.
-- Se para si la base no lleva la marca de pruebas del #877. Repetible.

-- Todo en UN bloque: si la base no está marcada, la excepción lo para todo
-- (en psql un error suelto no detiene las sentencias siguientes).
do $$
declare marca text := coalesce(current_setting('mobilink.entorno', true), '');
begin
  -- La marca, como en el arranque de staging (#877): parámetro de la base o
  -- del rol, o la tabla mobilink_meta.entorno.
  if marca <> 'pruebas' and to_regclass('mobilink_meta.entorno') is not null then
    execute 'select coalesce((select valor from mobilink_meta.entorno limit 1), '''')' into marca;
  end if;
  if marca <> 'pruebas' then
    raise exception 'Esta base no está marcada como de pruebas (mobilink.entorno). No se siembra nada.';
  end if;

  insert into app_usuarios (id, username, nombre, activo, es_superadmin, empresa_id)
  select u.id, 'operador.assist2', 'PRUEBAS Operador Assist 2', true, false,
         '00000000-0000-4000-a000-000000000001'
  from auth.users u
  where lower(u.email) = 'operador.assist2@usuarios.sea'
    and not exists (select 1 from app_usuarios a where a.id = u.id or lower(a.username) = 'operador.assist2');

  -- Mismo panel y mismo taller que «operador.assist»: así se prueba que, aun
  -- en el mismo taller, cada operador solo ve lo suyo.
  insert into app_usuario_modulos (user_id, modulo, rol)
  select a.id, 'workplanner', 'operador' from app_usuarios a
  where a.username = 'operador.assist2'
    and not exists (select 1 from app_usuario_modulos m where m.user_id = a.id and m.modulo = 'workplanner');

  insert into assist_panel_users ("userId", username, "tallerId", "esAdmin", "updatedAtMs")
  select a.id::text, a.username, (select id from assist_talleres where nombre = 'PRUEBAS Taller Norte'), false,
         (extract(epoch from now()) * 1000)::bigint
  from app_usuarios a where a.username = 'operador.assist2'
  on conflict ("userId") do nothing;

  -- Furgonetas con identificador Webfleet FICTICIO (el simulador da su posición).
  update roadside_vehicles v
     set "webfleetVehicleId" = 'SIM-000' || substring(v.name from 'PRUEBAS Furgoneta ([0-9])$'),
         "updatedAtMs" = (extract(epoch from now()) * 1000)::bigint
   where v.name ~ '^PRUEBAS Furgoneta [0-9]$' and v."webfleetVehicleId" is null;

  -- Técnicos de pruebas aptos para carretera (para elegirlos en el alta).
  update techs set "roadsideCapable" = true
   where name like 'PRUEBAS Técnico %' and coalesce("roadsideCapable", false) = false;
end $$;

select 'operador.assist2 enlazado' as que, count(*)::text as cuantos
from app_usuarios where username = 'operador.assist2'
union all
select 'furgonetas con Webfleet simulado', count(*)::text from roadside_vehicles where "webfleetVehicleId" like 'SIM-%'
union all
select 'técnicos de pruebas aptos para carretera', count(*)::text from techs where name like 'PRUEBAS Técnico %' and "roadsideCapable";
