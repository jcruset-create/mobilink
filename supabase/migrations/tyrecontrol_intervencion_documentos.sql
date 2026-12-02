-- Los documentos del taller ligados a cada operación (intervención): el
-- ALBARÁN (lo facturado) y la OR / parte de trabajo (lo hecho rueda a rueda),
-- cada uno con su PDF.
--
-- Nace de «Importar albaranes y OR»: Comercial Sea manda un PDF con varias
-- parejas albarán + OR, y cada pareja es una operación de TyreControl. El
-- PDF de cada documento se guarda en el bucket de siempre
-- (tc-revisiones-fotos) y aquí queda la ruta, para verlo desde la operación.
--
-- Un mismo albarán u OR solo puede entrar una vez por empresa: reimportar el
-- PDF no duplica operaciones ni vuelve a descontar el almacén.
--
-- Lo escribe el servidor (service_role). Leer: quien pueda ver la empresa.
-- No toca tc_neumaticos, tc_montajes_actuales, tc_vehiculo_ejes,
-- config_ejes_id ni km_actual. Idempotente: se puede pegar dos veces.

create table if not exists tc_intervencion_documentos (
  id               uuid primary key default gen_random_uuid(),
  intervencion_id  uuid not null references tc_intervenciones(id) on delete cascade,
  empresa_id       uuid not null references tc_empresas(id) on delete cascade,
  tipo             text not null check (tipo in ('albaran', 'or')),
  numero           text not null check (length(trim(numero)) between 1 and 60),
  fecha            date,
  importe_total    numeric(12,2),
  proveedor        text,
  ruta             text,          -- ruta del PDF dentro del bucket tc-revisiones-fotos
  paginas          int,
  creado_por       uuid,
  created_at       timestamptz not null default now(),
  unique (empresa_id, tipo, numero)
);

create index if not exists tc_intervencion_documentos_intervencion
  on tc_intervencion_documentos (intervencion_id);

alter table tc_intervencion_documentos enable row level security;

drop policy if exists tc_intervencion_documentos_select on tc_intervencion_documentos;
create policy tc_intervencion_documentos_select on tc_intervencion_documentos
  for select to authenticated using (tc_puede_ver_empresa(empresa_id));

comment on table tc_intervencion_documentos is
  'Albarán y OR del taller ligados a cada intervención, con la ruta de su PDF '
  '(bucket tc-revisiones-fotos). Un número por empresa y tipo: no se importa dos veces.';

do $migracion$
begin
  if to_regclass('public.tc_intervencion_documentos') is null then
    raise exception 'No se ha creado tc_intervencion_documentos';
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'tc_intervencion_documentos'
       and policyname = 'tc_intervencion_documentos_select'
  ) then
    raise exception 'Falta la política de lectura de tc_intervencion_documentos';
  end if;
  perform set_config('mobilink.resultado',
    'OK: los albaranes y OR ya se pueden ligar a cada operación con su PDF.', false);
end
$migracion$;

select current_setting('mobilink.resultado', true) as resultado;
