/**
 * Fase 2 · Unidad 6 — Cola, sincronización, estados y trazabilidad de las
 * operaciones de ruedas (`asistencia_tc_operaciones`).
 *
 * Reutiliza la cola de Fase 0 (`outbox.ts`): la tabla `integration_operations`,
 * el claim atómico (`reclamarDeCola`), las huérfanas (`recuperarHuerfanasDeCola`),
 * el backoff y el tope (`MAX_INTENTOS`), el cerrojo consultivo por correlación
 * y el índice único `ihop_tc_correlacion_unica`. Sus filas llevan
 * `source_system = FUENTE_RUEDAS`: el worker de Fase 0 no las toca.
 *
 * ── Llaves ──────────────────────────────────────────────────────────────────
 *   `TC_RUEDAS_COLA=1` (además de `TC_VINCULO_EMPRESA=1` y `TC_RUEDAS_OPERACIONES=1`):
 *   existe la cola. Para ENCOLAR y ENVIAR un tipo hacen falta además
 *   `TYRE_CONTROL_WRITE_ENABLED=true` y la llave del tipo (`envio.ts`), y la
 *   empresa en `TYRE_CONTROL_SYNC_COMPANIES`. Con eso apagado NO se encola
 *   nada: lo validado queda SIMULADA y no sale solo cuando se encienda; hay
 *   que encolarlo a mano (`POST …/encolar`, superadmin de TC).
 *
 * ── Idempotencia (D1) ───────────────────────────────────────────────────────
 *   La clave es la correlación nueva de la operación (con rol y secuencia).
 *   Antes de insertar, con un cerrojo consultivo por correlación, se mira si
 *   ya hay fila con la correlación nueva o con la ANTIGUA de Fase 0
 *   (`correlacionesEnCola`, unidad 1). Y si aun así llegasen dos, el índice
 *   único de la cola y `uq_tc_op_integracion` (una fila de cola por operación).
 *
 * ── Antes de enviar (worker) ────────────────────────────────────────────────
 *   Todo en UNA transacción, con la fila de la cola, el vínculo y la operación
 *   bloqueados (en ese orden) y un cerrojo por rueda:
 *     · la operación sigue VALIDADA, en PENDIENTE/ERROR, sin rectificación,
 *       sin destino por confirmar y con el vínculo en el mismo vehículo. Si
 *       no (volvió a BORRADOR, se anuló, cambió el vehículo…), NO se envía y
 *       la fila de la cola se neutraliza (CANCELLED) con el motivo;
 *     · no hay otra operación de la misma rueda en vuelo ni una ANTERIOR
 *       (secuencia menor) todavía en la cola: espera sin gastar intento;
 *     · testigo de montaje contra TC (D9): si cambió, CONFLICTO y no se envía;
 *     · el envío pasa SIEMPRE por la puerta del conector (`llamarRpc` /
 *       `clienteEscrituraTc`): llave de escritura, entorno que no sea
 *       producción y lista blanca `TC_ESCRITURA_EMPRESAS`.
 *   La comprobación y la escritura quedan dentro de la misma transacción de
 *   Assist (nada de Assist cambia en medio) y las RPC de TC (unidad 7) reciben
 *   el testigo completo y la correlación: TC bloquea el montaje, lo comprueba
 *   y aplica TODO o NADA en una transacción; con la misma correlación, la
 *   segunda llamada devuelve lo ya aplicado (idempotencia en TC).
 *   Si el testigo no cuadra pero TC tiene la aplicación de esta correlación,
 *   es un intento anterior nuestro cuya respuesta se perdió: COMPLETED.
 *
 * ── Estados (D10) ───────────────────────────────────────────────────────────
 *   Cola → `estado_sync` con `estadoSyncDeCola` (unidad 1). CONFIRMADA solo la
 *   pone la RELECTURA de TC: enviada no significa registrada. Para sustitución
 *   y desmontaje, la relectura exige la aplicación registrada en TC
 *   (`tc_assist_aplicacion`), que solo existe si el cambio está ENTERO.
 *   Identidad del entrante que no cuadra (D2) → CONFLICTO `REVISION_IDENTIDAD`.
 *
 * ── Trazabilidad ────────────────────────────────────────────────────────────
 *   Cada transición de la sincronización deja un evento en
 *   `asistencia_tc_op_eventos` (quién, cuándo, intento, respuesta resumida) y
 *   una línea en `integration_operation_logs`. El historial junta esos
 *   eventos con la auditoría humana de la unidad 1.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";
import { clienteEscrituraTc, llamarRpc, type ResultadoRpc } from "../conector.ts";
import {
  esperaTrasIntentos, FUENTE_RUEDAS, MAX_INTENTOS, reclamarDeCola, recuperarHuerfanasDeCola,
} from "../outbox.ts";
import { leerPlanoVehiculo } from "../planoVehiculo.ts";
import { empresaEnAlcance } from "../reparacion.ts";
import { buscarEvidencia, ejecutarReparacion, type Desenlace, type PlanReparacion } from "../reparacionServicio.ts";
import { posicionDelPlano } from "../ruedas.ts";
import type { CambioVehiculo, FilaVinculo, Rol } from "../vinculoEmpresa.ts";
import {
  AVISO_VEHICULO_CAMBIADO, CODIGO_REVISION_IDENTIDAD, comprobarTestigo, estadoSyncDeCola, OPERACION_COLA, transicionSyncPermitida,
  type EstadoSync, type TipoOperacion,
} from "./dominio.ts";
import {
  colaRuedasEncendida, construirEnvio, envioTipoActivo, resumenRespuesta, tiposColaActivos, type Envio, type PasoTc,
} from "./envio.ts";
import { aOperacion, correlacionesEnCola, type Autor, type Operacion } from "./servicio.ts";

type Ejecutor = Pick<PoolClient, "query">;

const TENANT = "assist";
const SISTEMA: Autor = { nombre: "sistema (cola de ruedas)", userId: null };
const VINCULADO = ["VINCULADO_AUTO", "VINCULADO_OFICINA"];
/** Tipos de cola de las operaciones de ruedas. */
export const TIPOS_COLA_RUEDAS = Object.values(OPERACION_COLA);
/** Relecturas automáticas antes de dejarla para una persona. */
export const MAX_RELECTURAS = 5;

/* ── Lo que se lee de TC ─────────────────────────────────────────────────── */

export type LecturaTc = {
  posicionId: string | null; montajeActualId: string | null; neumaticoId: string | null;
  kmTc: { km: number; atMs: number } | null;
};

/** La rueda de la operación según TC, ahora. Lanza si TC no responde. Solo lee. */
export async function leerRuedaTc(op: Pick<Operacion, "tcVehiculoId" | "codigoPosicion">): Promise<LecturaTc | null> {
  const r = await leerPlanoVehiculo(op.tcVehiculoId, true);
  if (!r.veh) return null;
  const p = posicionDelPlano(r.plano, op.codigoPosicion);
  const at = r.veh.updatedAt ? Date.parse(r.veh.updatedAt) : NaN;
  return {
    posicionId: p?.posicionId ?? null, montajeActualId: p?.montajeActualId ?? null, neumaticoId: p?.neumaticoId ?? null,
    kmTc: r.veh.kmActual != null && Number.isFinite(at) ? { km: Number(r.veh.kmActual), atMs: at } : null,
  };
}

/**
 * Unidad 7: la aplicación que TC registró para esta correlación
 * (`tc_assist_aplicacion`), o null si TC no tiene nada. Lanza si TC no
 * responde. Solo lee. Es la ÚNICA prueba de que una sustitución o un
 * desmontaje de Assist está hecho, y entero: TC la escribe en la misma
 * transacción que el cambio.
 */
export async function leerAplicacionTc(op: Pick<Operacion, "correlationId" | "tcEmpresaId">): Promise<Record<string, unknown> | null> {
  const r = await llamarRpc<Record<string, unknown> | null>("TC_TYRE_OP_LOOKUP", "tc_assist_aplicacion", { p_correlacion: op.correlationId },
    { empresaId: op.tcEmpresaId });
  if (!r.ok) throw new Error((r as { mensaje: string }).mensaje || "TyreControl no responde");
  const a = r.datos;
  return a && typeof a === "object" && (a as { correlacion?: unknown }).correlacion === op.correlationId ? a : null;
}

