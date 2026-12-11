/**
 * Captura WhatsApp v2 · las capturas.
 *
 * Una captura v2 es una fila de `whatsapp_capture_sessions` (para reutilizar
 * los mensajes, los adjuntos y el análisis de siempre) MÁS una fila en
 * `assist_capturas` que la hace de Assist v2 para siempre:
 *
 *   · abierta (activa o pausada) → status 'V2': invisible para la captura
 *     tradicional y para Central Pro, que solo buscan 'ACTIVE';
 *   · cerrada → status 'CLOSED', como cualquier otra; las rutas antiguas
 *     tienen una guarda (`guardas.ts`) que les impide reabrirla, cerrarla,
 *     vincularla o aplicarla.
 *
 * Qué teléfono alimenta qué captura lo dicen las AUTORIZACIONES (historia con
 * desde/hasta). Un teléfono solo puede tener una abierta: lo garantiza un
 * índice único, también con dos peticiones a la vez.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";
import { caducidadBorradorMs, enmascararTelefono } from "./config.ts";
import { borradorPropio, enTransaccion, ErrorBorrador } from "./borradores.ts";
import { dependencias, type AdjuntoGuardado } from "./dependencias.ts";
import type { Operador } from "./identidad.ts";
import { esReenviado, filaDeMensaje, type Payload } from "./mensaje.ts";
import { apuntar } from "./registro.ts";
import { pausarSiSinAutorizaciones, telefonosVerificados } from "./telefonos.ts";
import { motivo, codigoPg, type FilaCaptura, type FilaMensaje, type FilaSinAsignar } from "./filas.ts";

type Consultor = Pick<PoolClient, "query">;

export const ErrorCaptura = ErrorBorrador;

export async function capturaPropia(c: Consultor, op: Operador, sesionId: unknown, paraEscribir = false): Promise<FilaCaptura> {
  const id = Number(sesionId);
  if (!Number.isInteger(id) || id <= 0) throw new ErrorCaptura(404, "NO_ENCONTRADA", "Captura no encontrada");
  const r = await c.query<FilaCaptura>(
    `SELECT ac.*, s.status AS "estadoSesion" FROM assist_capturas ac JOIN whatsapp_capture_sessions s ON s.id = ac."sesionId"
      WHERE ac."sesionId" = $1 AND ac.usuario = $2 AND ac.ambito = $3${paraEscribir ? " FOR UPDATE OF ac" : ""}`,
    [id, op.usuario, op.ambito],
  );
  if (!r.rows[0] || r.rows[0].purgadaAtMs != null) throw new ErrorCaptura(404, "NO_ENCONTRADA", "Captura no encontrada");
  return r.rows[0];
}

/**
 * Cierra las autorizaciones abiertas de estos teléfonos que sean de OTRA
 * captura. Sin `pausarOtra`, en vez de cerrarlas responde 409 con cuál es:
 * el operador decide.
 */
async function liberarTelefonos(c: Consultor, op: Operador, telefonos: string[], sesionId: number | null, pausarOtra: boolean, ahoraMs: number) {
  const r = await c.query(
    `SELECT a.id, a."sesionId", a.telefono, ac.usuario FROM assist_captura_autorizaciones a
       JOIN assist_capturas ac ON ac."sesionId" = a."sesionId"
      WHERE a.telefono = ANY($1) AND a."hastaMs" IS NULL ${sesionId != null ? `AND a."sesionId" <> ${Number(sesionId)}` : ""}
      FOR UPDATE OF a`,
    [telefonos],
  );
  if (!r.rows.length) return;
  // Los teléfonos son del operador, así que la otra captura también lo es.
  if (!pausarOtra) {
    throw new ErrorCaptura(409, "TELEFONO_EN_OTRA_CAPTURA", "Tus teléfonos están alimentando otra captura. Páusala para usar esta.", {
      sesionId: Number(r.rows[0].sesionId),
    });
  }
  const otras = new Set<number>();
  for (const a of r.rows) {
    await c.query(`UPDATE assist_captura_autorizaciones SET "hastaMs" = $2, "motivoFin" = 'cambio_de_captura' WHERE id = $1`, [a.id, ahoraMs]);
    otras.add(Number(a.sesionId));
  }
  for (const s of otras) {
    await pausarSiSinAutorizaciones(c, s, ahoraMs);
    await apuntar(c, { usuario: op.usuario, ambito: op.ambito, accion: "captura_pausada_por_cambio", recurso: "captura", recursoId: s });
  }
}

