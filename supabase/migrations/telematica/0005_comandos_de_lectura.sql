-- =============================================================================
-- Mobilink Telemática · 0005 · Cola de comandos de SOLO LECTURA (Codec 12)
-- =============================================================================
--
-- Aditiva: crea una tabla nueva y no toca ninguna de las anteriores ni
-- ninguna tabla de Mobilink. Se puede aplicar dos veces.
--
-- Para qué: preguntarle al equipo real cosas que no vienen en los registros
-- AVL —la versión exacta del firmware (`getver`), su estado interno
-- (`getinfo`, `getstatus`), el valor de un parámetro (`getparam 2004`)— sin
-- tener que ir al vehículo con el portátil.
--
-- Qué NO se puede mandar, y lo impide la propia base con un CHECK:
--   - nada que cambie el equipo (setparam, setdigout, cpureset, flush…);
--   - nada del CAN, del tacógrafo ni de la K-Line (can_info, scanfms…),
--     aunque la tabla de Teltonika diga que solo leen: la instrucción de esta
--     fase es no mandar nada al bus del vehículo.
-- La misma lista está en el receptor (server/telematica/protocolo/codec12.ts)
-- y en la API. Tres sitios a propósito.
--
-- Además, el receptor no manda nada si no se arranca con TEL_COMANDOS=1.
--
-- Vuelta atrás: la tabla no la usa nada más. `drop table tel_comandos` y
-- borrar la fila 5 de tel_migraciones deja la base como con la 0004.
-- =============================================================================

select tel_exigir_migracion(4);

create table if not exists tel_comandos (
  id              uuid primary key default gen_random_uuid(),
  dispositivo_id  uuid not null references tel_dispositivos (id),
  comando         text not null,
  -- pendiente → enviado → respondido | sin_respuesta. Además: caducado (nadie
  -- lo recogió a tiempo) y cancelado (lo retiró quien lo pidió).
  estado          text not null default 'pendiente',
  -- Quién lo pidió, para la auditoría. Nunca un secreto.
  solicitado_por  text not null,
  solicitado_en   timestamptz not null default now(),
  caduca_en       timestamptz not null default now() + interval '1 day',
  enviado_en      timestamptz,
  conexion_id     uuid,
  -- Texto tal cual lo devuelve el equipo. El paquete original queda además en
  -- tel_paquetes (códec 12) con su hex.
  respuesta       text,
  respondido_en   timestamptz,
  ultimo_error    text,
  constraint tel_comandos_lectura_chk check (
    comando ~ '^(getver|getinfo|getstatus|getgps|getgnss|getio|getimeiccid|getcfgtime|getlimits|odoget|(readio|getparam) [0-9]{1,6})$'
  ),
  constraint tel_comandos_estado_chk check (
    estado in ('pendiente', 'enviado', 'respondido', 'sin_respuesta', 'caducado', 'cancelado')
  )
);

create index if not exists tel_comandos_pendientes_idx
  on tel_comandos (dispositivo_id, solicitado_en) where estado = 'pendiente';
create index if not exists tel_comandos_dispositivo_idx
  on tel_comandos (dispositivo_id, solicitado_en desc);

-- RLS y fuera anon/authenticated/service_role, como el resto de tel_*.
select tel_blindar_tabla('tel_comandos'::regclass);

-- ── Permisos del receptor ────────────────────────────────────────────────────
-- Lee lo pendiente y anota envío y respuesta. No puede crear comandos ni
-- cambiar el texto de uno: eso lo hace solo el servidor de Mobilink.
revoke all on tel_comandos from tel_receptor;
grant select (id, dispositivo_id, comando, estado, caduca_en, solicitado_en) on tel_comandos to tel_receptor;
grant update (estado, enviado_en, conexion_id, respuesta, respondido_en, ultimo_error) on tel_comandos to tel_receptor;

drop policy if exists tel_comandos_receptor_ver on tel_comandos;
create policy tel_comandos_receptor_ver on tel_comandos
  for select to tel_receptor using (true);
drop policy if exists tel_comandos_receptor_anotar on tel_comandos;
create policy tel_comandos_receptor_anotar on tel_comandos
  for update to tel_receptor using (true) with check (true);

do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'tel_comandos'::regclass) then
    raise exception 'Telemática: tel_comandos sin RLS';
  end if;
end
$$;

select tel_registrar_migracion(5, 'comandos_de_lectura');