/** Lo que se puede sustituir en las pruebas (TC simulado). Por defecto, lo real. */
export type DepsCola = {
  leerRueda?: typeof leerRuedaTc;
  leerAplicacion?: typeof leerAplicacionTc;
  llamar?: typeof llamarRpc;
  clienteEscritura?: typeof clienteEscrituraTc;
  reparar?: typeof ejecutarReparacion;
  evidenciaReparacion?: typeof buscarEvidencia;
};
const deps = (d: DepsCola = {}) => ({
  leerRueda: d.leerRueda ?? leerRuedaTc,
  leerAplicacion: d.leerAplicacion ?? leerAplicacionTc,
  llamar: d.llamar ?? llamarRpc,
  clienteEscritura: d.clienteEscritura ?? clienteEscrituraTc,
  reparar: d.reparar ?? ejecutarReparacion,
  evidenciaReparacion: d.evidenciaReparacion ?? buscarEvidencia,
});

/* ── Eventos ─────────────────────────────────────────────────────────────── */

export type Evento = {
  op: { id: number; assistanceId: number }; autor?: Autor; evento: string;
  antes?: EstadoSync | null; despues?: EstadoSync | null; detalle?: string | null;
  intento?: number | null; integrationOperationId?: number | null; respuesta?: Record<string, unknown> | null;
};

