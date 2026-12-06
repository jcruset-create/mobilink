-- Km mensuales imposibles pedidos «por partes» (Jordi, 07/12/2026).
--
-- Cuando Movertis falla con el mes entero, el mes se pide por partes (días)
-- y los huecos se rellenan con el odómetro (partesDelMes.ts). Pedido por
-- días, Movertis devuelve a veces el odómetro de otra cosa, y no se
-- comprobaba: 3428KMZ salía en octubre con 689.533 km (odómetro de 491.405 a
-- 1.181.010) y la ficha pintaba odómetros negativos; 7668JDF empezaba el mes
-- en 1.138.630 y lo acababa en 418.839.
--
-- El código ya lo comprueba (no se usa un odómetro que va hacia atrás o que
-- salta más de 1.000 km por día). Aquí se REABREN los meses ya guardados así:
-- se quedan sin km, en error y sin cerrar, para que la sincronización de cada
-- noche los vuelva a pedir con las comprobaciones nuevas. Un mes reabierto
-- que vuelva a salir incoherente se queda sin dato: mejor «sin dato» que un
-- número imposible.
--
-- Solo meses pedidos por partes ('summarytrips_partes%') que no cuadran:
--   · el odómetro va hacia atrás;
--   · más de 1.000 km por día;
--   · los km no cuadran con lo que avanzó el odómetro (más de 300 km y del 10 %);
--   · el odómetro final no casa con el inicial del mes siguiente (más de 2.000 km).
-- Hoy son 23 meses (casi todos de octubre de 2026).
--
-- No toca tc_neumaticos, tc_montajes_actuales, tc_vehiculo_ejes,
-- config_ejes_id ni tc_vehiculos.km_actual. Idempotente: pegada otra vez, no
-- encuentra nada (los reabiertos ya no son 'ok').

do $migracion$
declare v_n int;
begin
  with p as (
    select m.id, m.distance_km km, m.initial_odometer_km ini, m.final_odometer_km fin,
           extract(day from (make_date(m.year, m.month, 1) + interval '1 month - 1 day'))::int as dias,
           (select n.initial_odometer_km from integration_vehicle_monthly_mileage n
             where n.tenant_id = m.tenant_id and n.system = m.system and n.account_key = m.account_key
               and n.mobilink_id = m.mobilink_id and n.sync_status = 'ok'
               and (n.year * 12 + n.month) = (m.year * 12 + m.month + 1)) as ini_siguiente
      from integration_vehicle_monthly_mileage m
     where m.source like 'summarytrips_partes%' and m.sync_status = 'ok'
  ), malos as (
    select id from p
     where fin < ini
        or km > dias * 1000
        or abs((fin - ini) - km) > greatest(300, 0.1 * km)
        or (ini_siguiente is not null and abs(ini_siguiente - fin) > 2000)
  )
  update integration_vehicle_monthly_mileage m
     set sync_status = 'error', closed = false, distance_km = null,
         initial_odometer_km = null, final_odometer_km = null,
         last_error = 'Dato imposible al juntar las partes del mes (odómetro incoherente): se vuelve a pedir (07/12/2026).',
         updated_at_ms = (extract(epoch from now()) * 1000)::bigint
    from malos
   where m.id = malos.id;
  get diagnostics v_n = row_count;

  if exists (select 1 from integration_vehicle_monthly_mileage
              where sync_status = 'ok' and source like 'summarytrips_partes%'
                and (final_odometer_km < initial_odometer_km
                     or distance_km > 31 * 1000)) then
    raise exception 'Siguen quedando meses por partes imposibles';
  end if;

  perform set_config('mobilink.resultado', format(
    'OK: %s meses con km imposibles reabiertos; la sincronización de esta noche los vuelve a pedir.', v_n), false);
end
$migracion$;

select current_setting('mobilink.resultado', true) as resultado;
