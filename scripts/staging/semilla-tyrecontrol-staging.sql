-- ⛔ SOLO PARA MOBILINK STAGING. No es una migración.
--
-- Empresa ficticia MOBILINK TEST para probar de extremo a extremo la
-- integración TyreControl + Assist + Central: tractoras y semirremolques con
-- sus neumáticos montados, el cliente de facturación de Assist mapeado a la
-- empresa de TyreControl, asistencias de prueba y los usuarios de TyreControl.
--
-- Ni una fila viene de producción. Matrículas *TST inventadas, teléfonos
-- `000…`, números de serie y DOT inventados.
--
-- Se ejecuta sola en cada arranque del servicio de pruebas, DESPUÉS de
-- semilla-staging.sql y semilla-mobilink-staging.sql (arranque-staging.mjs).
-- Es idempotente: se puede repetir sin duplicar nada.
--
-- Se niega en una base que no esté marcada como de pruebas.
--
-- Lo que deja preparado (ver docs/staging/README.md, §7 y §10):
--   · Empresa TC «MOBILINK TEST» con su base «MOBILINK TEST · Base Pruebas».
--   · Tipos: «MOBILINK TEST · Tractora 4x2» (6 ruedas) y
--     «MOBILINK TEST · Semirremolque 3 ejes» (6 ruedas).
--   · Vehículos: tractoras 1111TST y 2222TST, semirremolques R1111TST y
--     R2222TST, con un neumático montado en cada posición (24 en total).
--   · 3333TST: está en MOBILINK TEST y TAMBIÉN en la flota sintética
--     (semilla-staging.sql) → sirve para probar la ambigüedad.
--   · 9999TST: NO existe en TyreControl → vehículo no registrado.
--   · Cliente de facturación de Assist «MOBILINK TEST» mapeado a la empresa.
--   · Asistencias de MOBILINK TEST en el taller Norte.
--   · Usuarios de TyreControl enlazados por correo si ya existen en Auth:
--     admin.staging (superadmin TC), oficina.staging (administrador TC) y
--     tecnico.tc (operario de la tablet TC).

do $$ begin
  if coalesce(current_setting('mobilink.entorno', true), '') <> 'pruebas' then
    raise exception 'Esta base no está marcada como entorno de pruebas (mobilink.entorno). No se siembra nada.';
  end if;
end $$;

-- ── Empresa y base ────────────────────────────────────────────────────────
insert into tc_empresas (id, nombre)
values ('dddddddd-0000-4000-8000-000000000001', 'MOBILINK TEST')
on conflict (id) do nothing;

insert into tc_delegaciones (id, empresa_id, nombre, ciudad, provincia, pais, telefono, activo)
values ('dddddddd-0000-4000-8000-0000000000b1', 'dddddddd-0000-4000-8000-000000000001',
        'MOBILINK TEST · Base Pruebas', 'Ciudad de Pruebas', 'Provincia de Pruebas', 'España', '000000000', true)
on conflict (id) do nothing;

-- ── Tipos de vehículo y sus planos ─────────────────────────────────────────
-- Tractora 4x2: eje 1 directriz (2 ruedas) y eje 2 motriz con gemelas (4).
-- Semirremolque de 3 ejes con ruedas simples (anchas): 2 + 2 + 2.
insert into tc_tipos_vehiculo (id, nombre, descripcion, numero_ejes, numero_ruedas, configuracion_ejes, activo)
values
  ('eeeeeeee-0000-4000-8000-000000000001', 'MOBILINK TEST · Tractora 4x2',
   'Tractora de pruebas: 2 delante, 4 detrás (gemelas)', 2, 6, '2x4', true),
  ('eeeeeeee-0000-4000-8000-000000000002', 'MOBILINK TEST · Semirremolque 3 ejes',
   'Semirremolque de pruebas: 3 ejes con rueda simple', 3, 6, '2x2x2', true)
on conflict (id) do nothing;

