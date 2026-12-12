-- ============================================================
-- Mobilink TyreControl — Escrituras seguras desde Assist (Fase 2 · unidad 7)
--
-- Diseño completo: docs/tyrecontrol/f2-7-escrituras-seguras.md
-- Requiere (ya aplicadas en TC): fase4, fase8, papelera_reciclaje,
-- usados_por_ficha (Decisión 1, opción A), fix_rfid_serie_vacios,
-- medida_compatible_base / medida_base_zr (tc_medida_base) y la versión de
-- tc_sustituir_neumatico con p_condicion (stock_usado).
--
-- QUÉ AÑADE (y nada más)
--
--   1. Estado de neumático `desmontado` (CHECK ampliado de forma compatible:
--      se conserva TODO lo que el CHECK vigente ya admitía).
--   2. Tres columnas NULLABLE en tc_neumaticos: `ubicacion_fisica`,
--      `destino_previsto` y `ubicacion_actualizada_en`. NULL = «lo que diga
--      el estado» (comportamiento de siempre). Un trigger las vacía cuando
--      cualquier otra vía (APK, panel) cambia el estado sin tocarlas, para que
--      nunca queden mintiendo.
--   3. `tc_assist_aplicaciones`: registro de lo que Assist ha aplicado, por
--      correlación. Se escribe en la MISMA transacción que el cambio: si la
--      fila existe, el cambio entero está hecho; si no, no hay nada.
--   4. RPC nuevas, todas SECURITY DEFINER, atómicas e idempotentes por
--      correlación:
--        · tc_assist_desmontar_neumatico           (DESMONTAJE)
--        · tc_sustituir_fuera_almacen_atomica       (SUSTITUCIÓN fuera de almacén, D3)
--        · tc_assist_sustituir_desde_almacen        (SUSTITUCIÓN desde almacén)
--        · tc_assist_aplicacion                     (lectura: ¿está aplicada?)
--
-- QUÉ NO TOCA
--
--   Ninguna función existente (tc_desmontar_neumatico, tc_sustituir_neumatico,
--   tc_montar_fuera_almacen…), ni el stock, ni la APK. Los estados nuevos solo
--   los escribe Assist a través de estas RPC.
--
-- Idempotente: se puede ejecutar varias veces. No borra datos.
-- ============================================================

-- ── 1. Estado `desmontado` (CHECK ampliado sin perder nada) ─────────────────
--
-- No se reescribe la lista a mano: se leen los valores del CHECK VIGENTE y se
-- les añade `desmontado`. Así, si en algún entorno el CHECK tuviera un estado
-- más que no está en las migraciones, se conserva y ADD CONSTRAINT no falla.
do $$
declare v_def text; v_vals text[];
begin
  select pg_get_constraintdef(c.oid) into v_def
    from pg_constraint c
   where c.conrelid = 'public.tc_neumaticos'::regclass and c.conname = 'tc_neumaticos_estado_check';
  if v_def is null then
    v_vals := array['almacen','reservado','montado','reparacion','descartado',
      'stock_nuevo','stock_usado','stock_recauchutado','pendiente_desmontaje',
      'pendiente_reparacion','en_reparacion','pendiente_recauchutado','en_recauchutado',
      'cuarentena','pendiente_clasificacion','pendiente_validar','pendiente_reciclaje',
      'no_localizado','vendido','extraviado'];
  else
    select array_agg(distinct m[1] order by m[1]) into v_vals
      from regexp_matches(v_def, '''([a-z_]+)''', 'g') as m;
  end if;
  if not ('desmontado' = any(v_vals)) then v_vals := array_append(v_vals, 'desmontado'); end if;
  -- Red de seguridad: nunca se quita un estado que estén usando filas existentes.
  select v_vals || coalesce(array_agg(distinct n.estado), '{}') into v_vals
    from tc_neumaticos n where n.estado is not null and not (n.estado = any(v_vals));
  alter table tc_neumaticos drop constraint if exists tc_neumaticos_estado_check;
  execute format('alter table tc_neumaticos add constraint tc_neumaticos_estado_check check (estado in (%s))',
    (select string_agg(quote_literal(v), ',') from unnest(v_vals) v));
end $$;

-- ── 2. Ubicación física y destino previsto (columnas nuevas, nullable) ──────
alter table tc_neumaticos add column if not exists ubicacion_fisica text;
alter table tc_neumaticos add column if not exists destino_previsto text;
alter table tc_neumaticos add column if not exists ubicacion_actualizada_en timestamptz;

alter table tc_neumaticos drop constraint if exists ck_tc_neu_ubicacion_fisica;
alter table tc_neumaticos add constraint ck_tc_neu_ubicacion_fisica check (ubicacion_fisica is null or ubicacion_fisica in
  ('almacen_empresa','taller','cliente','recauchutador','gestor_residuos','transito','sin_determinar'));
