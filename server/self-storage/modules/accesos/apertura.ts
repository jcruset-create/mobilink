/**
 * Abrir una puerta (app del cliente, persona autorizada, enlace temporal o
 * administración). Un solo camino para todos:
 *
 *   identidad (sesión o token, NUNCA el cuerpo) → límite de frecuencia
 *   → evaluateAccess → registrar el intento (y consumir un uso si es un
 *   temporal, en la misma transacción) → COMMIT → activar la salida
 *   → completar el resultado en el evento.
 *
 * Con el dispositivo marcado offline se le pregunta antes (latido rápido):
 * ni se abre «a ciegas» ni se deja a nadie fuera por un estado antiguo.
 * Si la salida falla o no contesta, el evento lo dice y la respuesta también:
 * no hay «abierto» sin confirmación del equipo (sin falsos positivos).
 *
 * Qué se sabe y qué no (y lo que se dice):
 *   solicitud recibida            → evento «pending»
 *   orden enviada + confirmada    → «succeeded»: el equipo activó la salida
 *   apertura física               → NO se sabe sin sensor; nunca se afirma
 *   sin respuesta del equipo      → «timeout»: puede haber llegado o no; NO
 *                                   se repite sola
 *
 * La misma pulsación (`clientRequestId`, doble clic o reintento de red)
 * devuelve el resultado de la primera: nunca dos órdenes al router.
 */

import { enTx, pool } from "../../shared/db.ts";
import { auditar } from "../../shared/audit.ts";
import { leerAjuste } from "../../shared/settings.ts";
import { ErrorSelfStorage, noExiste } from "../../errors.ts";
import { evaluateAccess } from "../../domain/accesos.ts";
import { adapterDe, conTiempo, type ResultadoSalida } from "../../integrations/access-devices/index.ts";
import { cargarActor, cargarPuerta, type IdentidadEvento, type Quien } from "./contexto.ts";
import { marcarSinConexion, registrarComunicacion } from "./sincronizacion.ts";
import { anotarIncidencia, resolverIncidencias } from "./incidencias.ts";
import type { AccessMethod, AccessReason, ConnectionType, ExecutionMode, OpenOutcome, OpenPhase, PhysicalOpening } from "../../../../src/modules/self-storage/types/enums.ts";
import type { Diagnostico, Entrega, ModoEjecucion } from "../../integrations/access-devices/types.ts";

export type PeticionApertura = {
  empresaId: string;
  quien: Quien;
  doorId: string;
  method: AccessMethod;
  ip: string | null;
  userAgent: string | null;
  /** Motivo (opcional) de una apertura administrativa. */
  adminReason?: string | null;
  /** Identificador de la pulsación (lo genera el portal): la misma pulsación no abre dos veces. */
  clientRequestId?: string | null;
};

export type ResultadoApertura = {
  eventId: string;
  opened: boolean;
  decision: "granted" | "denied";
  reason: AccessReason;
  executionStatus: "not_attempted" | "pending" | "succeeded" | "failed" | "timeout";
  /** Qué enseñar en el botón (ver OPEN_OUTCOMES). */
  outcome: OpenOutcome;
  /** true sólo si el EQUIPO confirmó la activación de la salida (no que la puerta se abriera). */
  activationConfirmed: boolean;
  /** Si esta respuesta es la de una pulsación anterior con el mismo identificador. */
  repeated?: boolean;
  /**
   * Modo en el que SE EJECUTÓ esta orden, tal y como lo devolvió quien la
   * ejecutó (INC-01). Se guarda con el evento: una repetición o el historial
   * enseñan SIEMPRE el modo original, aunque el dispositivo cambie después.
   * null = no se llegó a ejecutar (denegada o aún en curso).
   */
  executionMode: ExecutionMode | null;
  /** Qué se sabe de la orden (INC-09). */
  phase: OpenPhase;
  /** Sin sensor de puerta: «not_verifiable». Nunca se afirma que la puerta se abrió. */
  physicalOpening: PhysicalOpening;
  /** ¿Salió la orden hacia el equipo? (no_enviada / enviada / desconocida). */
  delivery: Entrega | null;
  /** Capa y certeza del fallo, si lo hubo (INC-02). */
  diagnosis: Diagnostico | null;
  message: string;
};

