/**
 * Captura WhatsApp v2 · del borrador a la asistencia.
 *
 * 1. DENTRO de la transacción del alta de A2 (`vincularEnAlta`): el borrador
 *    pasa a convertido con su asistencia, y sus capturas y mensajes quedan
 *    apuntando a ella. Si algo de esto falla, el alta entera se deshace: no
 *    hay asistencia sin vínculo ni vínculo sin asistencia.
 *
 * 2. DESPUÉS, persistente e idempotente (`archivarPendientes`, cada minuto):
 *    adjuntos a `roadside_assistance_files` y textos a las notas. Cada mensaje
 *    se marca en `assist_captura_archivados` en la MISMA transacción que su
 *    fichero o su nota, así que una caída a mitad no duplica nada y lo que
 *    falte se hace en la vuelta siguiente. La captura solo pasa a «completo»
 *    cuando no queda NINGÚN mensaje por incorporar; si un adjunto no se puede
 *    rescatar, queda «pendiente» y, tras varios intentos, «con_errores»
 *    (visible y reintentable a mano), nunca «completo».
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";
import type { Identidad } from "../altaIdempotente/identidad.ts";
import { ARCHIVADO_MAX_INTENTOS } from "./config.ts";
import { pendientesDeRevision } from "./campos.ts";
import { enTransaccion } from "./borradores.ts";
import { dependencias } from "./dependencias.ts";
import { apuntar } from "./registro.ts";
import { motivo, type FilaBorrador, type FilaMensaje } from "./filas.ts";

type Consultor = Pick<PoolClient, "query">;

export class ErrorVinculo extends Error {
  constructor(readonly codigo: string, mensaje: string, readonly extra?: Record<string, unknown>) {
    super(mensaje);
  }
}

/** Formato del id de borrador (UUID). */
export function borradorIdValido(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
}

export async function vincularEnAlta(
  c: Consultor, identidad: Identidad, borradorId: string, claveAlta: string, asistenciaId: number, ahoraMs = Date.now(),
): Promise<void> {
  const r = await c.query<FilaBorrador>(
    `SELECT * FROM assist_borradores_alta WHERE id = $1 AND usuario = $2 AND ambito = $3 FOR UPDATE`,
    [borradorId, identidad.usuario, identidad.ambito],
  );
  const b = r.rows[0];
  if (!b) throw new ErrorVinculo("BORRADOR_NO_ENCONTRADO", "El borrador de esta alta no existe o no es tuyo.");
  if (b.claveAlta !== claveAlta) throw new ErrorVinculo("CLAVE_NO_COINCIDE", "La clave del alta no es la del borrador. Recarga el borrador.");
  if (b.estado === "convertido" && Number(b.asistenciaId) === asistenciaId) return;
  if (b.estado !== "abierto" && b.estado !== "enviando") {
    throw new ErrorVinculo("BORRADOR_NO_EDITABLE", "Este borrador ya no se puede convertir en asistencia.");
  }
  const pendientes = pendientesDeRevision(b.datos ?? {});
  if (pendientes.length) {
    throw new ErrorVinculo("REVISION_PENDIENTE", "Hay datos contradictorios sin revisar en el borrador.", { campos: pendientes });
  }
  await c.query(
    `UPDATE assist_borradores_alta SET estado = 'convertido', "asistenciaId" = $2, "finAtMs" = $3 WHERE id = $1`,
    [borradorId, asistenciaId, ahoraMs],
  );
  const caps = await c.query(
    `UPDATE assist_capturas SET "asistenciaId" = $2, archivado = 'pendiente', "archivadoIntentos" = 0, "archivadoError" = NULL
      WHERE "borradorId" = $1 AND "asistenciaId" IS NULL RETURNING "sesionId"`,
    [borradorId, asistenciaId],
  );
  const ids = caps.rows.map((x) => Number(x.sesionId));
  if (ids.length) {
    await c.query(`UPDATE whatsapp_capture_sessions SET job_id = $2 WHERE id = ANY($1) AND job_id IS NULL`, [ids, asistenciaId]);
    await c.query(`UPDATE whatsapp_capture_messages SET job_id = $2 WHERE session_id = ANY($1) AND job_id IS NULL`, [ids, asistenciaId]);
  }
  await apuntar(c, {
    usuario: identidad.usuario, ambito: identidad.ambito, accion: "borrador_vinculado", recurso: "borrador", recursoId: borradorId,
    detalle: { asistenciaId, capturas: ids },
  });
}

