/**
 * SOLO PARA PRUEBAS. Un TyreControl mínimo en una base DESECHABLE propia, para
 * ejecutar de verdad las RPC de `tyrecontrol_assist_escrituras_seguras_f2_7.sql`.
 *
 * Las tablas copian, de las migraciones de TC, solo las columnas, CHECK,
 * índices únicos y triggers que esas RPC tocan:
 *   · tc_neumaticos: fase4 + fase8 + fase23 + papelera (CHECK de estado) +
 *     stock_usado/montar_desde_catalogo (CHECK de origen) + fix_rfid_serie_vacios;
 *   · tc_montajes_actuales / tc_historial_montajes: fase4;
 *   · operaciones_neumaticos / autorizaciones_operaciones: fase8 (con los
 *     CHECK de motivo/destino quitados en operaciones_fase1).
 * `tc_stock_almacen_empresa` se copia LITERAL de
 * `tyrecontrol_usados_por_ficha.sql` (Decisión 1: el usado se cuenta por ficha).
 *
 * `tc_sustituir_neumatico` es un DOBLE simplificado (desmonta y monta desde
 * almacén descontando una unidad): sirve para probar el envoltorio
 * `tc_assist_sustituir_desde_almacen`, NO el RPC real de TC.
 */
import { readFileSync } from "node:fs";

const MIGRACIONES = new URL("../../../supabase/migrations/", import.meta.url);

/** Extrae una función `create or replace function <nombre>(` … `end $$;` de una migración. */
export function funcionDeMigracion(fichero: string, nombre: string): string {
  const sql = readFileSync(new URL(fichero, MIGRACIONES), "utf8");
  const ini = sql.indexOf(`create or replace function ${nombre}(`);
  if (ini < 0) throw new Error(`${nombre} no está en ${fichero}`);
  const fin = sql.indexOf("end $$;", ini);
  return sql.slice(ini, fin + "end $$;".length);
}

export const MIGRACION_F2_7 = new URL("tyrecontrol_assist_escrituras_seguras_f2_7.sql", MIGRACIONES);