/** Lo que se guarda en `device_response` (saneado: sin tokens, credenciales ni teléfonos). */
export type RespuestaGuardada = {
  ok: boolean;
  code: string | null;
  httpStatus: number | null;
  message: string | null;
  mode?: ExecutionMode | null;
  phase?: OpenPhase;
  delivery?: Entrega | null;
  diagnosis?: Diagnostico | null;
  requestId?: string | null;
  operationId?: string | null;
  latency?: { totalMs: number; gatewayMs: number | null; routerMs: number | null; sessionReused: boolean | null } | null;
};

/**
 * Modo en el que se ejecutó: el simulador siempre simula; la pasarela dice el
 * suyo en la respuesta; RutOS directo y RMS mandan al equipo real. Si la
 * pasarela no lo dice, «desconocido» (nunca se supone).
 */
export function modoEjecutado(tipo: ConnectionType, devuelto: ModoEjecucion | null | undefined): ExecutionMode {
  if (tipo === "mock") return "simulacion";
  if (tipo === "gateway") return devuelto ?? "desconocido";
  return "real";
}

/** Fase a partir del estado guardado y del código de diagnóstico. */
export function faseDe(decision: "granted" | "denied", estado: ResultadoApertura["executionStatus"], g: Pick<RespuestaGuardada, "delivery" | "diagnosis" | "phase"> | null): OpenPhase {
  if (decision === "denied") return "denied";
  if (g?.phase) return g.phase;
  if (estado === "pending") return "requested";
  if (estado === "succeeded") return "impulse_confirmed";
  const codigo = g?.diagnosis?.codigo ?? "";
  if (estado === "timeout") return codigo === "SIN_CONFIRMAR" ? "impulse_not_confirmed" : codigo.startsWith("INTERRUMPIDA") ? "interrupted" : "unknown";
  return g?.delivery === "no_enviada" ? "not_sent" : "rejected";
}

/** Motivos que son una suspensión del acceso (bloqueos), no una falta de permiso. */
const SUSPENSION: AccessReason[] = ["PAYMENT_BLOCK", "SECURITY_BLOCK", "INCIDENT_BLOCK", "MANUAL_BLOCK", "CUSTOMER_BLOCKED"];

export function resultadoDe(decision: "granted" | "denied", reason: AccessReason, estado: ResultadoApertura["executionStatus"], code: string | null): OpenOutcome {
  if (decision === "denied") return reason === "DEVICE_OFFLINE" ? "offline" : SUSPENSION.includes(reason) ? "suspended" : "denied";
  if (estado === "succeeded") return "sent";
  if (estado === "pending") return "pending";
  if (estado === "failed" && code === "OFFLINE") return "offline";
  return "error";
}

/** Algo más que la pasarela (15 s): su respuesta, aunque tarde, es la que vale. */
const TIEMPO_SALIDA_MS = 17_000;
const POR_IP_MINUTO = 30;

/** Columna del evento que identifica al actor, para contar sus intentos. */
function columnaActor(q: Quien): { col: string; val: string } {
  switch (q.tipo) {
    case "customer":
      return { col: "customer_id = $2 AND contract_member_id IS NULL AND temporary_access_id IS NULL", val: q.customerId };
    case "member":
      return { col: "contract_member_id = $2", val: q.memberId };
    case "temporary":
      return { col: "temporary_access_id = $2", val: q.temporaryAccessId };
    case "staff":
      return { col: "staff_user_id = $2", val: q.userId };
  }
}