async function autorizar(c: Consultor, sesionId: number, telefonos: string[], ahoraMs: number) {
  for (const t of telefonos) {
    await c.query(
      `INSERT INTO assist_captura_autorizaciones ("sesionId", telefono, "desdeMs") VALUES ($1, $2, $3)`,
      [sesionId, t, ahoraMs],
    );
  }
}

function conflictoDeCarrera(e: unknown): never {
  if (codigoPg(e) === "23505") {
    throw new ErrorCaptura(409, "TELEFONO_EN_OTRA_CAPTURA", "Otro inicio de captura con tus teléfonos se ha adelantado. Vuelve a intentarlo.");
  }
  throw e;
}

export type ResultadoInicio = { sesionId: number; nueva: boolean; capturaTradicionalActiva: boolean };

/** Empezar a capturar para un borrador (sin crear todavía la asistencia). */
export async function iniciarCaptura(op: Operador, borradorId: string, opts: { pausarOtra?: boolean } = {}, ahoraMs = Date.now()): Promise<ResultadoInicio> {
  try {
    return await enTransaccion(async (c) => {
      const b = await borradorPropio(c, op, borradorId, true);
      if (b.estado !== "abierto") throw new ErrorCaptura(409, "BORRADOR_NO_EDITABLE", "Este borrador ya no admite capturas.");
      const ya = await c.query(
        `SELECT "sesionId" FROM assist_capturas WHERE "borradorId" = $1 AND estado = 'activa' LIMIT 1`,
        [b.id],
      );
      const tradicional = (await c.query(`SELECT 1 FROM whatsapp_capture_sessions WHERE status = 'ACTIVE' LIMIT 1`)).rowCount! > 0;
      if (ya.rows[0]) return { sesionId: Number(ya.rows[0].sesionId), nueva: false, capturaTradicionalActiva: tradicional };
      const telefonos = await telefonosVerificados(c, op);
      if (!telefonos.length) {
        throw new ErrorCaptura(409, "SIN_TELEFONO_VERIFICADO", "Primero registra y verifica el teléfono desde el que reenvías.");
      }
      await liberarTelefonos(c, op, telefonos, null, opts.pausarOtra === true, ahoraMs);
      const s = await c.query(
        `INSERT INTO whatsapp_capture_sessions (job_id, status, started_at, created_by, purpose)
         VALUES (NULL, 'V2', $1, $2, 'assistance') RETURNING id`,
        [ahoraMs, op.nombre],
      );
      const sesionId = Number(s.rows[0].id);
      await c.query(
        `INSERT INTO assist_capturas ("sesionId", "borradorId", usuario, ambito, estado, "creadaAtMs", "estadoAtMs")
         VALUES ($1, $2, $3, $4, 'activa', $5, $5)`,
        [sesionId, b.id, op.usuario, op.ambito, ahoraMs],
      );
      await autorizar(c, sesionId, telefonos, ahoraMs);
      await c.query(`UPDATE assist_borradores_alta SET "actualizadoAtMs" = $2, "caducaAtMs" = $3 WHERE id = $1`, [b.id, ahoraMs, ahoraMs + caducidadBorradorMs()]);
      await apuntar(c, {
        usuario: op.usuario, ambito: op.ambito, accion: "captura_iniciada", recurso: "captura", recursoId: sesionId,
        detalle: { borradorId: b.id, telefonos: telefonos.map(enmascararTelefono) },
      });
      return { sesionId, nueva: true, capturaTradicionalActiva: tradicional };
    });
  } catch (e) {
    return conflictoDeCarrera(e);
  }
}