export const DDL_TC_FIXTURE = `
create extension if not exists pgcrypto;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create table tc_empresas (id uuid primary key, nombre text, cliente_almacen_id uuid);
create table tc_usuarios (id uuid primary key, empresa_id uuid, rol text, es_superadmin boolean not null default false,
  puede_montar_fuera_almacen boolean not null default false, activo boolean default true);
create table tc_operador_empresas (usuario_id uuid, empresa_id uuid);
create table tc_tipos_vehiculo (id uuid primary key, nombre text);
create table tc_vehiculos (id uuid primary key, empresa_id uuid not null references tc_empresas(id), matricula text,
  tipo_vehiculo_id uuid, km_actual numeric, updated_at timestamptz default now());
create table tc_posiciones_vehiculo (id uuid primary key default gen_random_uuid(), tipo_vehiculo_id uuid, codigo_posicion text);

create table tc_neumaticos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references tc_empresas(id) on delete restrict,
  codigo_interno text, numero_serie text, dot text, marca text, modelo text, medida text,
  indice_carga text, indice_velocidad text, rfid_epc text,
  estado text not null default 'almacen',
  proveedor text, almacen_producto_id uuid,
  activo boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  numero_interno text, control_individual boolean not null default false, creado_automaticamente boolean not null default false,
  origen text, vehiculo_id uuid references tc_vehiculos(id) on delete set null,
  posicion_id uuid references tc_posiciones_vehiculo(id) on delete set null,
  profundidad_actual_mm numeric
);
alter table tc_neumaticos add constraint tc_neumaticos_estado_check check (estado in (
  'almacen','reservado','montado','reparacion','descartado',
  'stock_nuevo','stock_usado','stock_recauchutado','pendiente_desmontaje',
  'pendiente_reparacion','en_reparacion','pendiente_recauchutado','en_recauchutado',
  'cuarentena','pendiente_clasificacion','pendiente_validar','pendiente_reciclaje',
  'no_localizado','vendido','extraviado'));
alter table tc_neumaticos add constraint chk_tc_neu_origen check (
  origen is null or origen in ('almacen_generico','almacen_usado','catalogo_sin_stock','catalogo_usado','alta_individual','carga_inicial','montaje_directo_cliente','importacion_excel','manual'));
create unique index uq_tc_neu_serie on tc_neumaticos (empresa_id, numero_serie) where numero_serie is not null;
create unique index uq_tc_neu_rfid on tc_neumaticos (rfid_epc) where rfid_epc is not null;
create or replace function tc_neumaticos_normaliza_vacios() returns trigger language plpgsql as $$
begin
  if new.rfid_epc     is not null and btrim(new.rfid_epc)     = '' then new.rfid_epc     := null; end if;
  if new.numero_serie is not null and btrim(new.numero_serie) = '' then new.numero_serie := null; end if;
  if new.dot          is not null and btrim(new.dot)          = '' then new.dot          := null; end if;
  return new;
end $$;
create trigger trg_tc_neumaticos_normaliza_vacios before insert or update on tc_neumaticos
  for each row execute function tc_neumaticos_normaliza_vacios();

create table tc_montajes_actuales (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references tc_empresas(id) on delete restrict,
  vehiculo_id uuid not null references tc_vehiculos(id) on delete cascade,
  neumatico_id uuid not null references tc_neumaticos(id) on delete restrict,
  posicion_id uuid not null references tc_posiciones_vehiculo(id) on delete restrict,
  fecha_montaje date not null default current_date, km_montaje numeric, tecnico_id uuid, observaciones text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (neumatico_id), unique (vehiculo_id, posicion_id));
create table tc_historial_montajes (
  id uuid primary key default gen_random_uuid(), empresa_id uuid not null references tc_empresas(id),
  vehiculo_id uuid, neumatico_id uuid references tc_neumaticos(id) on delete set null, posicion_id uuid,
  fecha_montaje date, km_montaje numeric, fecha_desmontaje date, km_desmontaje numeric, motivo_desmontaje text,
  tecnico_montaje_id uuid, tecnico_desmontaje_id uuid, observaciones text, created_at timestamptz not null default now());
create table operaciones_neumaticos (
  id uuid primary key default gen_random_uuid(), empresa_id uuid not null references tc_empresas(id),
  vehiculo_id uuid, neumatico_id uuid references tc_neumaticos(id) on delete set null,
  tipo_operacion text not null check (tipo_operacion in ('montaje','desmontaje','sustitucion','rotacion','reparacion',
    'descarte','entrada_almacen','salida_almacen','revision_vehiculo')),
  posicion_origen_id uuid, posicion_destino_id uuid, montaje_origen_id uuid, montaje_destino_id uuid,
  km_vehiculo numeric, fecha_operacion date not null default current_date, motivo text,
  estado_anterior text, estado_nuevo text, destino text, tecnico_id uuid, observaciones text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table autorizaciones_operaciones (
  id uuid primary key default gen_random_uuid(), empresa_id uuid not null, operacion_id uuid references operaciones_neumaticos(id),
  tipo_autorizacion text not null, solicitado_por uuid, autorizado_por uuid, motivo text, estado text, fecha_autorizacion timestamptz);
create table tc_contadores_numero_interno (anio int primary key, ultimo int not null default 0);
create table productos_neumaticos (id uuid primary key, empresa_id uuid, marca text, modelo text, medida text, activo boolean default true);
create table movimientos_stock (id uuid primary key default gen_random_uuid(), empresa_id uuid, cliente_id uuid, producto_id uuid,
  tipo text, cantidad numeric, ubicacion text, condicion text not null default 'nuevo', origen_movimiento text, observaciones text);

create or replace function tc_auth_empresa_id() returns uuid language sql stable security definer set search_path = public as $$
  select empresa_id from tc_usuarios where id = auth.uid() $$;
create or replace function tc_is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select rol = 'administrador' from tc_usuarios where id = auth.uid()), false) $$;
create or replace function tc_is_superadmin() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select es_superadmin from tc_usuarios where id = auth.uid()), false) $$;
create or replace function tc_operador_ve_empresa(emp uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from tc_operador_empresas where usuario_id = auth.uid() and empresa_id = emp) $$;
create or replace function tc_puede_ver_empresa(emp uuid) returns boolean language sql stable security definer set search_path = public as $$
  select tc_is_superadmin() or emp = tc_auth_empresa_id() or tc_operador_ve_empresa(emp) $$;
create or replace function tc_generar_numero_interno() returns text language plpgsql security definer set search_path = public as $$
declare v_anio int; v_siguiente int;
begin
  v_anio := extract(year from now())::int;
  insert into tc_contadores_numero_interno (anio, ultimo) values (v_anio, 1)
    on conflict (anio) do update set ultimo = tc_contadores_numero_interno.ultimo + 1 returning ultimo into v_siguiente;
  return 'NT-' || v_anio || '-' || lpad(v_siguiente::text, 6, '0');
end $$;
create or replace function tc_medida_base(p text) returns text language plpgsql immutable as $$
declare t text; m text[];
begin
  t := upper(regexp_replace(coalesce(p, ''), '\\s+', '', 'g'));
  m := regexp_match(t, '([0-9]{2,3})(?:/([0-9]{2,3}))?Z?R?([0-9]{1,2}(?:[.,][0-9])?)');
  if m is null then return t; end if;
  return m[1] || coalesce('/' || m[2], '') || 'R' || replace(m[3], ',', '.');
end $$;
-- Decisión 1 (usados_por_ficha): NO-OP.
create or replace function tc_devolver_usado_a_stock(p_neumatico uuid, p_empresa uuid)
returns void language plpgsql security definer set search_path = public as $$ begin return; end $$;

-- DOBLE de tc_sustituir_neumatico (misma firma que la de stock_usado).
create or replace function tc_sustituir_neumatico(
  p_montaje_actual uuid, p_producto_almacen uuid, p_control_individual boolean, p_datos jsonb default '{}'::jsonb,
  p_motivo_desmontaje text default 'desgaste', p_destino_retirado text default 'almacen',
  p_km numeric default null, p_fecha date default current_date, p_obs text default null,
  p_forzar_medida boolean default false, p_condicion text default 'nuevo'
) returns uuid language plpgsql security definer set search_path = public as $$
declare m record; v_prod record; v_n uuid; v_m uuid; v_cli uuid;
begin
  select * into m from tc_montajes_actuales where id = p_montaje_actual;
  if not found then raise exception 'Montaje actual no encontrado'; end if;
  if not (tc_is_superadmin() or (tc_is_admin() and m.empresa_id = tc_auth_empresa_id()) or tc_operador_ve_empresa(m.empresa_id)) then
    raise exception 'Sin permiso'; end if;
  insert into tc_historial_montajes (empresa_id, vehiculo_id, neumatico_id, posicion_id, fecha_desmontaje, km_desmontaje, motivo_desmontaje)
  values (m.empresa_id, m.vehiculo_id, m.neumatico_id, m.posicion_id, current_date, p_km, p_motivo_desmontaje);
  update tc_neumaticos set estado = p_destino_retirado, vehiculo_id = null, posicion_id = null, updated_at = now() where id = m.neumatico_id;
  insert into operaciones_neumaticos (empresa_id, vehiculo_id, neumatico_id, tipo_operacion, montaje_origen_id, estado_nuevo, destino)
  values (m.empresa_id, m.vehiculo_id, m.neumatico_id, 'sustitucion', m.id, p_destino_retirado, p_destino_retirado);
  delete from tc_montajes_actuales where id = p_montaje_actual;
  select * into v_prod from productos_neumaticos where id = p_producto_almacen;
  if not found then raise exception 'Producto de almacén no encontrado'; end if;
  insert into tc_neumaticos (empresa_id, marca, modelo, medida, estado, vehiculo_id, posicion_id, origen, almacen_producto_id)
  values (m.empresa_id, v_prod.marca, v_prod.modelo, v_prod.medida, 'montado', m.vehiculo_id, m.posicion_id, 'almacen_generico', v_prod.id)
  returning id into v_n;
  insert into tc_montajes_actuales (empresa_id, vehiculo_id, neumatico_id, posicion_id) values (m.empresa_id, m.vehiculo_id, v_n, m.posicion_id)
  returning id into v_m;
  insert into operaciones_neumaticos (empresa_id, vehiculo_id, neumatico_id, tipo_operacion, montaje_destino_id, estado_nuevo, destino)
  values (m.empresa_id, m.vehiculo_id, v_n, 'sustitucion', v_m, 'montado', 'vehiculo');
  select cliente_almacen_id into v_cli from tc_empresas where id = m.empresa_id;
  insert into movimientos_stock (empresa_id, cliente_id, producto_id, tipo, cantidad, condicion) values (m.empresa_id, v_cli, v_prod.id, 'SALIDA', 1, p_condicion);
  return v_n;
end $$;
`;

/** El DDL completo del TC de pruebas: fixture + la función de stock literal de TC. */
export function ddlTcPruebas(): string {
  return `${DDL_TC_FIXTURE}\n${funcionDeMigracion("tyrecontrol_usados_por_ficha.sql", "tc_stock_almacen_empresa")}\n`;
}
