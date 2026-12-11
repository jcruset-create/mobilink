/**
 * Cola de sincronización con TyreControl.
 *
 * ── Por qué una cola y no una llamada ───────────────────────────────────────
 *
 * El técnico cierra la asistencia y se va. Si el cierre esperase a TyreControl,
 * un corte de red dejaría al técnico mirando una rueda que no gira. Así que el
 * cierre solo ENCOLA, y quien habla con TC es el worker, después.
 *
 * Se reutiliza `integration_operations` del Integration Hub —con sus estados,
 * su contador de intentos y su registro— en vez de estrenar otra cola. El
 * worker genérico del Hub no toca los tipos `TC_*` (ver IntegrationWorker).
 *
 * ── Idempotencia: tres barreras ────────────────────────────────────────────
 *
 * La correlación se construye del hecho: `assist:1234:tc:repair:E2_IZQ_EXT`.
 * La parte `assist:1234` es la identidad canónica de la intervención
 * (`identidadIntervencion.ts`): una asistencia de Central enlazada a Assist
 * resuelve a la misma clave, así que la misma rueda no se encola dos veces
 * aunque la cierren los dos productos.
 *
 *  1. Comprobación previa: si ya hay una operación con esa correlación (viva,
 *     completada o fallida) no se encola otra.
 *  2. Esa comprobación y el INSERT van en una transacción con un cerrojo
 *     consultivo por correlación: dos cierres simultáneos no pueden pasar los
 *     dos la comprobación.
 *  3. Y si aun así llegasen dos, el índice único parcial
 *     `ihop_tc_correlacion_unica` lo impide en la propia base. Solo deja una
 *     fila no cancelada por (tipo, correlación), INCLUIDAS las completadas: lo
 *     ya sincronizado no se puede volver a encolar nunca.
 *
 * ── Reintentos ─────────────────────────────────────────────────────────────
 *
 *  · Backoff exponencial por intento: 1, 2, 4, 8… minutos, con un techo de 60.
 *  · Máximo de MAX_INTENTOS: después, FAILED con `tc_max_reintentos`.
 *  · Operaciones huérfanas: una que se quede en PROCESSING más de LEASE_MS (el
 *    proceso murió a mitad) vuelve a la cola marcada `tc_recuperada`. Como no
 *    se sabe hasta dónde llegó, el servicio busca la evidencia antes de
 *    escribir, y en el camino de taller, donde no hay evidencia posible, la
 *    deriva a una persona.
 *
 * ── Atomicidad ─────────────────────────────────────────────────────────────
 *
 * El cierre de una operación (su estado) y la anotación en la asistencia van
 * en la misma transacción. Y solo se escribe si la operación sigue siendo
 * NUESTRA: estado PROCESSING y el mismo sello `updated_at_ms` que dejó el
 * claim. Si mientras tanto la rescató el recuperador, este intento no pisa
 * nada.
 */

import type { PoolClient } from "pg";
import db from "../db.ts";
import { appendLog } from "../integration-hub/infrastructure/repositories.ts";
import { ejecutarReparacion, situacionDePosicion, type PlanReparacion } from "./reparacionServicio.ts";
import { empresaEnAlcance, sincronizacionReparacionActiva } from "./reparacion.ts";
import { identidadAssist } from "./identidadIntervencion.ts";

const TIPO = "TC_TYRE_REPAIR";
const TENANT = "assist";

/**
 * Fase 2 · unidad 6: las operaciones de ruedas (`asistencia_tc_operaciones`)
 * van a esta misma tabla y con los mismos tipos `TC_TYRE_*`, pero con su propio
 * `source_system`. El worker de Fase 0 NO las toca (su payload es otro) y el de
 * ruedas solo toca las suyas.
 */
export const FUENTE_RUEDAS = "assist-ruedas";

/**
 * Qué filas mira un worker: los tipos y, o bien SOLO una fuente, o bien todas
 * MENOS una. Fase 0 = `{tipos:[TC_TYRE_REPAIR], excluirFuente: FUENTE_RUEDAS}`.
 */