insert into tc_posiciones_vehiculo (tipo_vehiculo_id, codigo_posicion, eje, lado, interior_exterior, orden_visual, activo)
select p.tipo, p.codigo, p.eje, p.lado, p.ie, p.orden, true
  from (values
    ('eeeeeeee-0000-4000-8000-000000000001'::uuid, 'E1_IZQ',     1, 'izq', null::text, 1),
    ('eeeeeeee-0000-4000-8000-000000000001'::uuid, 'E1_DER',     1, 'der', null, 2),
    ('eeeeeeee-0000-4000-8000-000000000001'::uuid, 'E2_IZQ_EXT', 2, 'izq', 'ext', 3),
    ('eeeeeeee-0000-4000-8000-000000000001'::uuid, 'E2_IZQ_INT', 2, 'izq', 'int', 4),
    ('eeeeeeee-0000-4000-8000-000000000001'::uuid, 'E2_DER_INT', 2, 'der', 'int', 5),
    ('eeeeeeee-0000-4000-8000-000000000001'::uuid, 'E2_DER_EXT', 2, 'der', 'ext', 6),
    ('eeeeeeee-0000-4000-8000-000000000002'::uuid, 'E1_IZQ',     1, 'izq', null, 1),
    ('eeeeeeee-0000-4000-8000-000000000002'::uuid, 'E1_DER',     1, 'der', null, 2),
    ('eeeeeeee-0000-4000-8000-000000000002'::uuid, 'E2_IZQ',     2, 'izq', null, 3),
    ('eeeeeeee-0000-4000-8000-000000000002'::uuid, 'E2_DER',     2, 'der', null, 4),
    ('eeeeeeee-0000-4000-8000-000000000002'::uuid, 'E3_IZQ',     3, 'izq', null, 5),
    ('eeeeeeee-0000-4000-8000-000000000002'::uuid, 'E3_DER',     3, 'der', null, 6)
  ) p(tipo, codigo, eje, lado, ie, orden)
on conflict (tipo_vehiculo_id, codigo_posicion) do nothing;

-- ── Vehículos ──────────────────────────────────────────────────────────────
insert into tc_vehiculos (id, empresa_id, delegacion_id, tipo_vehiculo_id, matricula, marca, modelo,
                          km_actual, origen_km, activo)
values
  ('ffffffff-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-0000000000b1',
   'eeeeeeee-0000-4000-8000-000000000001', '1111TST', 'MARCA PRUEBA', 'Tractora T1', 250000, 'manual', true),
  ('ffffffff-0000-4000-8000-000000000002', 'dddddddd-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-0000000000b1',
   'eeeeeeee-0000-4000-8000-000000000001', '2222TST', 'MARCA PRUEBA', 'Tractora T2', 410000, 'manual', true),
  ('ffffffff-0000-4000-8000-000000000003', 'dddddddd-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-0000000000b1',
   'eeeeeeee-0000-4000-8000-000000000002', 'R1111TST', 'MARCA PRUEBA', 'Semirremolque S1', 0, 'manual', true),
  ('ffffffff-0000-4000-8000-000000000004', 'dddddddd-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-0000000000b1',
   'eeeeeeee-0000-4000-8000-000000000002', 'R2222TST', 'MARCA PRUEBA', 'Semirremolque S2', 0, 'manual', true),
  -- La misma matrícula que en la flota sintética: para probar la ambigüedad.
  ('ffffffff-0000-4000-8000-000000000005', 'dddddddd-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-0000000000b1',
   'eeeeeeee-0000-4000-8000-000000000001', '3333TST', 'MARCA PRUEBA', 'Tractora T3', 99000, 'manual', true)
on conflict (id) do nothing;

-- 3333TST también en la flota sintética de semilla-staging.sql (otra empresa).
insert into tc_vehiculos (id, empresa_id, tipo_vehiculo_id, matricula, km_actual, origen_km, activo)
select 'ffffffff-0000-4000-8000-0000000000a5', 'aaaaaaaa-0000-4000-8000-000000000001',
       'eeeeeeee-0000-4000-8000-000000000001', '3333TST', 0, 'manual', true
where exists (select 1 from tc_empresas where id = 'aaaaaaaa-0000-4000-8000-000000000001')
on conflict (id) do nothing;