function hora(ms: number): string {
  return new Date(ms).toLocaleTimeString("es-ES", { hour12: false, timeZone: "Europe/Madrid" });
}

/** La línea que se añade a las notas por un mensaje de texto, ubicación o contacto. */
export function lineaDeNota(m: Pick<FilaMensaje, "received_at" | "message_type" | "latitude" | "longitude" | "address" | "contact_name" | "contact_phone" | "text_content">): string | null {
  const t = hora(Number(m.received_at));
  if (m.message_type === "location" && m.latitude != null) {
    return `[WhatsApp ${t} · ubicación] ${m.address ? `${m.address} ` : ""}(${Number(m.latitude).toFixed(5)}, ${Number(m.longitude).toFixed(5)})`;
  }
  if (m.message_type === "contact" && (m.contact_name || m.contact_phone)) {
    return `[WhatsApp ${t} · contacto] ${[m.contact_name, m.contact_phone].filter(Boolean).join(" · ")}`;
  }
  if (m.message_type === "text" && String(m.text_content ?? "").trim()) {
    return `[WhatsApp ${t}] ${String(m.text_content).trim()}`;
  }
  return null;
}

const ES_FICHERO = new Set(["image", "video", "audio", "document"]);

class YaArchivado extends Error {}

/** Archiva lo pendiente de UNA captura. Devuelve cuántos mensajes no se han podido incorporar. */
export async function archivarCaptura(sesionId: number, ahoraMs = Date.now()): Promise<number> {
  const cap = (await db.query(`SELECT * FROM assist_capturas WHERE "sesionId" = $1`, [sesionId])).rows[0];
  if (!cap || cap.asistenciaId == null) return 0;
  const asistenciaId = Number(cap.asistenciaId);
  const pend = await db.query(
    `SELECT m.*, v."repetidoDe", v."mediaSha256" FROM whatsapp_capture_messages m
       JOIN assist_captura_mensajes v ON v."mensajeId" = m.id
      WHERE m.session_id = $1
        AND NOT EXISTS (SELECT 1 FROM assist_captura_archivados a WHERE a."asistenciaId" = $2 AND a."messageSid" = m.message_sid)
      ORDER BY m.received_at ASC, m.id ASC`,
    [sesionId, asistenciaId],
  );
  let fallos = 0;
  for (const m of pend.rows) {
    try {
      if (ES_FICHERO.has(m.message_type) && m.repetidoDe == null) {
        let url: string | null = m.media_stored_url;
        if (!url && m.media_url) {
          const r = await dependencias().guardarAdjunto(m.media_url, `capturav2/${String(m.message_sid).replace(/[^A-Za-z0-9]/g, "")}`);
          if (r.url) {
            url = r.url;
            await db.query(
              `UPDATE whatsapp_capture_messages SET media_stored_url = $2, media_error = NULL WHERE id = $1`,
              [m.id, r.url],
            );
          }
        }
        if (!url) { fallos++; continue; }
        const nombre = `WhatsApp ${m.message_type} ${hora(Number(m.received_at))}`;
        const fichero = await enTransaccion(async (c) => {
          await c.query(`SELECT 1 FROM assist_capturas WHERE "sesionId" = $1 FOR UPDATE`, [sesionId]);
          const sigue = await c.query(`SELECT 1 FROM whatsapp_capture_messages WHERE id = $1 AND session_id = $2`, [m.id, sesionId]);
          if (!sigue.rowCount) throw new YaArchivado(); // lo han movido entretanto
          const f = await c.query(
            `INSERT INTO roadside_assistance_files ("assistanceId", kind, url, "fileName", "createdAtMs") VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [asistenciaId, `whatsapp_${m.message_type}`, url, nombre, ahoraMs],
          );
          const marca = await c.query(
            `INSERT INTO assist_captura_archivados ("asistenciaId", "messageSid", tipo, "ficheroId", "atMs") VALUES ($1, $2, 'fichero', $3, $4)
             ON CONFLICT DO NOTHING RETURNING 1`,
            [asistenciaId, m.message_sid, f.rows[0].id, ahoraMs],
          );
          if (!marca.rowCount) throw new YaArchivado(); // otro proceso se ha adelantado: se deshace el fichero
          return { id: Number(f.rows[0].id), url, nombre };
        });
        void Promise.resolve(dependencias().alGuardarFichero({
          fileId: fichero.id, assistanceId: asistenciaId, kind: `whatsapp_${m.message_type}`, url: fichero.url, fileName: fichero.nombre, createdAtMs: ahoraMs,
        })).catch(() => {});
        continue;
      }
      const linea = ES_FICHERO.has(m.message_type) ? null : lineaDeNota(m);
      await enTransaccion(async (c) => {
        await c.query(`SELECT 1 FROM assist_capturas WHERE "sesionId" = $1 FOR UPDATE`, [sesionId]);
        const tipo = m.repetidoDe != null ? "repetido" : linea ? "nota" : "sin_contenido";
        const marca = await c.query(
          `INSERT INTO assist_captura_archivados ("asistenciaId", "messageSid", tipo, "atMs") VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING 1`,
          [asistenciaId, m.message_sid, tipo, ahoraMs],
        );
        if (marca.rowCount && linea) {
          await c.query(
            `UPDATE roadside_assistances SET notes = concat_ws(E'\\n', NULLIF(notes, ''), $2::text), "updatedAtMs" = $3 WHERE id = $1`,
            [asistenciaId, linea, ahoraMs],
          );
        }
      });
    } catch (e) {
      if (e instanceof YaArchivado) continue;
      fallos++;
      console.error(`[Captura v2] archivado de la captura ${sesionId}:`, motivo(e));
    }
  }
  // «completo» solo si no queda nada sin incorporar (también lo que haya llegado mientras tanto).
  await db.query(
    `UPDATE assist_capturas ac SET
        archivado = CASE
          WHEN NOT EXISTS (SELECT 1 FROM whatsapp_capture_messages m WHERE m.session_id = ac."sesionId"
                            AND NOT EXISTS (SELECT 1 FROM assist_captura_archivados a WHERE a."asistenciaId" = ac."asistenciaId" AND a."messageSid" = m.message_sid))
            THEN 'completo'
          WHEN $2::int > 0 AND ac."archivadoIntentos" + 1 >= $3 THEN 'con_errores'
          ELSE 'pendiente' END,
        "archivadoIntentos" = CASE WHEN $2::int > 0 THEN ac."archivadoIntentos" + 1 ELSE ac."archivadoIntentos" END,
        "archivadoError" = CASE WHEN $2::int > 0 THEN $2::int || ' mensaje(s) sin incorporar (adjunto sin copia)' ELSE NULL END,
        "archivandoAtMs" = NULL
      WHERE ac."sesionId" = $1`,
    [sesionId, fallos, ARCHIVADO_MAX_INTENTOS],
  );
  return fallos;
}

/** Cada minuto: las capturas con archivado pendiente, una vez cada una aunque haya varios procesos. */
export async function archivarPendientes(ahoraMs = Date.now()): Promise<number> {
  const r = await db.query(
    `UPDATE assist_capturas SET "archivandoAtMs" = $1
      WHERE "sesionId" IN (
        SELECT "sesionId" FROM assist_capturas
         WHERE archivado = 'pendiente' AND "asistenciaId" IS NOT NULL
           AND ("archivandoAtMs" IS NULL OR "archivandoAtMs" < $2)
         ORDER BY "sesionId" LIMIT 10 FOR UPDATE SKIP LOCKED)
      RETURNING "sesionId"`,
    [ahoraMs, ahoraMs - 5 * 60_000],
  );
  for (const f of r.rows) await archivarCaptura(Number(f.sesionId), ahoraMs);
  return r.rowCount ?? 0;
}

/** Reintento a mano de una captura «con_errores». */
export async function reintentarArchivado(c: Consultor, sesionId: number): Promise<void> {
  await c.query(
    `UPDATE assist_capturas SET archivado = 'pendiente', "archivadoIntentos" = 0, "archivandoAtMs" = NULL
      WHERE "sesionId" = $1 AND archivado IN ('con_errores','pendiente') AND "asistenciaId" IS NOT NULL`,
    [sesionId],
  );
}