export type FiltroCola = { tipos: string[]; fuente?: string; excluirFuente?: string };
const FILTRO_FASE0: FiltroCola = { tipos: [TIPO], excluirFuente: FUENTE_RUEDAS };

/** Condición SQL del filtro a partir del parámetro `$n` (tipos) y `$n+1` (fuente). */
function condicionFiltro(f: FiltroCola, n: number): { sql: string; valores: unknown[] } {
  if (f.fuente != null) return { sql: `operation_type = ANY($${n}::text[]) AND source_system = $${n + 1}`, valores: [f.tipos, f.fuente] };
  return { sql: `operation_type = ANY($${n}::text[]) AND source_system IS DISTINCT FROM $${n + 1}`, valores: [f.tipos, f.excluirFuente ?? null] };
}

/** Intentos automáticos antes de rendirse. */
export const MAX_INTENTOS = 10;
/** Espera tras el primer fallo; se dobla en cada intento. */
export const BACKOFF_BASE_MS = 60_000;
/** Techo de la espera. */
export const BACKOFF_MAX_MS = 60 * 60_000;
/** Una operación en PROCESSING más tiempo que esto se considera huérfana. */
export const LEASE_MS = 10 * 60_000;

/**
 * Espera mínima de una operación en RETRY_PENDING antes de volver a cogerla,
 * tras `intentos` fallos. Es la MISMA fórmula que usa el claim en SQL. Con 0
 * intentos (la que espera porque la llave está apagada o la empresa fuera)
 * también hay un minuto: así no da vueltas en cada ciclo. Pura.
 */
export function esperaTrasIntentos(intentos: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(intentos - 1, 0), BACKOFF_MAX_MS);
}

/** `assist:1234:tc:repair:E2_IZQ_EXT`. Distingue cada rueda de la asistencia. */
export function correlacionReparacion(assistanceId: number | string, refRueda: string): string {
  return correlacionDeIntervencion(identidadAssist(assistanceId), refRueda);
}

/** Igual, a partir de la identidad ya resuelta (`assist:…` o `central:…`). */
export function correlacionDeIntervencion(identidad: string, refRueda: string): string {
  const ref = String(refRueda ?? "").trim();
  if (!ref) throw new Error("Falta la referencia de la rueda");
  return `${identidad}:tc:repair:${ref}`;
}

/** Estados en los que una operación sigue viva: no se encola otra igual. */
const VIVAS = ["RECEIVED", "VALIDATING", "PROCESSING", "RETRY_PENDING", "MANUAL_REVIEW"];

/**
 * La operación de esa correlación, si la hay. No filtra por tenant: la
 * unicidad es por (tipo, correlación), venga de donde venga.
 */
export async function operacionExistente(correlationId: string, cliente?: PoolClient) {
  const r = await (cliente ?? db).query(
    `SELECT * FROM integration_operations
      WHERE operation_type = $1 AND correlation_id = $2 AND status <> 'CANCELLED'
      ORDER BY id DESC LIMIT 1`,
    [TIPO, correlationId],
  );
  return r.rows[0] ?? null;
}

export type ResultadoEncolado =
  | { encolada: true; operationId: number; correlationId: string }
  | { encolada: false; motivo: string; correlationId: string };

function motivoSiExiste(status: string): string {
  if (status === "COMPLETED") return "Ya se sincronizó con TyreControl.";
  if (VIVAS.includes(status)) return `Ya hay una sincronización en curso (${status}).`;
  /*
   * FAILED es terminal a propósito: un fallo permanente no se reintenta solo.
   * Alguien tiene que mirarlo y pulsar reintentar, porque si falló por un
   * motivo real, repetirlo automáticamente solo llena el registro.
   */
  return "Falló antes; hay que reintentarla a mano.";
}

/** Transacción con cliente propio. */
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

/**
 * Mete una reparación en la cola.
 *
 * No ejecuta nada. Devuelve por qué no se encoló cuando no se encola, que es
 * información para la oficina y no un fallo.
 */