-- F1-1 (vínculo por empresa del vehículo): un semirremolque que SOLO está en la
-- flota sintética. Con solicitante MOBILINK TEST queda fuera del ámbito: sirve
-- para probar «pendiente de oficina · sin permiso» y «recordar para el cliente».
insert into tc_vehiculos (id, empresa_id, tipo_vehiculo_id, matricula, marca, modelo, km_actual, origen_km, activo)
select 'ffffffff-0000-4000-8000-0000000000a6', 'aaaaaaaa-0000-4000-8000-000000000001',
       'eeeeeeee-0000-4000-8000-000000000002', 'R9000TST', 'MARCA AJENA', 'Semirremolque S9', 0, 'manual', true
where exists (select 1 from tc_empresas where id = 'aaaaaaaa-0000-4000-8000-000000000001')
on conflict (id) do nothing;

-- ── Neumáticos montados: uno por posición en los cuatro vehículos principales ─
-- numero_interno es único en TODA la base: prefijo TST- para no chocar nunca.
insert into tc_neumaticos (id, empresa_id, numero_interno, numero_serie, dot, marca, modelo, medida,
                           estado, origen, vehiculo_id, posicion_id, profundidad_actual_mm, activo)
select md5('tst-neu-' || v.matricula || '-' || p.codigo_posicion)::uuid,
       v.empresa_id,
       'TST-' || v.matricula || '-' || p.codigo_posicion,
       'SN-' || v.matricula || '-' || p.codigo_posicion,
       case when p.eje = 1 then '1224' else '3523' end,
       case when v.tipo_vehiculo_id = 'eeeeeeee-0000-4000-8000-000000000001' then 'Continental' else 'Michelin' end,
       case when v.tipo_vehiculo_id = 'eeeeeeee-0000-4000-8000-000000000001'
            then (case when p.eje = 1 then 'Conti Hybrid HS3' else 'Conti Hybrid HD3' end)
            else 'X Multi T2' end,
       case when v.tipo_vehiculo_id = 'eeeeeeee-0000-4000-8000-000000000001'
            then (case when p.eje = 1 then '385/55R22.5' else '315/70R22.5' end)
            else '385/65R22.5' end,
       'montado', 'manual', v.id, p.id,
       -- Profundidades variadas: alguna por debajo de 5 mm para ver avisos.
       case when p.codigo_posicion = 'E2_DER_EXT' then 4.0 when p.eje = 1 then 11.5 else 9.0 end,
       true
  from tc_vehiculos v
  join tc_posiciones_vehiculo p on p.tipo_vehiculo_id = v.tipo_vehiculo_id and p.activo
 where v.id in ('ffffffff-0000-4000-8000-000000000001', 'ffffffff-0000-4000-8000-000000000002',
                'ffffffff-0000-4000-8000-000000000003', 'ffffffff-0000-4000-8000-000000000004')
on conflict (id) do nothing;

insert into tc_montajes_actuales (empresa_id, vehiculo_id, neumatico_id, posicion_id, fecha_montaje, km_montaje, observaciones)
select n.empresa_id, n.vehiculo_id, n.id, n.posicion_id, date '2026-06-01',
       case when v.km_actual > 0 then v.km_actual - 30000 else null end,
       'Montaje inicial de pruebas (semilla de staging)'
  from tc_neumaticos n
  join tc_vehiculos v on v.id = n.vehiculo_id
 where n.numero_interno like 'TST-%'
   and not exists (select 1 from tc_montajes_actuales m where m.neumatico_id = n.id)
   and not exists (select 1 from tc_montajes_actuales m where m.vehiculo_id = n.vehiculo_id and m.posicion_id = n.posicion_id);

-- ── Cliente de facturación de Assist y su mapeo a la empresa de TC ─────────
insert into connect_clients (name, "legalName", "taxId", "contactPhone", notes, active, currency,
                             "defaultPriority", "billingGrouped", "referenceRequired", "purchaseOrderRequired",
                             "createdAtMs", "updatedAtMs")
select 'MOBILINK TEST', 'MOBILINK TEST (ficticia)', null, '000000000',
       'Cliente ficticio de staging para la integración con TyreControl', true, 'EUR',
       'normal', false, false, false,
       (extract(epoch from now())*1000)::bigint, (extract(epoch from now())*1000)::bigint