async function limiteSuperado(empresaId: string, q: Quien, ip: string | null): Promise<boolean> {
  const porMinuto = await leerAjuste(pool, empresaId, null, "access.rate_limit_per_minute");
  const a = columnaActor(q);
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM self_storage_access_events
      WHERE empresa_id = $1 AND ${a.col} AND requested_at > now() - interval '1 minute'`,
    [empresaId, a.val]
  );
  if (rows[0].n >= porMinuto) return true;
  if (ip) {
    const { rows: r2 } = await pool.query(
      `SELECT count(*)::int AS n FROM self_storage_access_events WHERE ip = $1 AND requested_at > now() - interval '1 minute'`,
      [ip]
    );
    if (r2[0].n >= POR_IP_MINUTO) return true;
  }
  return false;
}

const MENSAJE: Partial<Record<AccessReason, string>> = {
  // El equipo confirma que ha activado la salida; si la puerta se abre, no lo sabe nadie sin sensor.
  GRANTED: "Orden de apertura confirmada por el dispositivo. Impulso confirmado. Apertura física no verificada: empuja la puerta en los próximos segundos.",
  DOOR_BUSY: "Ya hay otra orden en curso para esta puerta. Espera unos segundos y comprueba la puerta antes de volver a pulsar.",
  PREVIOUS_UNCERTAIN: "La orden anterior a esta puerta no tiene resultado confirmado y no se manda otra hasta aclararlo. Comprueba la puerta; si sigue cerrada, avisa al centro.",
  RATE_LIMITED: "Demasiados intentos seguidos. Espera un minuto.",
  DEVICE_OFFLINE: "La puerta no tiene conexión ahora mismo. Llama al centro.",
  DEVICE_IN_LAB: "Esta puerta está en pruebas y todavía no se puede abrir desde aquí.",
};
const MENSAJE_SIN_CONFIRMAR = "No hemos recibido confirmación del equipo: la orden puede haber llegado o no. Comprueba la puerta antes de volver a pulsar.";
const MENSAJE_RECHAZADA = "El equipo no ha aceptado la orden de apertura. Llama al centro.";
const MENSAJE_EN_CURSO = "Tu solicitud anterior aún se está enviando.";
const MENSAJE_SIMULACION = "SIMULACIÓN: el simulador ha confirmado la orden. No se ha generado ningún impulso eléctrico real y ninguna puerta se ha movido.";
const MENSAJE_MODO_DESCONOCIDO = "Orden de apertura confirmada por el dispositivo, pero la pasarela no ha indicado si fue REAL o SIMULACIÓN. Apertura física no verificada.";
const MENSAJE_NO_CONFIRMADO = "El equipo aceptó la orden pero NO confirmó el impulso: no se sabe si la salida se activó. Comprueba la puerta antes de volver a pulsar.";
const MENSAJE_INTERRUMPIDA = "La orden se interrumpió a mitad (reinicio): no se sabe si llegó al equipo. No se repite sola; comprueba la puerta antes de volver a pulsar.";
const MENSAJE_NO_ENVIADA = "La orden NO ha salido hacia el equipo: no se ha activado nada. Llama al centro.";

function mensajeDe(decision: "granted" | "denied", reason: AccessReason, estado: ResultadoApertura["executionStatus"], code: string | null, modo: ExecutionMode | null = null, fase: OpenPhase | null = null): string {
  if (decision === "denied") return MENSAJE[reason] ?? "Acceso denegado.";
  if (estado === "succeeded") return modo === "simulacion" ? MENSAJE_SIMULACION : modo === "real" ? MENSAJE.GRANTED! : MENSAJE_MODO_DESCONOCIDO;
  if (estado === "pending") return MENSAJE_EN_CURSO;
  if (fase === "interrupted") return MENSAJE_INTERRUMPIDA;
  if (fase === "impulse_not_confirmed") return MENSAJE_NO_CONFIRMADO;
  if (estado === "failed" && code === "OFFLINE") return MENSAJE.DEVICE_OFFLINE!;
  if (estado === "timeout") return MENSAJE_SIN_CONFIRMAR;
  if (fase === "not_sent") return MENSAJE_NO_ENVIADA;
  return MENSAJE_RECHAZADA;
}

function respuesta(
  eventId: string,
  decision: "granted" | "denied",
  reason: AccessReason,
  estado: ResultadoApertura["executionStatus"],
  code: string | null,
  extra: { repeated?: boolean; guardada?: RespuestaGuardada | null } = {}
): ResultadoApertura {
  const g = extra.guardada ?? null;
  const fase = faseDe(decision, estado, g);
  const modo = decision === "denied" || estado === "pending" ? null : (g?.mode ?? "desconocido");
  return {
    eventId,
    opened: estado === "succeeded",
    activationConfirmed: estado === "succeeded",
    decision,
    reason,
    executionStatus: estado,
    outcome: resultadoDe(decision, reason, estado, code),
    executionMode: modo,
    phase: fase,
    physicalOpening: "not_verifiable",
    delivery: g?.delivery ?? (decision === "denied" ? "no_enviada" : null),
    diagnosis: g?.diagnosis ?? null,
    message: mensajeDe(decision, reason, estado, code, modo, fase),
    ...(extra.repeated ? { repeated: true } : {}),
  };
}

/**
 * Lo que ve un CLIENTE (portal, enlace temporal): sin el diagnóstico interno
 * por capas (Cloudflare, VPS, VPN…), que es información de la instalación.
 */
export function paraCliente(r: ResultadoApertura): Omit<ResultadoApertura, "diagnosis"> {
  const resto: Partial<ResultadoApertura> = { ...r };
  delete resto.diagnosis;
  return resto as Omit<ResultadoApertura, "diagnosis">;
}

/** Una orden «pendiente» más vieja que esto se dio por perdida (el proceso murió a mitad). */
const PENDIENTE_INTERRUMPIDA_S = 120;

/**
 * Órdenes que se quedaron «pendientes» porque el servidor se reinició entre
 * mandarlas y anotar el resultado: no se sabe si llegaron. Se cierran como
 * «timeout» con fase «interrupted» y NO se repiten (INC-07).
 */
export async function recuperarInterrumpidas(filtro: { eventId?: string } = {}): Promise<number> {
  const guardada: RespuestaGuardada = {
    ok: false,
    code: "TIMEOUT",
    httpStatus: null,
    message: "La orden quedó a medias (reinicio del servidor): no se sabe si llegó al equipo. No se repite.",
    mode: null,
    phase: "interrupted",
    delivery: "desconocida",
    diagnosis: { capa: "apertura_incierta", certeza: "confirmada", codigo: "INTERRUMPIDA_MOBILINK" },
  };
  const r = await pool.query(
    `UPDATE self_storage_access_events SET execution_status = 'timeout', executed_at = now(), device_response = $1::jsonb
      WHERE execution_status = 'pending' AND requested_at < now() - make_interval(secs => $2) AND ($3::uuid IS NULL OR id = $3)`,
    [JSON.stringify(guardada), PENDIENTE_INTERRUMPIDA_S, filtro.eventId ?? null]
  );
  return r.rowCount ?? 0;
}

/**
 * La misma pulsación ya registrada: se devuelve su resultado (o «en curso»).
 * Tiene que ser de la MISMA persona y la MISMA puerta; si no, es un error.
 */
async function pulsacionAnterior(p: PeticionApertura): Promise<ResultadoApertura | null> {
  if (!p.clientRequestId) return null;
  const { rows } = await pool.query(
    `SELECT id, door_id, customer_id, contract_member_id, temporary_access_id, staff_user_id, decision, reason, execution_status, device_response,
            (execution_status = 'pending' AND requested_at < now() - make_interval(secs => $3)) AS perdida
       FROM self_storage_access_events WHERE empresa_id = $1 AND client_request_id = $2`,
    [p.empresaId, p.clientRequestId, PENDIENTE_INTERRUMPIDA_S]
  );
  let e = rows[0];
  if (!e) return null;
  if (e.perdida) {
    // Se quedó «pendiente» por un reinicio: se cierra como interrumpida y se contesta eso (nunca se reenvía).
    await recuperarInterrumpidas({ eventId: e.id });
    const { rows: otra } = await pool.query(`SELECT execution_status, device_response FROM self_storage_access_events WHERE id = $1`, [e.id]);
    e = { ...e, ...otra[0] };
  }
  const mismo =
    e.door_id === p.doorId &&
    (p.quien.tipo === "customer"
      ? e.customer_id === p.quien.customerId && !e.contract_member_id && !e.temporary_access_id
      : p.quien.tipo === "member"
        ? e.contract_member_id === p.quien.memberId
        : p.quien.tipo === "temporary"
          ? e.temporary_access_id === p.quien.temporaryAccessId
          : e.staff_user_id === p.quien.userId);
  if (!mismo) throw new ErrorSelfStorage("SOLICITUD_REPETIDA", "Ese identificador de solicitud ya se ha usado.", 409);
  // El resultado GUARDADO, con el modo de entonces: una repetición nunca cambia de modo.
  const g = (e.device_response ?? null) as RespuestaGuardada | null;
  return respuesta(e.id, e.decision, e.reason, e.execution_status, g?.code ?? null, { repeated: true, guardada: g });
}

async function insertarEvento(
  c: { query: typeof pool.query },
  p: PeticionApertura,
  puerta: { centerId: string; deviceId: string | null; deviceOutputId: string | null } | null,
  id: IdentidadEvento | null,
  contractId: string | null,
  decision: "granted" | "denied",
  reason: AccessReason
): Promise<string> {
  const { rows } = await c.query(
    `INSERT INTO self_storage_access_events
       (empresa_id, center_id, door_id, device_id, device_output_id, contract_id, customer_id, contract_member_id, temporary_access_id,
        staff_user_id, actor_type, actor_name, method, decision, reason, execution_status, admin_reason, ip, user_agent, client_request_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
    [
      p.empresaId,
      puerta?.centerId ?? null,
      p.doorId,
      puerta?.deviceId ?? null,
      puerta?.deviceOutputId ?? null,
      contractId ?? id?.contractId ?? null,
      id?.customerId ?? null,
      id?.contractMemberId ?? null,
      id?.temporaryAccessId ?? null,
      id?.staffUserId ?? null,
      id?.actorType ?? (p.quien.tipo === "staff" ? "staff" : p.quien.tipo === "temporary" ? "guest" : p.quien.tipo),
      id?.actorName ?? null,
      p.method,
      decision,
      reason,
      decision === "granted" ? "pending" : "not_attempted",
      p.adminReason ?? null,
      p.ip,
      p.userAgent?.slice(0, 300) ?? null,
      p.clientRequestId ?? null,
    ]
  );
  return rows[0].id;
}