export async function encolarReparacion(p: {
  assistanceId: number;
  plan: PlanReparacion;
  refRueda: string;
}): Promise<ResultadoEncolado> {
  const correlationId = correlacionReparacion(p.assistanceId, p.refRueda);

  let resultado: ResultadoEncolado;
  try {
    resultado = await enTransaccion(async (c) => {
      // Barrera 2: un cerrojo por correlación, que se suelta al terminar la transacción.
      await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [correlationId]);

      const ya = await operacionExistente(correlationId, c);
      if (ya) return { encolada: false, correlationId, motivo: motivoSiExiste(ya.status) };

      const ts = Date.now();
      const ins = await c.query(
        `INSERT INTO integration_operations
           (tenant_id, connector_key, operation_type, source_system, target_system,
            correlation_id, work_order_id, request_payload, status, retry_count,
            created_at_ms, updated_at_ms)
         VALUES ($1,'tyrecontrol',$2,'assist','tyrecontrol',$3,$4,$5,'RECEIVED',0,$6,$6)
         RETURNING id`,
        [TENANT, TIPO, correlationId, String(p.assistanceId), JSON.stringify(p.plan), ts],
      );
      return { encolada: true, operationId: Number(ins.rows[0].id), correlationId };
    });
  } catch (e: unknown) {
    // Barrera 3: el índice único. Otro proceso la encoló a la vez.
    if ((e as { code?: string })?.code === "23505") {
      const ya = await operacionExistente(correlationId);
      return { encolada: false, correlationId, motivo: motivoSiExiste(ya?.status ?? "RECEIVED") };
    }
    throw e;
  }

  if (resultado.encolada) {
    await appendLog({
      tenantId: TENANT, operationId: resultado.operationId, correlationId,
      level: "info", message: `Reparación encolada para la asistencia ${p.assistanceId}`,
    }).catch(() => {});
  }
  return resultado;
}

/* ── Procesado ───────────────────────────────────────────────────────────── */

/**
 * Toma UNA operación pendiente y la marca como en curso, de forma atómica.
 *
 * El `UPDATE ... RETURNING` con el estado en el WHERE es lo que impide que dos
 * workers cojan la misma: el segundo no encuentra ninguna fila. Solo coge las
 * que ya han cumplido su espera de backoff, y por antigüedad del último
 * movimiento, no por id: una operación que vuelve a la cola no tapa a las demás.
 *
 * El `updated_at_ms` que deja es el SELLO del claim: cerrarla exigirá que siga
 * siendo ese.
 */
export async function reclamarSiguiente(): Promise<any | null> {
  return reclamarDeCola(FILTRO_FASE0);
}

/** `reclamarSiguiente` con el filtro de quien la llama (Fase 0 o ruedas). Mismo claim atómico. */
export async function reclamarDeCola(filtro: FiltroCola): Promise<Record<string, unknown> | null> {
  if (!filtro.tipos.length) return null;
  const ahora = Date.now();
  const f = condicionFiltro(filtro, 4);
  const r = await db.query(
    `UPDATE integration_operations SET status = 'PROCESSING', updated_at_ms = $1
      WHERE id = (
        SELECT id FROM integration_operations
         WHERE ${f.sql}
           AND (status = 'RECEIVED'
                OR (status = 'RETRY_PENDING'
                    AND updated_at_ms + LEAST($2::bigint * power(2, GREATEST(retry_count - 1, 0))::bigint, $3::bigint)
                        <= $1))
         ORDER BY updated_at_ms, id LIMIT 1
         FOR UPDATE SKIP LOCKED
      )
      RETURNING *`,
    [ahora, BACKOFF_BASE_MS, BACKOFF_MAX_MS, ...f.valores],
  );
  return r.rows[0] ?? null;
}

/**
 * Devuelve a la cola las operaciones huérfanas: las que llevan en PROCESSING
 * más de LEASE_MS porque el proceso que las tenía murió a mitad.
 *
 * Quedan marcadas `tc_recuperada`: el siguiente intento sabe que el anterior
 * pudo llegar a escribir y actúa con cuidado. Cuenta como un intento.
 */