export async function registrarEvento(c: Ejecutor, e: Evento): Promise<void> {
  const autor = e.autor ?? SISTEMA;
  await c.query(
    `INSERT INTO asistencia_tc_op_eventos (operacion_id, assistance_id, momento_ms, quien, user_id, evento,
       estado_sync_antes, estado_sync_despues, detalle, intento, integration_operation_id, respuesta)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [e.op.id, e.op.assistanceId, Date.now(), autor.nombre, autor.userId ?? null, e.evento, e.antes ?? null, e.despues ?? null,
     e.detalle == null ? null : String(e.detalle).slice(0, 300), e.intento ?? null, e.integrationOperationId ?? null,
     e.respuesta ? JSON.stringify(e.respuesta) : null]);
}

async function logCola(c: Ejecutor, q: { id: number; correlation_id: string }, mensaje: string, nivel: "info" | "warn" | "error" = "info", status?: string) {
  await c.query(
    `INSERT INTO integration_operation_logs (operation_id, tenant_id, correlation_id, level, status, message, created_at_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`, [q.id, TENANT, q.correlation_id, nivel, status ?? null, mensaje.slice(0, 300), Date.now()]);
}

async function enTransaccion<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Cambia el estado de sincronización, si la transición está permitida. Devuelve si cambió. */
async function ponerSync(c: Ejecutor, op: Operacion, hacia: EstadoSync, detalle: string | null, extra: { integrationOperationId?: number } = {}): Promise<boolean> {
  if (op.estadoSync === hacia && op.syncDetalle === detalle && extra.integrationOperationId == null) return false;
  if (op.estadoSync !== hacia && !transicionSyncPermitida(op.estadoSync, hacia)) return false;
  await c.query(
    `UPDATE asistencia_tc_operaciones SET estado_sync = $2, sync_detalle = $3,
            integration_operation_id = COALESCE($4, integration_operation_id), updated_at_ms = $5
      WHERE id = $1`, [op.id, hacia, detalle, extra.integrationOperationId ?? null, Date.now()]);
  return true;
}

/* ── Encolado ────────────────────────────────────────────────────────────── */

export type ResultadoEncolado =
  | { encolada: true; operationId: number; correlationId: string; motivo?: undefined }
  | { encolada: false; motivo: string; operationId?: number | null; correlationId?: string };

/**
 * El estado de sincronización con el que la VALIDACIÓN (unidad 5) debe dejar
 * una operación: PENDIENTE si se puede encolar ahora (y entonces la encola
 * esta cola), SIMULADA si no. Pura salvo el entorno.
 */
export function estadoSyncAlValidar(op: { tipo: TipoOperacion; tcEmpresaId: string }): "PENDIENTE" | "SIMULADA" {
  return envioTipoActivo(op.tipo) && empresaEnAlcance(op.tcEmpresaId) ? "PENDIENTE" : "SIMULADA";
}

/** Por qué una operación no se puede encolar ahora; null = se puede. */
function motivoNoEncolable(op: Operacion): string | null {
  if (op.estado !== "VALIDADA") return "no_validada";
  if (op.requiereRectificacion) return "requiere_rectificacion";
  if (op.aviso === AVISO_VEHICULO_CAMBIADO) return AVISO_VEHICULO_CAMBIADO;
  if (op.destinoPorConfirmar) return "destino_por_confirmar";
  if (!(op.estadoSync == null || op.estadoSync === "SIMULADA" || op.estadoSync === "PENDIENTE")) return `estado_sync_${String(op.estadoSync).toLowerCase()}`;
  if (!envioTipoActivo(op.tipo)) return "escrituras_apagadas";
  if (!empresaEnAlcance(op.tcEmpresaId)) return "empresa_fuera_de_despliegue";
  return null;
}

/**
 * Mete una operación VALIDADA en la cola. Idempotente: dos validaciones, dos
 * barridos o dos clics dan UNA fila. Se puede llamar dentro de la transacción
 * de quien valida (`c`) o sola. No escribe en TC.
 */
export async function encolarOperacion(p: { opId: number; autor?: Autor; c?: PoolClient }): Promise<ResultadoEncolado> {
  if (!colaRuedasEncendida()) return { encolada: false, motivo: "cola_apagada" };
  const hacer = async (c: PoolClient): Promise<ResultadoEncolado> => {
    const fila = (await c.query(`SELECT * FROM asistencia_tc_operaciones WHERE id = $1 FOR UPDATE`, [p.opId])).rows[0];
    if (!fila) return { encolada: false, motivo: "operacion_no_encontrada" };
    const op = aOperacion(fila);
    const motivo = motivoNoEncolable(op);
    if (motivo) return { encolada: false, motivo, correlationId: op.correlationId };
    const envio = construirEnvio(op);
    if (!envio.ok) {
      const cod = (envio as { codigo: string }).codigo;
      if (op.syncDetalle !== `BLOQUEADA:${cod}`) {
        await c.query(`UPDATE asistencia_tc_operaciones SET sync_detalle = $2, updated_at_ms = $3 WHERE id = $1`, [op.id, `BLOQUEADA:${cod}`, Date.now()]);
        await registrarEvento(c, { op, autor: p.autor, evento: "cola.no_encolable", antes: op.estadoSync, despues: op.estadoSync, detalle: cod });
      }
      return { encolada: false, motivo: cod, correlationId: op.correlationId };
    }
    // Barrera 2: un cerrojo por correlación hasta el final de la transacción.
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [op.correlationId]);
    const ya = await correlacionesEnCola(op, c);
    const antigua = ya.find((x) => x.formato === "antiguo");
    if (antigua) {
      await registrarEvento(c, { op, autor: p.autor, evento: "cola.ya_en_cola_fase0", antes: op.estadoSync, despues: op.estadoSync,
        integrationOperationId: antigua.id, detalle: antigua.status });
      return { encolada: false, motivo: "ya_en_cola_fase0", operationId: antigua.id, correlationId: op.correlationId };
    }
    const nueva = ya.find((x) => x.formato === "nuevo");
    if (nueva) {
      // Ya estaba: se enlaza (si no lo estaba) y se refleja su estado. No se crea otra.
      const s = estadoSyncDeCola(nueva.status, 0);
      if (op.integrationOperationId !== nueva.id && s.estado) await ponerSync(c, op, s.estado, s.detalle, { integrationOperationId: nueva.id });
      return { encolada: false, motivo: "ya_en_cola", operationId: nueva.id, correlationId: op.correlationId };
    }
    const ts = Date.now();
    const payload = {
      esquema: "f2-ruedas", operacionId: op.id, assistanceId: op.assistanceId, rol: op.rol, tipo: op.tipo, secuencia: op.secuencia,
      tcVehiculoId: op.tcVehiculoId, tcEmpresaId: op.tcEmpresaId, posicionId: op.posicionId, codigoPosicion: op.codigoPosicion,
      montajeEsperado: op.montajeEsperado, neumaticoEsperado: op.neumaticoEsperado,
      // Lo que se mandaría con lo que se sabe ahora. Se reconstruye al enviar con TC recién leído.
      previsto: envio.via === "rpc" ? { via: "rpc", rpcs: envio.pasos.map((x) => x.rpc) } : { via: envio.via },
    };
    await c.query("SAVEPOINT encolar");
    let id: number;
    try {
      id = Number((await c.query(
        `INSERT INTO integration_operations
           (tenant_id, connector_key, operation_type, source_system, target_system, correlation_id, work_order_id,
            request_payload, status, retry_count, created_at_ms, updated_at_ms)
         VALUES ($1,'tyrecontrol',$2,$3,'tyrecontrol',$4,$5,$6,'RECEIVED',0,$7,$7) RETURNING id`,
        [TENANT, OPERACION_COLA[op.tipo], FUENTE_RUEDAS, op.correlationId, String(op.assistanceId), JSON.stringify(payload), ts])).rows[0].id);
    } catch (e) {
      // Barrera 3: el índice único. Otro proceso la encoló a la vez.
      if ((e as { code?: string })?.code !== "23505") throw e;
      await c.query("ROLLBACK TO SAVEPOINT encolar");
      return { encolada: false, motivo: "ya_en_cola", correlationId: op.correlationId };
    }
    await c.query("RELEASE SAVEPOINT encolar");
    await c.query(
      `UPDATE asistencia_tc_operaciones SET estado_sync = 'PENDIENTE', sync_detalle = 'EN_COLA', integration_operation_id = $2, updated_at_ms = $3
        WHERE id = $1`, [op.id, id, ts]);
    await registrarEvento(c, { op, autor: p.autor, evento: "cola.encolada", antes: op.estadoSync, despues: "PENDIENTE", integrationOperationId: id, intento: 0 });
    await logCola(c, { id, correlation_id: op.correlationId }, `Operación de ruedas ${op.id} encolada (${op.tipo})`, "info", "RECEIVED");
    return { encolada: true, operationId: id, correlationId: op.correlationId };
  };
  return p.c ? hacer(p.c) : enTransaccion(hacer);
}

/**
 * El enganche con la validación (unidad 5), DENTRO de su transacción (`c`):
 * `validarOperacion` deja `estado_sync = estadoSyncAlValidar(op)` y, si es
 * PENDIENTE, llama aquí. Si esto lanza, la validación entera se deshace.
 *
 * Revalidar desde CONFLICTO: la operación ya tiene su fila en la cola, parada
 * por el montaje (FAILED con código de conflicto). No se crea otra (el índice
 * único no lo dejaría y sería otro envío): esa misma vuelve a empezar desde
 * cero, y el worker repetirá TODAS las comprobaciones con TC recién leído.
 */
export async function encolarAlValidar(p: { op: Operacion; autor: Autor; c: PoolClient }): Promise<ResultadoEncolado | null> {
  const { op, c } = p;
  if (op.estado !== "VALIDADA" || op.estadoSync !== "PENDIENTE") return null;
  if (colaRuedasEncendida()) {
    // La suya: la enlazada o, si se perdió el enlace, la de su correlación.
    const q = (await c.query(
      `SELECT * FROM integration_operations
        WHERE (id = $1 OR (operation_type = $2 AND correlation_id = $3)) AND status = 'FAILED'
        ORDER BY (id = $1) DESC, id DESC LIMIT 1 FOR UPDATE`,
      [op.integrationOperationId ?? 0, OPERACION_COLA[op.tipo], op.correlationId])).rows[0];
    if (q && estadoSyncDeCola(q.status, Number(q.retry_count ?? 0), q.error_code).estado === "CONFLICTO") {
      const ts = Date.now();
      await c.query(
        `UPDATE integration_operations SET status = 'RECEIVED', retry_count = 0, error_code = NULL, error_message = NULL,
                completed_at_ms = NULL, updated_at_ms = $2 WHERE id = $1`, [q.id, ts]);
      await c.query(`UPDATE asistencia_tc_operaciones SET sync_detalle = 'EN_COLA', integration_operation_id = $2, updated_at_ms = $3 WHERE id = $1`,
        [op.id, q.id, ts]);
      await registrarEvento(c, { op, autor: p.autor, evento: "cola.reencolada_revalidada", antes: "CONFLICTO", despues: "PENDIENTE",
        integrationOperationId: Number(q.id), intento: 0, detalle: q.error_code });
      await logCola(c, q, `Operación de ruedas ${op.id} revalidada: vuelve a la cola`, "info", "RECEIVED");
      return { encolada: true, operationId: Number(q.id), correlationId: op.correlationId };
    }
  }
  return encolarOperacion({ opId: op.id, autor: p.autor, c });
}

/**
 * Red de seguridad del enganche con la validación (unidad 5): las operaciones
 * VALIDADAS con `estado_sync = PENDIENTE` y sin fila viva en la cola se encolan. PENDIENTE
 * solo lo pone la validación con las llaves encendidas (`estadoSyncAlValidar`);
 * las SIMULADAS no se tocan nunca desde aquí.
 */
export async function encolarValidadasPendientes(limite = 50): Promise<number> {
  const r = await db.query(
    `SELECT o.id FROM asistencia_tc_operaciones o
       LEFT JOIN integration_operations q ON q.id = o.integration_operation_id
      WHERE o.estado = 'VALIDADA' AND o.estado_sync = 'PENDIENTE' AND (q.id IS NULL OR q.status = 'CANCELLED')
      ORDER BY o.id LIMIT $1`, [limite]);
  let n = 0;
  for (const { id } of r.rows) {
    try {
      if ((await encolarOperacion({ opId: Number(id) })).encolada) n++;
    } catch (e) {
      console.error("[TC ruedas] encolando:", (e as Error)?.message);
    }
  }
  return n;
}

/* ── Envío (worker) ──────────────────────────────────────────────────────── */

type Cierre = {
  status: "COMPLETED" | "FAILED" | "MANUAL_REVIEW" | "RETRY_PENDING" | "CANCELLED";
  errorCode?: string | null; errorMessage?: string | null; incrementRetry?: boolean;
  responsePayload?: Record<string, unknown>; evento: string; respuesta?: Record<string, unknown> | null;
  /** Detalle propio en vez del de `estadoSyncDeCola`. */
  detalle?: string | null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fila cruda de integration_operations
type FilaCola = any;

/** Cierra la fila de la cola y refleja el estado en la operación, en la transacción `c`. */
async function cerrar(c: Ejecutor, q: FilaCola, op: Operacion | null, k: Cierre): Promise<string> {
  const ts = Date.now();
  const retry = Number(q.retry_count ?? 0) + (k.incrementRetry ? 1 : 0);
  await c.query(
    `UPDATE integration_operations SET status = $2,
       response_payload = COALESCE(response_payload, '{}'::jsonb) || COALESCE($3::jsonb, '{}'::jsonb),
       error_code = $4, error_message = $5, retry_count = $6,
       completed_at_ms = CASE WHEN $2 IN ('COMPLETED','FAILED','MANUAL_REVIEW','CANCELLED') THEN $7 ELSE completed_at_ms END,
       updated_at_ms = $7
     WHERE id = $1`,
    [q.id, k.status, k.responsePayload ? JSON.stringify(k.responsePayload) : null, k.errorCode ?? null,
     k.errorMessage == null ? null : String(k.errorMessage).slice(0, 500), retry, ts]);
  await logCola(c, q, `${k.evento}${k.errorCode ? ` (${k.errorCode})` : ""}`, k.status === "COMPLETED" ? "info" : k.status === "RETRY_PENDING" ? "warn" : "error", k.status);
  if (!op) return k.status;
  let despues: EstadoSync | null = op.estadoSync;
  if (k.status !== "CANCELLED") {
    const s = estadoSyncDeCola(k.status, retry, k.errorCode);
    if (s.estado && (await ponerSync(c, op, s.estado, k.detalle !== undefined ? k.detalle : s.detalle))) despues = s.estado;
    if (s.estado === "ENVIADA") {
      await c.query(
        `INSERT INTO asistencia_tc_op_sync (operacion_id, enviado_at_ms, relectura_intentos, relectura_at_ms) VALUES ($1, $2, 0, $2)
         ON CONFLICT (operacion_id) DO UPDATE SET enviado_at_ms = $2, relectura_intentos = 0, relectura_at_ms = $2, confirmado_at_ms = NULL`,
        [op.id, ts]);
    }
  }
  await registrarEvento(c, {
    op, evento: k.evento, antes: op.estadoSync, despues, detalle: k.errorCode ?? k.detalle ?? null,
    intento: Number(q.retry_count ?? 0) + 1, integrationOperationId: Number(q.id), respuesta: k.respuesta ?? null,
  });
  return k.status;
}

/** Por qué una operación reclamada NO debe enviarse (se neutraliza la fila). null = adelante. */
function motivoNeutralizar(op: Operacion | null, q: FilaCola, vin: FilaVinculo | undefined): string | null {
  if (!op) return "operacion_inexistente";
  if (op.integrationOperationId !== Number(q.id)) return "cola_no_es_de_la_operacion";
  if (op.estado !== "VALIDADA") return `no_validada:${op.estado}`;
  if (op.requiereRectificacion) return "requiere_rectificacion";
  if (op.aviso === AVISO_VEHICULO_CAMBIADO) return AVISO_VEHICULO_CAMBIADO;
  if (!vin || !VINCULADO.includes(vin.estado) || vin.tc_vehiculo_id !== op.tcVehiculoId) return AVISO_VEHICULO_CAMBIADO;
  if (op.destinoPorConfirmar) return "destino_por_confirmar";
  if (op.estadoSync !== "PENDIENTE" && op.estadoSync !== "ERROR") return `estado_sync:${op.estadoSync}`;
  return null;
}

/** ¿Hay otra operación de la misma rueda en vuelo, o una anterior aún en la cola? */
async function ruedaOcupada(c: Ejecutor, op: Operacion): Promise<number | null> {
  const r = await c.query(
    `SELECT o.id FROM asistencia_tc_operaciones o JOIN integration_operations q ON q.id = o.integration_operation_id
      WHERE o.assistance_id = $1 AND o.rol = $2 AND o.codigo_posicion = $3 AND o.id <> $4
        AND (q.status = 'PROCESSING' OR (o.secuencia < $5 AND q.status IN ('RECEIVED','RETRY_PENDING')))
      LIMIT 1`, [op.assistanceId, op.rol, op.codigoPosicion, op.id, op.secuencia]);
  return r.rows[0] ? Number(r.rows[0].id) : null;
}

type Veredicto = "APLICADA" | "NO_APLICADA" | "PARCIAL" | "AMBIGUA";

/**
 * ¿Está en TC lo que se mandó? Lo usan la relectura (D10) y el reintento de
 * una operación cuyo intento anterior murió a medias. Solo lee.
 *   · sustitución y desmontaje (unidad 7): APLICADA solo si TC tiene la
 *     aplicación registrada con esta correlación (`tc_assist_aplicacion`), que
 *     se escribe en la misma transacción que el cambio: o está entera o no
 *     está. El plano NUNCA basta para confirmar (otro pudo cambiar la rueda);
 *     solo sirve para saber que no se aplicó (el montaje esperado sigue ahí);
 *   · reparación: TC tiene la operación de reparación enlazada a la incidencia.
 */
async function evidencia(op: Operacion, respuesta: Record<string, unknown>, d: ReturnType<typeof deps>): Promise<{ v: Veredicto; motivo: string }> {
  if (op.tipo === "REPARACION") {
    const inc = typeof respuesta.incidenciaId === "string" ? respuesta.incidenciaId : null;
    if (!inc) return { v: "AMBIGUA", motivo: "sin_incidencia" };
    return (await d.evidenciaReparacion(inc)) ? { v: "APLICADA", motivo: "operacion_tc_encontrada" } : { v: "NO_APLICADA", motivo: "sin_operacion_tc" };
  }
  let apl: Record<string, unknown> | null;
  try { apl = await d.leerAplicacion(op); } catch { return { v: "AMBIGUA", motivo: "tc_no_disponible" }; }
  if (apl) return { v: "APLICADA", motivo: "aplicacion_registrada" };
  let l: LecturaTc | null;
  try { l = await d.leerRueda(op); } catch { return { v: "AMBIGUA", motivo: "tc_no_disponible" }; }
  if (!l || !l.posicionId) return { v: "AMBIGUA", motivo: "posicion_no_encontrada" };
  if (l.montajeActualId === op.montajeEsperado) return { v: "NO_APLICADA", motivo: "montaje_sin_cambios" };
  // Cambió sin aplicación de Assist: no es nuestro. Una sustitución nunca se da por buena así.
  if (op.tipo === "SUSTITUCION" && l.montajeActualId == null) return { v: "PARCIAL", motivo: "posicion_vacia_sin_aplicacion" };
  return { v: "AMBIGUA", motivo: "montaje_cambiado_sin_aplicacion" };
}

/** Desenlace común de los tres tipos (el de Fase 0). */
type EnvioOk = Extract<Envio, { ok: true }>;

async function enviar(op: Operacion, q: FilaCola, envio: EnvioOk, d: ReturnType<typeof deps>,
  alCrearIncidencia: (id: string) => Promise<void>): Promise<Desenlace & { respuesta?: Record<string, unknown> | null; pasosHechos?: number }> {
  const contexto = { empresaId: op.tcEmpresaId };
  if (envio.via === "reparacion_fase0") {
    const op_ = OPERACION_COLA.REPARACION;
    const cli = await d.clienteEscritura(op_, contexto);
    if (!cli.ok) {
      const k = cli as { codigo: string; mensaje: string };
      return { estado: "FAILED", codigo: k.codigo, motivo: k.mensaje, respuesta: resumenRespuesta({ ok: false, ...k }) };
    }
    const previo = (typeof q.response_payload === "string" ? JSON.parse(q.response_payload) : q.response_payload) ?? {};
    const plan: PlanReparacion = { ...envio.plan, incidenciaId: previo.incidenciaId ?? null };
    const cliente = (cli as { cliente: Awaited<ReturnType<NonNullable<Parameters<typeof ejecutarReparacion>[1]>["clienteEscritura"]>> }).cliente;
    const r = await d.reparar(plan, {
      intentoPrevioIncierto: q.error_code === "tc_recuperada", alCrearIncidencia,
      // El cliente que ha pasado la puerta del conector: con ella cerrada, no hay escritura.
      clienteEscritura: async () => cliente,
    });
    return { ...r, respuesta: r.estado === "COMPLETED" ? { ok: true, camino: r.camino, idTc: r.operacionTcId } : { ok: false, codigo: (r as { codigo?: string }).codigo ?? r.estado } };
  }
  let hechos = 0;
  let ultima: ResultadoRpc | null = null;
  for (const paso of envio.pasos as PasoTc[]) {
    ultima = await d.llamar(paso.operacion, paso.rpc, paso.argumentos, contexto);
    if (!ultima.ok) break;
    hechos++;
  }
  const resumen: Record<string, unknown> = { ...(resumenRespuesta(ultima) ?? {}), pasos: envio.pasos.length, pasosHechos: hechos };
  if (ultima?.ok) return { estado: "COMPLETED", operacionTcId: (resumen.idTc as string) ?? null, incidenciaId: null, camino: "en_sitio", respuesta: resumen, pasosHechos: hechos };
  const f = ultima as { codigo: string; mensaje: string; reintentable: boolean };
  // A medias: con las RPC atómicas de la unidad 7 (un solo paso) no puede pasar; si algún día hay dos, una persona.
  if (hechos > 0) return { estado: "MANUAL_REVIEW", motivo: `Paso ${hechos + 1} de ${envio.pasos.length} falló: ${f.codigo}`, incidenciaId: null, respuesta: resumen, pasosHechos: hechos };
  if (f.codigo === "tc_write_disabled") return { estado: "RETRY", codigo: f.codigo, motivo: f.mensaje, respuesta: resumen };
  const msg = String(f.mensaje ?? "");
  // D2: la identidad del entrante no cuadra (o la ganó otra alta a la vez). TC no escribió nada: revisión de oficina.
  if (/IDENTIDAD_[A-Z_]+|uq_tc_neu_(rfid|serie)/.test(msg)) {
    return { estado: "FAILED", codigo: CODIGO_REVISION_IDENTIDAD, motivo: msg, respuesta: { ...resumen, codigo: CODIGO_REVISION_IDENTIDAD } };
  }
  // La misma correlación con otros datos: no se aplica nada y lo mira una persona.
  if (/CORRELACION_REUTILIZADA/.test(msg)) return { estado: "MANUAL_REVIEW", motivo: msg, incidenciaId: null, respuesta: resumen };
  // Montaje que ya no existe o no cuadra en TC: la rueda cambió (D9) aunque el testigo de hace un instante dijera otra cosa.
  if (/MONTAJE_CAMBIADO|montaje.*no encontrado/i.test(msg)) return { estado: "CONFLICT", motivo: f.mensaje, respuesta: resumen };
  return f.reintentable ? { estado: "RETRY", codigo: f.codigo, motivo: f.mensaje, respuesta: resumen }
    : { estado: "FAILED", codigo: f.codigo, motivo: f.mensaje, respuesta: resumen };
}

/**
 * Procesa UNA fila reclamada de la cola de ruedas. Devuelve el estado en que
 * queda la fila, o "PERDIDA" si ya no era de este intento.
 */
export async function procesarOperacionCola(reclamada: FilaCola, dd: DepsCola = {}): Promise<string> {
  const d = deps(dd);
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    // 1 · La fila de la cola, bloqueada y todavía de este intento (mismo sello del claim).
    const q = (await c.query(`SELECT * FROM integration_operations WHERE id = $1 FOR UPDATE`, [reclamada.id])).rows[0];
    if (!q || q.status !== "PROCESSING" || Number(q.updated_at_ms) !== Number(reclamada.updated_at_ms)) {
      await c.query("ROLLBACK");
      return "PERDIDA";
    }
    const payload = (typeof q.request_payload === "string" ? JSON.parse(q.request_payload) : q.request_payload) ?? {};
    const opId = Number(payload.operacionId);
    const base = Number.isSafeInteger(opId)
      ? (await c.query(`SELECT assistance_id, rol, codigo_posicion FROM asistencia_tc_operaciones WHERE id = $1`, [opId])).rows[0] : null;
    let op: Operacion | null = null;
    let vin: FilaVinculo | undefined;
    if (base) {
      // 2 · Cerrojo por rueda, después el vínculo y la operación (el orden de la unidad 1).
      await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`tc-rueda:${base.assistance_id}:${base.rol}:${base.codigo_posicion}`]);
      vin = (await c.query(`SELECT * FROM asistencia_tc_vinculos WHERE assistance_id = $1 AND rol = $2 FOR UPDATE`, [base.assistance_id, base.rol])).rows[0];
      const f = (await c.query(`SELECT * FROM asistencia_tc_operaciones WHERE id = $1 FOR UPDATE`, [opId])).rows[0];
      op = f ? aOperacion(f) : null;
    }
    const fin = async (k: Cierre) => { const s = await cerrar(c, q, op, k); await c.query("COMMIT"); return s; };

    // 3 · ¿Sigue siendo enviable? Si no, NO se envía y la fila se neutraliza.
    const neutral = motivoNeutralizar(op, q, vin);
    if (neutral) {
      return fin({ status: "CANCELLED", errorCode: "tc_op_neutralizada", errorMessage: neutral, evento: "cola.neutralizada", detalle: neutral });
    }
    op = op as Operacion;
    // 4 · Llaves y despliegue, otra vez: entre encolar y enviar pueden haber cambiado.
    if (!envioTipoActivo(op.tipo)) {
      return fin({ status: "RETRY_PENDING", errorCode: "tc_write_disabled", errorMessage: "Sincronización desactivada", evento: "cola.espera_llave" });
    }
    if (!empresaEnAlcance(op.tcEmpresaId)) {
      return fin({ status: "FAILED", errorCode: "tc_out_of_scope", errorMessage: "Empresa fuera del despliegue", evento: "cola.empresa_fuera" });
    }
    // 5 · Una sola en vuelo por rueda, y en orden de secuencia.
    const otra = await ruedaOcupada(c, op);
    if (otra) {
      return fin({ status: "RETRY_PENDING", errorCode: "tc_rueda_ocupada", errorMessage: `Espera a la operación ${otra} de la misma rueda`,
        evento: "cola.espera_rueda", detalle: "EN_COLA" });
    }
    const reintento = async (codigo: string, motivo: string, respuesta?: Record<string, unknown> | null) => {
      const intentos = Number(q.retry_count ?? 0) + 1;
      if (intentos >= MAX_INTENTOS) {
        return fin({ status: "FAILED", errorCode: "tc_max_reintentos", errorMessage: `Sin conseguirlo tras ${intentos} intentos: ${motivo}`,
          incrementRetry: true, evento: "cola.tope_reintentos", respuesta });
      }
      return fin({ status: "RETRY_PENDING", errorCode: codigo, errorMessage: motivo, incrementRetry: true, evento: "cola.reintento", respuesta });
    };
    const previo = (typeof q.response_payload === "string" ? JSON.parse(q.response_payload) : q.response_payload) ?? {};

    // 6 · Un intento anterior murió a medias: primero, ¿llegó a TC? (la reparación lo resuelve ella con su incidencia).
    if (q.error_code === "tc_recuperada" && op.tipo !== "REPARACION") {
      const ev = await evidencia(op, previo, d);
      if (ev.v === "APLICADA") {
        return fin({ status: "COMPLETED", responsePayload: { recuperada: ev.motivo }, evento: "cola.ya_aplicada", respuesta: { ok: true, evidencia: ev.motivo } });
      }
      if (ev.v !== "NO_APLICADA") {
        return fin({ status: "MANUAL_REVIEW", errorCode: "tc_unknown_result", errorMessage: `Intento anterior incierto: ${ev.motivo}`, evento: "cola.incierta" });
      }
    }

    // 7 · Testigo de montaje contra TC (D9).
    let lectura: LecturaTc | null;
    try {
      lectura = await d.leerRueda(op);
    } catch (e) {
      return reintento("tc_unavailable", (e as Error)?.message ?? "TyreControl no responde");
    }
    const t = comprobarTestigo(op.montajeEsperado, lectura?.montajeActualId ?? null);
    if (lectura && lectura.posicionId === op.posicionId && !t.ok && op.tipo !== "REPARACION") {
      // ¿Lo cambió un intento anterior NUESTRO cuya respuesta se perdió? Si TC tiene
      // la aplicación de esta correlación, ya está hecho (y entero): no es conflicto.
      let apl: Record<string, unknown> | null;
      try { apl = await d.leerAplicacion(op); } catch (e) { return reintento("tc_unavailable", (e as Error)?.message ?? "TyreControl no responde"); }
      if (apl) {
        return fin({ status: "COMPLETED", responsePayload: { recuperada: "aplicacion_registrada" }, evento: "cola.ya_aplicada",
          respuesta: { ok: true, evidencia: "aplicacion_registrada" } });
      }
    }
    if (!lectura || lectura.posicionId !== op.posicionId || !t.ok) {
      const motivo = !lectura ? "vehiculo_no_encontrado" : lectura.posicionId !== op.posicionId ? "posicion_cambiada" : (t as { motivo: string }).motivo;
      return fin({ status: "FAILED", errorCode: "tc_montaje_cambiado", errorMessage: motivo, evento: "cola.conflicto_testigo" });
    }

    // 8 · Lo que se manda, con TC recién leído.
    const envio = construirEnvio(op, { kmTc: lectura.kmTc });
    if (!envio.ok) {
      const k = envio as { codigo: string; motivo: string };
      return fin({ status: "FAILED", errorCode: k.codigo, errorMessage: k.motivo, evento: "cola.no_enviable" });
    }

    // 9 · Envío, por la puerta del conector.
    const r = await enviar(op, q, envio as EnvioOk, d, async (incidenciaId) => {
      // Se apunta nada más existir, en la MISMA transacción (la fila está bloqueada por nosotros).
      await c.query(`UPDATE integration_operations SET response_payload = COALESCE(response_payload, '{}'::jsonb) || jsonb_build_object('incidenciaId', $2::text) WHERE id = $1`,
        [q.id, incidenciaId]);
    });
    const respuesta = r.respuesta ?? null;
    switch (r.estado) {
      case "COMPLETED":
        return fin({ status: "COMPLETED", evento: "cola.enviada", respuesta,
          responsePayload: { operacionTcId: r.operacionTcId, incidenciaId: r.incidenciaId, pasosHechos: r.pasosHechos ?? null } });
      case "CONFLICT":
        return fin({ status: "FAILED", errorCode: "tc_conflict", errorMessage: r.motivo, evento: "cola.conflicto_tc", respuesta });
      case "MANUAL_REVIEW":
        return fin({ status: "MANUAL_REVIEW", errorCode: "tc_unknown_result", errorMessage: r.motivo, evento: "cola.revision_manual", respuesta,
          responsePayload: { incidenciaId: r.incidenciaId, pasosHechos: r.pasosHechos ?? null }, detalle: r.pasosHechos ? "PARCIAL" : undefined });
      case "RETRY":
        if (r.codigo === "tc_write_disabled") {
          return fin({ status: "RETRY_PENDING", errorCode: r.codigo, errorMessage: r.motivo, evento: "cola.espera_llave", respuesta });
        }
        return reintento(r.codigo, r.motivo, respuesta);
      default: {
        const codigo = (r as { codigo: string }).codigo;
        return fin({ status: "FAILED", errorCode: codigo, errorMessage: (r as { motivo: string }).motivo,
          evento: codigo === CODIGO_REVISION_IDENTIDAD ? "cola.revision_identidad" : "cola.fallida", respuesta });
      }
    }
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    console.error("[TC ruedas] worker:", (e as Error)?.message);
    // No se sabe hasta dónde llegó: el siguiente intento busca evidencia antes de escribir.
    await db.query(
      `UPDATE integration_operations
          SET status = CASE WHEN retry_count + 1 >= $3 THEN 'MANUAL_REVIEW' ELSE 'RETRY_PENDING' END,
              error_code = 'tc_recuperada', error_message = $4, retry_count = retry_count + 1, updated_at_ms = $5
        WHERE id = $1 AND status = 'PROCESSING' AND updated_at_ms = $2`,
      [reclamada.id, reclamada.updated_at_ms, MAX_INTENTOS, String((e as Error)?.message ?? e).slice(0, 300), Date.now()]).catch(() => {});
    return "ERROR";
  } finally {
    c.release();
  }
}

/* ── Relectura (D10): CONFIRMADA solo si TC lo tiene ─────────────────────── */

/**
 * Relee en TC las operaciones ENVIADAS y las marca CONFIRMADA (está),
 * ERROR `NO_REGISTRADA` (TC no lo tiene) o CONFLICTO `PARCIAL` (a medias). Si
 * no se puede saber, espera y vuelve a mirar (con backoff) hasta MAX_RELECTURAS.
 * Solo lee TC. Si marcarla como no registrada chocase con la operación
 * siguiente de la misma rueda (índice de vivas), se queda ENVIADA y se abre
 * una rectificación para la oficina.
 */
export async function releerEnviadas(limite = 20, dd: DepsCola = {}): Promise<{ confirmadas: number; otras: number }> {
  const d = deps(dd);
  const out = { confirmadas: 0, otras: 0 };
  const ahora = Date.now();
  const cand = await db.query(
    `SELECT o.id FROM asistencia_tc_operaciones o LEFT JOIN asistencia_tc_op_sync s ON s.operacion_id = o.id
      WHERE o.estado = 'VALIDADA' AND o.estado_sync = 'ENVIADA'
        AND COALESCE(s.relectura_intentos, 0) < $1 AND COALESCE(s.relectura_at_ms, 0) <= $2
      ORDER BY COALESCE(s.relectura_at_ms, 0), o.id LIMIT $3`, [MAX_RELECTURAS, ahora, limite]);
  for (const { id } of cand.rows) {
    try {
      const r = await enTransaccion(async (c) => {
        const f = (await c.query(`SELECT * FROM asistencia_tc_operaciones WHERE id = $1 AND estado_sync = 'ENVIADA' FOR UPDATE SKIP LOCKED`, [id])).rows[0];
        if (!f) return null;
        const op = aOperacion(f);
        const q = op.integrationOperationId
          ? (await c.query(`SELECT id, correlation_id, response_payload FROM integration_operations WHERE id = $1`, [op.integrationOperationId])).rows[0] : null;
        const resp = (typeof q?.response_payload === "string" ? JSON.parse(q.response_payload) : q?.response_payload) ?? {};
        const s = (await c.query(`SELECT relectura_intentos FROM asistencia_tc_op_sync WHERE operacion_id = $1`, [op.id])).rows[0];
        const n = Number(s?.relectura_intentos ?? 0) + 1;
        const ev = await evidencia(op, resp, d);
        const marca = async (confirmado: boolean) => c.query(
          `INSERT INTO asistencia_tc_op_sync (operacion_id, relectura_intentos, relectura_at_ms, confirmado_at_ms) VALUES ($1, $2, $3, $4)
           ON CONFLICT (operacion_id) DO UPDATE SET relectura_intentos = $2, relectura_at_ms = $3, confirmado_at_ms = COALESCE($4, asistencia_tc_op_sync.confirmado_at_ms)`,
          [op.id, n, Date.now() + esperaTrasIntentos(n), confirmado ? Date.now() : null]);
        const ev_ = { op, evento: "", antes: "ENVIADA" as EstadoSync, intento: n, integrationOperationId: op.integrationOperationId, respuesta: { evidencia: ev.motivo } };
        if (ev.v === "APLICADA") {
          await ponerSync(c, op, "CONFIRMADA", null);
          await marca(true);
          await registrarEvento(c, { ...ev_, evento: "relectura.confirmada", despues: "CONFIRMADA" });
          return "CONFIRMADA";
        }
        if (ev.v === "AMBIGUA" && n < MAX_RELECTURAS) {
          await marca(false);
          await registrarEvento(c, { ...ev_, evento: "relectura.sin_decidir", despues: "ENVIADA", detalle: ev.motivo });
          return "ENVIADA";
        }
        const hacia: EstadoSync = ev.v === "PARCIAL" ? "CONFLICTO" : "ERROR";
        const detalle = ev.v === "PARCIAL" ? "PARCIAL" : ev.v === "NO_APLICADA" ? "NO_REGISTRADA" : "REVISION_MANUAL";
        await marca(false);
        await c.query("SAVEPOINT relectura");
        try {
          await ponerSync(c, op, hacia, detalle);
          await c.query("RELEASE SAVEPOINT relectura");
          await registrarEvento(c, { ...ev_, evento: "relectura.no_confirmada", despues: hacia, detalle: `${detalle}:${ev.motivo}` });
          return hacia;
        } catch (e) {
          if ((e as { code?: string })?.code !== "23505") throw e;
          // Ya hay otra viva en la rueda: no se la pisa. Queda ENVIADA y lo decide la oficina.
          await c.query("ROLLBACK TO SAVEPOINT relectura");
          await c.query(`UPDATE asistencia_tc_operaciones SET sync_detalle = $2, updated_at_ms = $3 WHERE id = $1`, [op.id, detalle, Date.now()]);
          await crearRectificacion(c, op, "no_confirmada", { evidencia: ev.motivo, detalle });
          await registrarEvento(c, { ...ev_, evento: "relectura.no_confirmada", despues: "ENVIADA", detalle: `${detalle}:rectificacion` });
          return "ENVIADA";
        }
      });
      if (r === "CONFIRMADA") out.confirmadas++; else if (r) out.otras++;
    } catch (e) {
      console.error("[TC ruedas] relectura:", (e as Error)?.message);
    }
  }
  return out;
}

/* ── Rectificación: lo enviado no se toca ────────────────────────────────── */

/** Crea (si no existe) la rectificación PENDIENTE de una operación ya enviada. No envía nada ni cambia la operación. */
export async function crearRectificacion(c: Ejecutor, op: Operacion, motivo: "vehiculo_cambiado" | "no_confirmada",
  contexto: Record<string, unknown> = {}, autor: Autor = SISTEMA): Promise<boolean> {
  const q = op.integrationOperationId
    ? (await c.query(`SELECT id, status, completed_at_ms, response_payload FROM integration_operations WHERE id = $1`, [op.integrationOperationId])).rows[0] : null;
  const resp = (typeof q?.response_payload === "string" ? JSON.parse(q.response_payload) : q?.response_payload) ?? {};
  const enviado = {
    tipo: op.tipo, rol: op.rol, codigoPosicion: op.codigoPosicion, secuencia: op.secuencia, posicionId: op.posicionId,
    tcVehiculoId: op.tcVehiculoId, tcEmpresaId: op.tcEmpresaId, montajeEsperado: op.montajeEsperado, neumaticoEsperado: op.neumaticoEsperado,
    correlationId: op.correlationId, integrationOperationId: op.integrationOperationId, estadoSync: op.estadoSync,
    colaEstado: q?.status ?? null, enviadoAtMs: q?.completed_at_ms == null ? null : Number(q.completed_at_ms),
    respuestaTc: { operacionTcId: resp.operacionTcId ?? null, incidenciaId: resp.incidenciaId ?? null },
  };
  const r = await c.query(
    `INSERT INTO asistencia_tc_rectificaciones (operacion_id, assistance_id, rol, motivo, enviado, contexto, creada_por, creada_at_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (operacion_id, motivo) DO NOTHING RETURNING id`,
    [op.id, op.assistanceId, op.rol, motivo, JSON.stringify(enviado), JSON.stringify(contexto), autor.nombre, Date.now()]);
  if (!r.rows.length) return false;
  await registrarEvento(c, { op, autor, evento: "rectificacion.pendiente", antes: op.estadoSync, despues: op.estadoSync, detalle: motivo });
  return true;
}

/**
 * Oyente de `alCambiarVehiculo`, DESPUÉS del de la unidad 1 (que marca
 * `requiere_rectificacion`), en la misma transacción del cambio de vínculo.
 */
export async function rectificarPorCambioDeVehiculo(c: Ejecutor, cambio: CambioVehiculo): Promise<void> {
  if (!colaRuedasEncendida()) return;
  const r = await c.query(
    `SELECT * FROM asistencia_tc_operaciones WHERE assistance_id = $1 AND rol = $2 AND requiere_rectificacion ORDER BY id`,
    [cambio.assistanceId, cambio.rol]);
  for (const f of r.rows) {
    await crearRectificacion(c, aOperacion(f), "vehiculo_cambiado",
      { tcVehiculoNuevo: cambio.nuevo, tcVehiculoAnterior: cambio.anterior, motivoCambio: cambio.motivo },
      { nombre: cambio.porQuien, userId: cambio.userId });
  }
}

/** Red de seguridad del worker: toda operación marcada `requiere_rectificacion` tiene su rectificación. */
export async function crearRectificacionesPendientes(limite = 100): Promise<number> {
  const r = await db.query(
    `SELECT o.* FROM asistencia_tc_operaciones o
      WHERE o.requiere_rectificacion
        AND NOT EXISTS (SELECT 1 FROM asistencia_tc_rectificaciones x WHERE x.operacion_id = o.id AND x.motivo = 'vehiculo_cambiado')
      ORDER BY o.id LIMIT $1`, [limite]);
  let n = 0;
  for (const f of r.rows) if (await enTransaccion((c) => crearRectificacion(c, aOperacion(f), "vehiculo_cambiado"))) n++;
  return n;
}

export type Rectificacion = {
  id: number; operacionId: number; rol: Rol; motivo: string; estado: string; enviado: Record<string, unknown>;
  contexto: Record<string, unknown>; creadaPor: string; creadaAtMs: number; resueltaPor: string | null; resueltaAtMs: number | null; resolucion: string | null;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fila cruda de pg
const aRect = (x: any): Rectificacion => ({
  id: Number(x.id), operacionId: Number(x.operacion_id), rol: x.rol, motivo: x.motivo, estado: x.estado, enviado: x.enviado, contexto: x.contexto,
  creadaPor: x.creada_por, creadaAtMs: Number(x.creada_at_ms), resueltaPor: x.resuelta_por,
  resueltaAtMs: x.resuelta_at_ms == null ? null : Number(x.resuelta_at_ms), resolucion: x.resolucion,
});

export async function listarRectificaciones(assistanceId: number): Promise<Rectificacion[]> {
  const r = await db.query(`SELECT * FROM asistencia_tc_rectificaciones WHERE assistance_id = $1 ORDER BY id`, [assistanceId]);
  return r.rows.map(aRect);
}

/**
 * La oficina decide: RESUELTA (se rectificó a mano en TC, o no hacía falta)
 * o DESCARTADA. Solo anota; no envía nada ni cambia la operación.
 */
export async function resolverRectificacion(p: { assistanceId: number; id: number; decision: unknown; nota: unknown; autor: Autor }): Promise<Rectificacion | null> {
  const decision = p.decision === "RESUELTA" || p.decision === "DESCARTADA" ? p.decision : null;
  const nota = String(p.nota ?? "").trim().slice(0, 500);
  if (!decision || !nota) return null;
  return enTransaccion(async (c) => {
    const u = await c.query(
      `UPDATE asistencia_tc_rectificaciones SET estado = $3, resolucion = $4, resuelta_por = $5, resuelta_user_id = $6, resuelta_at_ms = $7
        WHERE id = $1 AND assistance_id = $2 AND estado = 'PENDIENTE' RETURNING *`,
      [p.id, p.assistanceId, decision, nota, p.autor.nombre, p.autor.userId, Date.now()]);
    if (!u.rows[0]) return null;
    const x = aRect(u.rows[0]);
    await registrarEvento(c, { op: { id: x.operacionId, assistanceId: p.assistanceId }, autor: p.autor, evento: `rectificacion.${decision.toLowerCase()}`, detalle: x.motivo });
    return x;
  });
}

/* ── Reintento a mano ────────────────────────────────────────────────────── */

/**
 * Vuelve a poner en la cola una operación en ERROR (falló, tope de intentos o
 * revisión manual). Repite TODAS las comprobaciones al procesar. Lo incierto
 * (revisión manual) se marca para que antes busque evidencia. CONFLICTO no:
 * hay que volver a validar.
 */
export async function reintentarOperacion(p: { opId: number; assistanceId: number; autor: Autor }): Promise<{ ok: boolean; motivo?: string }> {
  return enTransaccion(async (c) => {
    const f = (await c.query(`SELECT * FROM asistencia_tc_operaciones WHERE id = $1 AND assistance_id = $2 FOR UPDATE`, [p.opId, p.assistanceId])).rows[0];
    if (!f) return { ok: false, motivo: "operacion_no_encontrada" };
    const op = aOperacion(f);
    if (op.estado !== "VALIDADA" || op.estadoSync !== "ERROR" || !op.integrationOperationId) return { ok: false, motivo: "no_reintentable" };
    const q = (await c.query(`SELECT * FROM integration_operations WHERE id = $1 FOR UPDATE`, [op.integrationOperationId])).rows[0];
    if (!q || !["FAILED", "MANUAL_REVIEW", "RETRY_PENDING"].includes(q.status)) return { ok: false, motivo: "no_reintentable" };
    const incierta = q.status === "MANUAL_REVIEW" || q.error_code === "tc_recuperada";
    await c.query(
      `UPDATE integration_operations SET status = 'RECEIVED', retry_count = 0, error_code = $2, error_message = $3, completed_at_ms = NULL, updated_at_ms = $4
        WHERE id = $1`, [q.id, incierta ? "tc_recuperada" : null, incierta ? "Reintento manual de un resultado incierto" : null, Date.now()]);
    await ponerSync(c, op, "PENDIENTE", "EN_COLA");
    await logCola(c, q, "Reintento manual", "info", "RECEIVED");
    await registrarEvento(c, { op, autor: p.autor, evento: "cola.reintento_manual", antes: op.estadoSync, despues: "PENDIENTE", integrationOperationId: Number(q.id) });
    return { ok: true };
  });
}

/* ── Historial y resumen ─────────────────────────────────────────────────── */

/** Claves de la auditoría humana que se enseñan: nada de datos del neumático ni observaciones. */
const CLAVES_AUDITORIA = ["motivo", "estadoAnterior", "syncAnterior", "version", "estadoSync", "porQuien"];

export type EntradaHistorial = {
  momentoMs: number; origen: "sincronizacion" | "auditoria"; evento: string; quien: string | null;
  estadoSyncAntes?: string | null; estadoSyncDespues?: string | null; detalle?: unknown; intento?: number | null;
  integrationOperationId?: number | null; respuesta?: unknown;
};

export async function historialOperacion(opId: number): Promise<EntradaHistorial[]> {
  const ev = (await db.query(`SELECT * FROM asistencia_tc_op_eventos WHERE operacion_id = $1 ORDER BY id`, [opId])).rows.map((x): EntradaHistorial => ({
    momentoMs: Number(x.momento_ms), origen: "sincronizacion", evento: x.evento, quien: x.quien, estadoSyncAntes: x.estado_sync_antes,
    estadoSyncDespues: x.estado_sync_despues, detalle: x.detalle, intento: x.intento, integrationOperationId: x.integration_operation_id,
    respuesta: x.respuesta,
  }));
  const au = (await db.query(
    `SELECT accion, detalle, created_at FROM app_auditoria WHERE entidad = 'roadside_assistance_tc_op' AND entidad_id = $1 ORDER BY id`,
    [String(opId)]).catch(() => ({ rows: [] }))).rows.map((x): EntradaHistorial => {
    const det = (x.detalle ?? {}) as Record<string, unknown>;
    return {
      momentoMs: new Date(x.created_at).getTime(), origen: "auditoria", evento: x.accion, quien: (det.porQuien as string) ?? null,
      detalle: Object.fromEntries(Object.entries(det).filter(([k]) => CLAVES_AUDITORIA.includes(k) && k !== "porQuien")),
    };
  });
  return [...au, ...ev].sort((a, b) => a.momentoMs - b.momentoMs);
}

/** La fecha más reciente de las que haya (ms); null si no hay ninguna. */
function ultimoCambio(...xs: unknown[]): number | null {
  const ns = xs.map((x) => (x == null ? NaN : Number(x))).filter((n) => Number.isFinite(n) && n > 0);
  return ns.length ? Math.max(...ns) : null;
}

export async function resumenSincronizacion(assistanceId: number, ve: (op: Operacion) => boolean): Promise<{
  porEstadoSync: Record<string, number>;
  operaciones: { id: number; tipo: string; rol: string; codigoPosicion: string; secuencia: number; estado: string; estadoSync: string | null;
    syncDetalle: string | null; requiereRectificacion: boolean; intentos: number | null; colaEstado: string | null;
    enviadoAtMs: number | null; confirmadoAtMs: number | null; ultimoEvento: { evento: string; momentoMs: number } | null;
    /** F2-8: fecha del último cambio de la operación (la mayor entre la operación y su fila de cola). */
    updatedAtMs: number | null;
    /** F2-8: por qué falló o se paró el envío (código y mensaje de la cola, recortado). Sin datos del neumático. */
    errorCodigo: string | null; errorMensaje: string | null;
    /** F2-8: si con las llaves de AHORA esta operación se escribiría de verdad en TC (si no, queda en simulacro). */
    escrituraActiva: boolean }[];
  rectificacionesPendientes: number;
}> {
  const r = await db.query(
    `SELECT o.*, q.status AS cola_estado, q.retry_count AS cola_intentos, q.error_code AS cola_error_codigo,
            q.error_message AS cola_error_mensaje, q.updated_at_ms AS cola_updated_at_ms, s.enviado_at_ms, s.confirmado_at_ms,
            (SELECT row_to_json(e) FROM (SELECT evento, momento_ms FROM asistencia_tc_op_eventos WHERE operacion_id = o.id ORDER BY id DESC LIMIT 1) e) AS ultimo
       FROM asistencia_tc_operaciones o
       LEFT JOIN integration_operations q ON q.id = o.integration_operation_id
       LEFT JOIN asistencia_tc_op_sync s ON s.operacion_id = o.id
      WHERE o.assistance_id = $1 ORDER BY o.id`, [assistanceId]);
  const porEstadoSync: Record<string, number> = {};
  const operaciones = [];
  const visibles = new Set<number>();
  for (const x of r.rows) {
    const op = aOperacion(x);
    if (!ve(op)) continue;
    visibles.add(op.id);
    const k = op.estadoSync ?? "SIN_SYNC";
    porEstadoSync[k] = (porEstadoSync[k] ?? 0) + 1;
    operaciones.push({
      id: op.id, tipo: op.tipo, rol: op.rol, codigoPosicion: op.codigoPosicion, secuencia: op.secuencia, estado: op.estado,
      estadoSync: op.estadoSync, syncDetalle: op.syncDetalle, requiereRectificacion: op.requiereRectificacion,
      intentos: x.cola_intentos == null ? null : Number(x.cola_intentos), colaEstado: x.cola_estado ?? null,
      enviadoAtMs: x.enviado_at_ms == null ? null : Number(x.enviado_at_ms), confirmadoAtMs: x.confirmado_at_ms == null ? null : Number(x.confirmado_at_ms),
      ultimoEvento: x.ultimo ? { evento: x.ultimo.evento, momentoMs: Number(x.ultimo.momento_ms) } : null,
      updatedAtMs: ultimoCambio(x.updated_at_ms, x.cola_updated_at_ms, x.ultimo?.momento_ms),
      errorCodigo: x.cola_error_codigo ?? null,
      errorMensaje: x.cola_error_mensaje == null ? null : String(x.cola_error_mensaje).slice(0, 200),
      escrituraActiva: estadoSyncAlValidar(op) === "PENDIENTE",
    });
  }
  const rect = (await db.query(`SELECT operacion_id FROM asistencia_tc_rectificaciones WHERE assistance_id = $1 AND estado = 'PENDIENTE'`, [assistanceId])).rows;
  return { porEstadoSync, operaciones, rectificacionesPendientes: rect.filter((x) => visibles.has(Number(x.operacion_id))).length };
}

/* ── Ciclo del worker ────────────────────────────────────────────────────── */

let enCurso = false;

/**
 * Un ciclo: rectificaciones pendientes, encolado de lo validado en PENDIENTE,
 * huérfanas, envío de hasta `limite` y relectura de lo enviado. Con la cola
 * apagada no hace nada. Sin llaves de escritura solo relee y rectifica.
 */
export async function cicloRuedas(limite = 5, dd: DepsCola = {}): Promise<{ encoladas: number; procesadas: number; confirmadas: number }> {
  const out = { encoladas: 0, procesadas: 0, confirmadas: 0 };
  if (!colaRuedasEncendida()) return out;
  await crearRectificacionesPendientes().catch((e) => console.error("[TC ruedas] rectificaciones:", e?.message));
  const tipos = tiposColaActivos();
  if (tipos.length) {
    out.encoladas = await encolarValidadasPendientes().catch(() => 0);
    await recuperarHuerfanasDeCola({ tipos: TIPOS_COLA_RUEDAS, fuente: FUENTE_RUEDAS }).catch((e) => console.error("[TC ruedas] recuperador:", e?.message));
    for (let i = 0; i < limite; i++) {
      const q = await reclamarDeCola({ tipos, fuente: FUENTE_RUEDAS });
      if (!q) break;
      await procesarOperacionCola(q, dd);
      out.procesadas++;
    }
  }
  out.confirmadas = (await releerEnviadas(20, dd).catch(() => ({ confirmadas: 0 }))).confirmadas;
  return out;
}

/** Arranca el worker (cada minuto). Solo con `TC_RUEDAS_COLA=1`. */
export function arrancarColaRuedas(intervaloMs = 60_000): ReturnType<typeof setInterval> | null {
  if (!colaRuedasEncendida()) return null;
  return setInterval(() => {
    if (enCurso) return;
    enCurso = true;
    void cicloRuedas().catch((e) => console.error("[TC ruedas] ciclo:", e?.message)).finally(() => { enCurso = false; });
  }, intervaloMs);
}