/**
 * Órdenes con resultado INCIERTO (INC-07 bis): sin respuesta del equipo,
 * interrumpidas o sin confirmar el impulso. Mientras haya una sin aclarar en
 * una puerta, no se manda otra a esa puerta: una nueva pulsación podría dar un
 * segundo impulso sin saber qué pasó con el primero.
 *
 * Se aclara de dos maneras, nunca reenviando nada:
 *   1. consultando al equipo/pasarela en sólo lectura (`consultarApertura`):
 *      «ejecutada» o «no_ejecutada» la aclaran; «incierta» o «no_encontrada», no;
 *   2. a mano, por el personal, que comprueba la puerta (`aclararOrdenIncierta`).
 *
 * Sólo cuentan las de las últimas VENTANA_INCIERTA_H horas: una orden de hace
 * días no bloquea la puerta para siempre (sigue en incidencias).
 */
export const VENTANA_INCIERTA_H = 24;

/** Una orden «pendiente» de esta puerta más reciente que esto la deja ocupada. */
const PUERTA_OCUPADA_S = 25;

/** Condición SQL de «orden de esta puerta sin aclarar» (alias `e`; $1 empresa, $2 puerta). */
const SIN_ACLARAR = `e.empresa_id = $1 AND e.door_id = $2 AND e.decision = 'granted'
   AND e.requested_at > now() - make_interval(hours => ${VENTANA_INCIERTA_H})
   AND NOT EXISTS (SELECT 1 FROM self_storage_access_event_resolutions a WHERE a.event_id = e.id)
   AND (e.execution_status = 'timeout'
        OR (e.execution_status = 'pending' AND e.requested_at < now() - make_interval(secs => ${PUERTA_OCUPADA_S})))`;

