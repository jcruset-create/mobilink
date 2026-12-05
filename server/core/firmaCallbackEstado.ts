/**
 * Firma de Twilio en los callbacks de ESTADO que todavía no la comprobaban:
 *
 *   · `POST /api/whatsapp/status`               — WhatsApp de seguimiento y de citas
 *   · `POST /api/administracion/whatsapp-status` — WhatsApp de recobros
 *
 * Los otros tres webhooks de Twilio ya la exigían: `/api/whatsapp/inbound`, el
 * de encuestas (`satisfaction/routerCallback.ts`) y el de avisos de
 * recepciones (`recepciones/routerEstadoAviso.ts`). Se usa el mismo validador
 * (`firmaTwilioValida` + `urlsDeFirma`), con las mismas URLs candidatas.
 *
 * ── Por qué con dos modos, y por qué empieza registrando ────────────────────
 *
 * Twilio firma sobre la URL EXACTA a la que llama, que aquí no viene de la
 * consola de Twilio sino de nuestro propio `statusCallback` al enviar: unas
 * veces `PUBLIC_APP_URL`, otras el `.onrender.com` y otras el dominio
 * canónico. `urlsDeFirma` prueba el host que llegó además de los conocidos,
 * así que debería casar siempre. Pero en producción no hay ninguna prueba de
 * que un callback de estado firmado se haya validado bien (las encuestas, que
 * ya lo exigen, todavía no han enviado ninguna).
 *
 * Si la validación fallara para Twilio de verdad, los estados de WhatsApp
 * (enviado, entregado, leído) dejarían de actualizarse en asistencias, citas y
 * recobros sin que nada falle de forma visible. Por eso:
 *
 *   · `registrar` (por defecto): se comprueba la firma de TODAS las llamadas y
 *     se escribe en el log si es válida o no, con las URLs probadas, pero se
 *     sigue procesando como hasta ahora. Cero cambio de comportamiento.
 *   · `exigir`: sin firma válida, 403 y no se toca nada.
 *
 * Se pasa a `exigir` con `TWILIO_FIRMA_ESTADO=exigir` cuando el log de
 * producción enseñe que las llamadas de Twilio salen válidas. Volver atrás es
 * quitar la variable: no hace falta desplegar.
 */

import type { RequestHandler } from "express";

import { firmaTwilioValida, urlsDeFirma } from "./twilio.ts";

export type ModoFirma = "registrar" | "exigir";

export function modoFirmaEstado(): ModoFirma {
  return String(process.env.TWILIO_FIRMA_ESTADO ?? "").trim().toLowerCase() === "exigir" ? "exigir" : "registrar";
}

export type Veredicto = { valida: boolean; urls: string[]; procesar: boolean };

/** Decide sin Express, para poder probarlo. */
export function veredictoFirma(p: {
  firma: string | undefined;
  host: string | undefined;
  reenviado: string | undefined;
  ruta: string;
  cuerpo: Record<string, unknown>;
  modo: ModoFirma;
}): Veredicto {
  const urls = urlsDeFirma({ host: p.host ?? null, reenviado: p.reenviado ?? null }, p.ruta);
  const valida = firmaTwilioValida({ firma: p.firma, urls, cuerpo: p.cuerpo });
  return { valida, urls, procesar: valida || p.modo === "registrar" };
}

/* ── Recuento para verificar en Render ─────────────────────────────────────
 *
 * Para pasar a `exigir` no basta con no ver errores: hace falta saber que las
 * llamadas de Twilio SÍ se están validando. Se cuentan válidas e inválidas por
 * ruta y se escribe un resumen cada hora (solo si hubo llamadas). Sin SID, sin
 * firma, sin teléfonos: solo números.
 */
const recuento = new Map<string, { validas: number; invalidas: number }>();

export function anotarVeredicto(etiqueta: string, valida: boolean): void {
  const r = recuento.get(etiqueta) ?? { validas: 0, invalidas: 0 };
  if (valida) r.validas++; else r.invalidas++;
  recuento.set(etiqueta, r);
}

/** Devuelve las líneas del resumen y pone los contadores a cero. */
export function resumenYReiniciar(): string[] {
  const lineas = [...recuento.entries()].map(([e, r]) =>
    `[Twilio] firma de callbacks (${e}), última hora: ${r.validas} válidas, ${r.invalidas} inválidas · modo ${modoFirmaEstado()}`);
  recuento.clear();
  return lineas;
}

let resumenArrancado = false;
function arrancarResumen(): void {
  if (resumenArrancado) return;
  resumenArrancado = true;
  setInterval(() => { for (const l of resumenYReiniciar()) console.log(l); }, 3_600_000).unref?.();
}

/**
 * Middleware para poner DESPUÉS de `express.urlencoded` (la firma se calcula
 * sobre los parámetros del formulario) y ANTES del manejador de siempre.
 *
 * Nunca escribe en el log el cuerpo ni la firma: solo el SID, el resultado y
 * las URLs probadas, que es lo que hace falta para diagnosticar.
 */
export function firmaTwilioEnEstado(ruta: string, etiqueta: string): RequestHandler {
  arrancarResumen();
  return (req, res, next) => {
    const modo = modoFirmaEstado();
    const v = veredictoFirma({
      firma: req.headers["x-twilio-signature"] as string | undefined,
      host: req.get("host") ?? undefined,
      reenviado: req.get("x-forwarded-host") ?? undefined,
      ruta,
      cuerpo: (req.body ?? {}) as Record<string, unknown>,
      modo,
    });
    anotarVeredicto(etiqueta, v.valida);
    if (!v.valida) {
      // Solo los últimos 6 caracteres del SID: suficiente para cruzarlo con la
      // consola de Twilio, sin dejar el identificador entero en el log.
      const sidCompleto = String((req.body as any)?.MessageSid ?? "");
      const sid = sidCompleto ? `…${sidCompleto.slice(-6)}` : "";
      console.warn(
        `[Twilio] ${etiqueta}: firma ausente o inválida (modo ${modo}${v.procesar ? ", se procesa igual" : ", rechazada"}).`,
        process.env.TWILIO_AUTH_TOKEN ? "" : "Falta TWILIO_AUTH_TOKEN.",
        req.headers["x-twilio-signature"] ? "" : "Sin cabecera x-twilio-signature.",
        sid ? `SID ${sid}.` : "",
        `URLs probadas: ${v.urls.join(" , ")}`,
      );
    }
    if (!v.procesar) return res.status(403).send("Forbidden");
    next();
  };
}
