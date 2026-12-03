-- ============================================================
-- TyreControl — La llanta del vehículo, por pasos
--   tipo (hierro / aluminio) → tapacubo (solo hierro) → medida
--   (8.25x22.5 · 9.00x22.5 · 11.75x22.5) → centrada o desplazada
--   (solo 11.75x22.5) → agujeros (10 · 8 · 6 · 5 · 4)
--
-- Cada combinación sigue siendo una fila de tc_tipos_llanta y la ficha guarda
-- su id (la APK sigue funcionando igual). Ya no se dan de alta a mano en
-- Configuración: la ficha pide la combinación a tc_llanta_por_pasos, que la
-- busca y, si no existe, la crea.
--
-- Pegar en Supabase (SQL Editor). Idempotente.
-- ============================================================

-- 1. Lo que hay, escrito siempre igual: «11.75X22.5» → «11.75x22.5»,
--    «acero» → «hierro», sin tapacubo en aluminio y sin offset fuera de 11.75.
update tc_tipos_llanta set medida = lower(replace(replace(medida, ' ', ''), ',', '.'))
 where medida <> lower(replace(replace(medida, ' ', ''), ',', '.'));
update tc_tipos_llanta set material = 'hierro' where lower(material) = 'acero';
update tc_tipos_llanta set material = lower(material) where material <> lower(material);
update tc_tipos_llanta set tapacubo = false where material = 'aluminio' and tapacubo;
update tc_tipos_llanta set centrado = null where medida <> '11.75x22.5' and centrado is not null;

-- 2. Si al normalizar han quedado dos filas activas iguales, los vehículos y
--    ejes pasan a la más usada y la otra se da de baja.
with filas as (
  select l.id,
         first_value(l.id) over (
           partition by l.material, l.medida, l.tapacubo, coalesce(l.centrado, ''), coalesce(l.agujeros, 0)
           order by (select count(*) from tc_vehiculos v where v.tipo_llanta_id = l.id) desc, l.created_at
         ) as buena
    from tc_tipos_llanta l
   where l.activo
), repe as (select id, buena from filas where id <> buena),
     v as (update tc_vehiculos t set tipo_llanta_id = r.buena from repe r where t.tipo_llanta_id = r.id returning 1),
     e as (update tc_vehiculo_ejes t set tipo_llanta_id = r.buena from repe r where t.tipo_llanta_id = r.id returning 1)
update tc_tipos_llanta l set activo = false from repe r where l.id = r.id;

-- 3. Una sola fila activa por combinación.
create unique index if not exists tc_tipos_llanta_combinacion_uq
  on tc_tipos_llanta (material, medida, tapacubo, coalesce(centrado, ''), coalesce(agujeros, 0))
  where activo;

-- 4. Buscar o crear la combinación.
create or replace function tc_llanta_por_pasos(
  p_material text, p_medida text, p_tapacubo boolean, p_centrado text, p_agujeros int
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_material text := lower(btrim(coalesce(p_material, '')));
  v_medida   text := lower(replace(replace(coalesce(p_medida, ''), ' ', ''), ',', '.'));
  v_tapa     boolean;
  v_centrado text;
  v_id       uuid;
begin
  if not (tc_is_superadmin() or tc_is_admin()) then
    raise exception 'Solo un administrador puede cambiar la llanta del vehículo';
  end if;
  if v_material not in ('hierro', 'aluminio') then raise exception 'Tipo de llanta no válido: hierro o aluminio'; end if;
  if v_medida not in ('8.25x22.5', '9.00x22.5', '11.75x22.5') then raise exception 'Medida de llanta no válida: %', p_medida; end if;
  if p_agujeros is not null and p_agujeros not in (10, 8, 6, 5, 4) then raise exception 'Nº de agujeros no válido: %', p_agujeros; end if;

  -- El tapacubo solo existe en hierro; el offset, solo en la 11.75x22.5.
  v_tapa := case when v_material = 'hierro' then coalesce(p_tapacubo, false) else false end;
  if v_medida = '11.75x22.5' then
    if p_centrado not in ('centrada', 'desplazada') or p_centrado is null then
      raise exception 'La 11.75x22.5 tiene que ser centrada o desplazada';
    end if;
    v_centrado := p_centrado;
  end if;

  select id into v_id from tc_tipos_llanta
   where activo and material = v_material and medida = v_medida and tapacubo = v_tapa
     and coalesce(centrado, '') = coalesce(v_centrado, '') and coalesce(agujeros, 0) = coalesce(p_agujeros, 0)
   limit 1;
  if v_id is null then
    insert into tc_tipos_llanta (material, medida, tapacubo, centrado, agujeros, activo)
    values (v_material, v_medida, v_tapa, v_centrado, p_agujeros, true)
    on conflict do nothing
    returning id into v_id;
    if v_id is null then -- la ha creado otro a la vez
      select id into v_id from tc_tipos_llanta
       where activo and material = v_material and medida = v_medida and tapacubo = v_tapa
         and coalesce(centrado, '') = coalesce(v_centrado, '') and coalesce(agujeros, 0) = coalesce(p_agujeros, 0)
       limit 1;
    end if;
  end if;
  return v_id;
end $$;

comment on function tc_llanta_por_pasos(text, text, boolean, text, int) is
  'Devuelve (creándola si hace falta) la fila de tc_tipos_llanta de una combinación '
  'tipo / tapacubo / medida / offset / agujeros. Valida las reglas: tapacubo solo en '
  'hierro, centrada o desplazada solo y siempre en la 11.75x22.5.';

grant execute on function tc_llanta_por_pasos(text, text, boolean, text, int) to authenticated;
