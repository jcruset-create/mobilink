-- Las tres ruedas vacías de Empresa Plana (Jordi, 03/12/2026).
--
-- El dashboard daba 4.811 neumáticos montados, un número impar: ficha y
-- montajes cuadraban, pero tres autobuses tenían 5 gomas en vez de 6.
--
--  · 3823KMZ (Nº 1744), E2 DER EXT. El 02/11/2026 a las 08:52 se quitó la
--    IMP-3823KMZ-P6 a la papelera, se montó la usada NT-2026-000320 (Hankook
--    AH51 315/80R22.5) y 35 segundos después se quitó también esa a la
--    papelera. Ese último desmontaje fue un error: la NT-2026-000320 vuelve a
--    su sitio.
--  · 8693HDC (Nº 1568), E2 DER EXT. El 02/11/2026 a las 09:08 se quitó la
--    IMP-8693HDC-P6 a la papelera y no se montó nada en su lugar.
--  · 3873JNX (Nº 1625), E1 IZQ. Vacía desde el alta del 11/08/2026: la
--    importación creó las gomas P2 a P6 y no la P1.
--
--  En los dos últimos no se sabe qué goma lleva el autobús, así que se
--  DECLARA una sin identificar, de la medida de las demás de ese eje
--  (295/80R22.5), marcada [DECLARADO]: el informe no la cuenta como trabajo
--  y en la próxima revisión se identifica con «No coincide».
--
-- Se hace con las funciones de siempre (tc_montar_neumatico y
-- tc_montar_fuera_almacen), que comprueban permisos con el usuario que
-- llama. En el editor SQL no hay usuario, así que este bloque actúa como
-- Jordi Cruset (superadmin), que es quien ha pedido el arreglo: las
-- operaciones quedan a su nombre. El ajuste vale solo para esta transacción.
--
-- Idempotente: cada paso solo actúa si la rueda sigue vacía.

do $migracion$
declare
  v_jordi uuid; v_veh record; v_pos uuid; v_neu uuid; v_hechos text[] := '{}'; v_impares int; v_montados int;
  v_obs constant text := 'Rueda vacía en la ficha: se corrige (Jordi, 03/12/2026)';
begin
  select id into v_jordi from tc_usuarios where nombre ilike 'jordi cruset%' and es_superadmin limit 1;
  if v_jordi is null then raise exception 'No se encuentra el usuario de Jordi Cruset'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_jordi, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_jordi::text, true);

  -- 1. 3823KMZ, E2 DER EXT: vuelve la NT-2026-000320.
  select v.id, v.tipo_vehiculo_id into v_veh from tc_vehiculos v where v.matricula = '3823KMZ';
  select p.id into v_pos from tc_posiciones_vehiculo p where p.tipo_vehiculo_id = v_veh.tipo_vehiculo_id and p.codigo_posicion = 'E2_DER_EXT';
  select n.id into v_neu from tc_neumaticos n where n.numero_interno = 'NT-2026-000320' and n.estado = 'pendiente_reciclaje';
  if v_pos is not null and v_neu is not null
     and not exists (select 1 from tc_montajes_actuales m where m.vehiculo_id = v_veh.id and m.posicion_id = v_pos) then
    perform tc_montar_neumatico(v_veh.id, v_neu, v_pos, null::numeric, current_date,
      v_obs || ': la NT-2026-000320 se quitó a la papelera por error el 02/11/2026, 35 s después de montarla.',
      -- Misma goma que ya estuvo ahí y misma medida que las otras cinco (315/80R22.5):
      -- el vehículo no tiene medidas por eje en su ficha, así que no se para por eso.
      true);
    v_hechos := v_hechos || '3823KMZ: vuelve la NT-2026-000320 a E2 DER EXT'::text;
  end if;

  -- 2. 8693HDC, E2 DER EXT y 3. 3873JNX, E1 IZQ: goma declarada, sin identificar.
  for v_veh in
    select v.id, v.matricula, v.tipo_vehiculo_id, x.posicion
      from (values ('8693HDC', 'E2_DER_EXT'), ('3873JNX', 'E1_IZQ')) as x(matricula, posicion)
      join tc_vehiculos v on v.matricula = x.matricula
  loop
    select p.id into v_pos from tc_posiciones_vehiculo p where p.tipo_vehiculo_id = v_veh.tipo_vehiculo_id and p.codigo_posicion = v_veh.posicion;
    if v_pos is not null and not exists (select 1 from tc_montajes_actuales m where m.vehiculo_id = v_veh.id and m.posicion_id = v_pos) then
      perform tc_montar_fuera_almacen(v_veh.id, v_pos, false,
        jsonb_build_object('marca', null, 'modelo', null, 'medida', '295/80R22.5'),
        'Rueda vacía en la ficha: se declara la goma que lleva, sin identificar', null::numeric, current_date,
        '[DECLARADO] ' || v_obs || '. Goma sin identificar: se identifica en la próxima revisión.');
      v_hechos := v_hechos || format('%s: goma declarada en %s', v_veh.matricula, replace(v_veh.posicion, '_', ' '));
    end if;
  end loop;

  -- Comprobación: ningún autobús de Plana con número impar de gomas.
  select count(*) into v_impares from (
    select m.vehiculo_id from tc_montajes_actuales m join tc_empresas e on e.id = m.empresa_id
     where e.nombre ilike 'empresa plana%' group by 1 having count(*) % 2 = 1) z;
  if v_impares > 0 then raise exception 'Siguen quedando % vehículos de Plana con un número impar de gomas', v_impares; end if;
  select count(*) into v_montados from tc_neumaticos n join tc_empresas e on e.id = n.empresa_id
   where e.nombre ilike 'empresa plana%' and n.estado = 'montado';

  perform set_config('mobilink.resultado', format('OK: %s. Plana: %s neumáticos montados, ningún vehículo impar.',
    coalesce(nullif(array_to_string(v_hechos, '; '), ''), 'ya estaba arreglado'), v_montados), false);
end
$migracion$;

select current_setting('mobilink.resultado', true) as resultado;
