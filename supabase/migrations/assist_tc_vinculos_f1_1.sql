-- ============================================================
-- Assist ↔ TyreControl — F1-1: vínculo de cada vehículo de una asistencia
-- con su empresa de TyreControl
--
-- Lo mismo que crea `initVinculos()` (server/tyrecontrol/vinculoEmpresa.ts)
-- al arrancar con la llave `TC_VINCULO_EMPRESA=1`, escrito como migración
-- versionada para pegarla a mano en producción ANTES de encender la llave.
-- Si se cambia una cosa, se cambia la otra: la prueba
-- server/tyrecontrol/vinculoPiloto.integration.test.ts comprueba que esta
-- migración deja las funciones idénticas a las de `initVinculos()`.
--
-- ── Qué crea ────────────────────────────────────────────────────────────────
--
--   · asistencia_tc_vinculos: un vínculo por asistencia y papel (tractora /
--     remolque) con su estado (automático, oficina, pendiente, no registrado,
--     descartado). Nunca guarda nada de empresas fuera del ámbito.
--   · asistencia_tc_vinculos_cola: qué asistencias hay que recalcular. La
--     vacía el servidor; los reintentos llevan espera creciente.
--   · Las dos con RLS y sin acceso para anon/authenticated: solo el servidor.
--   · Disparador sobre roadside_assistances: apunta la asistencia en la cola
--     cuando cambia la matrícula, el remolque o un cliente.
--   · Disparador sobre integration_mappings: si cambia lo que un cliente abre
--     en TC (customer / customer_fleet), apunta sus asistencias ABIERTAS.
--   Apuntar nunca impide guardar la asistencia ni el mapeo (EXCEPTION … NULL).
--
-- ── Ojo con la llave ────────────────────────────────────────────────────────
--
-- Con la llave apagada, el servidor BORRA los dos disparadores en cada
-- arranque (`apagarVinculos()`); las tablas y funciones se quedan. Si esta
-- migración se pega con la llave apagada, los disparadores vivirán hasta el
-- siguiente arranque y la cola irá apuntando asistencias (inofensivo: nadie
-- la procesa, y al encender se procesa con el filtro del piloto
-- `TC_VINCULO_CLIENTES`). Al encender la llave, `initVinculos()` vuelve a
-- dejarlo todo exactamente como aquí.
--
-- Cambio ADITIVO: no toca ninguna fila ni columna existente.
-- Idempotente: reejecutable sin efectos secundarios.
-- ============================================================

begin;

-- ── 1. Tablas ───────────────────────────────────────────────────────────────

create table if not exists asistencia_tc_vinculos (
  id bigserial primary key,
  assistance_id integer not null references roadside_assistances(id) on delete cascade,
  rol text not null check (rol in ('tractora','remolque')),
  matricula text not null,
  estado text not null check (estado in ('VINCULADO_AUTO','VINCULADO_OFICINA','PENDIENTE_OFICINA','NO_REGISTRADO','DESCARTADO')),
  motivo text check (motivo in ('varias','sin_permiso')),
  tc_vehiculo_id uuid,
  tc_empresa_id uuid,
  permiso_origen text,
  validado_por text,
  validado_at_ms bigint,
  created_at_ms bigint not null,
  updated_at_ms bigint not null,
  unique (assistance_id, rol)
);
create index if not exists idx_tc_vinculos_pendientes on asistencia_tc_vinculos (estado) where estado = 'PENDIENTE_OFICINA';

create table if not exists asistencia_tc_vinculos_cola (
  assistance_id integer primary key,
  motivo text,
  apuntada_at_ms bigint not null
);
alter table asistencia_tc_vinculos_cola add column if not exists intentos integer not null default 0;
alter table asistencia_tc_vinculos_cola add column if not exists proximo_ms bigint;
alter table asistencia_tc_vinculos_cola add column if not exists ultimo_error text;
create index if not exists idx_tc_vinculos_cola_turno on asistencia_tc_vinculos_cola (coalesce(proximo_ms, 0), apuntada_at_ms);

-- ── 2. Solo el servidor: cerradas a la API pública de Supabase ──────────────

alter table asistencia_tc_vinculos enable row level security;
alter table asistencia_tc_vinculos_cola enable row level security;
do $$ begin revoke all on asistencia_tc_vinculos from anon, authenticated; exception when undefined_object then null; end $$;
do $$ begin revoke all on asistencia_tc_vinculos_cola from anon, authenticated; exception when undefined_object then null; end $$;

