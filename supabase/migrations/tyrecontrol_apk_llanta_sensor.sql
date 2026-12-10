-- ============================================================
-- TyreControl — La llanta por pasos y el sensor de presión, en la APK
--
-- 1. tc_llanta_por_pasos: también la puede usar el técnico (rol operador).
--    En el alta de la tablet se elige la llanta por pasos y la combinación
--    puede no existir todavía; la función solo crea combinaciones válidas.
-- 2. tc_alta_configurar_vehiculo (alta por ejes): guarda el sensor de cada
--    eje; el vehículo toma el del primero, y pasa a «por eje» si los ejes no
--    llevan todos la misma medida, llanta o sensor.
-- 3. tc_alta_operativa_ficha (alta operativa): admite p_sensor. Se quita la
--    versión de 4 argumentos para que no haya dos con el mismo nombre; la
--    APK vieja la sigue llamando igual (p_sensor tiene valor por defecto).
--
-- Pegar en Supabase (SQL Editor). Idempotente.
-- ============================================================

-- ── 1 ─────────────────────────────────────────────────────────
create or replace function tc_llanta_por_pasos(
  p_material text, p_medida text, p_tapacubo boolean, p_centrado text, p_agujeros int
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_material text := lower(btrim(coalesce(p_material, '')));
  v_medida   text := lower(replace(replace(coalesce(p_medida, ''), ' ', ''), ',', '.'));
  v_tapa     boolean;
  v_centrado text;
  v_id       uuid;
begin
  -- También el técnico: en el alta de la tablet elige la llanta por pasos y
  -- la combinación puede no existir todavía. Solo crea filas válidas.
  if not (tc_is_superadmin() or exists (
            select 1 from tc_usuarios where id = auth.uid() and rol in ('administrador', 'operador'))) then
    raise exception 'Sin permiso para elegir la llanta';
  end if;
  if v_material not in ('hierro', 'aluminio') then raise exception 'Tipo de llanta no válido: hierro o aluminio'; end if;
  if v_medida not in ('8.25x22.5', '9.00x22.5', '11.75x22.5') then raise exception 'Medida de llanta no válida: %', p_medida; end if;
  if p_agujeros is not null and p_agujeros not in (10, 8, 6, 5, 4) then raise exception 'Nº de agujeros no válido: %', p_agujeros; end if;

  -- El tapacubo solo existe en hierro; el offset, solo en la 11.75x22.5.
  v_tapa := case when v_material = 'hierro' then coalesce(p_tapacubo, false) else false end;
  if v_medida = '11.75x22.5' then
    if p_centrado not in ('centrada', 'desplazada') or p_centrado is null then
      raise exception 'La 11.75x22.5 tiene que ser centrada o desplazada';
    end if;
    v_centrado := p_centrado;
  end if;

  select id into v_id from tc_tipos_llanta
   where activo and material = v_material and medida = v_medida and tapacubo = v_tapa
     and coalesce(centrado, '') = coalesce(v_centrado, '') and coalesce(agujeros, 0) = coalesce(p_agujeros, 0)
   limit 1;
  if v_id is null then
    insert into tc_tipos_llanta (material, medida, tapacubo, centrado, agujeros, activo)
    values (v_material, v_medida, v_tapa, v_centrado, p_agujeros, true)
    on conflict do nothing
    returning id into v_id;
    if v_id is null then -- la ha creado otro a la vez
      select id into v_id from tc_tipos_llanta
       where activo and material = v_material and medida = v_medida and tapacubo = v_tapa
         and coalesce(centrado, '') = coalesce(v_centrado, '') and coalesce(agujeros, 0) = coalesce(p_agujeros, 0)
       limit 1;
    end if;
  end if;
  return v_id;
end $$;

-- ── 2 ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.tc_alta_configurar_vehiculo(p_vehiculo uuid, p_uso text DEFAULT NULL::text, p_ejes jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  declare
    v_veh record; v_e jsonb; v_eje int; v_ruedas int; v_medida uuid; v_llanta uuid;
    v_presion numeric; v_n int := 0; v_primero record;
  begin
    select * into v_veh from tc_vehiculos where id = p_vehiculo;
    if not found then raise exception 'Vehículo no encontrado'; end if;

    if not (tc_is_superadmin()
            or (tc_is_admin() and v_veh.empresa_id = tc_auth_empresa_id())
            or tc_operador_ve_empresa(v_veh.empresa_id)) then
      raise exception 'Sin permiso sobre este vehículo';
    end if;

    -- Una puerta estrecha: solo un vehículo que todavía no ha entrado en
    -- servicio en TyreControl, es decir, sin ninguna rueda montada y sin
    -- ninguna revisión completada. Es el caso del alta desde la foto y el de
    -- los vehículos sin tipo que se completan en su primera revisión. Los
    -- ejes de un vehículo en servicio se cambian en el panel, no desde el patio.
    if not v_veh.activo then
      raise exception 'El vehículo está dado de baja.';
    end if;
    if exists (select 1 from tc_montajes_actuales where vehiculo_id = p_vehiculo) then
      raise exception 'Este vehículo ya tiene ruedas apuntadas: los ejes ya no se cambian desde la '
        'tablet. Pídelo a oficina.';
    end if;
    if exists (select 1 from revisiones_vehiculo
                where vehiculo_id = p_vehiculo and estado_revision = 'completada') then
      raise exception 'Este vehículo ya tiene revisiones: los ejes ya no se cambian desde la '
        'tablet. Pídelo a oficina.';
    end if;
    if v_veh.tipo_vehiculo_id is null then
      raise exception 'El vehículo no tiene tipo: elige primero qué vehículo es.';
    end if;

    if p_uso is not null
       and p_uso not in ('larga_distancia', 'regional', 'urbano', 'distribucion', 'obra') then
      raise exception 'Uso no válido: %', p_uso;
    end if;

    if p_ejes is null or jsonb_typeof(p_ejes) <> 'array' then
      raise exception 'p_ejes tiene que ser una lista de ejes';
    end if;

    for v_e in select * from jsonb_array_elements(p_ejes) loop
      v_eje := nullif(v_e->>'eje', '')::int;
      -- El eje tiene que existir en el plano del tipo: las ruedas cuelgan de él.
      select count(*) into v_ruedas from tc_posiciones_vehiculo
       where tipo_vehiculo_id = v_veh.tipo_vehiculo_id and activo and eje = v_eje;
      if v_eje is null or v_ruedas = 0 then
        raise exception 'El eje % no existe en el plano de este vehículo.', v_e->>'eje';
      end if;

      v_medida := nullif(v_e->>'medida_id', '')::uuid;
      if v_medida is not null
         and not exists (select 1 from tc_cat_medidas_neumatico where id = v_medida and activo) then
        raise exception 'La medida del eje % no está en el catálogo o está dada de baja.', v_eje;
      end if;
      v_llanta := nullif(v_e->>'tipo_llanta_id', '')::uuid;
      if v_llanta is not null
         and not exists (select 1 from tc_tipos_llanta where id = v_llanta and activo) then
        raise exception 'La llanta del eje % no está en el catálogo o está dada de baja.', v_eje;
      end if;
      v_presion := nullif(v_e->>'presion_bar', '')::numeric;
      if v_presion is not null and (v_presion < 1 or v_presion > 15) then
        raise exception 'Presión objetivo imposible en el eje %: % bar.', v_eje, v_presion;
      end if;

      insert into tc_vehiculo_ejes (vehiculo_id, eje, ruedas, medida_id, tipo_llanta_id,
                                    directriz, motriz, elevable, sensor_presion)
      values (p_vehiculo, v_eje, v_ruedas, v_medida, v_llanta,
              coalesce((v_e->>'directriz')::boolean, false),
              coalesce((v_e->>'motriz')::boolean, false),
              coalesce((v_e->>'elevable')::boolean, false),
              nullif(v_e->>'sensor_presion', '')::boolean)
      on conflict (vehiculo_id, eje) do update set
        ruedas = excluded.ruedas, medida_id = excluded.medida_id,
        tipo_llanta_id = excluded.tipo_llanta_id, directriz = excluded.directriz,
        motriz = excluded.motriz, elevable = excluded.elevable,
        -- Sin la clave (una APK vieja, o «No lo sé ahora») se deja el que hubiera.
        sensor_presion = case when v_e ? 'sensor_presion' then excluded.sensor_presion
                              else tc_vehiculo_ejes.sensor_presion end;

      -- La presión objetivo de ESTE vehículo en ese eje. Sin presión, se quita
      -- la suya y manda la del tipo, si la hay.
      delete from tc_presiones_objetivo where vehiculo_id = p_vehiculo and eje = v_eje;
      if v_presion is not null then
        insert into tc_presiones_objetivo (empresa_id, vehiculo_id, eje, presion_objetivo_bar)
        values (v_veh.empresa_id, p_vehiculo, v_eje, v_presion);
      end if;
      v_n := v_n + 1;
    end loop;

    -- La medida y la llanta del vehículo son las del primer eje: son las que
    -- salen en los listados. Si los ejes no llevan todos la misma, se marca.
    select medida_id, tipo_llanta_id, sensor_presion into v_primero
      from tc_vehiculo_ejes where vehiculo_id = p_vehiculo order by eje limit 1;
    update tc_vehiculos set
      uso = p_uso,
      medida_id = coalesce(v_primero.medida_id, medida_id),
      tipo_llanta_id = coalesce(v_primero.tipo_llanta_id, tipo_llanta_id),
      sensor_presion = coalesce(v_primero.sensor_presion, sensor_presion),
      -- Por eje si los ejes no llevan todos la misma medida, la misma llanta o
      -- el mismo sensor: si no, la ficha enseñaría solo la del primero.
      medidas_por_eje = (select count(distinct medida_id) > 1
                                or count(distinct tipo_llanta_id) > 1
                                or count(distinct sensor_presion) > 1
                           from tc_vehiculo_ejes where vehiculo_id = p_vehiculo),
      updated_at = now()
     where id = p_vehiculo;

    return jsonb_build_object('vehiculo_id', p_vehiculo, 'uso', p_uso, 'ejes', v_n);
  end $function$
;

-- ── 3 ─────────────────────────────────────────────────────────
drop function if exists tc_alta_operativa_ficha(uuid, uuid, uuid, uuid);
CREATE OR REPLACE FUNCTION public.tc_alta_operativa_ficha(p_vehiculo uuid, p_tipo uuid, p_medida uuid DEFAULT NULL::uuid, p_llanta uuid DEFAULT NULL::uuid, p_sensor boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_res     jsonb;
  v_medida  uuid;
  v_llanta  uuid;
begin
  -- Permisos, plano, vehículo de baja, montajes y enlace de la configuración:
  -- todo eso ya lo decide la función del tipo. Si algo no cuadra, lanza ella y
  -- aquí no se escribe nada.
  v_res := tc_alta_operativa_tipo(p_vehiculo, p_tipo);

  if p_medida is not null then
    select id into v_medida from tc_cat_medidas_neumatico where id = p_medida and activo;
    if v_medida is null then
      raise exception 'Esa medida de neumático no está en el catálogo o está dada de baja';
    end if;
  end if;

  if p_llanta is not null then
    select id into v_llanta from tc_tipos_llanta where id = p_llanta and activo;
    if v_llanta is null then
      raise exception 'Ese tipo de llanta no está en el catálogo o está dado de baja';
    end if;
  end if;

  -- Solo se escribe si hay algo que escribir: así una reconfirmación no deja
  -- un `updated_at` nuevo haciendo creer que alguien tocó la ficha.
  if v_medida is not null or v_llanta is not null or p_sensor is not null then
    update tc_vehiculos
       set medida_id      = coalesce(v_medida, medida_id),
           tipo_llanta_id = coalesce(v_llanta, tipo_llanta_id),
           sensor_presion = coalesce(p_sensor, sensor_presion),
           updated_at     = now()
     where id = p_vehiculo
       and (v_medida is distinct from medida_id or v_llanta is distinct from tipo_llanta_id
            or p_sensor is distinct from sensor_presion);
  end if;

  -- Se devuelve lo que ha quedado de verdad en la ficha, leído de la tabla:
  -- así la APK pinta lo guardado y no lo que creía haber mandado.
  return v_res || (
    select jsonb_build_object(
             'medida_id',      v.medida_id,
             'tipo_llanta_id', v.tipo_llanta_id,
             'sensor_presion', v.sensor_presion,
             'medida',         m.valor,
             'llanta',         case when l.id is null then null
                                    else l.material || ' ' || l.medida end)
      from tc_vehiculos v
      left join tc_cat_medidas_neumatico m on m.id = v.medida_id
      left join tc_tipos_llanta          l on l.id = v.tipo_llanta_id
     where v.id = p_vehiculo);
end $function$
;

grant execute on function tc_alta_operativa_ficha(uuid, uuid, uuid, uuid, boolean) to authenticated;
