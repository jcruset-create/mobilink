-- Ralentí por vehículo (Jordi, 04/12/2026): el tiempo en marcha de cada
-- hora, guardado con cada día que analiza «Por dónde ruedan».
--
-- El ralentí se calcula restando a las horas de motor del aparato de
-- Movertis (dos fotos seguidas, que se toman entre las 04:00 y las 14:00) el
-- tiempo que el GPS ve el vehículo en marcha ENTRE ESAS DOS HORAS EXACTAS.
-- Con el tiempo por días enteros no se puede: una foto de las 09:00 y la
-- siguiente de las 04:00 no casan con ningún día. Así que cada día analizado
-- guarda también los segundos en marcha de cada hora:
--
--     mov_por_hora = {"2026-12-01T07": 1820, "2026-12-01T08": 3410, …}
--     (la hora en UTC; un día sin puntos guarda {}: no se movió)
--
-- Los días ya analizados se rehacen solos (hasta 7 días atrás) en el trabajo
-- de cada mañana. Lo escribe el servidor (service_role). No toca
-- tc_neumaticos, tc_montajes_actuales, tc_vehiculo_ejes, config_ejes_id ni
-- km_actual. Idempotente: se puede pegar dos veces.

alter table tc_recorrido_dia add column if not exists mov_por_hora jsonb;

comment on column tc_recorrido_dia.mov_por_hora is
  'Segundos en marcha de cada hora (clave: hora UTC «AAAA-MM-DDTHH»). Para el ralentí: horas de motor − tiempo en marcha entre dos fotos del aparato.';

do $migracion$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'tc_recorrido_dia' and column_name = 'mov_por_hora') then
    raise exception 'No se ha añadido tc_recorrido_dia.mov_por_hora';
  end if;
  perform set_config('mobilink.resultado',
    'OK: «Por dónde ruedan» ya guarda el tiempo en marcha por horas para calcular el ralentí.', false);
end
$migracion$;

select current_setting('mobilink.resultado', true) as resultado;
