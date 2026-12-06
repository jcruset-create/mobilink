-- =============================================================================
-- Mobilink Telemática · 0002 · Tablas de la Fase 1 (comunicación básica)
-- =============================================================================
--
-- Solo lo que hace falta para recibir, guardar y confirmar paquetes:
--
--   tel_dispositivos    inventario y lista de equipos autorizados
--   tel_conexiones      sesiones TCP: el registro de comunicaciones
--   tel_paquetes        paquete original en bruto + cola de proceso
--   tel_registros       registro AVL decodificado
--   tel_estado_actual   último estado conocido de cada equipo
--
-- Lo que NO está aquí a propósito (docs/telematica/DECISIONES_TECNICAS.md):
-- asignaciones a vehículo, catálogo AVL en tabla, SIM, instalaciones, TPMS,
-- EBS, comandos, alertas, kilometraje. Cada una llega con su fase.
--
-- Convenciones: snake_case en castellano, claves uuid, timestamptz en UTC.
-- No hay ninguna clave ajena hacia tablas de otros módulos salvo `empresa_id`,
-- que solo se añade si `tc_empresas` existe (en la base de pruebas no existe).
-- =============================================================================

select tel_exigir_migracion(1);

-- ── Dispositivos ─────────────────────────────────────────────────────────────
-- Es el inventario y, a la vez, la lista de equipos autorizados: el receptor
-- solo acepta un IMEI que esté aquí con estado 'autorizado'.
create table if not exists tel_dispositivos (
  id              uuid primary key default gen_random_uuid(),
  imei            text not null,
  fabricante      text not null default 'teltonika',
  modelo          text not null default 'FMC650',
  numero_serie    text,
  firmware        text,
  -- alta: dado de alta pero todavía no puede conectar.
  -- autorizado: el receptor lo acepta.
  -- bloqueado: se rechaza (robo, sospecha de suplantación, impago).
  -- baja: retirado. No se borra nunca: su histórico sigue colgando de él.
  estado          text not null default 'alta',
  empresa_id      uuid,
  -- Equipo virtual del simulador. Lo que salga de él nunca vale como prueba
  -- de compatibilidad física, y esta marca permite apartarlo en cualquier
  -- consulta, hoy y cuando haya kilometraje o TPMS derivados.
  simulado        boolean not null default false,
  notas           text,
  creado_en       timestamptz not null default now(),
  actualizado_en  timestamptz not null default now(),
  constraint tel_dispositivos_imei_chk check (imei ~ '^[0-9]{15}$'),
  constraint tel_dispositivos_estado_chk check (estado in ('alta', 'autorizado', 'bloqueado', 'baja'))
);

create unique index if not exists tel_dispositivos_imei_uq on tel_dispositivos (imei);
create index if not exists tel_dispositivos_empresa_idx on tel_dispositivos (empresa_id);

do $$
begin
  if to_regclass('public.tc_empresas') is not null
     and not exists (select 1 from pg_constraint where conname = 'tel_dispositivos_empresa_fk') then
    alter table tel_dispositivos
      add constraint tel_dispositivos_empresa_fk foreign key (empresa_id) references tc_empresas (id);
  end if;
end
$$;

-- ── Conexiones ───────────────────────────────────────────────────────────────
-- Una fila por sesión TCP aceptada, y una muestra de las rechazadas (el
-- receptor limita cuántas guarda por IP para que no sirvan de ataque). Sin
-- particionar: son decenas de filas por equipo y día.
create table if not exists tel_conexiones (
  id                uuid primary key,
  dispositivo_id    uuid references tel_dispositivos (id),
  -- Lo que envió el otro lado, aunque no esté autorizado. Sirve para
  -- diagnosticar «mi equipo no conecta».
  imei_recibido     text,
  ip_remota         inet,
  puerto_remoto     integer,
  instancia         text not null,
  abierta_en        timestamptz not null default now(),
  cerrada_en        timestamptz,
  -- aceptada | imei_no_autorizado | imei_bloqueado
  resultado         text not null,
  motivo_cierre     text,
  bytes_recibidos   bigint not null default 0,
  paquetes          integer not null default 0,
  registros         integer not null default 0,
  registros_nuevos  integer not null default 0,
  constraint tel_conexiones_imei_chk check (imei_recibido is null or imei_recibido ~ '^[0-9]{15}$'),
  constraint tel_conexiones_resultado_chk check (resultado in ('aceptada', 'imei_no_autorizado', 'imei_bloqueado'))
);

create index if not exists tel_conexiones_dispositivo_idx on tel_conexiones (dispositivo_id, abierta_en desc);
create index if not exists tel_conexiones_abiertas_idx on tel_conexiones (instancia) where cerrada_en is null;
create index if not exists tel_conexiones_abierta_en_idx on tel_conexiones (abierta_en);

