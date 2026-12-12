-- Km mensuales pedidos «por partes» que se quedan cortos (Jordi, 12/12/2026).
--
-- Al juntar las partes de un mes, si los viajes sumaban MÁS que el avance del
-- odómetro ya mandaba el odómetro. Al revés no: en noviembre de 2026, 5765JXX
-- guardó 1.926 km con el odómetro avanzando 7.662 (y cuadrando con el final
-- de octubre, el principio de diciembre y la lectura del aparato); 6152HKW,
-- 144 frente a 2.158. Faltan viajes. El código ya lo corrige
-- (partesDelMes.ts): si los viajes se quedan más de un 10 % por debajo de un
-- odómetro coherente, manda el odómetro.
--
-- Aquí se REABREN los meses ya guardados así: sin km, en error y sin cerrar,
-- para que se vuelvan a pedir con el código nuevo. Noviembre lo pide la
-- pasada de cada noche; un mes más viejo, los reintentos de meses atrasados
-- que se hacen cada noche, a gotas.
--
-- Solo meses por partes ('summarytrips_partes%') en 'ok' con:
--   · un odómetro que avanza y es posible (no más de 1.000 km por día);
--   · un avance más de un 10 % y más de 300 km por encima de los km.
-- Hoy son 5, todos de noviembre de 2026.
--
-- No toca tc_neumaticos, tc_montajes_actuales, tc_vehiculo_ejes,
-- config_ejes_id ni tc_vehiculos.km_actual. Idempotente: pegada otra vez, no
-- encuentra nada (los reabiertos ya no están en 'ok').

do $migracion$
declare v_n int;
begin
  with p as (
    select m.id, m.distance_km km, m.final_odometer_km - m.initial_odometer_km avance,
           extract(day from (make_date(m.year, m.month, 1) + interval '1 month - 1 day'))::int as dias
      from integration_vehicle_monthly_mileage m
     where m.source like 'summarytrips_partes%' and m.sync_status = 'ok'
  ), cortos as (
    select id from p
     where avance >= 0 and avance <= dias * 1000
       and avance > km * 1.1 and avance - km > 300
  )
  update integration_vehicle_monthly_mileage m
     set sync_status = 'error', closed = false, distance_km = null,
         initial_odometer_km = null, final_odometer_km = null,
         last_error = 'Faltaban km frente al odómetro al juntar las partes del mes: se vuelve a pedir (12/12/2026).',
         updated_at_ms = (extract(epoch from now()) * 1000)::bigint
    from cortos
   where m.id = cortos.id;
  get diagnostics v_n = row_count;

  if exists (select 1 from integration_vehicle_monthly_mileage
              where sync_status = 'ok' and source like 'summarytrips_partes%'
                and final_odometer_km >= initial_odometer_km
                and final_odometer_km - initial_odometer_km > distance_km * 1.1
                and final_odometer_km - initial_odometer_km - distance_km > 300
                and final_odometer_km - initial_odometer_km
                    <= 1000 * extract(day from (make_date(year, month, 1) + interval '1 month - 1 day'))) then
    raise exception 'Siguen quedando meses por partes con km cortos';
  end if;

  perform set_config('mobilink.resultado', format(
    'OK: %s meses por partes con km cortos reabiertos; se vuelven a pedir por la noche.', v_n), false);
end
$migracion$;

select current_setting('mobilink.resultado', true) as resultado;
