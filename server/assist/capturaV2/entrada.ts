/**
 * Captura WhatsApp v2 · lo que hace el webhook con cada mensaje entrante.
 *
 * Va DESPUÉS de citas y recobros (esos circuitos procesan el mensaje igual
 * que siempre, sea de quien sea) y ANTES de la captura tradicional:
 *
 *   1. ¿Es un código de verificación de un teléfono pendiente? → se consume.
 *   2. ¿El remitente es un teléfono de reenvío verificado? Si no → camino de
 *      siempre (captura tradicional o borrador suelto), sin cambios.
 *   3. `decidirDestino` con la historia de autorizaciones de ese teléfono:
 *        captura      → a esa captura (transacción);
 *        sin_asignar  → a «sin asignar» con candidatas y motivo;
 *        ninguno      → camino de siempre.
 *
 * Un teléfono de reenvío con una captura v2 abierta (o dentro del margen)
 * NUNCA alimenta otra captura, ni tradicional ni de Central Pro.
 *
 * SIN PÉRDIDA: el mensaje ya está guardado en `whatsapp_messages` antes de
 * llegar aquí. Si algo falla después de saber que es de la v2, se responde a
 * Twilio como consumido y el RECONCILIADOR lo retoma (cada minuto, últimas
 * 24 h). Como la decisión depende solo de la historia y de la hora de llegada
 * guardadas, reprocesarlo da lo mismo.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";
import { capturaV2Activa, enmascararTelefono, margenMs, normalizarTelefono } from "./config.ts";
import { enTransaccion } from "./borradores.ts";
import { insertarEnCaptura, type MensajeEntrante } from "./capturas.ts";
import { dependencias, type AdjuntoGuardado } from "./dependencias.ts";
import { decidirDestino, type Destino } from "./destino.ts";
import type { Payload } from "./mensaje.ts";
import { esTelefonoDeReenvio, verificarPorMensaje } from "./telefonos.ts";

type Consultor = Pick<PoolClient, "query">;

let esquemaListo = false;
export function marcarEsquemaListo(v: boolean): void {
  esquemaListo = v;
}
export function capturaV2Lista(): boolean {
  return capturaV2Activa() && esquemaListo;
}

async function decidir(c: Consultor, telefono: string, recibidoMs: number, bloquear: boolean): Promise<Destino> {
  const margen = margenMs();
  const a = await c.query(
    `SELECT "sesionId", "desdeMs", "hastaMs" FROM assist_captura_autorizaciones
      WHERE telefono = $1 AND "desdeMs" <= $2 AND ("hastaMs" IS NULL OR "hastaMs" + $3 >= $2)`,
    [telefono, recibidoMs, margen],
  );
  if (!a.rows.length) return { tipo: "ninguno" };
  const ids = [...new Set(a.rows.map((x: any) => Number(x.sesionId)))];
  const estados = await c.query(
    `SELECT "sesionId", estado FROM assist_capturas WHERE "sesionId" = ANY($1)${bloquear ? " FOR SHARE" : ""}`,
    [ids],
  );
  const activas = new Set(estados.rows.filter((e: any) => e.estado === "activa").map((e: any) => Number(e.sesionId)));
  return decidirDestino({
    recibidoMs,
    margenMs: margen,
    autorizaciones: a.rows.map((x: any) => ({ sesionId: Number(x.sesionId), desdeMs: Number(x.desdeMs), hastaMs: x.hastaMs != null ? Number(x.hastaMs) : null })),
    activa: (id) => activas.has(id),
  });
}

export type Entrada = { payload: Payload; whatsappMessageId: number | null; recibidoMs: number };

/**
 * Lo llama el webhook. `true` = consumido por la v2 (el webhook responde a
 * Twilio y no sigue); `false` = sigue el camino de siempre. Apagada, `false`
 * sin consultar nada.
 */
export async function procesarEntradaV2(e: Entrada): Promise<boolean> {
  if (!capturaV2Lista()) return false;
  const telefono = normalizarTelefono(e.payload.From);
  const sid = String(e.payload.MessageSid ?? "");
  if (!telefono || !sid) return false;
  let destino: Destino;
  try {
    const v = await verificarPorMensaje(telefono, e.payload.Body, e.recibidoMs);
    if (v !== "no_aplica") {
      console.log(`[Captura v2] código de verificación de ${enmascararTelefono(telefono)}: ${v}`);
      return true;
    }
    if (!(await esTelefonoDeReenvio(db, telefono))) return false;
    destino = await decidir(db, telefono, e.recibidoMs, false);
    if (destino.tipo === "ninguno") return false;
  } catch (err: any) {
    // Sin saber si es de la v2: que siga el camino de siempre.
    console.error("[Captura v2] no se ha podido decidir el destino:", err?.message ?? err);
    return false;
  }
  try {
    await guardarEntrada(telefono, sid, e, destino);
  } catch (err: any) {
    // Es de la v2: no se le da a otra captura. El reconciliador lo retoma.
    console.error(`[Captura v2] mensaje de ${enmascararTelefono(telefono)} pendiente de reprocesar:`, err?.message ?? err);
  }
  return true;
}