alter table tc_neumaticos drop constraint if exists ck_tc_neu_destino_previsto;
alter table tc_neumaticos add constraint ck_tc_neu_destino_previsto check (destino_previsto is null or destino_previsto in
  ('almacen','recauchutado','reciclaje'));

comment on column tc_neumaticos.ubicacion_fisica is
  'Dónde está físicamente la goma cuando NO está montada (almacen_empresa, taller, cliente, recauchutador, gestor_residuos, transito, sin_determinar). NULL = lo que diga el estado.';
comment on column tc_neumaticos.destino_previsto is
  'A dónde tiene que acabar (almacen, recauchutado, reciclaje). NULL = ninguno pendiente.';

-- Coherencia: si otra vía cambia el ESTADO sin decir dónde está la goma, la
-- ubicación y el destino anteriores dejan de valer y se vacían.
create or replace function tc_neumaticos_ubicacion_coherente() returns trigger
language plpgsql as $$
begin
  if new.estado is distinct from old.estado then
    if new.ubicacion_fisica is not distinct from old.ubicacion_fisica
       and new.destino_previsto is not distinct from old.destino_previsto then
      new.ubicacion_fisica := null;
      new.destino_previsto := null;
    end if;
    new.ubicacion_actualizada_en := now();
  elsif new.ubicacion_fisica is distinct from old.ubicacion_fisica
     or new.destino_previsto is distinct from old.destino_previsto then
    new.ubicacion_actualizada_en := now();
  end if;
  return new;
end $$;

drop trigger if exists trg_tc_neu_ubicacion_coherente on tc_neumaticos;
create trigger trg_tc_neu_ubicacion_coherente
  before update on tc_neumaticos
  for each row execute function tc_neumaticos_ubicacion_coherente();

-- ── 3. Registro de aplicaciones de Assist (idempotencia por correlación) ────
create table if not exists tc_assist_aplicaciones (
  correlacion               text primary key,
  tipo                      text not null check (tipo in ('desmontaje','sustitucion_almacen','sustitucion_fuera_almacen')),
  -- Lo que identifica el hecho: si llega la misma correlación con otra huella, no se aplica.
  huella                    text not null,
  empresa_id                uuid not null,
  vehiculo_id               uuid not null,
  posicion_id               uuid not null,
  montaje_origen_id         uuid not null,
  neumatico_saliente_id     uuid not null,
  neumatico_entrante_id     uuid,
  montaje_nuevo_id          uuid,
  entrante_reutilizado      boolean,
  estado_retirado           text not null,
  ubicacion_retirado        text,
  destino_previsto_retirado text,
  operaciones               uuid[] not null default '{}',
  aplicado_por              uuid default auth.uid(),
  created_at                timestamptz not null default now()
);
create index if not exists idx_tc_assist_apl_empresa on tc_assist_aplicaciones (empresa_id);
create index if not exists idx_tc_assist_apl_vehiculo on tc_assist_aplicaciones (vehiculo_id);
alter table tc_assist_aplicaciones enable row level security;
drop policy if exists tc_assist_apl_select on tc_assist_aplicaciones;
create policy tc_assist_apl_select on tc_assist_aplicaciones for select using ( tc_puede_ver_empresa(empresa_id) );
-- Sin políticas de escritura: solo escriben las RPC de abajo (SECURITY DEFINER).

-- ── 4. Ayudantes internos ───────────────────────────────────────────────────

