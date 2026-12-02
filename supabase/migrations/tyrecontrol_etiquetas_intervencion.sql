-- Filtrar las intervenciones por lo que se hizo: neumáticos, equilibrado,
-- pinchazo, alineación o tacógrafo (Jordi, 02/12/2026).
--
-- La etiqueta sale de lo que la intervención tiene dentro: sus servicios del
-- parte (tc_intervencion_servicios) y sus operaciones de neumático no
-- anuladas (operaciones_neumaticos). La misma regla vive en
-- src/modules/tyrecontrol/services/etiquetasIntervencion.ts, que pinta las
-- etiquetas; esta función solo existe para que el listado de Intervenciones
-- pueda filtrar y paginar en la base (con su total) en vez de en el navegador.
--
-- Es de solo lectura y va con los permisos de quien llama (security invoker):
-- la RLS de tc_intervenciones decide qué ve cada uno, como en el listado de
-- siempre. No toca tc_neumaticos, tc_montajes_actuales, tc_vehiculo_ejes,
-- config_ejes_id ni km_actual. Idempotente: se puede pegar dos veces.

create or replace function tc_intervenciones_por_etiqueta(p_etiqueta text)
returns setof tc_intervenciones
language sql stable security invoker set search_path = public as $$
  select i.*
    from tc_intervenciones i
   where case p_etiqueta
     when 'neumaticos' then
          exists (select 1 from tc_intervencion_servicios s where s.intervencion_id = i.id
                     and s.servicio in ('desmontar_montar_cubierta', 'quitar_poner_rueda', 'rayados', 'valvulas'))
       or exists (select 1 from operaciones_neumaticos o where o.intervencion_id = i.id and o.is_anulada is not true
                     and o.tipo_operacion in ('montaje', 'desmontaje', 'sustitucion', 'cambio_posicion', 'intercambio',
                                              'correccion_montado', 'correccion_posicion'))
     when 'equilibrado' then
          exists (select 1 from tc_intervencion_servicios s where s.intervencion_id = i.id and s.servicio in ('equilibrado'))
     when 'pinchazo' then
          exists (select 1 from tc_intervencion_servicios s where s.intervencion_id = i.id and s.servicio in ('pinchazo'))
       or exists (select 1 from operaciones_neumaticos o where o.intervencion_id = i.id and o.is_anulada is not true
                     and o.tipo_operacion in ('reparacion'))
     when 'alineacion' then
          exists (select 1 from tc_intervencion_servicios s where s.intervencion_id = i.id
                     and s.servicio in ('alineacion_standard', 'alineacion_compleja'))
       or exists (select 1 from operaciones_neumaticos o where o.intervencion_id = i.id and o.is_anulada is not true
                     and o.tipo_operacion in ('alineacion'))
     when 'tacografo' then
          i.tipo_principal = 'tacografo'
       or exists (select 1 from tc_intervencion_servicios s where s.intervencion_id = i.id and s.servicio in ('revision_tacografo'))
     else false
   end
$$;

revoke all on function tc_intervenciones_por_etiqueta(text) from public, anon;
grant execute on function tc_intervenciones_por_etiqueta(text) to authenticated;

comment on function tc_intervenciones_por_etiqueta(text) is
  'Intervenciones con esa etiqueta (neumaticos, equilibrado, pinchazo, alineacion, tacografo). '
  'Misma regla que etiquetasIntervencion.ts. Solo lectura, con la RLS de quien llama.';

do $migracion$
begin
  if to_regprocedure('tc_intervenciones_por_etiqueta(text)') is null then
    raise exception 'No se ha creado tc_intervenciones_por_etiqueta';
  end if;
  perform set_config('mobilink.resultado',
    'OK: ya se pueden filtrar las intervenciones por neumáticos, equilibrado, pinchazo, alineación o tacógrafo.', false);
end
$migracion$;

select current_setting('mobilink.resultado', true) as resultado;
