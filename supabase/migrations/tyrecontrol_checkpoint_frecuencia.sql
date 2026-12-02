-- ============================================================
-- Mobilink TyreControl — Qué vehículos pasan HABITUALMENTE por el CheckPoint
--
-- El arco mide al paso, sin que nadie baje. Para saber con qué vehículos se
-- puede contar —los que tienen profundidad y presión frescas cada semana— no
-- basta con «la última medición es del arco»: eso lo cumple igual el autobús
-- que pasa a diario que el que pasó una vez hace dos meses.
--
-- Aquí se cuenta en CUÁNTAS SEMANAS distintas pasó cada vehículo.
--
-- ── Por qué semanas y no pasadas ────────────────────────────────────────────
--
-- Porque «habitualmente» es regularidad, no cantidad. El arco mide casi a
-- diario y un autobús que duerme en esa base deja cuatro o cinco pasadas por
-- semana: contando pasadas, uno que pasó veinte veces en tres semanas y
-- desapareció quedaría por delante de otro que pasa una vez cada semana sin
-- faltar. Para saber con quién se puede contar importa lo segundo.
--
-- (La primera versión de esta nota decía que el informe del arco solo deja
-- UNA revisión por vehículo y semana. Era una suposición sacada del formato
-- del informe, y los datos reales la desmienten: en Plana, a 2/12/2026, hay
-- medición los siete días de casi todas las semanas, y el vehículo que pasa
-- las doce tiene de media 44 pasadas guardadas. El recuento de pasadas se
-- devuelve igual, en `pasadas`, y la pantalla lo enseña en el detalle.)
--
-- ── El denominador sale del propio arco ─────────────────────────────────────
--
-- «Pasó en 9 de 12 semanas» engaña si en tres de esas doce el arco no midió
-- a nadie —avería, informe que no llegó—: el autobús no faltó, faltó el arco.
-- Por eso se devuelve también `semanas_informe`: en cuántas semanas hubo
-- ALGUNA medición del arco en esa empresa. Una semana sin ningún vehículo
-- medido no se le cuenta en contra a nadie.
--
-- La semana en curso entra con los días que lleve. Un miércoles, el autobús
-- que suele pasar los jueves sale con una semana menos hasta que pase: es
-- una de doce, y el listón de «habitual» (la mitad) la absorbe.
--
-- ── Qué es «del arco» ───────────────────────────────────────────────────────
--
-- La misma regla que `tc_informe_control_revisiones` y que el histórico: la
-- revisión es del CheckPoint cuando TODAS sus mediciones vienen del arco. Si
-- un técnico repasó una sola rueda, ya no es una pasada: es una revisión.
--
-- Solo devuelve los vehículos con alguna pasada en la ventana. Una empresa
-- sin arco no devuelve ninguna fila, y la pantalla no enseña la columna.
--
-- `security invoker`: la RLS de las tablas decide lo que ve cada cual.
--
-- Idempotente. No toca ningún dato.
-- ============================================================

create or replace function public.tc_checkpoint_frecuencia(
  p_empresa uuid,
  p_semanas int default 12
)
returns table (
  vehiculo_id     uuid,
  -- En cuántas semanas distintas (lunes a domingo) pasó por el arco.
  semanas         int,
  -- Cuántas revisiones del arco tiene en la ventana. Nunca menos que `semanas`.
  pasadas         int,
  -- La última vez. La hora del arco si la hay; si no, la fecha.
  ultima          timestamptz,
  -- En cuántas semanas de la ventana midió el arco a ALGUIEN de la empresa.
  semanas_informe int
)
language sql
security invoker
stable
set search_path = public
as $$
  with ventana as (
    -- Semanas naturales enteras, contando la que está en curso. Acotado a un
    -- año: más allá no es «habitualmente», es historia.
    select (date_trunc('week', current_date)::date
            - (greatest(least(coalesce(p_semanas, 12), 52), 1) - 1) * 7) as desde
  ),
  rev as (
    select r.id, r.vehiculo_id, r.fecha_revision, r.medido_at
      from revisiones_vehiculo r
      join tc_vehiculos v on v.id = r.vehiculo_id
     where v.empresa_id = p_empresa
       and r.estado_revision = 'completada'
       and r.fecha_revision >= (select desde from ventana)
       and r.fecha_revision <= current_date
  ),
  arco as (
    select rev.vehiculo_id, rev.fecha_revision, rev.medido_at
      from rev
      join lateral (
        select count(*) as n,
               bool_and(d.metodo_profundidad = 'checkpoint'
                     or d.metodo_presion     = 'checkpoint') as todo_arco
          from revisiones_neumaticos_detalle d
         where d.revision_id = rev.id
      ) x on x.n > 0 and x.todo_arco
  ),
  total as (
    select count(distinct date_trunc('week', fecha_revision))::int as n from arco
  )
  select a.vehiculo_id,
         count(distinct date_trunc('week', a.fecha_revision))::int,
         count(*)::int,
         max(coalesce(a.medido_at, a.fecha_revision::timestamptz)),
         (select n from total)
    from arco a
   group by a.vehiculo_id
$$;

comment on function public.tc_checkpoint_frecuencia(uuid, int) is
  'En cuántas semanas distintas pasó cada vehículo por el CheckPoint, y en '
  'cuántas midió el arco a alguien de la empresa (el denominador). Solo '
  'vehículos con alguna pasada. Para «Kilómetros por vehículo».';

-- ── Comprobación ────────────────────────────────────────────────────────────
do $$
declare n_dup int; n_mal int;
begin
  -- Una fila por vehículo.
  select count(*) into n_dup from (
    select f.vehiculo_id
      from tc_empresas e, lateral tc_checkpoint_frecuencia(e.id) f
     group by e.id, f.vehiculo_id having count(*) > 1) x;
  if n_dup > 0 then raise exception '% vehículos salen repetidos', n_dup; end if;

  -- Nadie puede haber pasado en más semanas de las que el arco midió, ni
  -- tener menos pasadas que semanas.
  select count(*) into n_mal
    from tc_empresas e, lateral tc_checkpoint_frecuencia(e.id) f
   where f.semanas > f.semanas_informe or f.pasadas < f.semanas or f.semanas < 1;
  if n_mal > 0 then raise exception '% filas con recuentos imposibles', n_mal; end if;

  -- Una empresa que no existe no tiene pasadas.
  if exists (select 1 from tc_checkpoint_frecuencia('00000000-0000-0000-0000-000000000000')) then
    raise exception 'Una empresa inexistente devuelve filas';
  end if;

  raise notice 'OK: frecuencia del CheckPoint';
end $$;
