-- ============================================================
-- TyreControl — ¿Lleva sensor de presión?
--   · En el vehículo (misma configuración en todos los ejes) y, si tiene
--     medidas por eje, en cada eje.
--   · null = sin informar (no es lo mismo que «no»).
--
-- De paso, tc_set_vehiculo_ejes deja de borrar y recrear los ejes: así se
-- perdían «directriz», «motriz» y «elevable» de la ficha técnica cada vez
-- que se guardaba el vehículo. Ahora actualiza cada eje y solo borra los que
-- sobran.
--
-- Pegar en Supabase (SQL Editor). Idempotente.
-- ============================================================

alter table tc_vehiculos     add column if not exists sensor_presion boolean;
alter table tc_vehiculo_ejes add column if not exists sensor_presion boolean;

comment on column tc_vehiculos.sensor_presion is
  'Lleva sensores de presión (TPMS). null = sin informar. Con medidas_por_eje manda el de cada eje.';
comment on column tc_vehiculo_ejes.sensor_presion is
  'Este eje lleva sensores de presión (TPMS). null = sin informar.';

create or replace function tc_set_vehiculo_ejes(p_vehiculo uuid, p_ejes jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_emp uuid; v_e jsonb; v_ejes int[];
begin
  select empresa_id into v_emp from tc_vehiculos where id = p_vehiculo;
  if not found then raise exception 'Vehículo no encontrado'; end if;
  if not (tc_is_superadmin() or (tc_is_admin() and v_emp = tc_auth_empresa_id())) then
    raise exception 'Sin permiso para editar este vehículo';
  end if;

  select coalesce(array_agg((e->>'eje')::int), '{}') into v_ejes
    from jsonb_array_elements(coalesce(p_ejes, '[]'::jsonb)) e;
  delete from tc_vehiculo_ejes where vehiculo_id = p_vehiculo and not (eje = any(v_ejes));

  for v_e in select jsonb_array_elements(coalesce(p_ejes, '[]'::jsonb)) loop
    insert into tc_vehiculo_ejes (vehiculo_id, eje, ruedas, medida_id, tipo_llanta_id, sensor_presion)
    values (
      p_vehiculo,
      (v_e->>'eje')::int,
      nullif(v_e->>'ruedas','')::int,
      nullif(v_e->>'medida_id','')::uuid,
      nullif(v_e->>'tipo_llanta_id','')::uuid,
      nullif(v_e->>'sensor_presion','')::boolean
    )
    on conflict (vehiculo_id, eje) do update set
      ruedas         = excluded.ruedas,
      medida_id      = excluded.medida_id,
      tipo_llanta_id = excluded.tipo_llanta_id,
      -- Una pantalla vieja que no manda el sensor no lo borra.
      sensor_presion = case when v_e ? 'sensor_presion' then excluded.sensor_presion else tc_vehiculo_ejes.sensor_presion end;
  end loop;
end $$;