export async function recuperarHuerfanas(): Promise<number> {
  return recuperarHuerfanasDeCola(FILTRO_FASE0);
}

/** `recuperarHuerfanas` con el filtro de quien la llama (Fase 0 o ruedas). */
export async function recuperarHuerfanasDeCola(filtro: FiltroCola): Promise<number> {
  if (!filtro.tipos.length) return 0;
  const ahora = Date.now();
  const f = condicionFiltro(filtro, 3);
  const r = await db.query(
    `UPDATE integration_operations
        SET status = 'RETRY_PENDING', error_code = 'tc_recuperada',
            error_message = 'El intento anterior se interrumpió a mitad',
            retry_count = retry_count + 1, updated_at_ms = $1
      WHERE ${f.sql} AND status = 'PROCESSING' AND updated_at_ms < $2
      RETURNING id, correlation_id`,
    [ahora, ahora - LEASE_MS, ...f.valores],
  );
  for (const op of r.rows) {
    await appendLog({
      tenantId: TENANT, operationId: op.id, correlationId: op.correlation_id, level: "warn",
      status: "RETRY_PENDING", message: "Recuperada: llevaba demasiado tiempo en curso",
    }).catch(() => {});
  }
  return r.rows.length;
}

type Cierre = {
  status: "COMPLETED" | "FAILED" | "MANUAL_REVIEW" | "RETRY_PENDING";
  errorCode?: string | null;
  errorMessage?: string | null;
  responsePayload?: Record<string, unknown>;
  incrementRetry?: boolean;
  /** Anotación en la asistencia, en la MISMA transacción. */
  anotacion?: { estado: string; motivo: string | null; operacionTcId?: string | null; incidenciaId?: string | null };
};

/**
 * Cierra la operación y anota la asistencia, todo o nada, y SOLO si la
 * operación sigue siendo de este intento (mismo sello del claim).
 * Devuelve false si se perdió: otro proceso la rescató mientras tanto.
 */
async function cerrar(op: any, assistanceId: number, c: Cierre): Promise<boolean> {
  return enTransaccion(async (cli) => {
    const ts = Date.now();
    const u = await cli.query(
      `UPDATE integration_operations SET
         status = $3,
         response_payload = COALESCE(response_payload, '{}'::jsonb) || COALESCE($4::jsonb, '{}'::jsonb),
         error_code = $5, error_message = $6,
         retry_count = retry_count + $7,
         completed_at_ms = CASE WHEN $3 IN ('COMPLETED','FAILED','MANUAL_REVIEW') THEN $8 ELSE completed_at_ms END,
         updated_at_ms = $8
       WHERE id = $1 AND status = 'PROCESSING' AND updated_at_ms = $2`,
      [op.id, op.updated_at_ms, c.status,
       c.responsePayload ? JSON.stringify(c.responsePayload) : null,
       c.errorCode ?? null, c.errorMessage ?? null, c.incrementRetry ? 1 : 0, ts],
    );
    if (u.rowCount === 0) return false;

    if (c.anotacion && Number.isFinite(assistanceId)) {
      await cli.query(
        `UPDATE roadside_assistances
            SET "tcSyncEstado" = $2, "tcSyncMotivo" = $3, "tcSyncAtMs" = $4,
                "tcOperacionTcId" = COALESCE($5, "tcOperacionTcId"),
                "tcIncidenciaId" = COALESCE($6, "tcIncidenciaId")
          WHERE id = $1`,
        [assistanceId, c.anotacion.estado, c.anotacion.motivo, ts,
         c.anotacion.operacionTcId ?? null, c.anotacion.incidenciaId ?? null],
      );
    }
    return true;
  });
}

/**
 * Procesa una operación reclamada.
 *
 * Vuelve a leer TyreControl aunque ya se hubiera leído al encolar: entre una
 * cosa y otra pueden haber pasado horas, y el estado de la rueda es justo lo
 * que puede haber cambiado.
 *
 * Devuelve el estado en que queda, o "PERDIDA" si otro proceso la rescató
 * mientras tanto (en ese caso este intento no escribe nada más en la cola).
 */
