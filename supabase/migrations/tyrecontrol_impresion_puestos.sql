-- Imprimir desde la tablet en la impresora de un PC de la base.
--
-- La tablet no ve la impresora (suele ir por USB al PC del taller). Así que:
--   · El PC deja abierta la pantalla «Puesto de impresión» de la web, que se
--     da de alta como una impresora (tc_impresoras) y cada pocos segundos
--     avisa de que sigue ahí (ultimo_latido) y recoge sus trabajos.
--   · La tablet deja un trabajo (tc_trabajos_impresion): el informe de una
--     revisión, o todos los de su operario en un día.
--   · El PC baja el PDF con su propia sesión (el permiso se vuelve a mirar)
--     y lo manda a su impresora predeterminada.
--
-- Todo pasa por el servidor (service_role): RLS activada y sin políticas.
-- No toca tc_neumaticos, tc_montajes_actuales, tc_vehiculo_ejes,
-- config_ejes_id ni km_actual. Idempotente.

create table if not exists tc_impresoras (
  id             uuid primary key default gen_random_uuid(),
  empresa_id     uuid not null references tc_empresas(id) on delete cascade,
  nombre         text not null check (length(trim(nombre)) between 1 and 60),
  activo         boolean not null default true,
  ultimo_latido  timestamptz,
  creado_por     uuid,
  created_at     timestamptz not null default now(),
  unique (empresa_id, nombre)
);

create table if not exists tc_trabajos_impresion (
  id                uuid primary key default gen_random_uuid(),
  impresora_id      uuid not null references tc_impresoras(id) on delete cascade,
  empresa_id        uuid not null,
  tipo              text not null check (tipo in ('revision', 'dia')),
  revision_id       uuid references revisiones_vehiculo(id) on delete cascade,
  tecnico_id        uuid,
  fecha             date,
  filtro_empresa_id uuid,
  descripcion       text,
  estado            text not null default 'pendiente' check (estado in ('pendiente', 'imprimiendo', 'impreso', 'error')),
  error             text,
  pedido_por        uuid,
  pedido_desde      text,
  created_at        timestamptz not null default now(),
  recogido_at       timestamptz,
  impreso_at        timestamptz,
  check ((tipo = 'revision' and revision_id is not null) or (tipo = 'dia' and tecnico_id is not null and fecha is not null))
);
create index if not exists tc_trabajos_impresion_cola on tc_trabajos_impresion (impresora_id, estado, created_at);

alter table tc_impresoras enable row level security;
alter table tc_trabajos_impresion enable row level security;

do $migracion$
begin
  if to_regclass('public.tc_trabajos_impresion') is null then
    raise exception 'No se ha creado tc_trabajos_impresion';
  end if;
  perform set_config('mobilink.resultado', 'OK: ya se puede imprimir desde la tablet en un PC de la base.', false);
end
$migracion$;

select current_setting('mobilink.resultado', true) as resultado;