/** Cómo se aclaró una orden incierta (tabla self_storage_access_event_resolutions, migración 0021). */
export type Aclaracion = {
  state: "executed" | "not_executed" | "checked_by_staff";
  by: "device" | "staff";
  operationId?: string | null;
  code?: string | null;
  staffUserId?: string | null;
  note?: string | null;
};

/** Anota la aclaración (una sola vez por orden, y sólo de una orden «timeout»). true si la ha anotado ahora. */
async function aclarar(eventId: string, a: Aclaracion): Promise<boolean> {
  const r = await pool.query(
    `INSERT INTO self_storage_access_event_resolutions (event_id, empresa_id, door_id, device_id, state, resolved_by, operation_id, code, staff_user_id, note)
     SELECT e.id, e.empresa_id, e.door_id, e.device_id, $2, $3, $4, $5, $6, $7
       FROM self_storage_access_events e WHERE e.id = $1 AND e.execution_status = 'timeout' AND e.decision = 'granted'
     ON CONFLICT (event_id) DO NOTHING`,
    [eventId, a.state, a.by, a.operationId ?? null, a.code?.slice(0, 80) ?? null, a.staffUserId ?? null, a.note?.slice(0, 300) ?? null]
  );
  return (r.rowCount ?? 0) > 0;
}