where not exists (select 1 from connect_clients c where c.name = 'MOBILINK TEST' and c."controlCenterId" is null);

-- El mapeo se busca por taller (tenant = id del taller, o «assist» sin taller).
-- Se mapea en los dos talleres de prueba y sin taller.
insert into integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, metadata,
                                  created_at_ms, updated_at_ms)
select t.tenant, 'customer', 'tyrecontrol', 'dddddddd-0000-4000-8000-000000000001', c.id::text,
       '{"activo": true, "origen": "semilla-staging"}'::jsonb,
       (extract(epoch from now())*1000)::bigint, (extract(epoch from now())*1000)::bigint
  from connect_clients c
  cross join (select 'assist' as tenant
              union all select id::text from assist_talleres where nombre in ('PRUEBAS Taller Norte', 'PRUEBAS Taller Sur')) t
 where c.name = 'MOBILINK TEST' and c."controlCenterId" is null
   and not exists (select 1 from integration_mappings m
                    where m.tenant_id = t.tenant and m.entity_type = 'customer' and m.system = 'tyrecontrol'
                      and m.mobilink_id = c.id::text);

-- ── Asistencias de MOBILINK TEST ──────────────────────────────────────────
insert into roadside_assistances ("trackingToken", "createdAtMs", "updatedAtMs", status, plate, "plateRemolque",
  "esRemolque", "vehicleDescription", "customerName", "customerPhone", address, latitude, longitude,
  "tallerId", "assignedTechName", "assignedVehicleName", "clienteFacturacionId", "descripcionAveria")
select 'staging-tc-' || v.marca,
       (extract(epoch from now())*1000)::bigint, (extract(epoch from now())*1000)::bigint,
       v.st, v.pl, v.rem, v.esrem, v.vd, 'MOBILINK TEST', '000000000', v.ad, 41.12, 1.24,
       (select id from assist_talleres where nombre = 'PRUEBAS Taller Norte'), v.te, v.fu,
       (select id from connect_clients where name = 'MOBILINK TEST' and "controlCenterId" is null),
       v.av
from (values
  ('t1', 'en_punto',   '1111TST', 'R1111TST', true,  'Tractora + semirremolque de pruebas', 'AP-7 km 1100, de pruebas',
   'PRUEBAS Técnico Ana', 'PRUEBAS Furgoneta 1', 'Pinchazo en el semirremolque, eje 2 derecho'),
  ('t2', 'asignada',   '2222TST', null,       false, 'Tractora de pruebas',                 'A-2 km 2200, de pruebas',
   'PRUEBAS Técnico Bruno', 'PRUEBAS Furgoneta 2', 'Reventón en la gemela exterior derecha'),
  ('t3', 'pendiente',  '9999TST', null,       false, 'Vehículo NO registrado en TyreControl','N-340 km 3300, de pruebas',
   null, null, 'Pinchazo, vehículo sin ficha en TyreControl'),
  ('t4', 'finalizada', '1111TST', null,       false, 'Avería no de neumáticos',             'AP-7 km 1150, de pruebas',
   'PRUEBAS Técnico Ana', 'PRUEBAS Furgoneta 1', 'Batería descargada (arranque con pinzas)')
) v(marca, st, pl, rem, esrem, vd, ad, te, fu, av)
where not exists (select 1 from roadside_assistances r where r."trackingToken" = 'staging-tc-' || v.marca);

-- 3333TST con un cliente SIN mapeo: el admin la ve por coincidencia y ambigua;
-- el usuario con taller fijo, «sin empresa de TyreControl asignada».
insert into roadside_assistances ("trackingToken", "createdAtMs", "updatedAtMs", status, plate, "vehicleDescription",
  "customerName", "customerPhone", address, "tallerId", "descripcionAveria")
select 'staging-tc-ambigua', (extract(epoch from now())*1000)::bigint, (extract(epoch from now())*1000)::bigint,
       'pendiente', '3333TST', 'Matrícula en dos empresas de TyreControl', 'PRUEBAS Cliente Transportes Ficticios',
       '000000000', 'A-7 km 1300, de pruebas', (select id from assist_talleres where nombre = 'PRUEBAS Taller Norte'),
       'Prueba de matrícula ambigua'
