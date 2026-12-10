/**
 * Avisos de WhatsApp de Assist · acceso a las tablas.
 *
 * Todo lo que escribe en `assist_notificaciones` pasa por aquí, y cada cambio
 * de estado deja su línea en `assist_notificacion_eventos`.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";
import { caducidadMs, ENVIANDO_ATASCADO_MS, type ModoNotificaciones } from "./config.ts";
import { aplicarCallback, ESTADOS_EN_CURSO, estadoDeTwilio, type EstadoAviso } from "./estados.ts";
import type { TipoAviso } from "./plantillas.ts";

export type Consultor = Pick<PoolClient, "query">;

export type FilaAviso = {
  id: number;
  asistenciaId: number;
  tipo: TipoAviso;
  clave: string;
  modo: "simulado" | "real";
  estado: EstadoAviso;
  motivo: string | null;
  telefonoE164: string | null;
  autorizadoPor: string | null;
  plantillaVar: string;
  contentSid: string | null;
  variables: Record<string, string>;
  urlEstado: string | null;
  sid: string | null;
  errorCode: string | null;
  errorTexto: string | null;
  contradictorio: boolean;
  intentos: number;
  creadaAtMs: number;
  vigenteHastaMs: number;
  proximoIntentoAtMs: number;
  reclamadaAtMs: number | null;
  peticionAtMs: number | null;
  enviadaAtMs: number | null;
  estadoAtMs: number | null;
};

const NUM = ["id", "asistenciaId", "intentos", "creadaAtMs", "vigenteHastaMs", "proximoIntentoAtMs",
  "reclamadaAtMs", "peticionAtMs", "enviadaAtMs", "estadoAtMs"] as const;

export function fila(r: any): FilaAviso {
  const out: any = { ...r };
  for (const k of NUM) out[k] = r[k] == null ? null : Number(r[k]);
  out.variables = typeof r.variables === "string" ? JSON.parse(r.variables) : (r.variables ?? {});
  return out as FilaAviso;
}

export async function anotar(c: Consultor, e: {
  notificacionId?: number | null; sid?: string | null; tipo: string;
  estadoAntes?: string | null; estadoDespues?: string | null; estadoTwilio?: string | null;
  errorCode?: string | null; firmaValida?: boolean | null; aplicado?: boolean; contradictorio?: boolean;
  actor?: string | null; detalle?: unknown; atMs: number;
}): Promise<void> {
  await c.query(
    `INSERT INTO assist_notificacion_eventos
       ("notificacionId", sid, tipo, "estadoAntes", "estadoDespues", "estadoTwilio", "errorCode",
        "firmaValida", aplicado, contradictorio, actor, detalle, "atMs")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [e.notificacionId ?? null, e.sid ?? null, e.tipo, e.estadoAntes ?? null, e.estadoDespues ?? null,
      e.estadoTwilio ?? null, e.errorCode ?? null, e.firmaValida ?? null, e.aplicado ?? false,
      e.contradictorio ?? false, e.actor ?? null, e.detalle == null ? null : JSON.stringify(e.detalle), e.atMs],
  );
}

export type NuevoAviso = {
  asistenciaId: number;
  tipo: TipoAviso;
  clave: string;
  modo: Exclude<ModoNotificaciones, "legado">;
  telefonoE164: string | null;
  autorizadoPor: string | null;
  plantillaVar: string;
  contentSid: string | null;
  variables: Record<string, string> | null;
  urlEstado: string | null;
  /** Si ya se sabe que no puede salir (sin teléfono, sin plantilla…), nace omitido. */
  omitidoPor?: string | null;
  ahoraMs: number;
};

/**
 * Encola un aviso. Si ya hay uno con la misma clave, devuelve ese y no crea
 * otro (`nuevo: false`): es lo que hace idempotente cualquier ruta que lo pida.
 */
