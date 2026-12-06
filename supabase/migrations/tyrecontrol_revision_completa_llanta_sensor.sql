-- ============================================================
-- TyreControl — La revisión de la tablet completa la llanta y el sensor
--
-- Al cerrar una revisión, si al vehículo le falta la llanta o el sensor de
-- presión, la APK los pregunta y los manda aquí. Solo RELLENA lo que está
-- vacío: una llanta o un sensor ya puestos no se tocan (cambiarlos sigue
-- siendo cosa del panel).
--
-- La llanta llega por pasos ({material, medida, tapacubo, centrado,
-- agujeros}) y no como id: sin red la tablet no puede pedir la combinación a
-- la base, y la guarda en su cola tal cual. Aquí se busca o se crea con
-- tc_llanta_por_pasos, con sus mismas reglas.
--
--   p_llanta / p_sensor: del vehículo (y de todos sus ejes que no lo tengan).
--   p_ejes: [{eje, llanta: {...}|null, sensor_presion: bool|null}] para un
--           vehículo con medidas por eje en el que se ha elegido eje a eje.
--
-- Pegar en Supabase (SQL Editor). Idempotente.
-- ============================================================

create or replace function tc_revision_completar_ficha(
  p_vehiculo uuid, p_llanta jsonb default null, p_sensor boolean default null, p_ejes jsonb default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_veh    record;
  v_llanta uuid;
  v_e      jsonb;
  v_eje    int;
  v_l      uuid;
  v_n      int := 0;
begin
  select * into v_veh from tc_vehiculos where id = p_vehiculo;
  if not found then raise exception 'Vehículo no encontrado'; end if;
  if not (tc_is_superadmin()
          or (tc_is_admin() and v_veh.empresa_id = tc_auth_empresa_id())
          or tc_operador_ve_empresa(v_veh.empresa_id)) then
    raise exception 'Sin permiso sobre este vehículo';
  end if;

  if p_llanta is not null and jsonb_typeof(p_llanta) = 'object' then
    v_llanta := tc_llanta_por_pasos(p_llanta->>'material', p_llanta->>'medida',
      (p_llanta->>'tapacubo')::boolean, p_llanta->>'centrado', nullif(p_llanta->>'agujeros', '')::int);
  end if;

  -- El vehículo: solo lo que está vacío.
  update tc_vehiculos set
    tipo_llanta_id = coalesce(tipo_llanta_id, v_llanta),
    sensor_presion = coalesce(sensor_presion, p_sensor),
    updated_at = now()
   where id = p_vehiculo
     and ((tipo_llanta_id is null and v_llanta is not null) or (sensor_presion is null and p_sensor is not null));

  if v_veh.medidas_por_eje then
    -- Lo mismo para todos los ejes que no lo tengan.
    if v_llanta is not null or p_sensor is not null then
      update tc_vehiculo_ejes set
        tipo_llanta_id = coalesce(tipo_llanta_id, v_llanta),
        sensor_presion = coalesce(sensor_presion, p_sensor)
       where vehiculo_id = p_vehiculo;
    end if;

    -- Eje a eje.
    if p_ejes is not null and jsonb_typeof(p_ejes) = 'array' then
      for v_e in select * from jsonb_array_elements(p_ejes) loop
        v_eje := nullif(v_e->>'eje', '')::int;
        continue when v_eje is null;
        v_l := null;
        if jsonb_typeof(v_e->'llanta') = 'object' then
          v_l := tc_llanta_por_pasos(v_e->'llanta'->>'material', v_e->'llanta'->>'medida',
            (v_e->'llanta'->>'tapacubo')::boolean, v_e->'llanta'->>'centrado',
            nullif(v_e->'llanta'->>'agujeros', '')::int);
        end if;
        update tc_vehiculo_ejes set
          tipo_llanta_id = coalesce(tipo_llanta_id, v_l),
          sensor_presion = coalesce(sensor_presion, nullif(v_e->>'sensor_presion', '')::boolean)
         where vehiculo_id = p_vehiculo and eje = v_eje;
        v_n := v_n + 1;
      end loop;
    end if;
  end if;

  return (select jsonb_build_object('vehiculo_id', v.id, 'tipo_llanta_id', v.tipo_llanta_id,
                                    'sensor_presion', v.sensor_presion, 'ejes', v_n)
            from tc_vehiculos v where v.id = p_vehiculo);
end $$;

comment on function tc_revision_completar_ficha(uuid, jsonb, boolean, jsonb) is
  'Desde la revisión de la tablet: rellena la llanta (por pasos) y el sensor de presión del vehículo '
  'y de sus ejes, SOLO donde están vacíos.';

grant execute on function tc_revision_completar_ficha(uuid, jsonb, boolean, jsonb) to authenticated;