export async function pausarCaptura(op: Operador, sesionId: unknown, ahoraMs = Date.now()): Promise<void> {
  await enTransaccion(async (c) => {
    const cap = await capturaPropia(c, op, sesionId, true);
    if (cap.estado !== "activa") return;
    await c.query(
      `UPDATE assist_captura_autorizaciones SET "hastaMs" = $2, "motivoFin" = 'pausa' WHERE "sesionId" = $1 AND "hastaMs" IS NULL`,
      [cap.sesionId, ahoraMs],
    );
    await c.query(`UPDATE assist_capturas SET estado = 'pausada', "estadoAtMs" = $2 WHERE "sesionId" = $1`, [cap.sesionId, ahoraMs]);
    await apuntar(c, { usuario: op.usuario, ambito: op.ambito, accion: "captura_pausada", recurso: "captura", recursoId: cap.sesionId });
  });
}

/**
 * Reanudar una pausada o REABRIR una cerrada para añadir información. Lo
 * recibido antes no se toca ni se duplica; lo nuevo se analiza aparte (otra
 * huella) y, si la captura ya está en una asistencia, se archiva solo lo nuevo.
 */
export async function reanudarCaptura(op: Operador, sesionId: unknown, opts: { pausarOtra?: boolean } = {}, ahoraMs = Date.now()): Promise<void> {
  try {
    await enTransaccion(async (c) => {
      const cap = await capturaPropia(c, op, sesionId, true);
      if (cap.estado === "activa") return;
      if (cap.borradorId && cap.asistenciaId == null) {
        const b = await borradorPropio(c, op, cap.borradorId);
        if (b.estado !== "abierto") throw new ErrorCaptura(409, "BORRADOR_NO_EDITABLE", "El borrador de esta captura ya no admite cambios.");
      }
      const telefonos = await telefonosVerificados(c, op);
      if (!telefonos.length) throw new ErrorCaptura(409, "SIN_TELEFONO_VERIFICADO", "No tienes ningún teléfono verificado.");
      await liberarTelefonos(c, op, telefonos, cap.sesionId, opts.pausarOtra === true, ahoraMs);
      await autorizar(c, cap.sesionId, telefonos, ahoraMs);
      await c.query(`UPDATE assist_capturas SET estado = 'activa', "estadoAtMs" = $2 WHERE "sesionId" = $1`, [cap.sesionId, ahoraMs]);
      if (cap.estado === "cerrada") {
        await c.query(`UPDATE whatsapp_capture_sessions SET status = 'V2', ended_at = NULL WHERE id = $1`, [cap.sesionId]);
      }
      await apuntar(c, {
        usuario: op.usuario, ambito: op.ambito, accion: cap.estado === "cerrada" ? "captura_reabierta" : "captura_reanudada",
        recurso: "captura", recursoId: cap.sesionId,
      });
    });
  } catch (e) {
    conflictoDeCarrera(e);
  }
}

export async function cerrarCaptura(op: Operador, sesionId: unknown, ahoraMs = Date.now()): Promise<void> {
  await enTransaccion(async (c) => {
    const cap = await capturaPropia(c, op, sesionId, true);
    if (cap.estado === "cerrada") return;
    await c.query(
      `UPDATE assist_captura_autorizaciones SET "hastaMs" = $2, "motivoFin" = 'cierre' WHERE "sesionId" = $1 AND "hastaMs" IS NULL`,
      [cap.sesionId, ahoraMs],
    );
    await c.query(`UPDATE assist_capturas SET estado = 'cerrada', "estadoAtMs" = $2 WHERE "sesionId" = $1`, [cap.sesionId, ahoraMs]);
    // Cerrada es CLOSED como cualquier otra: la vista de la ficha y la IA de siempre la entienden.
    await c.query(`UPDATE whatsapp_capture_sessions SET status = 'CLOSED', ended_at = $2 WHERE id = $1`, [cap.sesionId, ahoraMs]);
    await apuntar(c, { usuario: op.usuario, ambito: op.ambito, accion: "captura_cerrada", recurso: "captura", recursoId: cap.sesionId });
  });
}

/** Capturas activas sin mensajes desde hace `inactividad`: pasan a pausadas. */
export async function pausarInactivas(inactividadMs: number, ahoraMs = Date.now()): Promise<number> {
  const r = await db.query(
    `SELECT "sesionId", usuario, ambito FROM assist_capturas
      WHERE estado = 'activa' AND GREATEST(COALESCE("ultimoMensajeAtMs", 0), "estadoAtMs") < $1`,
    [ahoraMs - inactividadMs],
  );
  for (const f of r.rows) {
    await pausarCaptura({ usuario: f.usuario, ambito: f.ambito, nombre: "sistema", esSupervisor: false }, f.sesionId, ahoraMs)
      .catch((e) => console.error("[Captura v2] pausa por inactividad:", motivo(e)));
  }
  return r.rowCount ?? 0;
}