-- Permiso de escritura sobre la empresa: el mismo criterio que tc_desmontar_neumatico.
create or replace function tc_assist_puede_escribir(p_empresa uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select tc_is_superadmin() or (tc_is_admin() and p_empresa = tc_auth_empresa_id()) or tc_operador_ve_empresa(p_empresa)
$$;

-- D1 · combinaciones permitidas de estado + ubicación + destino previsto para
-- el neumático retirado. Cualquier otra se rechaza: no se inventa nada.
create or replace function tc_assist_validar_retirada(p_estado text, p_ubicacion text, p_destino text)
returns void language plpgsql immutable as $$
begin
  -- `is not true`: con un NULL la comparación da NULL y también se rechaza.
  if ((p_estado, p_ubicacion, coalesce(p_destino, '-')) in (
    ('almacen',                'almacen_empresa', '-'),
    ('desmontado',             'transito',        'almacen'),
    ('pendiente_recauchutado', 'taller',          'recauchutado'),
    ('en_recauchutado',        'recauchutador',   'recauchutado'),
    ('desmontado',             'taller',          '-'),
    ('desmontado',             'cliente',         '-'),
    ('pendiente_reciclaje',    'taller',          'reciclaje'),
    ('descartado',             'gestor_residuos', '-'),
    ('desmontado',             'sin_determinar',  '-')
  )) is not true then
    raise exception 'RETIRADA_NO_VALIDA: estado %, ubicación %, destino % no es una combinación admitida',
      coalesce(p_estado, '?'), coalesce(p_ubicacion, '?'), coalesce(p_destino, '-');
  end if;
end $$;

-- Testigo: el montaje esperado sigue ahí, con ese vehículo, esa posición y ese
-- neumático. Lo BLOQUEA hasta el final de la transacción (FOR UPDATE): una
-- operación concurrente de la APK o del panel sobre ese montaje espera, y si
-- llegó antes, aquí ya no se encuentra.
create or replace function tc_assist_testigo(p_montaje uuid, p_vehiculo uuid, p_posicion uuid, p_neumatico uuid)
returns tc_montajes_actuales language plpgsql security definer set search_path = public as $$
declare m tc_montajes_actuales;
begin
  select * into m from tc_montajes_actuales where id = p_montaje for update;
  if not found then
    raise exception 'MONTAJE_CAMBIADO: el montaje esperado ya no existe (Montaje no encontrado)';
  end if;
  if m.vehiculo_id is distinct from p_vehiculo or m.posicion_id is distinct from p_posicion
     or m.neumatico_id is distinct from p_neumatico then
    raise exception 'MONTAJE_CAMBIADO: el montaje esperado no coincide con vehículo, posición o neumático';
  end if;
  return m;
end $$;

-- Retirada del neumático montado (historial + estado + ubicación + operación).
-- Interna: la llaman las RPC con el montaje ya bloqueado y validado.
create or replace function tc_assist_retirar(
  m tc_montajes_actuales, p_tipo_operacion text, p_km numeric, p_motivo text,
  p_estado text, p_ubicacion text, p_destino text, p_obs text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_estado_anterior text; v_op uuid;
begin
  select estado into v_estado_anterior from tc_neumaticos where id = m.neumatico_id for update;

  insert into tc_historial_montajes (empresa_id, vehiculo_id, neumatico_id, posicion_id, fecha_montaje, km_montaje,
    fecha_desmontaje, km_desmontaje, motivo_desmontaje, tecnico_montaje_id, tecnico_desmontaje_id, observaciones)
  values (m.empresa_id, m.vehiculo_id, m.neumatico_id, m.posicion_id, m.fecha_montaje, m.km_montaje,
    current_date, p_km, p_motivo, m.tecnico_id, auth.uid(), coalesce(p_obs, m.observaciones));

  update tc_neumaticos set estado = p_estado, vehiculo_id = null, posicion_id = null,
    ubicacion_fisica = p_ubicacion, destino_previsto = p_destino,
    activo = case when p_estado = 'descartado' then false else activo end, updated_at = now()
   where id = m.neumatico_id;
  delete from tc_montajes_actuales where id = m.id;

  insert into operaciones_neumaticos (empresa_id, vehiculo_id, neumatico_id, tipo_operacion, posicion_origen_id,
    montaje_origen_id, km_vehiculo, fecha_operacion, motivo, estado_anterior, estado_nuevo, destino, tecnico_id, observaciones)
  values (m.empresa_id, m.vehiculo_id, m.neumatico_id, p_tipo_operacion, m.posicion_id, m.id, p_km, current_date,
    p_motivo, v_estado_anterior, p_estado,
    case p_estado when 'almacen' then 'almacen' when 'pendiente_reciclaje' then 'reciclaje'
                  when 'descartado' then 'descarte' when 'pendiente_recauchutado' then 'recauchutado'
                  when 'en_recauchutado' then 'recauchutado' else coalesce(p_ubicacion, 'desmontado') end,
    auth.uid(), p_obs)
  returning id into v_op;

  -- Igual que tc_desmontar_neumatico: solo la vuelta a almacén pasa por la
  -- función de stock (hoy NO-OP: el usado se cuenta por ficha en estado almacen).
  if p_estado = 'almacen' then
    perform tc_devolver_usado_a_stock(m.neumatico_id, m.empresa_id);
  end if;
  return v_op;
end $$;

-- Idempotencia: cerrojo por correlación + ¿ya aplicada? Devuelve la fila si ya
-- estaba (y la huella coincide); null si hay que aplicarla.
create or replace function tc_assist_ya_aplicada(p_correlacion text, p_huella text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a tc_assist_aplicaciones;
begin
  if p_correlacion is null or btrim(p_correlacion) = '' then
    raise exception 'CORRELACION_OBLIGATORIA: falta la correlación de Assist';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tc-assist-apl:' || p_correlacion, 0));
  select * into a from tc_assist_aplicaciones where correlacion = p_correlacion;
  if not found then return null; end if;
  if a.huella is distinct from p_huella then
    raise exception 'CORRELACION_REUTILIZADA: la correlación % ya se aplicó con otros datos', p_correlacion;
  end if;
  return to_jsonb(a) || jsonb_build_object('ya_aplicada', true);
end $$;

-- D2 · identificar el neumático que entra. Devuelve el id de la ficha que se
-- REUTILIZA, o NULL si es una goma nueva para TC. NUNCA escribe: si la
-- reutilización no es segura, lanza IDENTIDAD_* y la transacción entera se
-- deshace (no queda nada aplicado). El DOT no identifica: solo se compara
-- cuando la ficha ya se ha encontrado por RFID o nº de serie.
create or replace function tc_assist_identificar_entrante(p_empresa uuid, p_datos jsonb, p_saliente uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_rfid text; v_serie text; v_marca text; v_medida text; v_dot text;
  v_por_rfid uuid; v_por_serie uuid; v_id uuid; n tc_neumaticos; v_veh text; v_pos text;
begin
  v_rfid   := nullif(btrim(coalesce(p_datos->>'rfid_epc', '')), '');
  v_serie  := nullif(btrim(coalesce(p_datos->>'numero_serie', '')), '');
  v_marca  := nullif(btrim(coalesce(p_datos->>'marca', '')), '');
  v_medida := nullif(btrim(coalesce(p_datos->>'medida', '')), '');
  v_dot    := nullif(regexp_replace(coalesce(p_datos->>'dot', ''), '[^0-9]', '', 'g'), '');
  if v_rfid is null and v_serie is null then return null; end if;   -- genérica: no hay identidad que buscar

  -- Dos altas a la vez de la misma identidad se ordenan aquí; los índices
  -- únicos (uq_tc_neu_rfid, uq_tc_neu_serie) son la segunda barrera.
  if v_rfid is not null then perform pg_advisory_xact_lock(hashtextextended('tc-neu-rfid:' || v_rfid, 0)); end if;
  if v_serie is not null then perform pg_advisory_xact_lock(hashtextextended('tc-neu-serie:' || p_empresa || ':' || v_serie, 0)); end if;

  if v_rfid is not null then
    select id into v_por_rfid from tc_neumaticos where rfid_epc = v_rfid for update;    -- RFID: único GLOBAL
  end if;
  if v_serie is not null then
    select id into v_por_serie from tc_neumaticos where empresa_id = p_empresa and numero_serie = v_serie for update;
  end if;

  if v_por_rfid is not null and v_por_serie is not null and v_por_rfid <> v_por_serie then
    raise exception 'IDENTIDAD_DISCREPANTE: el RFID y el nº de serie corresponden a dos neumáticos distintos de TyreControl';
  end if;
  v_id := coalesce(v_por_rfid, v_por_serie);

  if v_id is null then
    -- Nada en la empresa. ¿La misma serie (y marca) está en OTRA empresa? Puede
    -- ser la misma goma que ha cambiado de manos: no se decide en silencio.
    if v_serie is not null and exists (
         select 1 from tc_neumaticos x
          where x.numero_serie = v_serie and x.empresa_id <> p_empresa
            and (v_marca is null or x.marca is null or upper(x.marca) = upper(v_marca))) then
      raise exception 'IDENTIDAD_OTRA_EMPRESA: hay un neumático con ese nº de serie en otra empresa de TyreControl';
    end if;
    return null;                                                    -- goma nueva para TC
  end if;

  select * into n from tc_neumaticos where id = v_id;
  if n.empresa_id is distinct from p_empresa then
    raise exception 'IDENTIDAD_OTRA_EMPRESA: el neumático % está dado de alta en otra empresa', coalesce(n.numero_interno, '?');
  end if;
  if n.id = p_saliente then
    raise exception 'IDENTIDAD_ES_EL_SALIENTE: el neumático que entra es el mismo que se desmonta';
  end if;
  if n.activo is not true then
    raise exception 'IDENTIDAD_DE_BAJA: el neumático % está dado de baja (estado %)', coalesce(n.numero_interno, '?'), coalesce(n.estado, '?');
  end if;
  select v.matricula, po.codigo_posicion into v_veh, v_pos
    from tc_montajes_actuales m join tc_vehiculos v on v.id = m.vehiculo_id
    left join tc_posiciones_vehiculo po on po.id = m.posicion_id
   where m.neumatico_id = n.id limit 1;
  if v_veh is not null then
    raise exception 'IDENTIDAD_YA_MONTADA: el neumático % consta montado en % (posición %)', coalesce(n.numero_interno, '?'), v_veh, coalesce(v_pos, '?');
  end if;
  if n.estado = 'montado' or n.vehiculo_id is not null then
    raise exception 'IDENTIDAD_DESCUADRADA: el neumático % consta como montado sin montaje vigente', coalesce(n.numero_interno, '?');
  end if;
  if n.estado not in ('almacen','stock_nuevo','stock_usado','stock_recauchutado','pendiente_clasificacion','desmontado') then
    raise exception 'IDENTIDAD_ESTADO_NO_REUTILIZABLE: el neumático % está en estado %', coalesce(n.numero_interno, '?'), n.estado;
  end if;
  -- Identidad coherente: lo que la ficha ya sabe de sí misma manda.
  if (v_serie is not null and n.numero_serie is not null and n.numero_serie <> v_serie)
     or (v_rfid is not null and n.rfid_epc is not null and n.rfid_epc <> v_rfid)
     or (v_marca is not null and n.marca is not null and upper(btrim(n.marca)) <> upper(v_marca))
     or (v_medida is not null and n.medida is not null and tc_medida_base(n.medida) <> tc_medida_base(v_medida))
     or (v_dot is not null and nullif(regexp_replace(coalesce(n.dot, ''), '[^0-9]', '', 'g'), '') is not null
         and right(regexp_replace(n.dot, '[^0-9]', '', 'g'), 4) <> right(v_dot, 4)) then
    raise exception 'IDENTIDAD_DISCREPANTE: la ficha % no cuadra con lo leído (serie, RFID, marca, medida o DOT)', coalesce(n.numero_interno, '?');
  end if;
  -- El RFID leído no puede ser de otra goma (ya comprobado) y la serie tampoco.
  return n.id;
end $$;

-- ── 5. DESMONTAJE ───────────────────────────────────────────────────────────
create or replace function tc_assist_desmontar_neumatico(
  p_correlacion text, p_montaje uuid, p_vehiculo uuid, p_posicion uuid, p_neumatico uuid,
  p_km numeric default null, p_motivo text default null,
  p_estado text default null, p_ubicacion text default null, p_destino_previsto text default null, p_obs text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_previa jsonb; m tc_montajes_actuales; v_op uuid; v_huella text;
begin
  v_huella := md5(concat_ws('|', 'desmontaje', p_montaje, p_vehiculo, p_posicion, p_neumatico));
  v_previa := tc_assist_ya_aplicada(p_correlacion, v_huella);
  if v_previa is not null then return v_previa; end if;

  perform tc_assist_validar_retirada(p_estado, p_ubicacion, p_destino_previsto);
  m := tc_assist_testigo(p_montaje, p_vehiculo, p_posicion, p_neumatico);
  if tc_assist_puede_escribir(m.empresa_id) is not true then raise exception 'Sin permiso'; end if;

  v_op := tc_assist_retirar(m, 'desmontaje', p_km, p_motivo, p_estado, p_ubicacion, p_destino_previsto, p_obs);

  insert into tc_assist_aplicaciones (correlacion, tipo, huella, empresa_id, vehiculo_id, posicion_id, montaje_origen_id,
    neumatico_saliente_id, estado_retirado, ubicacion_retirado, destino_previsto_retirado, operaciones)
  values (p_correlacion, 'desmontaje', v_huella, m.empresa_id, m.vehiculo_id, m.posicion_id, m.id,
    m.neumatico_id, p_estado, p_ubicacion, p_destino_previsto, array[v_op]);
  return (select to_jsonb(a) || jsonb_build_object('ya_aplicada', false) from tc_assist_aplicaciones a where correlacion = p_correlacion);
end $$;

-- ── 6. SUSTITUCIÓN FUERA DE ALMACÉN, atómica (D3) ───────────────────────────
--
-- Una sola transacción: testigo → identidad del entrante (D2, SIN escribir) →
-- desmontaje del saliente → alta o reutilización del entrante → montaje →
-- historial → registro de la aplicación. Si cualquier paso falla, PostgreSQL
-- deshace todo: no existe «desmontado pero no montado». No descuenta stock
-- (D4): el entrante no sale del almacén de la empresa.
create or replace function tc_sustituir_fuera_almacen_atomica(
  p_correlacion text, p_montaje uuid, p_vehiculo uuid, p_posicion uuid, p_neumatico uuid,
  p_entrante jsonb, p_motivo text,
  p_km numeric default null, p_motivo_desmontaje text default null,
  p_estado_retirado text default null, p_ubicacion_retirado text default null, p_destino_previsto_retirado text default null,
  p_control_individual boolean default null, p_obs text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_previa jsonb; m tc_montajes_actuales; v_veh tc_vehiculos; v_usuario tc_usuarios;
  v_entrante uuid; v_reutilizado boolean := false; v_individual boolean; v_numero text;
  v_montaje uuid; v_op_sal uuid; v_op_ent uuid; v_huella text; v_e jsonb := coalesce(p_entrante, '{}'::jsonb);
  v_autoriza boolean;
begin
  v_huella := md5(concat_ws('|', 'sustitucion_fuera_almacen', p_montaje, p_vehiculo, p_posicion, p_neumatico));
  v_previa := tc_assist_ya_aplicada(p_correlacion, v_huella);
  if v_previa is not null then return v_previa; end if;

  if p_motivo is null or btrim(p_motivo) = '' then
    raise exception 'El motivo es obligatorio para montar un neumático fuera de almacén';
  end if;
  perform tc_assist_validar_retirada(p_estado_retirado, p_ubicacion_retirado, p_destino_previsto_retirado);

  -- Permisos: los de tc_desmontar_neumatico Y los de tc_montar_fuera_almacen.
  select * into v_veh from tc_vehiculos where id = p_vehiculo;
  if not found then raise exception 'Vehículo no encontrado'; end if;
  select * into v_usuario from tc_usuarios where id = auth.uid();
  if v_usuario.rol = 'cliente' then raise exception 'Un cliente no puede montar neumáticos fuera de almacén'; end if;
  if tc_assist_puede_escribir(v_veh.empresa_id) is not true then raise exception 'Sin permiso'; end if;
  v_autoriza := tc_is_superadmin() or tc_is_admin();
  if not (v_autoriza or coalesce(v_usuario.puede_montar_fuera_almacen, false)) then
    raise exception 'No tienes permiso para montar fuera de almacén; solicita autorización a un administrador (ver Autorizaciones)';
  end if;

  m := tc_assist_testigo(p_montaje, p_vehiculo, p_posicion, p_neumatico);
  if m.empresa_id is distinct from v_veh.empresa_id then raise exception 'MONTAJE_CAMBIADO: el montaje es de otra empresa'; end if;
  if v_veh.tipo_vehiculo_id is null or not exists (
     select 1 from tc_posiciones_vehiculo where id = p_posicion and tipo_vehiculo_id = v_veh.tipo_vehiculo_id) then
    raise exception 'La posición no corresponde al tipo del vehículo';
  end if;

  -- D2, ANTES de escribir nada.
  v_entrante := tc_assist_identificar_entrante(v_veh.empresa_id, v_e, m.neumatico_id);
  v_reutilizado := v_entrante is not null;
  v_individual := coalesce(p_control_individual,
    nullif(btrim(coalesce(v_e->>'rfid_epc', '')), '') is not null or nullif(btrim(coalesce(v_e->>'numero_serie', '')), '') is not null);

  -- Desmontaje del saliente.
  v_op_sal := tc_assist_retirar(m, 'sustitucion', p_km, p_motivo_desmontaje, p_estado_retirado,
    p_ubicacion_retirado, p_destino_previsto_retirado, p_obs);

  -- Alta o reutilización del entrante.
  if v_reutilizado then
    update tc_neumaticos set
      estado = 'montado', vehiculo_id = p_vehiculo, posicion_id = p_posicion, control_individual = true,
      ubicacion_fisica = null, destino_previsto = null,
      rfid_epc = coalesce(rfid_epc, nullif(btrim(coalesce(v_e->>'rfid_epc', '')), '')),
      numero_serie = coalesce(numero_serie, nullif(btrim(coalesce(v_e->>'numero_serie', '')), '')),
      dot = coalesce(dot, nullif(btrim(coalesce(v_e->>'dot', '')), '')),
      medida = coalesce(medida, nullif(btrim(coalesce(v_e->>'medida', '')), '')),
      profundidad_actual_mm = coalesce(nullif(v_e->>'profundidad_actual_mm', '')::numeric, profundidad_actual_mm),
      updated_at = now()
     where id = v_entrante;
    select numero_interno into v_numero from tc_neumaticos where id = v_entrante;
  else
    v_numero := tc_generar_numero_interno();
    insert into tc_neumaticos (
      empresa_id, numero_interno, codigo_interno, control_individual, creado_automaticamente, origen,
      marca, modelo, medida, indice_carga, indice_velocidad, dot, numero_serie, rfid_epc, proveedor, profundidad_actual_mm,
      estado, vehiculo_id, posicion_id, activo
    ) values (
      v_veh.empresa_id, v_numero, v_numero, v_individual, not v_individual, 'montaje_directo_cliente',
      v_e->>'marca', v_e->>'modelo', v_e->>'medida', v_e->>'indice_carga', v_e->>'indice_velocidad',
      v_e->>'dot', v_e->>'numero_serie', v_e->>'rfid_epc', v_e->>'proveedor', nullif(v_e->>'profundidad_actual_mm', '')::numeric,
      'montado', p_vehiculo, p_posicion, true
    ) returning id into v_entrante;
  end if;

  insert into tc_montajes_actuales (empresa_id, vehiculo_id, neumatico_id, posicion_id, fecha_montaje, km_montaje, tecnico_id, observaciones)
  values (v_veh.empresa_id, p_vehiculo, v_entrante, p_posicion, current_date, p_km, auth.uid(), p_obs)
  returning id into v_montaje;

  insert into operaciones_neumaticos (empresa_id, vehiculo_id, neumatico_id, tipo_operacion, posicion_destino_id,
    montaje_destino_id, km_vehiculo, fecha_operacion, motivo, estado_anterior, estado_nuevo, destino, tecnico_id, observaciones)
  values (v_veh.empresa_id, p_vehiculo, v_entrante, 'sustitucion', p_posicion, v_montaje, p_km, current_date,
    'otro', null, 'montado', 'vehiculo', auth.uid(),
    trim(both ' ' from coalesce(p_obs, '') || ' [FUERA DE ALMACÉN] ' || p_motivo
      || case when v_reutilizado then ' [RECONOCIDO ' || coalesce(v_numero, '?') || ']' else '' end))
  returning id into v_op_ent;

  insert into autorizaciones_operaciones (empresa_id, operacion_id, tipo_autorizacion, solicitado_por, autorizado_por, motivo, estado, fecha_autorizacion)
  values (v_veh.empresa_id, v_op_ent, 'montaje_fuera_almacen', auth.uid(),
    case when v_autoriza then auth.uid() else null end, p_motivo,
    case when v_autoriza then 'aprobada' else 'pendiente' end,
    case when v_autoriza then now() else null end);

  insert into tc_assist_aplicaciones (correlacion, tipo, huella, empresa_id, vehiculo_id, posicion_id, montaje_origen_id,
    neumatico_saliente_id, neumatico_entrante_id, montaje_nuevo_id, entrante_reutilizado,
    estado_retirado, ubicacion_retirado, destino_previsto_retirado, operaciones)
  values (p_correlacion, 'sustitucion_fuera_almacen', v_huella, v_veh.empresa_id, p_vehiculo, p_posicion, m.id,
    m.neumatico_id, v_entrante, v_montaje, v_reutilizado,
    p_estado_retirado, p_ubicacion_retirado, p_destino_previsto_retirado, array[v_op_sal, v_op_ent]);
  return (select to_jsonb(a) || jsonb_build_object('ya_aplicada', false) from tc_assist_aplicaciones a where correlacion = p_correlacion);
end $$;

-- ── 7. SUSTITUCIÓN DESDE ALMACÉN (envoltorio de tc_sustituir_neumatico) ─────
--
-- tc_sustituir_neumatico ya es UNA transacción (desmonta y monta desde
-- almacén descontando stock). Aquí se le añade lo que le falta para Assist:
-- testigo bloqueado, idempotencia por correlación y la ubicación/destino del
-- retirado (D1), todo en la misma transacción.
create or replace function tc_assist_sustituir_desde_almacen(
  p_correlacion text, p_montaje uuid, p_vehiculo uuid, p_posicion uuid, p_neumatico uuid,
  p_producto_almacen uuid, p_control_individual boolean default null, p_datos jsonb default '{}'::jsonb,
  p_motivo_desmontaje text default 'desgaste', p_estado_retirado text default null,
  p_ubicacion_retirado text default null, p_destino_previsto_retirado text default null,
  p_km numeric default null, p_obs text default null, p_forzar_medida boolean default false, p_condicion text default 'nuevo'
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_previa jsonb; m tc_montajes_actuales; v_nuevo uuid; v_montaje uuid; v_huella text; v_ops uuid[];
begin
  v_huella := md5(concat_ws('|', 'sustitucion_almacen', p_montaje, p_vehiculo, p_posicion, p_neumatico));
  v_previa := tc_assist_ya_aplicada(p_correlacion, v_huella);
  if v_previa is not null then return v_previa; end if;

  perform tc_assist_validar_retirada(p_estado_retirado, p_ubicacion_retirado, p_destino_previsto_retirado);
  m := tc_assist_testigo(p_montaje, p_vehiculo, p_posicion, p_neumatico);
  if tc_assist_puede_escribir(m.empresa_id) is not true then raise exception 'Sin permiso'; end if;

  v_nuevo := tc_sustituir_neumatico(p_montaje, p_producto_almacen, p_control_individual, coalesce(p_datos, '{}'::jsonb),
    p_motivo_desmontaje, p_estado_retirado, p_km, current_date, p_obs, p_forzar_medida, p_condicion);

  update tc_neumaticos set ubicacion_fisica = p_ubicacion_retirado, destino_previsto = p_destino_previsto_retirado,
         activo = case when p_estado_retirado = 'descartado' then false else activo end
   where id = m.neumatico_id;
  select id into v_montaje from tc_montajes_actuales where vehiculo_id = p_vehiculo and posicion_id = p_posicion;
  if v_montaje is null or not exists (select 1 from tc_montajes_actuales where id = v_montaje and neumatico_id = v_nuevo) then
    raise exception 'SUSTITUCION_INCOMPLETA: tc_sustituir_neumatico no dejó montado el neumático nuevo';
  end if;
  select coalesce(array_agg(id order by created_at), '{}') into v_ops from operaciones_neumaticos
   where (neumatico_id = m.neumatico_id and montaje_origen_id = m.id) or (neumatico_id = v_nuevo and montaje_destino_id = v_montaje);

  insert into tc_assist_aplicaciones (correlacion, tipo, huella, empresa_id, vehiculo_id, posicion_id, montaje_origen_id,
    neumatico_saliente_id, neumatico_entrante_id, montaje_nuevo_id, entrante_reutilizado,
    estado_retirado, ubicacion_retirado, destino_previsto_retirado, operaciones)
  values (p_correlacion, 'sustitucion_almacen', v_huella, m.empresa_id, p_vehiculo, p_posicion, m.id,
    m.neumatico_id, v_nuevo, v_montaje, null, p_estado_retirado, p_ubicacion_retirado, p_destino_previsto_retirado, v_ops);
  return (select to_jsonb(a) || jsonb_build_object('ya_aplicada', false) from tc_assist_aplicaciones a where correlacion = p_correlacion);
end $$;

-- ── 8. Lectura: ¿está aplicada esta correlación? (relectura de Assist) ──────
create or replace function tc_assist_aplicacion(p_correlacion text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare a tc_assist_aplicaciones;
begin
  select * into a from tc_assist_aplicaciones where correlacion = p_correlacion;
  if not found then return null; end if;
  if tc_puede_ver_empresa(a.empresa_id) is not true then raise exception 'Sin permiso'; end if;
  return to_jsonb(a);
end $$;

-- ── 9. Quién puede llamarlas ────────────────────────────────────────────────
-- Se cierra todo y se abren SOLO las cuatro RPC a usuarios autenticados (cada
-- una comprueba además el permiso sobre la empresa). Los ayudantes internos no
-- se exponen.
do $$
declare f text;
begin
  foreach f in array array[
    'tc_assist_puede_escribir(uuid)', 'tc_assist_testigo(uuid,uuid,uuid,uuid)',
    'tc_assist_retirar(tc_montajes_actuales,text,numeric,text,text,text,text,text)',
    'tc_assist_ya_aplicada(text,text)', 'tc_assist_identificar_entrante(uuid,jsonb,uuid)',
    'tc_assist_desmontar_neumatico(text,uuid,uuid,uuid,uuid,numeric,text,text,text,text,text)',
    'tc_sustituir_fuera_almacen_atomica(text,uuid,uuid,uuid,uuid,jsonb,text,numeric,text,text,text,text,boolean,text)',
    'tc_assist_sustituir_desde_almacen(text,uuid,uuid,uuid,uuid,uuid,boolean,jsonb,text,text,text,text,numeric,text,boolean,text)',
    'tc_assist_aplicacion(text)'
  ] loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function %s from anon', f); end if;
    -- Supabase da EXECUTE a `authenticated` por privilegios por defecto: a los
    -- ayudantes internos (que no comprueban permisos) se les quita también.
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', f);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    foreach f in array array[
      'tc_assist_desmontar_neumatico(text,uuid,uuid,uuid,uuid,numeric,text,text,text,text,text)',
      'tc_sustituir_fuera_almacen_atomica(text,uuid,uuid,uuid,uuid,jsonb,text,numeric,text,text,text,text,boolean,text)',
      'tc_assist_sustituir_desde_almacen(text,uuid,uuid,uuid,uuid,uuid,boolean,jsonb,text,text,text,text,numeric,text,boolean,text)',
      'tc_assist_aplicacion(text)'
    ] loop
      execute format('grant execute on function %s to authenticated', f);
    end loop;
  end if;
end $$;

-- ── 10. Comprobaciones ──────────────────────────────────────────────────────
do $$
declare v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.tc_neumaticos'::regclass and conname = 'tc_neumaticos_estado_check';
  if v_def not like '%''desmontado''%' or v_def not like '%''pendiente_reciclaje''%' or v_def not like '%''montado''%' then
    raise exception 'El CHECK de estado no ha quedado como se esperaba: %', v_def;
  end if;
  if to_regprocedure('tc_sustituir_neumatico(uuid,uuid,boolean,jsonb,text,text,numeric,date,text,boolean,text)') is null then
    raise warning 'No existe tc_sustituir_neumatico con p_condicion: tc_assist_sustituir_desde_almacen fallará hasta aplicar tyrecontrol_stock_usado.sql';
  end if;
  if to_regprocedure('tc_medida_base(text)') is null then
    raise warning 'No existe tc_medida_base: la identificación del entrante fallará al comparar medidas';
  end if;
  raise notice 'OK: escrituras seguras de Assist (F2-7) instaladas';
end $$;