-- ── 3. Apuntar en la cola cuando cambia matrícula, remolque o cliente ───────

CREATE OR REPLACE FUNCTION asistencia_tc_vinculos_apuntar() RETURNS TRIGGER AS $f$
    BEGIN
      IF TG_OP = 'INSERT'
         OR NEW.plate IS DISTINCT FROM OLD.plate
         OR NEW."plateRemolque" IS DISTINCT FROM OLD."plateRemolque"
         OR NEW."solicitanteClienteId" IS DISTINCT FROM OLD."solicitanteClienteId"
         OR NEW."clienteFacturacionId" IS DISTINCT FROM OLD."clienteFacturacionId" THEN
        BEGIN
          INSERT INTO asistencia_tc_vinculos_cola (assistance_id, motivo, apuntada_at_ms)
          VALUES (NEW.id, TG_OP, (extract(epoch from now()) * 1000)::bigint)
          ON CONFLICT (assistance_id) DO UPDATE SET motivo = EXCLUDED.motivo, apuntada_at_ms = EXCLUDED.apuntada_at_ms,
            intentos = 0, proximo_ms = NULL, ultimo_error = NULL;
        EXCEPTION WHEN OTHERS THEN NULL; -- apuntar nunca impide guardar la asistencia
        END;
      END IF;
      RETURN NULL;
    END
    $f$ LANGUAGE plpgsql;

drop trigger if exists trg_asistencia_tc_vinculos_apuntar on roadside_assistances;
create trigger trg_asistencia_tc_vinculos_apuntar
  after insert or update of plate, "plateRemolque", "solicitanteClienteId", "clienteFacturacionId"
  on roadside_assistances for each row execute function asistencia_tc_vinculos_apuntar();

-- ── 4. Apuntar las asistencias abiertas de un cliente cuando cambia su TC ───
--
-- Las cerradas no: lo que se decidió entonces se queda como estaba.

CREATE OR REPLACE FUNCTION asistencia_tc_vinculos_por_cliente() RETURNS TRIGGER AS $f$
    DECLARE
      clientes TEXT[];
    BEGIN
      clientes := ARRAY[]::TEXT[];
      IF TG_OP <> 'INSERT' AND OLD.system = 'tyrecontrol' AND OLD.entity_type IN ('customer', 'customer_fleet') THEN
        clientes := clientes || OLD.mobilink_id;
      END IF;
      IF TG_OP <> 'DELETE' AND NEW.system = 'tyrecontrol' AND NEW.entity_type IN ('customer', 'customer_fleet') THEN
        clientes := clientes || NEW.mobilink_id;
      END IF;
      IF array_length(clientes, 1) IS NULL THEN RETURN NULL; END IF;
      BEGIN
        INSERT INTO asistencia_tc_vinculos_cola (assistance_id, motivo, apuntada_at_ms)
        SELECT a.id, 'cliente', (extract(epoch from now()) * 1000)::bigint
          FROM roadside_assistances a
         WHERE a.status NOT IN ('llegada_taller', 'cancelada')
           AND (a."solicitanteClienteId"::text = ANY(clientes) OR a."clienteFacturacionId"::text = ANY(clientes))
        ON CONFLICT (assistance_id) DO UPDATE SET motivo = EXCLUDED.motivo, apuntada_at_ms = EXCLUDED.apuntada_at_ms,
          intentos = 0, proximo_ms = NULL, ultimo_error = NULL;
      EXCEPTION WHEN OTHERS THEN NULL; -- nunca impide guardar el mapeo
      END;
      RETURN NULL;
    END
    $f$ LANGUAGE plpgsql;

drop trigger if exists trg_asistencia_tc_vinculos_por_cliente on integration_mappings;
create trigger trg_asistencia_tc_vinculos_por_cliente
  after insert or update or delete on integration_mappings
  for each row execute function asistencia_tc_vinculos_por_cliente();

commit;

-- ── Comprobación (solo lectura) ─────────────────────────────────────────────
--
-- select relname, relrowsecurity from pg_class
--  where relname in ('asistencia_tc_vinculos', 'asistencia_tc_vinculos_cola');
-- select tgname, tgrelid::regclass from pg_trigger
--  where tgname in ('trg_asistencia_tc_vinculos_apuntar', 'trg_asistencia_tc_vinculos_por_cliente');