const COLUMNAS_MENSAJE = `m.id, m.session_id, m.message_sid, m.message_type, m.text_content, m.media_stored_url, m.media_error,
  m.latitude, m.longitude, m.address, m.contact_name, m.contact_phone, m.transcript, m.transcript_status, m.received_at,
  v."telefonoReenvio", v."remitenteOriginal", v.reenviado, v."repetidoDe", v.asignacion`;

export async function mensajesDeCaptura(sesionId: number, desdeMs = 0): Promise<FilaMensaje[]> {
  const r = await db.query<FilaMensaje>(
    `SELECT ${COLUMNAS_MENSAJE} FROM whatsapp_capture_messages m
       JOIN assist_captura_mensajes v ON v."mensajeId" = m.id
      WHERE m.session_id = $1 AND m.received_at > $2 ORDER BY m.received_at ASC, m.id ASC`,
    [sesionId, desdeMs],
  );
  const filas = r.rows.map((m) => ({
    ...m,
    received_at: Number(m.received_at),
    latitude: m.latitude != null ? Number(m.latitude) : null,
    longitude: m.longitude != null ? Number(m.longitude) : null,
    telefonoReenvio: enmascararTelefono(m.telefonoReenvio),
  }));
  return dependencias().firmar(filas, ["media_stored_url"]);
}

