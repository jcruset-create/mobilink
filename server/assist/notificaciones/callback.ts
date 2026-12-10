/**
 * Avisos de WhatsApp de Assist · callbacks de estado de Twilio.
 *
 * Se engancha al principio de `POST /api/whatsapp/status` (`server/index.ts`),
 * sin cambiar nada de lo que esa ruta hace después con citas y con el
 * `waStatus` antiguo.
 *
 * FIRMA OBLIGATORIA: un callback solo cambia el estado de un aviso si trae una
 * firma de Twilio válida, sea cual sea `TWILIO_FIRMA_ESTADO` (#870). Esa
 * variable decide qué hace la ruta antigua; el outbox no da por buena una
 * firma inválida nunca. Los callbacks con firma mala se anotan igualmente en
 * `assist_notificacion_eventos` para poder diagnosticar una URL mal configurada.
 */

import { firmaTwilioValida, urlsDeFirma } from "../../core/twilio.ts";
import { outboxActivo } from "./config.ts";
import { anotar, aplicarEstadoTwilio, type ResultadoEstado } from "./repositorio.ts";
import db from "../../db.ts";

export const RUTA_ESTADO = "/api/whatsapp/status";

export type EntradaCallback = {
  firma: string | undefined;
  host: string | undefined;
  reenviado: string | undefined;
  cuerpo: Record<string, unknown>;
};

export async function procesarCallbackAviso(e: EntradaCallback, ahoraMs = Date.now()):
Promise<ResultadoEstado | { tipo: "firma_invalida" } | { tipo: "desactivado" }> {
  if (!outboxActivo()) return { tipo: "desactivado" };
  const sid = String(e.cuerpo?.MessageSid ?? "").trim();
  const estadoTwilio = String(e.cuerpo?.MessageStatus ?? "").trim();
  if (!sid || !estadoTwilio) return { tipo: "ignorado", motivo: "callback sin MessageSid o MessageStatus" };

  const urls = urlsDeFirma({ host: e.host ?? null, reenviado: e.reenviado ?? null }, RUTA_ESTADO);
  const valida = firmaTwilioValida({ firma: e.firma, urls, cuerpo: e.cuerpo });
  const errorCode = e.cuerpo?.ErrorCode != null && String(e.cuerpo.ErrorCode).trim() !== "" ? String(e.cuerpo.ErrorCode) : null;

  if (!valida) {
    // Solo se anota si el SID es de un aviso nuestro: el resto de callbacks
    // (citas, recobros…) no es asunto de esta tabla.
    const r = await db.query(`SELECT id, estado FROM assist_notificaciones WHERE sid = $1`, [sid]);
    if (r.rows[0]) {
      await anotar(db, {
        notificacionId: r.rows[0].id, sid, tipo: "firma_invalida", estadoAntes: r.rows[0].estado,
        estadoTwilio, errorCode, firmaValida: false, aplicado: false,
        detalle: { urlsProbadas: urls, conFirma: Boolean(e.firma) }, atMs: ahoraMs,
      });
    }
    return { tipo: "firma_invalida" };
  }

  return aplicarEstadoTwilio({
    sid, estadoTwilio, errorCode, ahoraMs,
    detalle: { channelStatus: e.cuerpo?.ChannelStatusMessage ?? null },
  });
}
