-- ============================================================
-- Mobilink TyreControl — Ralentí y eficiencia energética: parámetros
--
-- El ralentí ya se calcula («Por dónde ruedan» → Ralentí: horas de motor del
-- aparato menos tiempo en marcha del GPS). Lo que faltaba para ponerle euros
-- y CO₂ es dónde guardar con qué se multiplica, y que eso no viva en el
-- navegador de cada uno: los litros por hora estaban en `localStorage`.
--
-- Tres tablas, las tres por empresa:
--
--   · tc_ralenti_config — una fila: litros por hora al ralentí, factor de
--     CO₂, objetivo de reducción y los umbrales de las alertas. Los umbrales
--     se guardan ya, pero NO se usan todavía: son para la detección en vivo.
--
--   · tc_ralenti_litros_tipo — litros por hora de un tipo de vehículo, cuando
--     no gasta lo mismo que el resto (un autocar de 15 m y una furgoneta).
--
--   · tc_precio_gasoleo — el precio CON FECHA. El coste de un día se calcula
--     con el precio vigente ESE día; cambiar el precio hoy no mueve lo ya
--     pasado. Por eso no hay «update»: un precio nuevo es una fila nueva.
--
-- Los valores por defecto son estimaciones de partida, no cifras de ningún
-- fabricante: 3,5 L/h, 2,68 kg de CO₂ por litro de gasóleo.
--
-- El servidor funciona sin estas tablas (usa los valores por defecto), así
-- que se puede aplicar antes o después de desplegar.
--
-- No toca tc_neumaticos, tc_montajes_actuales, tc_vehiculos, tc_lecturas_aparato
-- ni tc_recorrido_dia. Idempotente: se puede pegar dos veces.
-- ============================================================

create table if not exists tc_ralenti_config (
  empresa_id            uuid primary key references tc_empresas(id) on delete cascade,
  litros_hora           numeric not null default 3.5 check (litros_hora > 0 and litros_hora < 30),
  litros_hora_clima     numeric not null default 5   check (litros_hora_clima > 0 and litros_hora_clima < 30),
  kg_co2_litro          numeric not null default 2.68 check (kg_co2_litro > 0 and kg_co2_litro < 10),
  -- Objetivo: qué % de las horas de motor se acepta que sean ralentí.
  objetivo_pct          numeric check (objetivo_pct is null or (objetivo_pct >= 0 and objetivo_pct <= 100)),
  -- Umbrales de la detección en vivo (todavía sin uso).
  velocidad_max_kmh     numeric not null default 1  check (velocidad_max_kmh >= 0 and velocidad_max_kmh <= 10),
  min_deteccion_s       int     not null default 60 check (min_deteccion_s >= 0),
  alerta_1_min          int     not null default 5  check (alerta_1_min > 0),
  alerta_2_min          int     not null default 10 check (alerta_2_min > 0),
  prolongado_min        int     not null default 15 check (prolongado_min > 0),
  critico_min           int     not null default 30 check (critico_min > 0),
  updated_at            timestamptz not null default now(),
  updated_by            uuid default auth.uid()
);

create table if not exists tc_ralenti_litros_tipo (
  empresa_id       uuid not null references tc_empresas(id) on delete cascade,
  tipo_vehiculo_id uuid not null references tc_tipos_vehiculo(id) on delete cascade,
  litros_hora      numeric not null check (litros_hora > 0 and litros_hora < 30),
  updated_at       timestamptz not null default now(),
  primary key (empresa_id, tipo_vehiculo_id)
);

create table if not exists tc_precio_gasoleo (
  empresa_id  uuid not null references tc_empresas(id) on delete cascade,
  -- Desde qué día vale este precio, incluido.
  desde       date not null,
  eur_litro   numeric not null check (eur_litro > 0 and eur_litro < 10),
  creado_por  uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  primary key (empresa_id, desde)
);

alter table tc_ralenti_config      enable row level security;
alter table tc_ralenti_litros_tipo enable row level security;
alter table tc_precio_gasoleo      enable row level security;

drop policy if exists tc_ralenti_config_select on tc_ralenti_config;
create policy tc_ralenti_config_select on tc_ralenti_config
  for select using (tc_puede_ver_empresa(empresa_id));
drop policy if exists tc_ralenti_config_write on tc_ralenti_config;
create policy tc_ralenti_config_write on tc_ralenti_config
  for all using (tc_is_superadmin() or (tc_is_admin() and tc_puede_ver_empresa(empresa_id)))
  with check (tc_is_superadmin() or (tc_is_admin() and tc_puede_ver_empresa(empresa_id)));

drop policy if exists tc_ralenti_litros_tipo_select on tc_ralenti_litros_tipo;
create policy tc_ralenti_litros_tipo_select on tc_ralenti_litros_tipo
  for select using (tc_puede_ver_empresa(empresa_id));
drop policy if exists tc_ralenti_litros_tipo_write on tc_ralenti_litros_tipo;
create policy tc_ralenti_litros_tipo_write on tc_ralenti_litros_tipo
  for all using (tc_is_superadmin() or (tc_is_admin() and tc_puede_ver_empresa(empresa_id)))
  with check (tc_is_superadmin() or (tc_is_admin() and tc_puede_ver_empresa(empresa_id)));

drop policy if exists tc_precio_gasoleo_select on tc_precio_gasoleo;
create policy tc_precio_gasoleo_select on tc_precio_gasoleo
  for select using (tc_puede_ver_empresa(empresa_id));
-- Insertar y borrar, no modificar: el histórico de precios no se reescribe.
drop policy if exists tc_precio_gasoleo_insert on tc_precio_gasoleo;
create policy tc_precio_gasoleo_insert on tc_precio_gasoleo
  for insert with check (tc_is_superadmin() or (tc_is_admin() and tc_puede_ver_empresa(empresa_id)));
drop policy if exists tc_precio_gasoleo_delete on tc_precio_gasoleo;
create policy tc_precio_gasoleo_delete on tc_precio_gasoleo
  for delete using (tc_is_superadmin() or (tc_is_admin() and tc_puede_ver_empresa(empresa_id)));

do $migracion$
declare n int;
begin
  select count(*) into n from information_schema.tables
   where table_schema = 'public'
     and table_name in ('tc_ralenti_config', 'tc_ralenti_litros_tipo', 'tc_precio_gasoleo');
  if n <> 3 then raise exception 'Faltan tablas de ralentí (hay % de 3)', n; end if;
  perform set_config('mobilink.resultado',
    'OK: parámetros de ralentí y precio del gasóleo con histórico, listos.', false);
end
$migracion$;

select current_setting('mobilink.resultado', true) as resultado;
