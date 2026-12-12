-- Km mensuales de meses pedidos enteros con viajes de menos (Jordi, 12/12/2026).
--
-- En Empresa Plana, 73 vehículos devolvían en muchos meses menos viajes de los
-- que hacían: 5038JXX guardaba de media el 13 % de lo que avanzaba su odómetro
-- (427 km en 38 viajes en noviembre de 2026, con el odómetro avanzando 5.511).
-- El odómetro, en cambio, encadena con los meses de al lado y coincide con la
-- lectura del aparato (5101JXX acaba noviembre en 863.263; el aparato marca
-- 863.268). En total faltaban unos 521.000 km en 252 meses.
--
-- El código ya lo corrige al guardar (kmPorOdometro.ts). Aquí se corrigen los
-- meses ya guardados: se ponen los km del odómetro y el origen
-- 'summarytrips_odometro'. No hace falta volver a pedirlos: el odómetro ya
-- está guardado.
--
-- Solo meses pedidos enteros ('summarytrips') en 'ok' con:
--   · un odómetro que avanza y es posible (no más de 1.000 km por día);
--   · un avance más de un 10 % y más de 300 km por encima de los km;
--   · el odómetro encadenado con algún mes de al lado (menos de 500 km entre
--     el final de uno y el inicio del otro), y, si hay mes anterior, con él.
-- Los que no encadenan con ningún vecino se quedan como están: sin otro mes
-- con el que comprobarlo, no se puede saber si el odómetro es el bueno.
--
-- No toca tc_neumaticos, tc_montajes_actuales, tc_vehiculo_ejes,
-- config_ejes_id ni tc_vehiculos.km_actual. Idempotente: pegada otra vez, no
-- encuentra nada (los corregidos ya cuadran con su odómetro).

do $migracion$
declare v_n int;
begin
  with c as (
    select m.id, m.distance_km km, m.initial_odometer_km ini, m.final_odometer_km fin,
           m.final_odometer_km - m.initial_odometer_km avance,
           extract(day from (make_date(m.year, m.month, 1) + interval '1 month - 1 day'))::int as dias,
           (select p.final_odometer_km from integration_vehicle_monthly_mileage p
             where p.tenant_id = m.tenant_id and p.system = m.system and p.account_key = m.account_key
               and p.mobilink_id = m.mobilink_id and p.sync_status = 'ok'
               and (p.year * 12 + p.month) = (m.year * 12 + m.month - 1)) as fin_ant,
           (select n.initial_odometer_km from integration_vehicle_monthly_mileage n
             where n.tenant_id = m.tenant_id and n.system = m.system and n.account_key = m.account_key
               and n.mobilink_id = m.mobilink_id and n.sync_status = 'ok'
               and (n.year * 12 + n.month) = (m.year * 12 + m.month + 1)) as ini_sig
      from integration_vehicle_monthly_mileage m
     where m.source = 'summarytrips' and m.sync_status = 'ok'
       and m.initial_odometer_km is not null and m.final_odometer_km is not null
  ), cortos as (
    select id, avance from c
     where avance >= 0 and avance <= dias * 1000
       and avance > km * 1.1 and avance - km > 300
       and (fin_ant is null or abs(ini - fin_ant) <= 500)
       and ((fin_ant is not null and abs(ini - fin_ant) <= 500)
            or (ini_sig is not null and abs(ini_sig - fin) <= 500))
  )
  update integration_vehicle_monthly_mileage m
     set distance_km = round(cortos.avance::numeric, 2),
         source = 'summarytrips_odometro',
         last_error = null,
         updated_at_ms = (extract(epoch from now()) * 1000)::bigint
    from cortos
   where m.id = cortos.id;
  get diagnostics v_n = row_count;

  if exists (select 1 from integration_vehicle_monthly_mileage
              where source = 'summarytrips_odometro'
                and abs(distance_km - (final_odometer_km - initial_odometer_km)) > 1) then
    raise exception 'Hay meses por odómetro cuyos km no son el avance del odómetro';
  end if;

  perform set_config('mobilink.resultado', format(
    'OK: %s meses enteros con viajes de menos corregidos con el odómetro.', v_n), false);
end
$migracion$;

select current_setting('mobilink.resultado', true) as resultado;