export async function resumenCaptura(cap: FilaCaptura, desdeMs = 0): Promise<Record<string, unknown>> {
  const cuenta = await db.query(
    `SELECT count(*)::int AS mensajes,
            count(*) FILTER (WHERE m.message_type IN ('image','video','audio','document'))::int AS archivos,
            count(*) FILTER (WHERE m.message_type IN ('image','video'))::int AS fotos,
            count(*) FILTER (WHERE m.message_type = 'document')::int AS documentos,
            count(*) FILTER (WHERE m.message_type = 'audio')::int AS audios,
            count(*) FILTER (WHERE m.message_type = 'location' OR m.latitude IS NOT NULL)::int AS ubicaciones,
            max(m.received_at) AS ultimo
       FROM whatsapp_capture_messages m WHERE m.session_id = $1`,
    [cap.sesionId],
  );
  // El último mensaje, para enseñarlo en el bloque de captura (un extracto, no el texto entero).
  const ultimo = (await db.query<{ message_type: string; text_content: string | null; address: string | null }>(
    `SELECT m.message_type, m.text_content, m.address FROM whatsapp_capture_messages m
      WHERE m.session_id = $1 ORDER BY m.received_at DESC, m.id DESC LIMIT 1`,
    [cap.sesionId],
  )).rows[0];
  const autorizaciones = await db.query(
    `SELECT telefono, "desdeMs", "hastaMs", "motivoFin" FROM assist_captura_autorizaciones WHERE "sesionId" = $1 ORDER BY id`,
    [cap.sesionId],
  );
  return {
    sesionId: Number(cap.sesionId),
    borradorId: cap.borradorId,
    asistenciaId: cap.asistenciaId != null ? Number(cap.asistenciaId) : null,
    estado: cap.estado,
    archivado: cap.archivado,
    archivadoError: cap.archivadoError ?? null,
    mensajes: cuenta.rows[0].mensajes,
    archivos: cuenta.rows[0].archivos,
    fotos: cuenta.rows[0].fotos,
    documentos: cuenta.rows[0].documentos,
    audios: cuenta.rows[0].audios,
    ubicaciones: cuenta.rows[0].ubicaciones,
    ultimo: ultimo ? { tipo: ultimo.message_type, extracto: String(ultimo.text_content ?? ultimo.address ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || null } : null,
    ultimoMensajeAtMs: cuenta.rows[0].ultimo != null ? Number(cuenta.rows[0].ultimo) : null,
    telefonos: autorizaciones.rows.map((a) => ({
      telefono: enmascararTelefono(a.telefono), desdeMs: Number(a.desdeMs), hastaMs: a.hastaMs != null ? Number(a.hastaMs) : null, motivoFin: a.motivoFin,
    })),
    nuevos: await mensajesDeCaptura(Number(cap.sesionId), desdeMs),
  };
}

/* ── Insertar un mensaje en una captura (webhook, reconciliador, asignación) ── */

export type MensajeEntrante = {
  payload: Payload;
  messageSid: string;
  telefono: string;
  recibidoMs: number;
  whatsappMessageId: number | null;
  adjunto: AdjuntoGuardado | null;
};

/**
 * Dentro de una transacción. `ON CONFLICT (message_sid) DO NOTHING`: si el
 * mismo mensaje llega dos veces (Twilio reintenta, el reconciliador lo
 * retoma) no se duplica. Devuelve el id nuevo o null si ya estaba.
 */
export async function insertarEnCaptura(
  c: Consultor, sesionId: number, m: MensajeEntrante, asignacion: "automatica" | "manual", asignadoPor: string | null, ahoraMs: number,
): Promise<{ mensajeId: number; tipo: string } | null> {
  const cap = (await c.query<FilaCaptura>(`SELECT * FROM assist_capturas WHERE "sesionId" = $1 FOR UPDATE`, [sesionId])).rows[0];
  if (!cap) throw new Error(`captura ${sesionId} inexistente`);
  const f = filaDeMensaje(m.payload);
  const ins = await c.query(
    `INSERT INTO whatsapp_capture_messages
       (session_id, job_id, message_sid, from_phone, message_type, text_content, media_url, media_stored_url,
        latitude, longitude, address, contact_name, contact_phone, raw_payload, received_at, transcript_status, media_error)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     ON CONFLICT (message_sid) DO NOTHING RETURNING id`,
    [
      sesionId, cap.asistenciaId, m.messageSid, m.telefono, f.message_type, f.text_content, f.media_url,
      m.adjunto?.url ?? null, f.latitude, f.longitude, f.address, f.contact_name, f.contact_phone,
      JSON.stringify(m.payload), m.recibidoMs, f.transcript_status, m.adjunto?.error ?? null,
    ],
  );
  if (!ins.rows[0]) return null;
  const mensajeId = Number(ins.rows[0].id);
  // El mismo fichero reenviado dos veces en la misma captura: se marca, no se archiva dos veces.
  const repetido = m.adjunto?.sha256
    ? (await c.query(
        `SELECT "mensajeId" FROM assist_captura_mensajes WHERE "sesionId" = $1 AND "mediaSha256" = $2 ORDER BY "mensajeId" LIMIT 1`,
        [sesionId, m.adjunto.sha256],
      )).rows[0]?.mensajeId ?? null
    : null;
  await c.query(
    `INSERT INTO assist_captura_mensajes ("mensajeId", "sesionId", "messageSid", "telefonoReenvio", reenviado, "mediaSha256", "repetidoDe", asignacion, "asignadoPor", "asignadoAtMs")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [mensajeId, sesionId, m.messageSid, m.telefono, esReenviado(m.payload), m.adjunto?.sha256 ?? null, repetido, asignacion, asignadoPor, ahoraMs],
  );
  await c.query(
    `UPDATE assist_capturas SET "ultimoMensajeAtMs" = GREATEST(COALESCE("ultimoMensajeAtMs", 0), $2),
            archivado = CASE WHEN "asistenciaId" IS NOT NULL THEN 'pendiente' ELSE archivado END,
            "archivadoIntentos" = CASE WHEN "asistenciaId" IS NOT NULL THEN 0 ELSE "archivadoIntentos" END
      WHERE "sesionId" = $1`,
    [sesionId, m.recibidoMs],
  );
  if (cap.borradorId) {
    await c.query(
      `UPDATE assist_borradores_alta SET "caducaAtMs" = GREATEST("caducaAtMs", $2) WHERE id = $1 AND estado = 'abierto'`,
      [cap.borradorId, ahoraMs + caducidadBorradorMs()],
    );
  }
  if (m.whatsappMessageId != null) await c.query(`UPDATE whatsapp_messages SET processed = true WHERE id = $1`, [m.whatsappMessageId]);
  return { mensajeId, tipo: f.message_type };
}

/* ── Sin asignar ───────────────────────────────────────────────────────── */

/**
 * Los sin asignar que puede ver el operador: los de SUS teléfonos y del
 * periodo en que eran suyos (un teléfono revocado y registrado después por
 * otro no le enseña al nuevo lo del anterior, ni al revés).
 */
const VISIBLE_PARA = `EXISTS (
  SELECT 1 FROM assist_telefonos_reenvio t
   WHERE t.telefono = s.telefono AND t.usuario = $1 AND t.ambito = $2
     AND s."recibidoAtMs" >= t."creadoAtMs" AND (t."revocadoAtMs" IS NULL OR s."recibidoAtMs" <= t."revocadoAtMs"))`;

export async function sinAsignarDe(op: Operador): Promise<Record<string, unknown>[]> {
  const r = await db.query<FilaSinAsignar>(
    `SELECT s."messageSid", s.telefono, s."recibidoAtMs", s.motivo, s.candidatas, s.payload, s."mediaStoredUrl", s."mediaError"
       FROM assist_captura_sin_asignar s WHERE s.estado = 'pendiente' AND ${VISIBLE_PARA}
      ORDER BY s."recibidoAtMs" ASC LIMIT 200`,
    [op.usuario, op.ambito],
  );
  const filas = r.rows.map((s) => {
    const f = filaDeMensaje(s.payload ?? {});
    return {
      messageSid: s.messageSid,
      telefono: enmascararTelefono(s.telefono),
      recibidoAtMs: Number(s.recibidoAtMs),
      motivo: s.motivo,
      candidatas: (s.candidatas ?? []).map(Number),
      tipo: f.message_type,
      texto: f.text_content,
      latitud: f.latitude,
      longitud: f.longitude,
      direccion: f.address,
      contacto: f.contact_name,
      media_stored_url: s.mediaStoredUrl,
      mediaError: s.mediaError,
    };
  });
  return dependencias().firmar(filas, ["media_stored_url"]);
}

export async function asignarSinAsignar(op: Operador, messageSid: string, sesionId: unknown, ahoraMs = Date.now()): Promise<number> {
  return enTransaccion(async (c) => {
    const r = await c.query<FilaSinAsignar>(
      `SELECT * FROM assist_captura_sin_asignar s WHERE s."messageSid" = $3 AND s.estado = 'pendiente' AND ${VISIBLE_PARA} FOR UPDATE`,
      [op.usuario, op.ambito, messageSid],
    );
    const s = r.rows[0];
    if (!s) throw new ErrorCaptura(404, "NO_ENCONTRADO", "Mensaje no encontrado");
    const cap = await capturaPropia(c, op, sesionId, true);
    const hecho = await insertarEnCaptura(c, cap.sesionId, {
      payload: s.payload, messageSid: s.messageSid, telefono: s.telefono, recibidoMs: Number(s.recibidoAtMs),
      whatsappMessageId: s.whatsappMessageId, adjunto: { url: s.mediaStoredUrl, sha256: s.mediaSha256, error: s.mediaError },
    }, "manual", op.usuario, ahoraMs);
    if (!hecho) throw new ErrorCaptura(409, "YA_ASIGNADO", "Ese mensaje ya está en una captura.");
    await c.query(
      `UPDATE assist_captura_sin_asignar SET estado = 'asignado', "resueltoAtMs" = $2, "resueltoPor" = $3, "sesionDestino" = $4 WHERE "messageSid" = $1`,
      [messageSid, ahoraMs, op.usuario, cap.sesionId],
    );
    await c.query(
      `INSERT INTO assist_captura_movimientos ("messageSid", "deSesion", "aSesion", usuario, "atMs", motivo) VALUES ($1, NULL, $2, $3, $4, 'asignado_a_mano')`,
      [messageSid, cap.sesionId, op.usuario, ahoraMs],
    );
    await apuntar(c, { usuario: op.usuario, ambito: op.ambito, accion: "mensaje_asignado", recurso: "mensaje", recursoId: messageSid, detalle: { sesionId: cap.sesionId, motivo: s.motivo } });
    return hecho.mensajeId;
  });
}

export async function descartarSinAsignar(op: Operador, messageSid: string, ahoraMs = Date.now()): Promise<void> {
  await enTransaccion(async (c) => {
    const r = await c.query(
      `UPDATE assist_captura_sin_asignar s SET estado = 'descartado', "resueltoAtMs" = $4, "resueltoPor" = $1
        WHERE s."messageSid" = $3 AND s.estado = 'pendiente' AND ${VISIBLE_PARA} RETURNING 1`,
      [op.usuario, op.ambito, messageSid, ahoraMs],
    );
    if (!r.rowCount) throw new ErrorCaptura(404, "NO_ENCONTRADO", "Mensaje no encontrado");
    await apuntar(c, { usuario: op.usuario, ambito: op.ambito, accion: "mensaje_descartado", recurso: "mensaje", recursoId: messageSid });
  });
}

/** Mover un mensaje mal asignado a otra captura propia. Lo ya incorporado a un expediente no se mueve. */
export async function moverMensaje(op: Operador, desdeSesion: unknown, mensajeId: unknown, aSesion: unknown, ahoraMs = Date.now()): Promise<void> {
  await enTransaccion(async (c) => {
    const origen = await capturaPropia(c, op, desdeSesion, true);
    const destino = await capturaPropia(c, op, aSesion, true);
    if (origen.sesionId === destino.sesionId) return;
    const m = (await c.query(
      `SELECT v.*, m.id FROM assist_captura_mensajes v JOIN whatsapp_capture_messages m ON m.id = v."mensajeId"
        WHERE v."mensajeId" = $1 AND v."sesionId" = $2 FOR UPDATE OF v`,
      [Number(mensajeId), origen.sesionId],
    )).rows[0];
    if (!m) throw new ErrorCaptura(404, "NO_ENCONTRADO", "Mensaje no encontrado");
    if (origen.asistenciaId != null) {
      const archivado = await c.query(
        `SELECT 1 FROM assist_captura_archivados WHERE "asistenciaId" = $1 AND "messageSid" = $2`,
        [origen.asistenciaId, m.messageSid],
      );
      if (archivado.rowCount) throw new ErrorCaptura(409, "YA_INCORPORADO", "Ese mensaje ya está incorporado a la asistencia y no se mueve.");
    }
    await c.query(`UPDATE whatsapp_capture_messages SET session_id = $2, job_id = $3 WHERE id = $1`, [m.mensajeId, destino.sesionId, destino.asistenciaId]);
    await c.query(
      `UPDATE assist_captura_mensajes SET "sesionId" = $2, asignacion = 'movido', "asignadoPor" = $3, "asignadoAtMs" = $4, "repetidoDe" = NULL WHERE "mensajeId" = $1`,
      [m.mensajeId, destino.sesionId, op.usuario, ahoraMs],
    );
    if (destino.asistenciaId != null) {
      await c.query(`UPDATE assist_capturas SET archivado = 'pendiente', "archivadoIntentos" = 0 WHERE "sesionId" = $1`, [destino.sesionId]);
    }
    await c.query(
      `INSERT INTO assist_captura_movimientos ("messageSid", "deSesion", "aSesion", usuario, "atMs", motivo) VALUES ($1, $2, $3, $4, $5, 'movido')`,
      [m.messageSid, origen.sesionId, destino.sesionId, op.usuario, ahoraMs],
    );
    await apuntar(c, {
      usuario: op.usuario, ambito: op.ambito, accion: "mensaje_movido", recurso: "mensaje", recursoId: m.messageSid,
      detalle: { de: origen.sesionId, a: destino.sesionId },
    });
  });
}

/** Lectura del supervisor (solo su ámbito). */
export async function capturaDelAmbito(ambito: string, sesionId: unknown): Promise<FilaCaptura | null> {
  const id = Number(sesionId);
  if (!Number.isInteger(id)) return null;
  const r = await db.query<FilaCaptura>(`SELECT * FROM assist_capturas WHERE "sesionId" = $1 AND ambito = $2 AND "purgadaAtMs" IS NULL`, [id, ambito]);
  return r.rows[0] ?? null;
}

export async function capturasDeBorrador(borradorId: string): Promise<FilaCaptura[]> {
  const r = await db.query<FilaCaptura>(`SELECT * FROM assist_capturas WHERE "borradorId" = $1 ORDER BY "creadaAtMs"`, [borradorId]);
  return r.rows;
}
