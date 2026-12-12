-- =============================================================================
-- Mobilink Telemática · 0001 · Registro de migraciones
-- =============================================================================
--
-- El repositorio no tiene registro de qué migraciones están aplicadas, y en
-- producción se pegan a mano. Telemática lleva el suyo: cada fichero de esta
-- carpeta comprueba al empezar que el anterior está aplicado y se anota al
-- terminar. El receptor TCP lee esta tabla al arrancar y se niega a funcionar
-- contra un esquema más viejo que el que espera.
--
-- Reglas de la carpeta (docs/telematica/DESPLIEGUE.md):
--   · Numeradas, se aplican en orden y cada una en su transacción.
--   · Idempotentes: aplicar dos veces la misma no cambia nada.
--   · No destructivas: ninguna borra ni reescribe datos existentes.
--   · No tocan tablas de otros módulos.
-- =============================================================================

create table if not exists tel_migraciones (
  version       integer primary key,
  nombre        text not null,
  aplicada_en   timestamptz not null default now(),
  aplicada_por  text not null default current_user,
  -- Una migración idempotente se puede volver a aplicar; aquí queda cuántas
  -- veces y cuándo fue la última, sin perder la fecha de la primera.
  veces         integer not null default 1,
  ultima_vez_en timestamptz not null default now(),
  constraint tel_migraciones_version_chk check (version > 0)
);

alter table tel_migraciones enable row level security;

-- Aborta si falta la migración de la que depende la que se está aplicando.
create or replace function tel_exigir_migracion(p_version integer)
returns void
language plpgsql
set search_path = public
as $$
begin
  if not exists (select 1 from tel_migraciones where version = p_version) then
    raise exception 'Telemática: falta la migración % y esta depende de ella. Aplícalas en orden.', p_version
      using errcode = 'P0001';
  end if;
end
$$;

create or replace function tel_registrar_migracion(p_version integer, p_nombre text)
returns void
language plpgsql
set search_path = public
as $$
begin
  insert into tel_migraciones (version, nombre)
  values (p_version, p_nombre)
  on conflict (version) do update
    set veces = tel_migraciones.veces + 1,
        ultima_vez_en = now();
end
$$;

-- Estas dos funciones son de quien aplica migraciones, no de la API.
revoke all on function tel_exigir_migracion(integer) from public;
revoke all on function tel_registrar_migracion(integer, text) from public;

select tel_registrar_migracion(1, 'registro_de_migraciones');
