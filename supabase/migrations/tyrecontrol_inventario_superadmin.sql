-- Dashboard: dónde están las gomas y qué vehículos tienen ruedas vacías.
-- Solo para el superadministrador (Jordi, 03/12/2026): los demás usuarios
-- solo ven los montados.
--
-- Nace de un dashboard que daba 4.811 montados (impar) y «En almacén 0» con
-- 42 usadas en el almacén: la tarjeta solo contaba el estado antiguo
-- 'almacen', y la papelera y las no localizadas no salían en ninguna.
--
-- tc_inventario_neumaticos(p_empresa) devuelve:
--   por_estado     cuántas gomas hay en cada estado (el reparto lo hace la
--                  pantalla: inventarioNeumaticos.ts);
--   vehiculos      los vehículos activos con ruedas vacías o con más gomas
--                  que ruedas, con las posiciones vacías;
--   sin_gomas      cuántos vehículos activos no tienen ninguna goma montada.
--
-- Solo lectura y con los permisos de quien llama; si no es superadmin, se
-- niega. No toca tc_neumaticos, tc_montajes_actuales, tc_vehiculo_ejes,
-- config_ejes_id ni km_actual. Idempotente: se puede pegar dos veces.

create or replace function tc_inventario_neumaticos(p_empresa uuid default null)
returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare v jsonb;
begin
  if not tc_is_superadmin() then
    raise exception 'Solo el superadministrador ve el inventario completo de neumáticos';
  end if;

  with veh as (
    select v.id, v.matricula, v.numero_unidad, v.empresa_id, v.tipo_vehiculo_id,
           (select count(*) from tc_posiciones_vehiculo p where p.tipo_vehiculo_id = v.tipo_vehiculo_id) as posiciones,
           (select count(*) from tc_montajes_actuales m where m.vehiculo_id = v.id) as montadas
      from tc_vehiculos v
     where v.activo is not false and (p_empresa is null or v.empresa_id = p_empresa)
  )
  select jsonb_build_object(
    'por_estado', coalesce((select jsonb_object_agg(estado, n) from (
        select coalesce(n.estado, 'sin_estado') as estado, count(*) as n
          from tc_neumaticos n where p_empresa is null or n.empresa_id = p_empresa group by 1) z), '{}'::jsonb),
    'vehiculos', coalesce((select jsonb_agg(jsonb_build_object(
        'id', veh.id, 'matricula', veh.matricula, 'numero_unidad', veh.numero_unidad,
        'empresa', (select e.nombre from tc_empresas e where e.id = veh.empresa_id),
        'posiciones', veh.posiciones, 'montadas', veh.montadas,
        'vacias', coalesce((select jsonb_agg(p.codigo_posicion order by p.orden_visual)
                     from tc_posiciones_vehiculo p
                    where p.tipo_vehiculo_id = veh.tipo_vehiculo_id
                      and not exists (select 1 from tc_montajes_actuales m where m.vehiculo_id = veh.id and m.posicion_id = p.id)), '[]'::jsonb)
      ) order by veh.matricula)
       from veh where veh.posiciones > 0 and veh.montadas > 0 and veh.montadas <> veh.posiciones), '[]'::jsonb),
    'sin_gomas', (select count(*) from veh where veh.posiciones > 0 and veh.montadas = 0)
  ) into v;
  return v;
end $$;

revoke all on function tc_inventario_neumaticos(uuid) from public, anon;
grant execute on function tc_inventario_neumaticos(uuid) to authenticated;

comment on function tc_inventario_neumaticos(uuid) is
  'Solo superadmin: gomas por estado, vehículos con ruedas vacías (o con más gomas que ruedas) y vehículos sin gomas. Solo lectura.';

do $migracion$
begin
  if to_regprocedure('tc_inventario_neumaticos(uuid)') is null then
    raise exception 'No se ha creado tc_inventario_neumaticos';
  end if;
  perform set_config('mobilink.resultado',
    'OK: el dashboard ya puede enseñar al superadministrador dónde están las gomas y las ruedas vacías.', false);
end
$migracion$;

select current_setting('mobilink.resultado', true) as resultado;
