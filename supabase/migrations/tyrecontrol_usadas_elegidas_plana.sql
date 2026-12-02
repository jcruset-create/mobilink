-- Usadas del cliente: montar la goma que se ESCOGE, y dejar listo el almacén
-- de usados de Empresa Plana. Decisiones de Jordi (02/12/2026).
--
-- 1. tc_montar_usado_elegido: monta una goma concreta del almacén de usados
--    (la que se escoge en «Albaranes y OR del taller»), y si el albarán
--    factura RAYADO / REESCULTURADO la deja reesculturada con los mm que se
--    digan (8 por norma). Antes solo se podía montar «una usada cualquiera de
--    ese producto» (tc_montar_desde_almacen) o identificarla por serie o RFID,
--    que las usadas del cliente no tienen.
-- 2. tc_despachar_ejecucion: la misma de producción (pg_get_functiondef del
--    02/12/2026) con una rama más, para que tc_guardar_parte_guiado la pueda
--    llamar dentro de la operación.
-- 3. Empresa Plana: de sus 1.446 «pendientes de clasificar», 40 de
--    295/80R22.5 (las de más dibujo apuntado) pasan al almacén de usados
--    reesculturadas a 8 mm; las demás, a la papelera de reciclaje
--    (pendiente_reciclaje: desmontadas para tirar). Solo cambia su estado:
--    la historia (mediciones, operaciones) se queda.
--
-- Idempotente: pegada dos veces, la segunda no encuentra pendientes y no
-- cambia nada.

