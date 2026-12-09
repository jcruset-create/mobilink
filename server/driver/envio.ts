/**
 * Mobilink Driver · mandar el enlace al conductor.
 *
 * ── Simulado por defecto ────────────────────────────────────────────────────
 *
 * Mientras `DRIVER_ENVIO_REAL` no valga "1" NO sale ningún mensaje: la
 * solicitud se crea, el panel enseña el enlace para copiarlo y el envío queda
 * como «simulado». Así se puede probar en cualquier entorno —incluido
 * producción antes de dar el visto bueno— sin escribir a ningún cliente.
 *
 * ── WhatsApp necesita plantilla ─────────────────────────────────────────────
 *
 * WhatsApp solo deja escribir texto libre a quien te ha escrito en las últimas
 * 24 horas. A un conductor que no ha escrito hay que mandarle una plantilla
 * aprobada por Meta. Se configura en `DRIVER_WHATSAPP_CONTENT_SID` (Content
 * API de Twilio) con dos variables: {{1}} quién lo pide y {{2}} el enlace.
 * Sin ella, el envío real por WhatsApp se niega con un motivo claro y el
 * operador puede usar SMS o copiar el enlace.
 *
 * ── Qué se registra ─────────────────────────────────────────────────────────
 *
 * Nunca el texto (lleva el enlace, que es la credencial) ni el teléfono
 * entero. Solo el SID de Twilio y el teléfono tapado.
 */

import { aE164, aWhatsApp, clienteTwilio, enmascararTelefono, hayCredencialesTwilio, numeroWhatsAppEmisor } from "../core/twilio.ts";
import type { Canal } from "./mensaje.ts";

export type ResultadoEnvio = {
  estado: "simulado" | "enviado" | "fallido" | "copiado";
  sid?: string | null;
  error?: string | null;
};

export type PeticionEnvio = {
  canal: Canal;
  telefono: string | null;
  texto: string;
  firma: string;
  url: string;
};

export type Enviador = (p: PeticionEnvio) => Promise<ResultadoEnvio>;

export function envioRealActivo(): boolean {
  return process.env.DRIVER_ENVIO_REAL === "1";
}

const enviadorTwilio: Enviador = async (p) => {
  if (!hayCredencialesTwilio()) return { estado: "fallido", error: "Twilio no está configurado en este servidor" };
  if (!p.telefono) return { estado: "fallido", error: "Falta el teléfono" };
  try {
    if (p.canal === "sms") {
      const from = process.env.TWILIO_SMS_FROM;
      if (!from) return { estado: "fallido", error: "Falta TWILIO_SMS_FROM para enviar SMS" };
      const m = await clienteTwilio().messages.create({ from, to: aE164(p.telefono), body: p.texto });
      return { estado: "enviado", sid: m.sid };
    }
    const contentSid = process.env.DRIVER_WHATSAPP_CONTENT_SID;
    if (!contentSid) {
      return { estado: "fallido", error: "Falta la plantilla de WhatsApp (DRIVER_WHATSAPP_CONTENT_SID). Usa SMS o copia el enlace." };
    }
    const m = await clienteTwilio().messages.create({
      from: numeroWhatsAppEmisor(),
      to: aWhatsApp(p.telefono),
      contentSid,
      contentVariables: JSON.stringify({ 1: p.firma, 2: p.url }),
    });
    return { estado: "enviado", sid: m.sid };
  } catch (e: any) {
    console.error(`[Driver] envío ${p.canal} a ${enmascararTelefono(p.telefono)} falló:`, e?.code ?? e?.message);
    return { estado: "fallido", error: "El proveedor de mensajería ha rechazado el envío" };
  }
};

let enviadorActual: Enviador = enviadorTwilio;

/** Solo para pruebas: sustituye a Twilio por un doble. */
export function usarEnviador(e: Enviador | null): void {
  enviadorActual = e ?? enviadorTwilio;
}

export async function enviarEnlace(p: PeticionEnvio): Promise<ResultadoEnvio> {
  if (p.canal === "copiar") return { estado: "copiado" };
  if (!envioRealActivo()) {
    console.log(`[Driver] envío SIMULADO por ${p.canal} a ${enmascararTelefono(p.telefono)}`);
    return { estado: "simulado" };
  }
  return enviadorActual(p);
}
