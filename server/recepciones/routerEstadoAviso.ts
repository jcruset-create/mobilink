/**
 * El callback de estado de Twilio para los avisos de Recepciones.
 *
 * «ENVIADO» en el registro sólo quiere decir que Twilio aceptó el mensaje. Si
 * el número no tiene WhatsApp, o el mensaje cae fuera de las 24 horas sin
 * plantilla, eso se sabe DESPUÉS, y lo cuenta Twilio llamando aquí.
 *
 * Mismo criterio que el de las encuestas (`satisfaction/routerCallback.ts`):
 * sin sesión —lo llama Twilio— pero con firma obligatoria, porque un callback
 * colado diría que a un cliente le llegó lo que no le llegó. El SID no se cree
 * por venir escrito: se busca en la tabla. Siempre 200 con firma válida, para
 * que Twilio no reintente lo que nunca se va a aplicar.
 */

import { Router, urlencoded, type Request } from "express";

import { firmaTwilioValida, urlsDeFirma } from "../core/twilio.ts";
import { debeAplicarseEstado } from "./domain/aviso.ts";
import * as repo from "./repository.ts";

export const RUTA_ESTADO_AVISO = "/api/recepciones-aviso/estado";

/** Lo que hacer cuando un aviso NO llega. Lo engancha quien sepa hacer algo. */
export type AlNoLlegar = (aviso: repo.Aviso & { empresaId: string }, error: string | null) => Promise<void>;

/** Apunta el estado que cuenta Twilio. Devuelve si se ha apuntado. */
export async function aplicarEstadoAviso(p: { sid: string; estado: string; error: string | null }, alNoLlegar?: AlNoLlegar): Promise<boolean> {
  const aviso = await repo.avisoPorReferencia(p.sid);
  if (!aviso) return false;
  if (!debeAplicarseEstado(aviso.estadoEntrega, p.estado)) return false;
  await repo.fijarEntregaAviso(aviso.id, { estado: p.estado.toLowerCase(), error: p.error });
  const fallo = ["failed", "undelivered"].includes(p.estado.toLowerCase());
  if (fallo && alNoLlegar) await alNoLlegar(aviso, p.error);
  return true;
}

export function createEstadoAvisoRouter(alNoLlegar?: AlNoLlegar): Router {
  const router = Router();
  // Twilio manda `application/x-www-form-urlencoded`, no JSON.
  router.use(urlencoded({ extended: false, limit: "16kb" }));

  router.post("/", async (req: Request, res) => {
    const cuerpo = (req.body ?? {}) as Record<string, unknown>;
    const valida = firmaTwilioValida({
      firma: req.headers["x-twilio-signature"] as string | undefined,
      urls: urlsDeFirma({ host: req.get("host"), reenviado: req.get("x-forwarded-host") }, RUTA_ESTADO_AVISO),
      cuerpo,
    });
    if (!valida) {
      console.warn("[Recepciones] callback de estado con firma inválida, rechazado");
      return res.status(403).send("forbidden");
    }
    const sid = String(cuerpo.MessageSid ?? cuerpo.SmsSid ?? "").trim();
    const estado = String(cuerpo.MessageStatus ?? cuerpo.SmsStatus ?? "").trim();
    const error = cuerpo.ErrorCode == null || cuerpo.ErrorCode === "" ? null : String(cuerpo.ErrorCode);
    if (sid && estado) {
      try {
        await aplicarEstadoAviso({ sid, estado, error }, alNoLlegar);
      } catch (e) {
        console.error("[Recepciones] callback de estado:", (e as Error).message);
      }
    }
    return res.status(200).send("ok");
  });

  return router;
}