export async function procesar(op: any): Promise<string> {
  const assistanceId = Number(op.work_order_id);
  const plan: PlanReparacion = typeof op.request_payload === "string"
    ? JSON.parse(op.request_payload) : op.request_payload;
  const respuesta = (typeof op.response_payload === "string"
    ? JSON.parse(op.response_payload) : op.response_payload) ?? {};

  const registrar = (mensaje: string, nivel: "info" | "warn" | "error" = "info") =>
    appendLog({ tenantId: TENANT, operationId: op.id, correlationId: op.correlation_id,
                level: nivel, message: mensaje }).catch(() => {});

  const resultado = async (c: Cierre): Promise<string> => {
    if (await cerrar(op, assistanceId, c)) return c.status;
    await registrar("Este intento perdió la operación (la rescató el recuperador); no se anota nada", "warn");
    return "PERDIDA";
  };

  // Las dos llaves y la lista de despliegue se comprueban aquí también: entre
  // encolar y procesar alguien puede haber apagado el interruptor, y entonces
  // no se escribe. Esperar no cuenta como intento.
  if (!sincronizacionReparacionActiva()) {
    const s = await resultado({ status: "RETRY_PENDING", errorCode: "tc_write_disabled",
                                errorMessage: "Sincronización desactivada" });
    await registrar("Sincronización desactivada: la operación espera");
    return s;
  }
  if (!empresaEnAlcance(plan.tcEmpresaId)) {
    return resultado({ status: "RETRY_PENDING", errorCode: "tc_out_of_scope",
                       errorMessage: "Empresa fuera del despliegue" });
  }

  // La incidencia de un intento anterior es la referencia con la que se puede
  // saber si aquello llegó a ejecutarse. Primero la de ESTA operación (cada
  // rueda tiene la suya); la de la asistencia es la de antes de este cambio.
  let incidenciaPrevia: string | null = respuesta.incidenciaId ?? null;
  if (!incidenciaPrevia) {
    const previa = await db.query(
      `SELECT "tcIncidenciaId" FROM roadside_assistances WHERE id = $1`, [assistanceId]);
    incidenciaPrevia = previa.rows[0]?.tcIncidenciaId ?? plan.incidenciaId ?? null;
  }

  const r = await ejecutarReparacion(
    { ...plan, incidenciaId: incidenciaPrevia },
    {
      intentoPrevioIncierto: op.error_code === "tc_recuperada",
      // Se apunta en la operación nada más existir, antes del RPC que la resuelve.
      alCrearIncidencia: async (incidenciaId) => {
        const u = await db.query(
          `UPDATE integration_operations
              SET response_payload = COALESCE(response_payload, '{}'::jsonb) || jsonb_build_object('incidenciaId', $3::text)
            WHERE id = $1 AND status = 'PROCESSING' AND updated_at_ms = $2`,
          [op.id, op.updated_at_ms, incidenciaId],
        );
        if (u.rowCount === 0) throw new Error("la operación ya no es de este intento");
      },
    },
  );

  switch (r.estado) {
    case "COMPLETED": {
      const s = await resultado({
        status: "COMPLETED",
        responsePayload: { operacionTcId: r.operacionTcId, camino: r.camino, incidenciaId: r.incidenciaId },
        anotacion: { estado: "SINCRONIZADA", motivo: null, operacionTcId: r.operacionTcId, incidenciaId: r.incidenciaId },
      });
      if (s === "COMPLETED") await registrar(`Reparación registrada en TyreControl (${r.camino})`);
      return s;
    }

    case "CONFLICT": {
      // No es un fallo del canal: la realidad cambió. Reintentar no arregla nada.
      const s = await resultado({
        status: "FAILED", errorCode: "tc_conflict", errorMessage: r.motivo,
        anotacion: { estado: "CONFLICTO", motivo: r.motivo },
      });
      await registrar(`Conflicto: ${r.motivo}`, "error");
      return s;
    }

    case "MANUAL_REVIEW": {
      const s = await resultado({
        status: "MANUAL_REVIEW", errorCode: "tc_unknown_result", errorMessage: r.motivo,
        responsePayload: r.incidenciaId ? { incidenciaId: r.incidenciaId } : undefined,
        anotacion: { estado: "REVISION", motivo: r.motivo, incidenciaId: r.incidenciaId },
      });
      await registrar(`Resultado incierto: ${r.motivo}`, "error");
      return s;
    }

    case "RETRY": {
      const intentos = Number(op.retry_count ?? 0) + 1;
      if (intentos >= MAX_INTENTOS) {
        const motivo = `Sin conseguirlo tras ${intentos} intentos: ${r.motivo}`;
        const s = await resultado({
          status: "FAILED", errorCode: "tc_max_reintentos", errorMessage: motivo, incrementRetry: true,
          anotacion: { estado: "ERROR", motivo },
        });
        await registrar(motivo, "error");
        return s;
      }
      return resultado({
        status: "RETRY_PENDING", errorCode: r.codigo, errorMessage: r.motivo, incrementRetry: true,
        anotacion: { estado: "PENDIENTE", motivo: r.motivo },
      });
    }

    default: {
      const s = await resultado({
        status: "FAILED", errorCode: r.codigo, errorMessage: r.motivo,
        anotacion: { estado: "ERROR", motivo: r.motivo },
      });
      await registrar(`Falló: ${r.motivo}`, "error");
      return s;
    }
  }
}