async function quedanInciertas(deviceId: string): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT 1 FROM self_storage_access_events e
      WHERE e.device_id = $1 AND e.decision = 'granted' AND e.execution_status = 'timeout'
        AND e.requested_at > now() - make_interval(hours => ${VENTANA_INCIERTA_H})
        AND NOT EXISTS (SELECT 1 FROM self_storage_access_event_resolutions a WHERE a.event_id = e.id) LIMIT 1`,
    [deviceId]
  );
  return rows.length > 0;
}

/**
 * Antes de decidir: las órdenes inciertas de esta puerta se consultan al
 * equipo (sólo lectura). Lo que no se aclare deja la puerta en PREVIOUS_UNCERTAIN.
 */
async function consultarInciertas(p: PeticionApertura, puerta: Awaited<ReturnType<typeof cargarPuerta>>): Promise<void> {
  // Las «pendientes» que un reinicio dejó a medias pasan antes a «interrumpidas» (sin reenviar).
  await recuperarInterrumpidas();
  const { rows } = await pool.query(
    `SELECT e.id FROM self_storage_access_events e WHERE ${SIN_ACLARAR} AND e.execution_status = 'timeout' ORDER BY e.requested_at DESC LIMIT 5`,
    [p.empresaId, p.doorId]
  );
  const d = puerta.dispositivo;
  if (!rows.length || !d) return;
  const adapter = adapterDe(d);
  if (!adapter.consultarApertura) return;
  let alguna = false;
  for (const { id } of rows) {
    const q = await conTiempo(adapter.consultarApertura(d, { doorKey: puerta.gatewayDoorKey, idempotencyKey: id }), 4_000).catch(() => null);
    if (!q || (q.resultado !== "ejecutada" && q.resultado !== "no_ejecutada")) continue;
    alguna =
      (await aclarar(id, {
        state: q.resultado === "ejecutada" ? "executed" : "not_executed",
        by: "device",
        operationId: q.operationId ?? null,
        code: q.codigo ?? null,
      })) || alguna;
  }
  if (alguna && !(await quedanInciertas(d.id))) await resolverIncidencias(d.id, ["open_unconfirmed"]);
}

/**
 * El personal ha comprobado la puerta y da por aclarada una orden incierta.
 * Queda registrado quién, cuándo y su nota (auditoría). No manda nada al equipo.
 */
export async function aclararOrdenIncierta(empresaId: string, staff: { userId: string; nombre: string; ip: string | null }, eventId: string, nota: string): Promise<{ eventId: string; resolved: true }> {
  const { rows } = await pool.query(
    `SELECT e.id, e.door_id, e.device_id, e.execution_status, e.decision,
            EXISTS (SELECT 1 FROM self_storage_access_event_resolutions a WHERE a.event_id = e.id) AS aclarada
       FROM self_storage_access_events e WHERE e.id = $1 AND e.empresa_id = $2`,
    [eventId, empresaId]
  );
  const e = rows[0];
  if (!e) throw noExiste("La orden de apertura");
  if (e.decision !== "granted" || e.execution_status !== "timeout") {
    throw new ErrorSelfStorage("NO_INCIERTA", "Esa orden no tiene un resultado incierto: no hay nada que aclarar.", 409);
  }
  if (e.aclarada) throw new ErrorSelfStorage("YA_ACLARADA", "Esa orden ya estaba aclarada.", 409);
  const a: Aclaracion = { state: "checked_by_staff", by: "staff", staffUserId: staff.userId, note: nota.slice(0, 300) };
  if (!(await aclarar(eventId, a))) throw new ErrorSelfStorage("YA_ACLARADA", "Esa orden ya estaba aclarada.", 409);
  await auditar(pool, { empresaId, userId: staff.userId, nombre: staff.nombre, ip: staff.ip, tipo: "staff" }, {
    action: "door.uncertain_open_cleared",
    entityType: "door",
    entityId: e.door_id,
    after: { eventId, note: a.note },
  });
  if (e.device_id && !(await quedanInciertas(e.device_id))) await resolverIncidencias(e.device_id, ["open_unconfirmed"]);
  return { eventId, resolved: true };
}

export async function abrirPuerta(p: PeticionApertura): Promise<ResultadoApertura> {
  // 0. La puerta tiene que ser de la empresa (si no, «no existe»).
  let puerta = await cargarPuerta(pool, p.empresaId, p.doorId);

  // 0b. ¿Es la misma pulsación que una anterior? Su resultado, sin volver a mandar nada.
  const anterior = await pulsacionAnterior(p);
  if (anterior) return anterior;

  // 1. Límite de frecuencia (por persona y por IP), registrado también.
  if (await limiteSuperado(p.empresaId, p.quien, p.ip)) {
    const ident = await cargarActor(pool, p.empresaId, p.quien, puerta).catch(() => null);
    const eventId = await insertarEvento(pool, { ...p, clientRequestId: null }, puerta, ident?.identidad ?? null, null, "denied", "RATE_LIMITED");
    throw new ErrorSelfStorage("RATE_LIMITED", MENSAJE.RATE_LIMITED!, 429, { eventId });
  }

  // 2. Dispositivo marcado offline: se le pregunta ahora antes de decidir.
  if (puerta.dispositivo && puerta.salida?.dispositivo.status === "offline") {
    const d = puerta.dispositivo;
    const e = await conTiempo(adapterDe(d).getStatus(d), 4_000).catch(() => ({ online: false, latencyMs: 0 }));
    if (e.online) {
      await registrarComunicacion(d.id, true, null);
      puerta = await cargarPuerta(pool, p.empresaId, p.doorId);
    }
  }

  // 2b. ¿Quedó incierta una orden anterior a esta puerta? Se consulta al equipo (sólo lectura).
  await consultarInciertas(p, puerta);

  // 3. Decidir y registrar el intento (y consumir el uso del temporal) en una transacción.
  //    Dos pulsaciones idénticas a la vez: la segunda choca con el índice único y
  //    devuelve el resultado de la primera.
  let decidido: { ev: ReturnType<typeof evaluateAccess>; eventId: string; ocupada: "DOOR_BUSY" | "PREVIOUS_UNCERTAIN" | null };
  try {
    decidido = await decidir(p, puerta);
  } catch (e) {
    if ((e as { code?: string }).code === "23505" && p.clientRequestId) {
      const otra = await pulsacionAnterior(p);
      if (otra) return otra;
    }
    throw e;
  }

  if (!decidido.ev.granted) {
    return respuesta(decidido.eventId, "denied", decidido.ev.reason, "not_attempted", null);
  }
  if (decidido.ocupada) {
    return respuesta(decidido.eventId, "denied", decidido.ocupada, "not_attempted", null);
  }
  return ejecutar(p, puerta, decidido.eventId);
}


function decidir(p: PeticionApertura, puerta: Awaited<ReturnType<typeof cargarPuerta>>) {
  return enTx(async (c) => {
    // Cerrojo por PUERTA en la base de datos (vale entre procesos e instancias):
    // dos órdenes a la misma puerta se deciden de una en una.
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 727002))`, [`door:${p.doorId}`]);
    const cargado = await cargarActor(c, p.empresaId, p.quien, puerta, p.quien.tipo === "temporary");
    if (!cargado) throw noExiste("La persona");
    const ev = evaluateAccess(puerta, cargado.actor, new Date(), p.method);
    // Otra orden a ESTA puerta todavía sin resultado: no se manda una segunda (INC-07).
    let ocupada: "DOOR_BUSY" | "PREVIOUS_UNCERTAIN" | null = null;
    if (ev.granted) {
      const { rows } = await c.query(
        `SELECT 1 FROM self_storage_access_events
          WHERE empresa_id = $1 AND door_id = $2 AND execution_status = 'pending' AND requested_at > now() - make_interval(secs => $3) LIMIT 1`,
        [p.empresaId, p.doorId, PUERTA_OCUPADA_S]
      );
      if (rows.length) ocupada = "DOOR_BUSY";
      else {
        // Una orden anterior sin aclarar (ni el equipo ni el personal saben qué pasó): no se manda otra.
        const { rows: inciertas } = await c.query(`SELECT 1 FROM self_storage_access_events e WHERE ${SIN_ACLARAR} LIMIT 1`, [p.empresaId, p.doorId]);
        if (inciertas.length) ocupada = "PREVIOUS_UNCERTAIN";
      }
    }
    const concedida = ev.granted && !ocupada;
    const eventId = await insertarEvento(c, p, puerta, cargado.identidad, ev.contractId, concedida ? "granted" : "denied", ocupada ?? ev.reason);
    if (concedida && p.quien.tipo === "temporary") {
      await c.query(`UPDATE self_storage_temporary_accesses SET uses_count = uses_count + 1 WHERE id = $1`, [p.quien.temporaryAccessId]);
    }
    if (p.method === "admin") {
      await auditar(c, { empresaId: p.empresaId, userId: cargado.identidad.staffUserId ?? "", nombre: cargado.identidad.actorName, ip: p.ip, tipo: "staff" }, {
        action: "door.opened_by_admin",
        entityType: "door",
        entityId: p.doorId,
        after: { eventId, reason: p.adminReason ?? null, decision: concedida ? "granted" : "denied", motivo: ocupada ?? ev.reason },
      });
    }
    return { ev, eventId, ocupada };
  });
}