-- ── Paquetes ─────────────────────────────────────────────────────────────────
-- El paquete tal y como llegó. Permite reinterpretar el histórico cuando se
-- corrija el catálogo o el decodificador, y es la prueba de qué envió el
-- equipo. Se particiona por la hora de RECEPCIÓN, que es lo que marca su
-- retención.
--
-- Hace también de cola de proceso: un paquete y sus registros se confirman en
-- la misma transacción, así que cuando un paquete es visible lo son todos sus
-- registros. El procesador (Fase 2) los reclama con FOR UPDATE SKIP LOCKED por
-- `estado_proceso`, no con un cursor por fecha o por identificador, que se
-- saltaría filas confirmadas tarde. El receptor nunca toca esas columnas.
create table if not exists tel_paquetes (
  id                  uuid not null,
  recibido_en         timestamptz not null default now(),
  dispositivo_id      uuid not null references tel_dispositivos (id),
  conexion_id         uuid,
  codec               smallint not null,
  -- aceptado: registros AVL guardados y confirmados al equipo.
  -- otro_codec: CRC correcto pero sin registros AVL (Codec 12, 13…). Se guarda
  --             sin interpretar.
  -- crc_invalido / malformado: rechazado; se guarda una muestra para diagnóstico.
  resultado           text not null,
  registros           smallint not null default 0,
  registros_nuevos    smallint not null default 0,
  -- Lo que se contestó al equipo. NULL = no se contestó nada.
  ack_registros       smallint,
  bruto               bytea not null,
  estado_proceso      text not null default 'pendiente',
  intentos            smallint not null default 0,
  proximo_intento_en  timestamptz,
  procesado_en        timestamptz,
  ultimo_error        text,
  primary key (id, recibido_en),
  constraint tel_paquetes_resultado_chk check (resultado in ('aceptado', 'otro_codec', 'crc_invalido', 'malformado')),
  constraint tel_paquetes_estado_chk check (estado_proceso in ('pendiente', 'procesando', 'hecho', 'error', 'no_aplica'))
) partition by range (recibido_en);

create index if not exists tel_paquetes_dispositivo_idx on tel_paquetes (dispositivo_id, recibido_en desc);
-- Índice parcial: solo ocupa lo que está por procesar.
create index if not exists tel_paquetes_cola_idx on tel_paquetes (recibido_en)
  where estado_proceso in ('pendiente', 'procesando');

-- ── Registros ────────────────────────────────────────────────────────────────
-- Un registro AVL decodificado. Sin unidades ni multiplicadores: `io` guarda
-- los valores en bruto agrupados por tamaño ({"1":{…},"2":{…},"4":{…},"8":{…},
-- "x":{…}}), y es el catálogo quien los interpreta.
--
-- La identidad de un registro es (equipo, hora del equipo, huella del
-- contenido). La tabla se particiona por la HORA DEL EQUIPO, que forma parte
-- de esa identidad: un registro repetido cae siempre en la misma partición, y
-- por eso la clave primaria basta para deduplicar entre particiones. Con la
-- hora de recepción no bastaría: el reenvío llegaría a otra partición y
-- entraría dos veces.
--
-- No hay vehículo ni empresa aquí: se resuelven por la asignación del equipo
-- en ese momento (Fase 2). Así un registro que llega con días de retraso
-- queda en el vehículo que llevaba el equipo entonces, no en el de hoy.
create table if not exists tel_registros (
  dispositivo_id  uuid not null references tel_dispositivos (id),
  momento         timestamptz not null,
  -- 16 primeros bytes del SHA-256 de los bytes del registro.
  huella          uuid not null,
  recibido_en     timestamptz not null default now(),
  paquete_id      uuid not null,
  prioridad       smallint not null,
  latitud         double precision not null,
  longitud        double precision not null,
  altitud         integer not null,
  rumbo           integer not null,
  satelites       smallint not null,
  velocidad       integer not null,
  evento_io_id    integer not null,
  io              jsonb not null,
  -- Rarezas que el decodificador toleró (p. ej. una hora imposible).
  avisos          text[],
  primary key (dispositivo_id, momento, huella)
) partition by range (momento);

-- ── Estado actual ────────────────────────────────────────────────────────────
-- Una fila por equipo con lo último que se sabe de él. Evita buscar el último
-- registro en una tabla particionada cada vez que se pregunta «¿está vivo?».
-- La escribe el receptor en la misma transacción que el paquete, y solo
-- avanza: un registro antiguo que llega tarde no pisa a uno más reciente.
create table if not exists tel_estado_actual (
  dispositivo_id      uuid primary key references tel_dispositivos (id),
  ultimo_contacto_en  timestamptz not null,
  ultima_conexion_id  uuid,
  -- Hora (del equipo) del registro más reciente recibido.
  ultimo_momento      timestamptz,
  prioridad           smallint,
  velocidad           integer,
  satelites           smallint,
  io                  jsonb,
  -- Última posición con satélites. Puede ser más antigua que `ultimo_momento`.
  posicion_momento    timestamptz,
  latitud             double precision,
  longitud            double precision,
  altitud             integer,
  rumbo               integer,
  paquetes_total      bigint not null default 0,
  registros_total     bigint not null default 0,
  actualizado_en      timestamptz not null default now()
);

select tel_registrar_migracion(2, 'fase1_tablas');