export async function encolar(c: Consultor, a: NuevoAviso): Promise<{ aviso: FilaAviso; nuevo: boolean }> {
  const estado: EstadoAviso = a.omitidoPor ? "omitida" : "pendiente";
  const ins = await c.query(
    `INSERT INTO assist_notificaciones
       ("asistenciaId", tipo, clave, modo, estado, motivo, "telefonoE164", "autorizadoPor",
        "plantillaVar", "contentSid", variables, "urlEstado", "creadaAtMs", "vigenteHastaMs",
        "proximoIntentoAtMs", "estadoAtMs")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$13,$13)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [a.asistenciaId, a.tipo, a.clave, a.modo, estado, a.omitidoPor ?? null, a.telefonoE164, a.autorizadoPor,
      a.plantillaVar, a.contentSid, JSON.stringify(a.variables ?? {}), a.urlEstado, a.ahoraMs,
      a.ahoraMs + caducidadMs()],
  );
  if (ins.rows[0]) {
    const aviso = fila(ins.rows[0]);
    await anotar(c, {
      notificacionId: aviso.id, tipo: "encolada", estadoDespues: estado, actor: a.autorizadoPor,
      detalle: { tipo: a.tipo, modo: a.modo, motivo: a.omitidoPor ?? null }, atMs: a.ahoraMs,
    });
    return { aviso, nuevo: true };
  }
  // Chocó con la clave (el mismo aviso pedido dos veces) o con el índice de
  // «uno en curso por tipo» (otro aviso del mismo tipo todavía puede salir).
  // En los dos casos se devuelve el que ya existe y no se crea nada.
  const ya = await c.query(`SELECT * FROM assist_notificaciones WHERE clave = $1`, [a.clave]);
  if (ya.rows[0]) return { aviso: fila(ya.rows[0]), nuevo: false };
  const enCurso = await avisoEnCurso(c, a.asistenciaId, a.tipo);
  if (enCurso) return { aviso: enCurso, nuevo: false };
  throw new Error(`no se pudo encolar el aviso ${a.clave}`);
}

/** ¿Hay ya un aviso de este tipo que todavía puede salir? */
export async function avisoEnCurso(c: Consultor, asistenciaId: number, tipo: TipoAviso): Promise<FilaAviso | null> {
  const r = await c.query(
    `SELECT * FROM assist_notificaciones
      WHERE "asistenciaId" = $1 AND tipo = $2 AND estado = ANY($3::text[])
      ORDER BY id DESC LIMIT 1`,
    [asistenciaId, tipo, [...ESTADOS_EN_CURSO]],
  );
  return r.rows[0] ? fila(r.rows[0]) : null;
}

export async function avisosDe(c: Consultor, asistenciaId: number): Promise<FilaAviso[]> {
  const r = await c.query(`SELECT * FROM assist_notificaciones WHERE "asistenciaId" = $1 ORDER BY id`, [asistenciaId]);
  return r.rows.map(fila);
}

/** Los avisos de varias asistencias de una vez (la lista del panel). */
export async function avisosDeVarias(c: Consultor, ids: number[]): Promise<FilaAviso[]> {
  if (!ids.length) return [];
  const r = await c.query(`SELECT * FROM assist_notificaciones WHERE "asistenciaId" = ANY($1::int[]) ORDER BY id`, [ids]);
  return r.rows.map(fila);
}

export async function porId(c: Consultor, id: number): Promise<FilaAviso | null> {
  const r = await c.query(`SELECT * FROM assist_notificaciones WHERE id = $1`, [id]);
  return r.rows[0] ? fila(r.rows[0]) : null;
}

/* ── Cola ───────────────────────────────────────────────────────────────── */

/** Lo que esperó demasiado en cola ya no sale: caduca. */
export async function caducarVencidos(ahoraMs: number): Promise<number> {
  const r = await db.query(
    `UPDATE assist_notificaciones
        SET estado = 'caducada', motivo = 'caducado en cola sin enviar', "estadoAtMs" = $1
      WHERE estado = 'pendiente' AND "vigenteHastaMs" < $1
      RETURNING id`,
    [ahoraMs],
  );
  for (const x of r.rows) {
    await anotar(db, { notificacionId: x.id, tipo: "caducada", estadoAntes: "pendiente", estadoDespues: "caducada", aplicado: true, atMs: ahoraMs });
  }
  return r.rowCount ?? 0;
}

/**
 * Avisos que se quedaron «enviando» (el proceso murió a mitad, un reinicio de
 * Render…):
 *
 *   · sin `peticionAtMs`: no llegaron a pedirse a Twilio → vuelven a la cola;
 *   · con `peticionAtMs`: se pidieron y no sabemos si Twilio los aceptó →
 *     `incierta`. NO se reintentan: reintentar podría mandar el WhatsApp dos
 *     veces. Lo decide una persona (o lo resuelve un callback tardío).
 */
export async function recuperarAtascados(ahoraMs: number): Promise<{ aCola: number; inciertos: number }> {
  const limite = ahoraMs - ENVIANDO_ATASCADO_MS;
  const aCola = await db.query(
    `UPDATE assist_notificaciones SET estado = 'pendiente', "reclamadaAtMs" = NULL, "estadoAtMs" = $1
      WHERE estado = 'enviando' AND "peticionAtMs" IS NULL AND "reclamadaAtMs" < $2 RETURNING id`,
    [ahoraMs, limite],
  );
  const inciertos = await db.query(
    `UPDATE assist_notificaciones
        SET estado = 'incierta', motivo = 'el proceso se interrumpió durante el envío', "estadoAtMs" = $1
      WHERE estado = 'enviando' AND "peticionAtMs" IS NOT NULL AND "peticionAtMs" < $2 RETURNING id`,
    [ahoraMs, limite],
  );
  for (const x of aCola.rows) {
    await anotar(db, { notificacionId: x.id, tipo: "recuperada", estadoAntes: "enviando", estadoDespues: "pendiente", aplicado: true, atMs: ahoraMs });
  }
  for (const x of inciertos.rows) {
    await anotar(db, { notificacionId: x.id, tipo: "recuperada", estadoAntes: "enviando", estadoDespues: "incierta", aplicado: true, atMs: ahoraMs });
  }
  return { aCola: aCola.rowCount ?? 0, inciertos: inciertos.rowCount ?? 0 };
}

/**
 * Reclama hasta `n` avisos listos para salir, del modo indicado.
 *
 * `FOR UPDATE SKIP LOCKED`: dos workers (dos instancias, o el disparo inmediato
 * tras el alta y el del intervalo a la vez) nunca se llevan el mismo aviso.
 */
export async function reclamar(modo: "simulado" | "real", n: number, ahoraMs: number): Promise<FilaAviso[]> {
  if (n <= 0) return [];
  const r = await db.query(
    `UPDATE assist_notificaciones
        SET estado = 'enviando', "reclamadaAtMs" = $1, "peticionAtMs" = NULL, intentos = intentos + 1, "estadoAtMs" = $1
      WHERE id IN (
        SELECT id FROM assist_notificaciones
         WHERE estado = 'pendiente' AND modo = $2 AND "proximoIntentoAtMs" <= $1 AND "vigenteHastaMs" >= $1
         ORDER BY id
         FOR UPDATE SKIP LOCKED
         LIMIT $3)
      RETURNING *`,
    [ahoraMs, modo, n],
  );
  return r.rows.map(fila);
}

/** Envíos reales pedidos a Twilio en la última hora (para el tope). */
export async function enviosUltimaHora(ahoraMs: number): Promise<number> {
  const r = await db.query(
    `SELECT COUNT(*)::int AS n FROM assist_notificaciones WHERE modo = 'real' AND "peticionAtMs" >= $1`,
    [ahoraMs - 3_600_000],
  );
  return Number(r.rows[0]?.n ?? 0);
}

/** Cambio de estado desde el worker, solo si el aviso sigue «enviando» y es suyo. */
export async function cerrarEnvio(id: number, cambios: {
  estado: EstadoAviso; motivo?: string | null; sid?: string | null; errorCode?: string | null;
  errorTexto?: string | null; proximoIntentoAtMs?: number | null; enviadaAtMs?: number | null;
}, ahoraMs: number, detalle?: unknown): Promise<FilaAviso | null> {
  const r = await db.query(
    `UPDATE assist_notificaciones
        SET estado = $2, motivo = COALESCE($3, motivo), sid = COALESCE($4, sid),
            "errorCode" = COALESCE($5, "errorCode"), "errorTexto" = COALESCE($6, "errorTexto"),
            "proximoIntentoAtMs" = COALESCE($7, "proximoIntentoAtMs"), "enviadaAtMs" = COALESCE($8, "enviadaAtMs"),
            "reclamadaAtMs" = CASE WHEN $2 = 'pendiente' THEN NULL ELSE "reclamadaAtMs" END,
            "peticionAtMs" = CASE WHEN $2 = 'pendiente' THEN NULL ELSE "peticionAtMs" END,
            "estadoAtMs" = $9
      WHERE id = $1 AND estado = 'enviando'
      RETURNING *`,
    [id, cambios.estado, cambios.motivo ?? null, cambios.sid ?? null, cambios.errorCode ?? null,
      cambios.errorTexto ?? null, cambios.proximoIntentoAtMs ?? null, cambios.enviadaAtMs ?? null, ahoraMs],
  );
  const hecho = r.rows[0] ? fila(r.rows[0]) : null;
  await anotar(db, {
    notificacionId: id, sid: cambios.sid ?? null, tipo: "envio", estadoAntes: "enviando",
    estadoDespues: cambios.estado, errorCode: cambios.errorCode ?? null, aplicado: !!hecho,
    detalle: detalle ?? (cambios.motivo ? { motivo: cambios.motivo } : null), atMs: ahoraMs,
  });
  return hecho;
}

export async function marcarPeticion(id: number, ahoraMs: number): Promise<void> {
  await db.query(`UPDATE assist_notificaciones SET "peticionAtMs" = $2 WHERE id = $1 AND estado = 'enviando'`, [id, ahoraMs]);
}

/* ── Callbacks de estado ────────────────────────────────────────────────── */

export type ResultadoEstado =
  | { tipo: "sin_aviso" }
  | { tipo: "ignorado"; motivo: string }
  | { tipo: "aplicado"; aviso: FilaAviso; contradictorio: boolean }
  | { tipo: "no_aplicado"; aviso: FilaAviso; contradictorio: boolean; motivo: string };

/**
 * Aplica un callback de Twilio a su aviso, con la máquina de estados.
 *
 * Solo se llama con FIRMA VÁLIDA (lo comprueba `callback.ts`). Se bloquea la
 * fila mientras se decide, para que dos callbacks simultáneos del mismo
 * mensaje no se pisen.
 */
export async function aplicarEstadoTwilio(p: {
  sid: string; estadoTwilio: string; errorCode: string | null; ahoraMs: number; detalle?: unknown;
}): Promise<ResultadoEstado> {
  const entrante = estadoDeTwilio(p.estadoTwilio);
  const cliente = await db.connect();
  try {
    await cliente.query("BEGIN");
    const r = await cliente.query(`SELECT * FROM assist_notificaciones WHERE sid = $1 FOR UPDATE`, [p.sid]);
    if (!r.rows[0]) {
      await cliente.query("COMMIT");
      return { tipo: "sin_aviso" };
    }
    const aviso = fila(r.rows[0]);
    if (!entrante) {
      await anotar(cliente, {
        notificacionId: aviso.id, sid: p.sid, tipo: "callback", estadoAntes: aviso.estado,
        estadoTwilio: p.estadoTwilio, errorCode: p.errorCode, firmaValida: true, aplicado: false,
        detalle: { motivo: "estado de Twilio que no se usa" }, atMs: p.ahoraMs,
      });
      await cliente.query("COMMIT");
      return { tipo: "ignorado", motivo: `estado ${p.estadoTwilio} no usado` };
    }
    const d = aplicarCallback(aviso.estado, entrante);
    let resultado: ResultadoEstado;
    if (d.aplicar) {
      const u = await cliente.query(
        `UPDATE assist_notificaciones
            SET estado = $2, "estadoAtMs" = $3, contradictorio = contradictorio OR $4,
                "errorCode" = COALESCE($5, "errorCode"),
                motivo = CASE WHEN $2 IN ('fallida','no_entregada') THEN COALESCE($6, motivo) ELSE motivo END
          WHERE id = $1 RETURNING *`,
        [aviso.id, d.estado, p.ahoraMs, d.contradictorio, p.errorCode,
          p.errorCode ? `Twilio informa del error ${p.errorCode}` : null],
      );
      resultado = { tipo: "aplicado", aviso: fila(u.rows[0]), contradictorio: d.contradictorio };
    } else {
      if (d.contradictorio) {
        await cliente.query(`UPDATE assist_notificaciones SET contradictorio = true WHERE id = $1`, [aviso.id]);
      }
      resultado = { tipo: "no_aplicado", aviso, contradictorio: d.contradictorio, motivo: d.motivo };
    }
    await anotar(cliente, {
      notificacionId: aviso.id, sid: p.sid, tipo: "callback", estadoAntes: aviso.estado,
      estadoDespues: d.aplicar ? d.estado : aviso.estado, estadoTwilio: p.estadoTwilio,
      errorCode: p.errorCode, firmaValida: true, aplicado: d.aplicar, contradictorio: d.contradictorio,
      detalle: { motivo: d.motivo, ...(p.detalle && typeof p.detalle === "object" ? p.detalle : {}) },
      atMs: p.ahoraMs,
    });
    await cliente.query("COMMIT");
    return resultado;
  } catch (e) {
    await cliente.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    cliente.release();
  }
}

/* ── Decisión de una persona sobre un envío incierto ────────────────────── */

export type DecisionIncierta = "reintentar" | "dar_por_enviada" | "descartar";

export function esDecisionIncierta(v: unknown): v is DecisionIncierta {
  return v === "reintentar" || v === "dar_por_enviada" || v === "descartar";
}

/**
 * Resolver a mano un aviso `incierta`. Solo se puede sobre esos: es la única
 * puerta para volver a intentar un envío del que no sabemos si salió.
 *
 *   · reintentar        → vuelve a la cola con una vigencia nueva. Es la
 *                         persona quien asume que no salió (lo habrá
 *                         comprobado en la consola de Twilio o con el cliente).
 *   · dar_por_enviada   → aceptada, sin volver a enviar.
 *   · descartar         → descartada, sin volver a enviar.
 */
export async function resolverIncierta(id: number, decision: DecisionIncierta, actor: string, nota: string | null, ahoraMs: number):
Promise<{ ok: true; aviso: FilaAviso } | { ok: false; error: string; http: number }> {
  const estado: EstadoAviso = decision === "reintentar" ? "pendiente" : decision === "dar_por_enviada" ? "aceptada" : "descartada";
  const r = await db.query(
    `UPDATE assist_notificaciones
        SET estado = $2, motivo = $3, "estadoAtMs" = $4,
            "proximoIntentoAtMs" = CASE WHEN $2 = 'pendiente' THEN $4 ELSE "proximoIntentoAtMs" END,
            "vigenteHastaMs" = CASE WHEN $2 = 'pendiente' THEN $5 ELSE "vigenteHastaMs" END,
            "reclamadaAtMs" = CASE WHEN $2 = 'pendiente' THEN NULL ELSE "reclamadaAtMs" END,
            "peticionAtMs" = CASE WHEN $2 = 'pendiente' THEN NULL ELSE "peticionAtMs" END
      WHERE id = $1 AND estado = 'incierta'
      RETURNING *`,
    [id, estado, `decisión de ${actor}: ${decision}${nota ? ` (${nota})` : ""}`, ahoraMs, ahoraMs + caducidadMs()],
  );
  if (!r.rows[0]) {
    const ya = await porId(db, id);
    if (!ya) return { ok: false, error: "Aviso no encontrado", http: 404 };
    return { ok: false, error: `El aviso no está incierto (está ${ya.estado})`, http: 409 };
  }
  await anotar(db, {
    notificacionId: id, tipo: "resolucion", estadoAntes: "incierta", estadoDespues: estado, aplicado: true,
    actor, detalle: { decision, nota }, atMs: ahoraMs,
  });
  return { ok: true, aviso: fila(r.rows[0]) };
}
