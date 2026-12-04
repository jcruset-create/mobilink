-- ============================================================
-- Mobilink TyreControl — Colgar de su neumático las mediciones del arco que
-- se quedaron sin él
--
-- ── Qué pasó ────────────────────────────────────────────────────────────────
--
-- El importador del CheckPoint pedía los neumáticos montados de 200 vehículos
-- de una vez. Son más de mil ruedas, y la base corta en mil filas sin dar
-- error: a los vehículos que caían fuera del corte se les guardaba la
-- medición SIN neumático. La medición está, pero no sale en el historial de
-- la goma ni cuenta para su profundidad vigente.
--
-- A 3/12/2026: 7.816 de las 77.405 mediciones del arco, un 10 % cada mes
-- desde agosto.
--
-- ── Qué se repara, y qué no ─────────────────────────────────────────────────
--
-- Solo lo que se puede afirmar: la medición es del neumático que HOY está en
-- esa posición si ese neumático ya estaba montado el día de la medición. Si
-- se montó después, la medida era de la goma anterior, que ya no se sabe cuál
-- fue: esas se quedan sin neumático, que es lo honesto.
--
-- Son 7.166 de las 7.816. Las 650 restantes no se tocan.
--
-- Solo mediciones DEL ARCO. Una revisión de técnico sin neumático lo está por
-- otros motivos (rueda ausente, no accesible) y no es asunto de esto.
--
-- ── Se puede deshacer ───────────────────────────────────────────────────────
--
-- Cada medición reparada queda apuntada en `tc_checkpoint_reparacion_neumaticos`
-- con el neumático que se le puso. Para deshacerlo:
--
--   update revisiones_neumaticos_detalle d set neumatico_id = null
--     from tc_checkpoint_reparacion_neumaticos x
--    where x.detalle_id = d.id and d.neumatico_id = x.neumatico_id;
--
-- ── Cuándo aplicarla ────────────────────────────────────────────────────────
--
-- DESPUÉS de desplegar el importador arreglado. El antiguo reescribe cada día
-- la última medición de cada vehículo, y volvería a dejar sin neumático parte
-- de lo reparado. Es idempotente: si se aplica antes, se vuelve a aplicar
-- después y listo.
--
-- Los dos disparadores de la tabla no se ven afectados: el de avisos de
-- presión solo salta al escribir `presion_bar`, y el de las bandas no cambia
-- nada si la profundidad no cambia.
-- ============================================================

create table if not exists tc_checkpoint_reparacion_neumaticos (
  detalle_id   uuid primary key,
  neumatico_id uuid not null,
  reparado_at  timestamptz not null default now()
);

-- Sin políticas: no se lee ni se escribe desde el panel. Sin esto, una tabla
-- nueva en `public` queda a la vista por la API.
alter table tc_checkpoint_reparacion_neumaticos enable row level security;

comment on table tc_checkpoint_reparacion_neumaticos is
  'Qué mediciones del arco se colgaron de su neumático a posteriori, y de '
  'cuál. Existe para poder deshacer la reparación. No la usa el panel.';

do $$
declare n int; quedan int;
begin
  with cambiadas as (
    update revisiones_neumaticos_detalle d
       set neumatico_id = m.neumatico_id
      from revisiones_vehiculo r, tc_montajes_actuales m
     where r.id = d.revision_id
       and m.vehiculo_id = d.vehiculo_id
       and m.posicion_id = d.posicion_id
       and d.neumatico_id is null
       and (d.metodo_profundidad = 'checkpoint' or d.metodo_presion = 'checkpoint')
       and m.neumatico_id is not null
       and m.fecha_montaje is not null
       -- El neumático ya estaba montado cuando se midió.
       and m.fecha_montaje::date <= r.fecha_revision
    returning d.id, d.neumatico_id
  )
  insert into tc_checkpoint_reparacion_neumaticos (detalle_id, neumatico_id)
  select id, neumatico_id from cambiadas
  on conflict (detalle_id) do update set neumatico_id = excluded.neumatico_id, reparado_at = now();
  get diagnostics n = row_count;

  select count(*) into quedan
    from revisiones_neumaticos_detalle d
   where d.neumatico_id is null
     and (d.metodo_profundidad = 'checkpoint' or d.metodo_presion = 'checkpoint');

  raise notice 'Mediciones del arco colgadas de su neumático: %. Siguen sin neumático: %', n, quedan;
end $$;
