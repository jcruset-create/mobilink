-- «Revisión de tacógrafo» como servicio de una intervención.
--
-- Al importar los albaranes del taller (Albaranes y OR del taller), los de
-- tacógrafo (revisión, kit unificado, precintos, rollo de papel) no son
-- trabajo de neumáticos: se guardan como una intervención de tacógrafo del
-- vehículo, que sale en su historial junto a las de neumáticos, equilibrados,
-- pinchazos o alineaciones (Jordi, 02/12/2026). El servicio que la describe
-- tiene que existir en el catálogo: tc_intervencion_servicios.servicio tiene
-- clave foránea a tc_cat_servicios.
--
-- Va INACTIVO: la tablet solo ofrece los servicios activos y no es un
-- servicio que marque el técnico de neumáticos. El informe de la intervención
-- lee el nombre del catálogo esté activo o no.
--
-- Solo inserta una fila en el catálogo. No toca tc_neumaticos,
-- tc_montajes_actuales, tc_vehiculo_ejes, config_ejes_id ni km_actual.
-- Idempotente: se puede pegar dos veces.

insert into tc_cat_servicios (codigo, nombre, unidad, orden, activo)
values ('revision_tacografo', 'Revisión de tacógrafo', 'unidad', 900, false)
on conflict (codigo) do nothing;

do $migracion$
begin
  if not exists (select 1 from tc_cat_servicios where codigo = 'revision_tacografo') then
    raise exception 'No se ha dado de alta el servicio revision_tacografo';
  end if;
  perform set_config('mobilink.resultado',
    'OK: los albaranes de tacógrafo ya se pueden guardar como intervención del vehículo.', false);
end
$migracion$;

select current_setting('mobilink.resultado', true) as resultado;