/**
 * Reintento a mano, para lo que quedó en FAILED, en revisión o esperando.
 *
 * Vuelve a pasar por `procesar`, o sea que **repite el read-before-write**. No
 * reenvía el mismo RPC a ciegas: entre el fallo y el reintento la rueda puede
 * haber cambiado otra vez. El claim es atómico: si el worker la tiene en ese
 * momento, no se procesa dos veces. Empieza la cuenta de intentos de cero.
 */
export async function reintentarAMano(correlationId: string): Promise<string> {
  const op = await operacionExistente(correlationId);
  if (!op) throw new Error("No hay ninguna sincronización con esa referencia");
  if (op.status === "COMPLETED") return "COMPLETED";
  if (op.status === "PROCESSING" || op.status === "RECEIVED") return op.status;

  const r = await db.query(
    `UPDATE integration_operations
        SET status = 'PROCESSING', retry_count = 0, updated_at_ms = $2
      WHERE id = $1 AND status IN ('FAILED','MANUAL_REVIEW','RETRY_PENDING')
      RETURNING *`,
    [op.id, Date.now()],
  );
  if (!r.rows.length) return (await operacionExistente(correlationId))?.status ?? op.status;
  await appendLog({ tenantId: TENANT, operationId: op.id, correlationId, level: "info",
                    message: "Reintento manual" }).catch(() => {});
  return procesar(r.rows[0]);
}

/** Un ciclo del worker. Devuelve cuántas ha procesado. */
export async function cicloReparaciones(limite = 5): Promise<number> {
  if (!sincronizacionReparacionActiva()) return 0;
  await recuperarHuerfanas().catch((e) => console.error("[TyreControl] recuperador:", e?.message));
  let hechas = 0;
  for (let i = 0; i < limite; i++) {
    const op = await reclamarSiguiente();
    if (!op) break;
    try {
      await procesar(op);
    } catch (e: any) {
      console.error("[TyreControl] worker:", e?.message);
      // Mismo cierre condicionado: si ya no es nuestra, no se toca.
      await db.query(
        `UPDATE integration_operations
            SET status = CASE WHEN retry_count + 1 >= $4 THEN 'FAILED' ELSE 'RETRY_PENDING' END,
                error_code = CASE WHEN retry_count + 1 >= $4 THEN 'tc_max_reintentos' ELSE 'tc_error' END,
                error_message = $3, retry_count = retry_count + 1, updated_at_ms = $5
          WHERE id = $1 AND status = 'PROCESSING' AND updated_at_ms = $2`,
        [op.id, op.updated_at_ms, String(e?.message ?? e), MAX_INTENTOS, Date.now()],
      ).catch(() => {});
    }
    hechas++;
  }
  return hechas;
}

export { situacionDePosicion };
