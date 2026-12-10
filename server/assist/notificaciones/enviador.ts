/**
 * Avisos de WhatsApp de Assist · el único sitio que llama a Twilio.
 *
 * Sustituible por un doble en las pruebas (`usarEnviador`): ninguna prueba
 * llama a Twilio de verdad.
 *
 * ── Qué significa cada fallo ────────────────────────────────────────────────
 *
 * Lo que importa de un error no es su texto, sino si Twilio PUEDE haber
 * aceptado el mensaje. Comprobado en el cliente que usa este proyecto
 * (`twilio` 6.0.2):
 *
 *   · `RestException` trae `status` (HTTP) y `code` (código de Twilio): hubo
 *     respuesta, así que sabemos lo que pasó.
 *   · El cliente NO reintenta por su cuenta salvo que se active `autoRetry`
 *     (por defecto `false`, `lib/base/RequestClient.js`), y aquí no se activa:
 *     no hay reintentos escondidos que puedan duplicar un envío.
 *   · La creación de mensajes no admite clave de idempotencia en la API
 *     (`lib/rest/api/v2010/account/message.d.ts` no tiene ningún parámetro así).
 *     Por eso un envío dudoso no se puede repetir sin riesgo de duplicarlo.
 *
 * Clasificación:
 *
 *   · aceptado      → Twilio devolvió el mensaje con su SID.
 *   · rechazado     → 4xx (salvo 429): Twilio lo vio y dijo que no. Definitivo.
 *   · reintentable  → 429 (demasiadas peticiones), o un error de red de los que
 *                     ocurren ANTES de conectar (DNS, conexión rechazada): la
 *                     petición no llegó a Twilio.
 *   · incierto      → 5xx, tiempo agotado, conexión cortada a mitad o cualquier
 *                     cosa que no sepamos clasificar: puede haber salido.
 *   · bloqueado     → el entorno de pruebas (#877) cortó la salida. Definitivo.
 */

import { clienteTwilio, hayCredencialesTwilio, numeroWhatsAppEmisor } from "../../core/twilio.ts";

export type PeticionEnvio = {
  telefonoE164: string;
  contentSid: string;
  variables: Record<string, string>;
  urlEstado: string | null;
};

export type ResultadoEnvio =
  | { tipo: "aceptado"; sid: string; estadoTwilio: string | null }
  | { tipo: "rechazado"; errorCode: string | null; errorTexto: string }
  | { tipo: "reintentable"; errorTexto: string }
  | { tipo: "incierto"; errorTexto: string }
  | { tipo: "bloqueado"; errorTexto: string };

export type Enviador = (p: PeticionEnvio) => Promise<ResultadoEnvio>;

/** Errores de red que ocurren antes de que la petición salga hacia Twilio. */
const ANTES_DE_CONECTAR = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"]);

export function clasificarError(e: any): ResultadoEnvio {
  const texto = String(e?.message ?? e ?? "error desconocido").slice(0, 300);
  if (e?.code === "STAGING_BLOQUEADO") return { tipo: "bloqueado", errorTexto: texto };
  const status = Number(e?.status);
  if (Number.isFinite(status) && status > 0) {
    if (status === 429) return { tipo: "reintentable", errorTexto: texto };
    if (status >= 400 && status < 500) {
      return { tipo: "rechazado", errorCode: e?.code != null ? String(e.code) : null, errorTexto: texto };
    }
    return { tipo: "incierto", errorTexto: `HTTP ${status}: ${texto}` };
  }
  const codigoRed = String(e?.code ?? e?.cause?.code ?? "");
  if (ANTES_DE_CONECTAR.has(codigoRed)) return { tipo: "reintentable", errorTexto: `${codigoRed}: ${texto}` };
  return { tipo: "incierto", errorTexto: codigoRed ? `${codigoRed}: ${texto}` : texto };
}

const enviadorTwilio: Enviador = async (p) => {
  if (!hayCredencialesTwilio()) {
    return { tipo: "rechazado", errorCode: null, errorTexto: "Twilio no está configurado en este servidor" };
  }
  try {
    const m = await clienteTwilio().messages.create({
      from: numeroWhatsAppEmisor(),
      to: `whatsapp:${p.telefonoE164}`,
      contentSid: p.contentSid,
      contentVariables: JSON.stringify(p.variables),
      ...(p.urlEstado ? { statusCallback: p.urlEstado } : {}),
    });
    return { tipo: "aceptado", sid: m.sid, estadoTwilio: m.status ?? null };
  } catch (e) {
    return clasificarError(e);
  }
};

let actual: Enviador = enviadorTwilio;

/** Solo para pruebas: sustituye a Twilio por un doble. `null` vuelve al real. */
export function usarEnviador(e: Enviador | null): void {
  actual = e ?? enviadorTwilio;
}

export function enviar(p: PeticionEnvio): Promise<ResultadoEnvio> {
  return actual(p);
}