create or replace function tc_montar_usado_elegido(
  p_vehiculo uuid, p_posicion uuid, p_neumatico uuid,
  p_km numeric default null, p_fecha date default current_date, p_obs text default null,
  p_reesculturar_mm numeric default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_neu record; v_veh record;
begin
  select * into v_veh from tc_vehiculos where id = p_vehiculo;
  if not found then raise exception 'Vehículo no encontrado'; end if;
  select * into v_neu from tc_neumaticos where id = p_neumatico;
  if not found then raise exception 'Neumático no encontrado'; end if;

  if not (tc_is_superadmin()
          or (tc_is_admin() and v_veh.empresa_id = tc_auth_empresa_id())
          or tc_operador_ve_empresa(v_veh.empresa_id)) then
    raise exception 'Sin permiso para montar en esta empresa';
  end if;
  if v_neu.empresa_id <> v_veh.empresa_id then
    raise exception 'El neumático y el vehículo son de empresas distintas';
  end if;
  if v_neu.activo is not true then
    raise exception 'El neumático % está dado de baja', coalesce(v_neu.numero_interno, '?');
  end if;
  -- Solo lo que está en el almacén de usados: lo mismo que enseña esa pantalla.
  if v_neu.estado not in ('almacen','reservado','stock_usado','stock_recauchutado') then
    raise exception 'USADA_NO_EN_ALMACEN: el neumático % está en estado "%", no en el almacén de usados',
      coalesce(v_neu.numero_interno, '?'), v_neu.estado;
  end if;

  if p_reesculturar_mm is not null then
    if p_reesculturar_mm <= 0 or p_reesculturar_mm > 30 then
      raise exception 'Profundidad de reesculturado no válida: %', p_reesculturar_mm;
    end if;
    update tc_neumaticos
       set reesculturado = true, profundidad_actual_mm = p_reesculturar_mm, updated_at = now()
     where id = p_neumatico
       and (reesculturado is not true or profundidad_actual_mm is distinct from p_reesculturar_mm);
  end if;

  return tc_montar_neumatico(p_vehiculo, p_neumatico, p_posicion, p_km,
                             coalesce(p_fecha, current_date), p_obs, false);
end $$;

revoke all on function tc_montar_usado_elegido(uuid, uuid, uuid, numeric, date, text, numeric) from public, anon;
grant execute on function tc_montar_usado_elegido(uuid, uuid, uuid, numeric, date, text, numeric) to authenticated;

CREATE OR REPLACE FUNCTION public.tc_despachar_ejecucion(p_rpc text, p_args jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_res jsonb := 'null'::jsonb;
begin
  case p_rpc
    when 'tc_montar_desde_almacen' then
      v_res := to_jsonb(tc_montar_desde_almacen(
        (p_args->>'p_vehiculo')::uuid, (p_args->>'p_posicion')::uuid,
        (p_args->>'p_producto_almacen')::uuid, (p_args->>'p_control_individual')::boolean,
        coalesce(p_args->'p_datos', '{}'::jsonb), (p_args->>'p_km')::numeric,
        coalesce((p_args->>'p_fecha')::date, current_date), p_args->>'p_obs',
        coalesce((p_args->>'p_forzar_medida')::boolean, false), coalesce(p_args->>'p_condicion', 'nuevo')));
    when 'tc_montar_desde_catalogo' then
      v_res := to_jsonb(tc_montar_desde_catalogo(
        (p_args->>'p_vehiculo')::uuid, (p_args->>'p_posicion')::uuid,
        (p_args->>'p_referencia')::uuid, (p_args->>'p_control_individual')::boolean,
        coalesce(p_args->'p_datos', '{}'::jsonb), (p_args->>'p_km')::numeric,
        coalesce((p_args->>'p_fecha')::date, current_date), p_args->>'p_obs',
        coalesce((p_args->>'p_forzar_medida')::boolean, false), coalesce(p_args->>'p_condicion', 'nuevo'),
        (p_args->>'p_montaje_actual')::uuid, coalesce(p_args->>'p_motivo_desmontaje', 'desgaste'),
        coalesce(p_args->>'p_destino_retirado', 'almacen')));
    when 'tc_montar_fuera_almacen' then
      v_res := to_jsonb(tc_montar_fuera_almacen(
        (p_args->>'p_vehiculo')::uuid, (p_args->>'p_posicion')::uuid,
        (p_args->>'p_control_individual')::boolean, coalesce(p_args->'p_datos', '{}'::jsonb),
        p_args->>'p_motivo', (p_args->>'p_km')::numeric,
        coalesce((p_args->>'p_fecha')::date, current_date), p_args->>'p_obs'));
    when 'tc_montar_usado_elegido' then
      v_res := to_jsonb(tc_montar_usado_elegido(
        (p_args->>'p_vehiculo')::uuid, (p_args->>'p_posicion')::uuid, (p_args->>'p_neumatico')::uuid,
        (p_args->>'p_km')::numeric, coalesce((p_args->>'p_fecha')::date, current_date), p_args->>'p_obs',
        (p_args->>'p_reesculturar_mm')::numeric));
    when 'tc_desmontar_neumatico' then
      perform tc_desmontar_neumatico(
        (p_args->>'p_montaje')::uuid, (p_args->>'p_km')::numeric, p_args->>'p_motivo',
        coalesce(p_args->>'p_nuevo_estado', 'almacen'), p_args->>'p_obs');
    when 'tc_sustituir_neumatico' then
      v_res := to_jsonb(tc_sustituir_neumatico(
        (p_args->>'p_montaje_actual')::uuid, (p_args->>'p_producto_almacen')::uuid,
        (p_args->>'p_control_individual')::boolean, coalesce(p_args->'p_datos', '{}'::jsonb),
        coalesce(p_args->>'p_motivo_desmontaje', 'desgaste'), coalesce(p_args->>'p_destino_retirado', 'almacen'),
        (p_args->>'p_km')::numeric, coalesce((p_args->>'p_fecha')::date, current_date), p_args->>'p_obs',
        coalesce((p_args->>'p_forzar_medida')::boolean, false), coalesce(p_args->>'p_condicion', 'nuevo')));
    when 'tc_cambiar_posicion' then
      v_res := to_jsonb(tc_cambiar_posicion(
        (p_args->>'p_montaje')::uuid, (p_args->>'p_posicion_destino')::uuid,
        (p_args->>'p_km')::numeric, p_args->>'p_obs'));
    when 'tc_intercambiar_posiciones' then
      v_res := to_jsonb(tc_intercambiar_posiciones(
        (p_args->>'p_montaje_a')::uuid, (p_args->>'p_montaje_b')::uuid,
        (p_args->>'p_km')::numeric, p_args->>'p_obs'));
    when 'tc_corregir_posicion' then
      v_res := to_jsonb(tc_corregir_posicion(
        (p_args->>'p_montaje')::uuid, (p_args->>'p_posicion_correcta')::uuid, p_args->>'p_obs'));
    when 'tc_corregir_montado' then
      v_res := to_jsonb(tc_corregir_montado(
        (p_args->>'p_montaje')::uuid, (p_args->>'p_neumatico_correcto')::uuid, p_args->>'p_obs'));
    when 'tc_registrar_reparacion' then
      v_res := to_jsonb(tc_registrar_reparacion(
        (p_args->>'p_neumatico')::uuid, p_args->>'p_tipo_reparacion', p_args->>'p_resultado',
        p_args->>'p_proveedor', (p_args->>'p_coste')::numeric, (p_args->>'p_km')::numeric, p_args->>'p_obs'));
    when 'tc_descartar_neumatico' then
      perform tc_descartar_neumatico(
        (p_args->>'p_neumatico')::uuid, coalesce(p_args->>'p_motivo', 'fin_vida'), p_args->>'p_obs');
    when 'tc_regularizar_desmontaje' then
      v_res := tc_regularizar_desmontaje((p_args->>'p_neumatico')::uuid, p_args->>'p_obs');
    when 'tc_aplicar_plan_trabajo' then
      v_res := to_jsonb(tc_aplicar_plan_trabajo(
        (p_args->>'p_vehiculo')::uuid, p_args->'p_acciones', (p_args->>'p_km')::numeric, p_args->>'p_obs'));
    when 'tc_permutar_plan' then
      v_res := to_jsonb(tc_permutar_plan(
        (p_args->>'p_vehiculo')::uuid, p_args->'p_destinos', (p_args->>'p_km')::numeric, p_args->>'p_obs'));
    else
      raise exception 'RPC de ejecución no reconocido: %', p_rpc;
  end case;
  return v_res;
end $function$;

do $migracion$
declare v_emp uuid; v_almacen int := 0; v_papelera int := 0;
begin
  select id into v_emp from tc_empresas where nombre ilike 'empresa plana%' order by nombre limit 1;
  if v_emp is null then raise exception 'No se encuentra Empresa Plana'; end if;

  -- Las 40: 295/80R22.5, primero las que tienen más dibujo apuntado.
  with elegidas as (
    select id from tc_neumaticos
     where empresa_id = v_emp and activo and estado = 'pendiente_clasificacion'
       and medida ilike '295/80%'
     order by profundidad_actual_mm desc nulls last, (upper(coalesce(marca,'')) = 'HANKOOK') desc, created_at
     limit 40)
  update tc_neumaticos n
     set estado = 'stock_usado', reesculturado = true, profundidad_actual_mm = 8, updated_at = now()
    from elegidas e
   where n.id = e.id;
  get diagnostics v_almacen = row_count;

  update tc_neumaticos
     set estado = 'pendiente_reciclaje', updated_at = now()
   where empresa_id = v_emp and activo and estado = 'pendiente_clasificacion';
  get diagnostics v_papelera = row_count;

  if to_regprocedure('tc_montar_usado_elegido(uuid,uuid,uuid,numeric,date,text,numeric)') is null then
    raise exception 'No se ha creado tc_montar_usado_elegido';
  end if;
  if position('tc_montar_usado_elegido' in pg_get_functiondef('tc_despachar_ejecucion(text,jsonb)'::regprocedure)) = 0 then
    raise exception 'tc_despachar_ejecucion no reconoce tc_montar_usado_elegido';
  end if;

  perform set_config('mobilink.resultado', format(
    'OK: ya se puede escoger la usada. Empresa Plana: %s al almacén de usados (reesculturadas, 8 mm) y %s a la papelera de reciclaje.',
    v_almacen, v_papelera), false);
end
$migracion$;

select current_setting('mobilink.resultado', true) as resultado;
