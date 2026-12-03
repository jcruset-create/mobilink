-- ============================================================
-- Mobilink TyreControl — El registro del CheckPoint, con las matrículas
--
-- `tc_checkpoint_ejecuciones` apuntaba CUÁNTOS vehículos venían sin medir en
-- cada informe del arco (194 al día en Plana) y no cuáles. El 3/12/2026 hizo
-- falta saberlo: los 28 vehículos de matrícula serie N no habían tenido nunca
-- una medición del arco, y no había forma de distinguir «el arco los conoce y
-- no los ha medido» de «el arco no los tiene». La lista se calculaba en cada
-- importación y se tiraba.
--
-- Dos columnas nuevas, las dos listas:
--
--   · sin_medir_matriculas — las matrículas que el informe trae sin ninguna
--     medición. Es lo que cuenta `sin_medir`, con nombres.
--   · de_baja — los vehículos que el arco lista con medición y que aquí están
--     dados de baja, con la fecha de esa medición. Antes se intentaban dar de
--     alta cada día y fallaban con un aviso; ahora van aquí.
--
-- El importador funciona sin ellas (apunta la pasada sin las listas), así que
-- esto se puede aplicar antes o después de desplegar.
--
-- Idempotente. No toca ningún dato.
-- ============================================================

alter table tc_checkpoint_ejecuciones
  add column if not exists sin_medir_matriculas jsonb,
  add column if not exists de_baja              jsonb;

comment on column tc_checkpoint_ejecuciones.sin_medir_matriculas is
  'Matrículas que el informe del arco trae sin ninguna medición: el arco las '
  'tiene dadas de alta y no las ha medido nunca. Lista de textos. Null en las '
  'pasadas anteriores a esta columna.';
comment on column tc_checkpoint_ejecuciones.de_baja is
  'Vehículos que el arco lista con medición y que aquí están dados de baja: '
  '[{"matricula": "...", "medido": "AAAA-MM-DD"}]. No se dan de alta ni se '
  'cargan. Null en las pasadas anteriores a esta columna.';

do $$
declare n int;
begin
  select count(*) into n from information_schema.columns
   where table_name = 'tc_checkpoint_ejecuciones'
     and column_name in ('sin_medir_matriculas', 'de_baja');
  if n <> 2 then raise exception 'Faltan columnas en tc_checkpoint_ejecuciones (hay % de 2)', n; end if;
  raise notice 'OK: el registro del CheckPoint ya guarda las matrículas';
end $$;
