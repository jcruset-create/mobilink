-- ⛔ SOLO PARA MOBILINK STAGING. No es una migración.
--
-- Datos FICTICIOS para probar Assist, Central Pro, Mobilink Driver y las
-- herramientas de administración. Ni una fila viene de producción: nombres,
-- matrículas, teléfonos y direcciones están inventados. Los teléfonos son
-- `000…`, que no existen; además, en staging no sale nada (core/entornoPruebas.ts).
--
-- Se ejecuta sola en cada arranque del servicio de pruebas
-- (scripts/staging/arranque-staging.mjs) y es IDEMPOTENTE: no duplica nada.
-- Se niega en una base que no esté marcada como de pruebas.
--
-- USUARIOS: los crea una persona en Supabase → Authentication (con la
-- contraseña que elija, más el sufijo «#SEA»; ver docs/staging/README.md).
-- Esta semilla los ENLAZA por su correo en cuanto existen:
--   admin.staging@usuarios.sea     → «admin.staging»: superadministrador
--   operador.assist@usuarios.sea   → «operador.assist»: supervisor del panel,
--                                    con taller fijo «PRUEBAS Taller Norte»
--   operador.central@usuarios.sea  → «operador.central»: operador de Central,
--                                    solo «PRUEBAS Central A»

do $$ begin
  if coalesce(current_setting('mobilink.entorno', true), '') <> 'pruebas' then
    raise exception 'Esta base no está marcada como entorno de pruebas (mobilink.entorno). No se siembra nada.';
  end if;
end $$;

-- ── Empresa y licencias ───────────────────────────────────────────────────
insert into app_empresas (id, nombre, slug, estado)
values ('00000000-0000-4000-a000-000000000001', 'PRUEBAS Mobilink', 'pruebas-mobilink', 'activa')
on conflict (id) do nothing;

insert into app_licencias (empresa_id, modulo)
select '00000000-0000-4000-a000-000000000001', m
from unnest(array['assist','administracion','tyrecontrol','almacen','sea-core','toolcontrol','safety','presencia',
                  'taller','workplanner','cash','central','tacografos','therefore','recepciones','or-manuales','self-storage']) m
where not exists (select 1 from app_licencias l where l.empresa_id = '00000000-0000-4000-a000-000000000001' and l.modulo = m);

-- ── Assist: talleres, técnicos y furgonetas ───────────────────────────────
-- Una sentencia por taller: así el Norte siempre se crea antes que el Sur.
insert into assist_talleres (nombre, telefono, direccion, activo, "createdAtMs", "updatedAtMs")
select 'PRUEBAS Taller Norte', '000000001', 'Polígono de Pruebas, nave 1', true,
       (extract(epoch from now())*1000)::bigint, (extract(epoch from now())*1000)::bigint
where not exists (select 1 from assist_talleres a where a.nombre = 'PRUEBAS Taller Norte');
insert into assist_talleres (nombre, telefono, direccion, activo, "createdAtMs", "updatedAtMs")
select 'PRUEBAS Taller Sur', '000000002', 'Polígono de Pruebas, nave 2', true,
       (extract(epoch from now())*1000)::bigint, (extract(epoch from now())*1000)::bigint
where not exists (select 1 from assist_talleres a where a.nombre = 'PRUEBAS Taller Sur');

insert into techs (name, status, "tallerId", "roadsideOperatorCode")
select n, 'active', (select id from assist_talleres where nombre = tl), c
from (values ('PRUEBAS Técnico Ana',   'PRUEBAS Taller Norte', '9101'),
             ('PRUEBAS Técnico Bruno', 'PRUEBAS Taller Norte', '9102'),
             ('PRUEBAS Técnico Carla', 'PRUEBAS Taller Sur',   '9201')) v(n, tl, c)
where not exists (select 1 from techs t where t.name = v.n);

insert into roadside_vehicles (name, plate, "tallerId", active, "createdAtMs", "updatedAtMs")
select n, p, (select id from assist_talleres where nombre = tl), true,
       (extract(epoch from now())*1000)::bigint, (extract(epoch from now())*1000)::bigint
from (values ('PRUEBAS Furgoneta 1', '0001PRB', 'PRUEBAS Taller Norte'),
             ('PRUEBAS Furgoneta 2', '0002PRB', 'PRUEBAS Taller Norte'),
             ('PRUEBAS Furgoneta 3', '0003PRB', 'PRUEBAS Taller Sur')) v(n, p, tl)
where not exists (select 1 from roadside_vehicles r where r.name = v.n);

-- ── Assist: asistencias de prueba ─────────────────────────────────────────
-- Con taller (las del piloto de Mobilink Driver) y SIN taller (para la
-- herramienta de asistencias sin taller: una de cada clase A, B y D).
insert into roadside_assistances ("trackingToken", "createdAtMs", "updatedAtMs", status, plate, "vehicleDescription",
  "customerName", "customerPhone", address, latitude, longitude, "tallerId", "assignedTechName", "assignedVehicleName")
select 'staging-' || md5(v.marca || random()::text),
       (extract(epoch from now())*1000)::bigint, (extract(epoch from now())*1000)::bigint,
       v.st, v.pl, v.vd, v.cn, '000000000', v.ad, v.la, v.lo,
       (select id from assist_talleres where nombre = v.tl), v.te, v.fu
from (values
  ('a1', 'pendiente', '0000PRA', 'Camión de pruebas',   'PRUEBAS Cliente Transportes Ficticios', 'AP-7 km 1000, de pruebas', 41.10, 1.20, 'PRUEBAS Taller Norte', null::text, null::text),
  ('a2', 'asignada',  '0000PRB', 'Furgoneta de pruebas','PRUEBAS Cliente Logística Inventada',  'A-2 km 2000, de pruebas',  41.15, 1.10, 'PRUEBAS Taller Norte', 'PRUEBAS Técnico Ana', 'PRUEBAS Furgoneta 1'),
  ('a3', 'pendiente', '0000PRC', 'Autobús de pruebas',  'PRUEBAS Cliente Autocares Imaginarios','N-340 km 3000, de pruebas',41.05, 0.95, 'PRUEBAS Taller Sur',   null, null),
  ('s1', 'finalizada','0000SNA', 'Sin taller · clase A','PRUEBAS Cliente Sin Taller A',          'Dirección de pruebas',     null, null, null, 'PRUEBAS Técnico Ana',   'PRUEBAS Furgoneta 1'),
  ('s2', 'finalizada','0000SNB', 'Sin taller · clase B','PRUEBAS Cliente Sin Taller B',          'Dirección de pruebas',     null, null, null, 'PRUEBAS Técnico Carla', null),
  ('s3', 'finalizada','0000SND', 'Sin taller · clase D','PRUEBAS Cliente Sin Taller D',          'Dirección de pruebas',     null, null, null, null, null)
) v(marca, st, pl, vd, cn, ad, la, lo, tl, te, fu)
where not exists (select 1 from roadside_assistances r where r.plate = v.pl and r."customerName" = v.cn);

-- ── Central Pro: dos centrales (para probar el aislamiento) ───────────────
-- Mobilink Driver activado solo en la A.
insert into connect_control_centers (uuid, name, status, settings, "createdAtMs", "updatedAtMs")
select u, n, 'active', s, (extract(epoch from now())*1000)::bigint, (extract(epoch from now())*1000)::bigint
from (values ('staging-central-a', 'PRUEBAS Central A', '{"mobilinkDriver": {"activo": true}}'),
             ('staging-central-b', 'PRUEBAS Central B', '{}')) v(u, n, s)
where not exists (select 1 from connect_control_centers c where c.uuid = v.u);

insert into connect_clients ("controlCenterId", name, "contactEmail", "contactPhone", "createdAtMs", "updatedAtMs")
select (select id from connect_control_centers where uuid = cc), n, null, '000000000',
       (extract(epoch from now())*1000)::bigint, (extract(epoch from now())*1000)::bigint
from (values ('staging-central-a', 'PRUEBAS Aseguradora Ficticia A'),
             ('staging-central-b', 'PRUEBAS Aseguradora Ficticia B')) v(cc, n)
where not exists (select 1 from connect_clients c where c.name = v.n);

insert into connect_assistances (uuid, "controlCenterId", status, "customerName", "customerPhone", address,
  latitude, longitude, "clientName", "createdAtMs", "updatedAtMs")
select u, (select id from connect_control_centers where uuid = cc), 'pending', cn, '000000000', ad, la, lo, cl,
       (extract(epoch from now())*1000)::bigint, (extract(epoch from now())*1000)::bigint
from (values
  ('staging-asis-a1', 'staging-central-a', 'PRUEBAS Conductor Central A1', 'AP-7 km 1010, de pruebas', 41.12, 1.22, 'PRUEBAS Aseguradora Ficticia A'),
  ('staging-asis-a2', 'staging-central-a', 'PRUEBAS Conductor Central A2', 'A-7 km 1020, de pruebas',  41.13, 1.18, 'PRUEBAS Aseguradora Ficticia A'),
  ('staging-asis-b1', 'staging-central-b', 'PRUEBAS Conductor Central B1', 'N-II km 3030, de pruebas', 41.30, 2.00, 'PRUEBAS Aseguradora Ficticia B')
) v(u, cc, cn, ad, la, lo, cl)
where not exists (select 1 from connect_assistances a where a.uuid = v.u);

-- Operadores de Central (se enlazan con su usuario de Supabase por el correo).
insert into connect_users ("controlCenterId", email, name, role, active, "createdAtMs", "updatedAtMs")
select (select id from connect_control_centers where uuid = cc), e, n, r, true,
       (extract(epoch from now())*1000)::bigint, (extract(epoch from now())*1000)::bigint
from (values ('staging-central-a', 'operador.central@usuarios.sea', 'PRUEBAS Operador Central', 'operator'),
             (null,                'admin.staging@usuarios.sea',    'PRUEBAS Administrador',    'superadmin')) v(cc, e, n, r)
on conflict (email) do nothing;

-- ── Usuarios del acceso unificado (solo los que ya existan en Supabase) ───
insert into app_usuarios (id, username, nombre, activo, es_superadmin, empresa_id)
select u.id, v.us, v.no, true, v.su, '00000000-0000-4000-a000-000000000001'
from (values ('admin.staging',    'PRUEBAS Administrador',   true),
             ('operador.assist',  'PRUEBAS Operador Assist',  false),
             ('operador.central', 'PRUEBAS Operador Central', false)) v(us, no, su)
join auth.users u on lower(u.email) = v.us || '@usuarios.sea'
where not exists (select 1 from app_usuarios a where a.id = u.id or lower(a.username) = v.us);

-- operador.assist: panel con el módulo WorkPlanner (rol supervisor) y taller fijo.
insert into app_usuario_modulos (user_id, modulo, rol)
select a.id, 'workplanner', 'operador' from app_usuarios a
where a.username = 'operador.assist'
  and not exists (select 1 from app_usuario_modulos m where m.user_id = a.id and m.modulo = 'workplanner');

insert into assist_panel_users ("userId", username, "tallerId", "esAdmin", "updatedAtMs")
select a.id::text, a.username, (select id from assist_talleres where nombre = 'PRUEBAS Taller Norte'), false,
       (extract(epoch from now())*1000)::bigint
from app_usuarios a where a.username = 'operador.assist'
on conflict ("userId") do nothing;

-- operador.central: acceso al módulo Central.
insert into app_usuario_modulos (user_id, modulo, rol)
select a.id, 'central', 'operador' from app_usuarios a
where a.username = 'operador.central'
  and not exists (select 1 from app_usuario_modulos m where m.user_id = a.id and m.modulo = 'central');

-- ── Lo que hay que apuntar ────────────────────────────────────────────────
select 'taller Norte' as que, id::text as valor from assist_talleres where nombre = 'PRUEBAS Taller Norte'
union all select 'usuarios enlazados', count(*)::text from app_usuarios where username in ('admin.staging','operador.assist','operador.central');