async function ejecutar(p: PeticionApertura, puerta: Awaited<ReturnType<typeof cargarPuerta>>, eventId: string): Promise<ResultadoApertura> {
  const decidido = { eventId };
  // 4. Hablar con el dispositivo FUERA de la transacción.
  const d = puerta.dispositivo!;
  let r: ResultadoSalida;
  try {
    r = await conTiempo(
      adapterDe(d).activateOutput(d, {
        outputNumber: puerta.outputNumber!,
        pulseDurationMs: puerta.pulseDurationMs!,
        outputType: puerta.outputType!,
        gatewayDoorKey: puerta.gatewayDoorKey,
        // El id del evento: la misma apertura nunca llega dos veces al router.
        idempotencyKey: decidido.eventId,
        solicitante: { tipo: p.method, id: decidido.eventId, centro: puerta.centerId },
      }),
      TIEMPO_SALIDA_MS
    );
  } catch (e) {
    // Se cortó esperando: la orden pudo salir. Resultado desconocido y NO se repite.
    r = { ok: false, latencyMs: TIEMPO_SALIDA_MS, code: "TIMEOUT", delivery: "desconocida", diagnosis: { capa: "tiempo_agotado", certeza: "confirmada", codigo: "TIEMPO_MOBILINK" }, message: e instanceof Error ? e.message : "Sin respuesta" };
  }
  const estado = r.ok ? "succeeded" : r.code === "TIMEOUT" ? "timeout" : "failed";
  const modo = modoEjecutado(d.connectionType, r.mode);
  const delivery: Entrega = r.delivery ?? (r.ok ? "enviada" : r.code === "TIMEOUT" ? "desconocida" : r.code === "OFFLINE" || r.code === "NOT_CONFIGURED" ? "no_enviada" : "enviada");
  const diagnosis = r.ok ? null : (r.diagnosis ?? null);
  // Respuesta saneada: códigos, modo, fase y tiempos; nunca tokens, credenciales ni teléfonos.
  const base: RespuestaGuardada = { ok: r.ok, code: r.code ?? null, httpStatus: r.httpStatus ?? null, message: r.message?.slice(0, 200) ?? null, mode: modo, delivery, diagnosis };
  const resumen: RespuestaGuardada = {
    ...base,
    phase: faseDe("granted", estado, base),
    requestId: r.requestId ?? null,
    operationId: r.operationId ?? null,
    latency: { totalMs: Math.round(r.latencyMs), gatewayMs: r.gatewayMs ?? null, routerMs: r.routerMs ?? null, sessionReused: r.sessionReused ?? null },
  };
  await pool.query(
    `UPDATE self_storage_access_events SET execution_status = $2, executed_at = now(), latency_ms = $3, device_response = $4 WHERE id = $1`,
    [decidido.eventId, estado, Math.round(r.latencyMs), JSON.stringify(resumen)]
  );
  if (r.ok) {
    await registrarComunicacion(d.id, true, null, null, r.latencyMs);
    await resolverIncidencias(d.id, ["open_failed", "open_unconfirmed"]);
  } else {
    // Sólo «sin conexión» si es SEGURO que no se llegó (no_enviada por red/túnel/pasarela).
    // Un resultado desconocido no marca el equipo como caído: no se sabe.
    if (r.code === "OFFLINE") await marcarSinConexion(d.id, `${r.code}: ${r.message ?? ""}`, diagnosis);
    else await pool.query(`UPDATE self_storage_devices SET last_error = $2, last_error_at = now() WHERE id = $1`, [d.id, `${r.code}: ${r.message ?? ""}`.slice(0, 500)]);
    await anotarIncidencia({
      deviceId: d.id,
      doorId: p.doorId,
      kind: estado === "timeout" ? "open_unconfirmed" : "open_failed",
      severity: estado === "timeout" ? "high" : "medium",
      detail: `${resumen.phase}: ${r.message ?? r.code ?? ""}`,
      code: diagnosis?.codigo ?? r.code ?? null,
      diagnosis,
      correlationId: decidido.eventId,
    });
  }
  // Un temporal no pierde su uso si la puerta no llegó a abrirse.
  if (!r.ok && p.quien.tipo === "temporary") {
    await pool.query(`UPDATE self_storage_temporary_accesses SET uses_count = greatest(uses_count - 1, 0) WHERE id = $1`, [p.quien.temporaryAccessId]);
  }
  return respuesta(decidido.eventId, "granted", "GRANTED", estado, r.code ?? null, { guardada: resumen });
}
