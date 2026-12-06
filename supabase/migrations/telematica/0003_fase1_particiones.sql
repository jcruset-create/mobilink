-- =============================================================================
-- Mobilink Telemática · 0003 · Particiones mensuales
-- =============================================================================
--
-- `tel_registros` (por hora del equipo) y `tel_paquetes` (por hora de
-- recepción) se particionan por mes natural en UTC.
--
-- Dos redes de seguridad para no perder nunca un registro:
--
--   1. Una partición «resto» recoge lo que no cae en ningún mes creado: una
--      hora imposible del equipo o un mes que nadie llegó a crear. Insertar
--      no falla jamás por falta de partición.
--   2. `tel_asegurar_particiones` crea los meses que faltan. Si la partición
--      «resto» ya tiene filas de ese mes, las mueve a la nueva antes de
--      engancharla.
--
-- Cada partición es una tabla más de `public`, y en Supabase toda tabla nueva
-- nace con permisos para `anon` y `authenticated`. Por eso se les activa RLS
-- y se les retiran los permisos en el mismo momento de crearlas.
--
-- Aquí no se borra nada: la retención se decide aparte y todavía no está
-- aprobada (docs/telematica/SEGURIDAD.md).
-- =============================================================================

select tel_exigir_migracion(2);

create or replace function tel_blindar_tabla(p_tabla regclass)
returns void
language plpgsql
set search_path = public
as $$
declare
  r text;
begin
  execute format('alter table %s enable row level security', p_tabla);
  execute format('revoke all on %s from public', p_tabla);
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on %s from %I', p_tabla, r);
    end if;
  end loop;
end
$$;

-- Crea, si no existe, la partición de `p_tabla` para el mes de `p_mes`.
-- Devuelve true si la ha creado.
create or replace function tel_crear_particion_mensual(p_tabla text, p_mes date)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_columna text;
  v_desde   timestamptz;
  v_hasta   timestamptz;
  v_nombre  text;
  v_resto   text := p_tabla || '_resto';
  v_hay     boolean;
begin
  if p_tabla = 'tel_registros' then
    v_columna := 'momento';
  elsif p_tabla = 'tel_paquetes' then
    v_columna := 'recibido_en';
  else
    raise exception 'Telemática: % no es una tabla particionada conocida', p_tabla;
  end if;

  v_desde  := (date_trunc('month', p_mes)::timestamp) at time zone 'UTC';
  v_hasta  := ((date_trunc('month', p_mes) + interval '1 month')::timestamp) at time zone 'UTC';
  v_nombre := format('%s_a%sm%s', p_tabla, to_char(p_mes, 'YYYY'), to_char(p_mes, 'MM'));

  if to_regclass('public.' || v_nombre) is not null then
    return false;
  end if;

  execute format('select exists (select 1 from %I where %I >= $1 and %I < $2)', v_resto, v_columna, v_columna)
    into v_hay using v_desde, v_hasta;

  if not v_hay then
    execute format('create table %I partition of %I for values from (%L) to (%L)', v_nombre, p_tabla, v_desde, v_hasta);
  else
    -- El mes ya tiene filas en «resto». Se crea la tabla suelta, se pasan las
    -- filas y se engancha: todo en esta transacción, así que nadie ve el dato
    -- en dos sitios ni en ninguno.
    execute format('create table %I (like %I including defaults including constraints)', v_nombre, p_tabla);
    execute format(
      'with movidas as (delete from %I where %I >= $1 and %I < $2 returning *) insert into %I select * from movidas',
      v_resto, v_columna, v_columna, v_nombre
    ) using v_desde, v_hasta;
    execute format('alter table %I attach partition %I for values from (%L) to (%L)', p_tabla, v_nombre, v_desde, v_hasta);
  end if;

  perform tel_blindar_tabla(('public.' || quote_ident(v_nombre))::regclass);
  return true;
end
$$;

-- Asegura el mes anterior, el actual y los `p_meses_adelante` siguientes en
-- las dos tablas. Es lo que llama el receptor al arrancar y una vez al día
-- (y pg_cron, si se programa). Devuelve cuántas particiones ha creado.
--
-- SECURITY DEFINER: el receptor no tiene permiso para crear tablas, y no debe
-- tenerlo. Esta función es lo único de estructura que puede provocar, y solo
-- hace esto.
create or replace function tel_asegurar_particiones(p_meses_adelante integer default 3)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_meses  integer := least(greatest(coalesce(p_meses_adelante, 3), 1), 12);
  v_creadas integer := 0;
  v_tabla  text;
  i        integer;
begin
  -- Un solo proceso a la vez: dos receptores arrancando juntos no deben
  -- intentar crear la misma partición.
  perform pg_advisory_xact_lock(727003001);
  foreach v_tabla in array array['tel_registros', 'tel_paquetes'] loop
    for i in -1 .. v_meses loop
      if tel_crear_particion_mensual(v_tabla, (date_trunc('month', now() at time zone 'UTC') + make_interval(months => i))::date) then
        v_creadas := v_creadas + 1;
      end if;
    end loop;
  end loop;
  return v_creadas;
end
$$;

-- Cuántos meses futuros tienen ya partición. El diagnóstico avisa si baja de 2.
create or replace function tel_meses_con_particion(p_tabla text)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer
    from generate_series(1, 12) as g(i)
   where to_regclass(format('public.%s_a%sm%s', p_tabla,
           to_char(now() at time zone 'UTC' + make_interval(months => g.i), 'YYYY'),
           to_char(now() at time zone 'UTC' + make_interval(months => g.i), 'MM'))) is not null
     and p_tabla in ('tel_registros', 'tel_paquetes');
$$;

create table if not exists tel_registros_resto partition of tel_registros default;
create table if not exists tel_paquetes_resto partition of tel_paquetes default;

select tel_asegurar_particiones(3);

revoke all on function tel_blindar_tabla(regclass) from public;
revoke all on function tel_crear_particion_mensual(text, date) from public;
revoke all on function tel_asegurar_particiones(integer) from public;
revoke all on function tel_meses_con_particion(text) from public;

select tel_registrar_migracion(3, 'fase1_particiones');