async function guardarEntrada(telefono: string, sid: string, e: Entrada, previo: Destino): Promise<void> {
  // El adjunto se baja FUERA de la transacción (red). Ruta fija por SID: repetir no crea otro fichero.
  let adjunto: AdjuntoGuardado | null = null;
  const mediaUrl = e.payload.MediaUrl0 ? String(e.payload.MediaUrl0) : null;
  if (mediaUrl && Number(e.payload.NumMedia ?? 0) > 0 && !String(e.payload.Body ?? "").startsWith("BEGIN:VCARD")) {
    adjunto = await dependencias().guardarAdjunto(mediaUrl, `capturav2/${sid.replace(/[^A-Za-z0-9]/g, "")}`);
    if (adjunto.error) console.warn(`[Captura v2] adjunto sin copia: ${adjunto.error}`);
  }
  const ahoraMs = Date.now();
  const m: MensajeEntrante = { payload: e.payload, messageSid: sid, telefono, recibidoMs: e.recibidoMs, whatsappMessageId: e.whatsappMessageId, adjunto };
  const hecho = await enTransaccion(async (c) => {
    // Se decide otra vez con las capturas bloqueadas: si entretanto se cerró o pausó, manda lo de ahora.
    const destino = await decidir(c, telefono, e.recibidoMs, true);
    if (destino.tipo === "captura") {
      const r = await insertarEnCaptura(c, destino.sesionId, m, "automatica", null, ahoraMs);
      return r ? { ...r, sesionId: destino.sesionId } : null;
    }
    const d = destino.tipo === "ninguno" ? { motivo: "tras_cierre", candidatas: previo.tipo === "sin_asignar" ? previo.candidatas : previo.tipo === "captura" ? [previo.sesionId] : [] } : destino;
    await c.query(
      `INSERT INTO assist_captura_sin_asignar ("messageSid", "whatsappMessageId", telefono, "recibidoAtMs", motivo, candidatas, payload, "mediaStoredUrl", "mediaError", "mediaSha256")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT ("messageSid") DO NOTHING`,
      [sid, e.whatsappMessageId, telefono, e.recibidoMs, d.motivo, d.candidatas, JSON.stringify(e.payload), adjunto?.url ?? null, adjunto?.error ?? null, adjunto?.sha256 ?? null],
    );
    if (e.whatsappMessageId != null) await c.query(`UPDATE whatsapp_messages SET processed = true WHERE id = $1`, [e.whatsappMessageId]);
    return null;
  });
  if (hecho && hecho.tipo === "audio" && mediaUrl) dependencias().transcribir(hecho.mensajeId, mediaUrl);
}

const RE_CODIGO = /^\s*(?:mobilink[\s:]*)?\d{6}\s*$/i;

/**
 * Retoma los mensajes de teléfonos de reenvío que se quedaron sin guardar
 * (fallo a mitad del webhook o caída del proceso). Solo mira las últimas 24 h
 * y los que tienen autorizaciones cerca de su hora de llegada.
 */
export async function reconciliarEntradas(ahoraMs = Date.now()): Promise<number> {
  if (!capturaV2Lista()) return 0;
  const r = await db.query(
    `SELECT wm.id, wm.message_sid, wm.from_phone, wm.raw_payload, wm.created_at
       FROM whatsapp_messages wm
      WHERE wm.created_at > $1 AND wm.created_at < $2
        AND NOT EXISTS (SELECT 1 FROM whatsapp_capture_messages m WHERE m.message_sid = wm.message_sid)
        AND NOT EXISTS (SELECT 1 FROM assist_captura_sin_asignar s WHERE s."messageSid" = wm.message_sid)
        AND EXISTS (SELECT 1 FROM assist_captura_autorizaciones a
                     WHERE a.telefono = regexp_replace(wm.from_phone, '^whatsapp:', '')
                       AND a."desdeMs" <= wm.created_at AND (a."hastaMs" IS NULL OR a."hastaMs" + $3 >= wm.created_at))
      ORDER BY wm.created_at ASC LIMIT 50`,
    [ahoraMs - 86_400_000, ahoraMs - 60_000, margenMs()],
  );
  let n = 0;
  for (const f of r.rows) {
    let payload: Payload;
    try {
      payload = JSON.parse(f.raw_payload ?? "{}");
    } catch {
      continue;
    }
    if (RE_CODIGO.test(String(payload.Body ?? ""))) continue; // códigos de verificación: nunca a una captura
    const telefono = normalizarTelefono(f.from_phone);
    if (!telefono || !(await esTelefonoDeReenvio(db, telefono))) continue;
    const recibidoMs = Number(f.created_at);
    const destino = await decidir(db, telefono, recibidoMs, false);
    if (destino.tipo === "ninguno") continue;
    try {
      await guardarEntrada(telefono, f.message_sid, { payload, whatsappMessageId: Number(f.id), recibidoMs }, destino);
      n++;
    } catch (e: any) {
      console.error("[Captura v2] reconciliador:", e?.message ?? e);
    }
  }
  if (n) console.warn(`[Captura v2] reconciliador: ${n} mensaje(s) recuperado(s)`);
  return n;
}
