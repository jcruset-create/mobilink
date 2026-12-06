-- =============================================================================
-- Mobilink Telemática · 0004 · RLS y permisos mínimos del receptor
-- =============================================================================
--
-- Tres decisiones:
--
--   1. RLS activado en TODAS las tablas `tel_*`, particiones incluidas, y sin
--      ningún permiso para `anon` ni `authenticated`. En la Fase 1 nadie lee
--      telemática desde el navegador ni desde las apps: el panel llegará por
--      la API del servidor. Las políticas por empresa se escribirán con él.
--
--   2. El receptor TCP entra con un rol propio, `tel_receptor`, que solo puede
--      lo que necesita: leer la lista de equipos, insertar conexiones,
--      paquetes y registros, y mantener el estado actual. No puede leer el
--      histórico, ni borrar, ni tocar ninguna otra tabla de Mobilink.
--
--   3. `tel_receptor` NO puede iniciar sesión. Es un rol de permisos. El
--      usuario con contraseña se crea a mano en cada entorno y hereda de él
--      (docs/telematica/DESPLIEGUE.md). Así no hay ninguna credencial en el
--      repositorio y staging y producción tienen cada uno la suya.
--
-- El servidor de Mobilink sigue entrando como propietario de las tablas, que
-- no está sujeto a RLS.
-- =============================================================================

select tel_exigir_migracion(3);

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'tel_receptor') then
    create role tel_receptor nologin;
  end if;
end
$$;

-- ── RLS y retirada de permisos en todo lo que empiece por tel_ ───────────────
do $$
declare
  t regclass;
begin
  for t in
    select c.oid::regclass
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p')
       and c.relname like 'tel\_%' escape '\'
  loop
    perform tel_blindar_tabla(t);
  end loop;
end
$$;

-- ── Funciones: solo las ejecuta quien se nombra ──────────────────────────────
-- PostgreSQL concede EXECUTE a PUBLIC en toda función nueva, y Supabase añade
-- anon y authenticated con sus privilegios por defecto. Sin esto, la API REST
-- de Supabase (/rest/v1/rpc/…) dejaría llamarlas a cualquiera con la clave
-- pública, y una de ellas es SECURITY DEFINER. El propietario (el servidor de
-- Mobilink y quien aplica las migraciones) las sigue pudiendo ejecutar.
do $$
declare
  f regprocedure;
  r text;
begin
  for f in
    select p.oid::regprocedure
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'tel\_%' escape '\'
  loop
    execute format('revoke all on function %s from public', f);
    foreach r in array array['anon', 'authenticated', 'service_role'] loop
      if exists (select 1 from pg_roles where rolname = r) then
        execute format('revoke all on function %s from %I', f, r);
      end if;
    end loop;
  end loop;
end
$$;

-- ── Permisos del receptor ────────────────────────────────────────────────────
grant usage on schema public to tel_receptor;

-- Solo las tres columnas que necesita para decidir si acepta un IMEI.
revoke all on tel_dispositivos from tel_receptor;
grant select (id, imei, estado) on tel_dispositivos to tel_receptor;

revoke all on tel_conexiones from tel_receptor;
grant insert on tel_conexiones to tel_receptor;
grant select (id, instancia, cerrada_en) on tel_conexiones to tel_receptor;
grant update (cerrada_en, motivo_cierre, bytes_recibidos, paquetes, registros, registros_nuevos)
  on tel_conexiones to tel_receptor;

-- Inserta y nada más: ni lee ni corrige lo ya guardado.
revoke all on tel_paquetes from tel_receptor;
grant insert on tel_paquetes to tel_receptor;

revoke all on tel_registros from tel_receptor;
grant insert on tel_registros to tel_receptor;

revoke all on tel_estado_actual from tel_receptor;
grant select, insert, update on tel_estado_actual to tel_receptor;

revoke all on tel_migraciones from tel_receptor;
grant select on tel_migraciones to tel_receptor;

grant execute on function tel_asegurar_particiones(integer) to tel_receptor;
grant execute on function tel_meses_con_particion(text) to tel_receptor;

-- ── Políticas del receptor ───────────────────────────────────────────────────
-- Con RLS activado, un permiso sin política no deja pasar ninguna fila.
drop policy if exists tel_dispositivos_receptor on tel_dispositivos;
create policy tel_dispositivos_receptor on tel_dispositivos
  for select to tel_receptor using (true);

drop policy if exists tel_conexiones_receptor_alta on tel_conexiones;
create policy tel_conexiones_receptor_alta on tel_conexiones
  for insert to tel_receptor with check (true);
drop policy if exists tel_conexiones_receptor_ver on tel_conexiones;
create policy tel_conexiones_receptor_ver on tel_conexiones
  for select to tel_receptor using (true);
drop policy if exists tel_conexiones_receptor_cierre on tel_conexiones;
create policy tel_conexiones_receptor_cierre on tel_conexiones
  for update to tel_receptor using (true) with check (true);

drop policy if exists tel_paquetes_receptor on tel_paquetes;
create policy tel_paquetes_receptor on tel_paquetes
  for insert to tel_receptor with check (true);

drop policy if exists tel_registros_receptor on tel_registros;
create policy tel_registros_receptor on tel_registros
  for insert to tel_receptor with check (true);

drop policy if exists tel_estado_receptor on tel_estado_actual;
create policy tel_estado_receptor on tel_estado_actual
  for all to tel_receptor using (true) with check (true);

drop policy if exists tel_migraciones_receptor on tel_migraciones;
create policy tel_migraciones_receptor on tel_migraciones
  for select to tel_receptor using (true);

-- ── Comprobación final ───────────────────────────────────────────────────────
do $$
declare
  v_sin_rls   text;
  v_abiertas  text;
begin
  select string_agg(c.relname, ', ') into v_sin_rls
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind in ('r', 'p')
     and c.relname like 'tel\_%' escape '\'
     and not c.relrowsecurity;
  if v_sin_rls is not null then
    raise exception 'Telemática: tablas sin RLS: %', v_sin_rls;
  end if;

  select string_agg(distinct p.proname, ', ') into v_abiertas
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   where n.nspname = 'public'
     and p.proname like 'tel\_%' escape '\'
     and a.privilege_type = 'EXECUTE'
     and (a.grantee = 0 or a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated')));
  if v_abiertas is not null then
    raise exception 'Telemática: funciones que puede ejecutar cualquiera: %', v_abiertas;
  end if;
end
$$;

select tel_registrar_migracion(4, 'fase1_permisos');
