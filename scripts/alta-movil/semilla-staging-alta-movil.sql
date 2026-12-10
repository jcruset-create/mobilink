-- Alta móvil y WhatsApp · semilla de STAGING (encima de la del #877).
--
-- Añade un segundo operador de Assist para probar el aislamiento entre
-- operadores (cada uno ve solo sus borradores, capturas y teléfonos).
--
-- Antes, a mano y en el Supabase de PRUEBAS (nunca en el de producción):
--   Authentication → Users → Add user → «operador.assist2@usuarios.sea»,
--   contraseña propia seguida de «#SEA», «Auto Confirm User» marcado.
--
-- Se para si la base no lleva la marca de pruebas del #877. Repetible.

-- Todo en UN bloque: si la base no está marcada, la excepción lo para todo
-- (en psql un error suelto no detiene las sentencias siguientes).
do $$
begin
  if coalesce(current_setting('mobilink.entorno', true), '') <> 'pruebas' then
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
end $$;

select 'operador.assist2 enlazado' as que, count(*)::text as cuantos
from app_usuarios where username = 'operador.assist2';
