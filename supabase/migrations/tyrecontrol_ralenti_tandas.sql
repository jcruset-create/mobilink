-- ============================================================
-- TyreControl — El gasto en ralentí de la flota, por tandas
--
-- El ralentí sale de las horas de motor del aparato menos el tiempo en
-- marcha del GPS, y el GPS solo se analiza en los vehículos marcados en «Por
-- dónde ruedan». Para tenerlo de todos los que dan consumo y horas de motor,
-- se marcan por TANDAS (50 cada lunes por defecto) y no de golpe: cada
-- vehículo marcado gasta 2 peticiones de Movertis al día.
--
--   tc_ralenti_tandas: qué vehículo entra en qué tanda y qué día; marcado_at
--     cuando el trabajo de la mañana lo ha marcado de verdad.
--   tc_ralenti_config: por empresa, el precio del gasóleo, los litros por hora
--     al ralentí (por defecto y por tipo de vehículo) y si las tandas están en
--     pausa. Antes los litros por hora se guardaban en cada navegador.
--
-- Solo las escribe el servidor (clave de servicio); el panel las lee por la API.
-- Pegar en Supabase (SQL Editor). Idempotente.
-- ============================================================

create table if not exists tc_ralenti_config (
  empresa_id          uuid primary key references tc_empresas(id) on delete cascade,
  precio_litro        numeric not null default 1.45 check (precio_litro > 0 and precio_litro < 10),
  litros_hora_defecto numeric not null default 2.5  check (litros_hora_defecto > 0 and litros_hora_defecto <= 20),
  -- {"<tipo_vehiculo_id>": 2.5, ...}
  litros_hora_tipo    jsonb   not null default '{}'::jsonb,
  tamano_tanda        int     not null default 50 check (tamano_tanda between 1 and 500),
  tandas_pausadas     boolean not null default false,
  updated_at          timestamptz not null default now()
);

create table if not exists tc_ralenti_tandas (
  vehiculo_id uuid primary key references tc_vehiculos(id) on delete cascade,
  empresa_id  uuid not null references tc_empresas(id) on delete cascade,
  tanda       int  not null,
  entra_el    date not null,
  marcado_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists idx_tc_ralenti_tandas_pendientes on tc_ralenti_tandas (entra_el) where marcado_at is null;

alter table tc_ralenti_config enable row level security;
alter table tc_ralenti_tandas enable row level security;

drop policy if exists tc_ralenti_config_select on tc_ralenti_config;
create policy tc_ralenti_config_select on tc_ralenti_config for select using ( tc_puede_ver_empresa(empresa_id) );
drop policy if exists tc_ralenti_tandas_select on tc_ralenti_tandas;
create policy tc_ralenti_tandas_select on tc_ralenti_tandas for select using ( tc_puede_ver_empresa(empresa_id) );