where not exists (select 1 from roadside_assistances r where r."trackingToken" = 'staging-tc-ambigua');

-- ── Usuarios (solo los que ya existan en Supabase → Authentication) ────────
-- Acceso unificado del panel para oficina.staging (admin del panel Assist,
-- SIN superadmin) y tecnico.tc.
insert into app_usuarios (id, username, nombre, activo, es_superadmin, empresa_id)
select u.id, v.us, v.no, true, false, '00000000-0000-4000-a000-000000000001'
from (values ('oficina.staging', 'PRUEBAS Oficina'),
             ('tecnico.tc',      'PRUEBAS Técnico TC')) v(us, no)
join auth.users u on lower(u.email) = v.us || '@usuarios.sea'
where not exists (select 1 from app_usuarios a where a.id = u.id or lower(a.username) = v.us);

insert into app_usuario_modulos (user_id, modulo, rol)
select a.id, m.modulo, 'operador' from app_usuarios a
cross join (values ('workplanner'), ('tyrecontrol')) m(modulo)
where a.username = 'oficina.staging'
  and not exists (select 1 from app_usuario_modulos x where x.user_id = a.id and x.modulo = m.modulo);

-- oficina.staging: admin del panel de Assist (ve todos los talleres).
insert into assist_panel_users ("userId", username, "tallerId", "esAdmin", "updatedAtMs")
select a.id::text, a.username, null, true, (extract(epoch from now())*1000)::bigint
from app_usuarios a where a.username = 'oficina.staging'
on conflict ("userId") do nothing;

-- TyreControl: superadmin (admin.staging), administrador de MOBILINK TEST
-- (oficina.staging) y operario de tablet (tecnico.tc, solo MOBILINK TEST).
insert into tc_usuarios (id, empresa_id, nombre, email, rol, activo, acceso_apk, acceso_panel, es_superadmin,
                         empresas_manual)
select u.id, 'dddddddd-0000-4000-8000-000000000001', v.no, lower(u.email), v.rol::tc_rol, true, v.apk, v.panel, v.su, v.manual
from (values ('admin.staging',   'PRUEBAS Administrador', 'administrador', false, true,  true,  false),
             ('oficina.staging', 'PRUEBAS Oficina',       'administrador', false, true,  false, false),
             ('tecnico.tc',      'PRUEBAS Técnico TC',    'operador',      true,  false, false, true)) v(us, no, rol, apk, panel, su, manual)
join auth.users u on lower(u.email) = v.us || '@usuarios.sea'
on conflict (id) do nothing;

insert into tc_operador_empresas (usuario_id, empresa_id)
select t.id, 'dddddddd-0000-4000-8000-000000000001' from tc_usuarios t
where t.email = 'tecnico.tc@usuarios.sea'
  and not exists (select 1 from tc_operador_empresas o where o.usuario_id = t.id
                    and o.empresa_id = 'dddddddd-0000-4000-8000-000000000001');

-- ── Lo que hay que apuntar ────────────────────────────────────────────────
select 'vehículos MOBILINK TEST' as que, count(*)::text as valor
  from tc_vehiculos where empresa_id = 'dddddddd-0000-4000-8000-000000000001'
union all select 'neumáticos montados MOBILINK TEST', count(*)::text
  from tc_montajes_actuales where empresa_id = 'dddddddd-0000-4000-8000-000000000001'
union all select 'mapeos cliente ↔ empresa', count(*)::text
  from integration_mappings where system = 'tyrecontrol' and external_code = 'dddddddd-0000-4000-8000-000000000001'
union all select 'asistencias MOBILINK TEST', count(*)::text
  from roadside_assistances where "customerName" = 'MOBILINK TEST'
union all select 'usuarios TC enlazados', count(*)::text
  from tc_usuarios where email in ('admin.staging@usuarios.sea','oficina.staging@usuarios.sea','tecnico.tc@usuarios.sea');
