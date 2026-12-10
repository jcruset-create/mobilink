/**
 * Avisos de WhatsApp de Assist · máquina de estados.
 *
 * Lógica pura, sin base de datos: qué estado queda cuando llega un callback de
 * Twilio, sea repetido, tardío o contradictorio.
 *
 * ── Estados del aviso ───────────────────────────────────────────────────────
 *
 *   pendiente ─▶ enviando ─▶ aceptada ─▶ enviada ─▶ entregada ─▶ leida
 *                  │  │          └────────┴──────▶ no_entregada | fallida
 *                  │  └─▶ incierta  (pedimos el envío y no supimos si Twilio
 *                  │                 lo aceptó: NUNCA se reintenta solo)
 *                  └─▶ pendiente    (error que no pudo llegar a Twilio:
 *                                    se reintenta con espera)
 *   pendiente ─▶ omitida | simulada | caducada
 *   incierta  ─▶ (decisión de una persona) pendiente | aceptada | descartada
 *
 * ── Los callbacks de Twilio ─────────────────────────────────────────────────
 *
 * La documentación de Twilio avisa de que los callbacks de estado pueden
 * llegar desordenados y repetidos. Las reglas:
 *
 *  1. Dentro del camino bueno se avanza, nunca se retrocede: un `sent` que
 *     llega después de un `delivered` no lo rebaja. Repetir el mismo estado no
 *     cambia nada.
 *  2. `failed` y `undelivered` cierran el aviso como fallido o no entregado
 *     cuando lo único que había era `queued`/`sending`/`sent`: el `sent` tardío
 *     de un mensaje que ya sabemos que falló no lo resucita.
 *  3. Si ya había `delivered` o `read` —el teléfono del destinatario confirmó
 *     que lo tiene— un `failed`/`undelivered` NO lo pisa: se marca el aviso
 *     como contradictorio para que lo revise alguien. Y al revés: un
 *     `delivered`/`read` que llega después de un fallo SÍ manda (es la prueba
 *     más fuerte de que llegó), y también se marca como contradictorio.
 *
 * La regla 3 es una decisión prudente, no una garantía de Twilio: lo que dice
 * la documentación está en `docs/alta-movil-whatsapp/plan-tecnico.md`.
 */

export type EstadoAviso =
  | "pendiente"
  | "enviando"
  | "aceptada"
  | "enviada"
  | "entregada"
  | "leida"
  | "no_entregada"
  | "fallida"
  | "incierta"
  | "omitida"
  | "simulada"
  | "caducada"
  | "descartada";

/** Estados en los que el aviso ya no espera nada de nadie. */
export const ESTADOS_CERRADOS: ReadonlySet<EstadoAviso> = new Set([
  "leida", "no_entregada", "fallida", "omitida", "simulada", "caducada", "descartada",
]);

/** Estados que bloquean encolar otro aviso igual (todavía puede salir). */
export const ESTADOS_EN_CURSO: ReadonlySet<EstadoAviso> = new Set([
  "pendiente", "enviando", "incierta",
]);

/** Estados que dicen que Twilio tiene el mensaje (se le puede aplicar un callback). */
const CAMINO_BUENO: EstadoAviso[] = ["aceptada", "enviada", "entregada", "leida"];
const rango = (e: EstadoAviso): number => CAMINO_BUENO.indexOf(e);

/** Traduce el `MessageStatus` de Twilio al estado del aviso. `null` = no lo usamos. */
export function estadoDeTwilio(s: unknown): EstadoAviso | null {
  switch (String(s ?? "").trim().toLowerCase()) {
    case "accepted":
    case "scheduled":
    case "queued":
    case "sending":
      return "aceptada";
    case "sent":
      return "enviada";
    case "delivered":
      return "entregada";
    case "read":
      return "leida";
    case "undelivered":
      return "no_entregada";
    case "failed":
    case "canceled":
      return "fallida";
    default:
      return null;
  }
}

export type ResultadoCallback =
  | { aplicar: true; estado: EstadoAviso; contradictorio: boolean; motivo: string }
  | { aplicar: false; contradictorio: boolean; motivo: string };

/**
 * Qué hacer con un callback que dice `entrante` sobre un aviso que está en `actual`.
 */
export function aplicarCallback(actual: EstadoAviso, entrante: EstadoAviso): ResultadoCallback {
  if (actual === entrante) return { aplicar: false, contradictorio: false, motivo: "repetido" };

  // Avisos que nunca llegaron a Twilio: ningún callback puede ser suyo.
  if (actual === "pendiente" || actual === "omitida" || actual === "simulada" || actual === "caducada") {
    return { aplicar: false, contradictorio: true, motivo: `callback sobre un aviso ${actual}` };
  }

  /*
   * `enviando` o `incierta` + callback = Twilio SÍ tenía el mensaje. Es la
   * mejor conciliación posible de un envío incierto: se acepta el estado que
   * diga, sea bueno o malo.
   */
  if (actual === "enviando" || actual === "incierta" || actual === "descartada") {
    return {
      aplicar: true,
      estado: entrante,
      contradictorio: actual === "descartada",
      motivo: `conciliado desde ${actual}`,
    };
  }

  const negativoEntrante = entrante === "fallida" || entrante === "no_entregada";
  const negativoActual = actual === "fallida" || actual === "no_entregada";

  if (negativoEntrante) {
    if (negativoActual) return { aplicar: false, contradictorio: false, motivo: "ya fallido" };
    if (rango(actual) >= rango("entregada")) {
      return { aplicar: false, contradictorio: true, motivo: `${entrante} después de ${actual}: se mantiene ${actual}` };
    }
    return { aplicar: true, estado: entrante, contradictorio: false, motivo: "fallo" };
  }

  // Entrante del camino bueno.
  if (negativoActual) {
    if (rango(entrante) >= rango("entregada")) {
      return { aplicar: true, estado: entrante, contradictorio: true, motivo: `${entrante} después de ${actual}` };
    }
    return { aplicar: false, contradictorio: false, motivo: `${entrante} tardío tras ${actual}` };
  }
  if (rango(entrante) > rango(actual)) {
    return { aplicar: true, estado: entrante, contradictorio: false, motivo: "avance" };
  }
  return { aplicar: false, contradictorio: false, motivo: `${entrante} tardío tras ${actual}` };
}

/** Etiqueta en castellano para el panel y los registros. */
export const ETIQUETA_ESTADO: Record<EstadoAviso, string> = {
  pendiente: "En cola",
  enviando: "Enviándose",
  aceptada: "Aceptado por Twilio",
  enviada: "Enviado",
  entregada: "Entregado",
  leida: "Leído",
  no_entregada: "No entregado",
  fallida: "Fallido",
  incierta: "Incierto (revisar)",
  omitida: "No enviado",
  simulada: "Simulado (no enviado)",
  caducada: "Caducado sin enviar",
  descartada: "Descartado",
};
