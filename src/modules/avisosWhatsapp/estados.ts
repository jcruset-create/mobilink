/**
 * Avisos de WhatsApp en el panel (Alta móvil y WhatsApp · A3): qué se enseña
 * de cada aviso y qué se puede hacer con él. Lógica pura, probada en
 * `estados.test.ts`.
 *
 * La regla: ningún texto afirma que el cliente ha recibido algo sin un estado
 * que lo respalde. Verde SOLO para «Entregado» y «Leído» (el teléfono del
 * destinatario lo confirmó). «Aceptado por Twilio» y «Enviado» son azules:
 * han salido, pero no se sabe si han llegado.
 *
 * Los códigos de error de Twilio se enseñan tal cual, con el enlace a su
 * página oficial. No se traducen a un motivo mientras no se hayan verificado
 * contra esa documentación (pendiente; ver el plan técnico, S.2).
 */

export type EstadoAviso =
  | "pendiente" | "enviando" | "aceptada" | "enviada" | "entregada" | "leida"
  | "no_entregada" | "fallida" | "incierta" | "omitida" | "simulada" | "caducada" | "descartada";

export type TipoAviso = "seguimiento" | "asignada" | "en_camino" | "finalizada";

export type Tono = "gris" | "azul" | "verde" | "rojo" | "ambar";

export type AvisoPanel = {
  id: number;
  asistenciaId: number;
  tipo: TipoAviso;
  estado: EstadoAviso;
  motivo: string | null;
  modo: "simulado" | "real";
  telefono: string | null;
  errorCode: string | null;
  contradictorio: boolean;
  creadaAtMs: number;
  enviadaAtMs: number | null;
  estadoAtMs: number | null;
};

export const NOMBRE_TIPO: Record<TipoAviso, string> = {
  seguimiento: "Seguimiento",
  asignada: "Asignada",
  en_camino: "En camino",
  finalizada: "Finalizada",
};

const PRESENTACION: Record<EstadoAviso, { texto: string; tono: Tono }> = {
  pendiente: { texto: "Pendiente", tono: "gris" },
  enviando: { texto: "Enviándose", tono: "gris" },
  simulada: { texto: "Simulado (no se ha enviado)", tono: "gris" },
  aceptada: { texto: "Aceptado por Twilio", tono: "azul" },
  enviada: { texto: "Enviado", tono: "azul" },
  entregada: { texto: "Entregado", tono: "verde" },
  leida: { texto: "Leído", tono: "verde" },
  no_entregada: { texto: "No entregado", tono: "rojo" },
  fallida: { texto: "Fallido", tono: "rojo" },
  omitida: { texto: "No enviado", tono: "ambar" },
  incierta: { texto: "Envío incierto", tono: "ambar" },
  caducada: { texto: "Caducado sin enviar", tono: "ambar" },
  descartada: { texto: "Descartado", tono: "gris" },
};

export function presentacion(a: Pick<AvisoPanel, "estado">): { texto: string; tono: Tono } {
  return PRESENTACION[a.estado] ?? { texto: a.estado, tono: "gris" };
}

/** Enlace a la página oficial de un código de error de Twilio. */
export function enlaceError(code: string | null): string | null {
  const c = String(code ?? "").trim();
  return /^\d{4,6}$/.test(c) ? `https://www.twilio.com/docs/api/errors/${c}` : null;
}

/**
 * El porqué, en una línea. El motivo propio (omitido, caducado, decisión de
 * alguien) va tal cual; el de Twilio, como código sin interpretar.
 */
export function motivoDe(a: Pick<AvisoPanel, "estado" | "motivo" | "errorCode" | "contradictorio">): string | null {
  const partes: string[] = [];
  if (a.motivo) partes.push(a.motivo.replace(/\b(dar_por_enviada|descartar|reintentar)\b/g, (d) => DECISION[d] ?? d));
  if (a.errorCode) partes.push(`código de Twilio ${a.errorCode}`);
  if (a.estado === "incierta" && !a.motivo) {
    partes.push("se pidió el envío y no se supo si Twilio lo aceptó; puede haber llegado");
  }
  if (a.contradictorio) partes.push("Twilio mandó estados contradictorios: revisar");
  return partes.length ? partes.join(" · ") : null;
}

const DECISION: Record<string, string> = {
  dar_por_enviada: "darlo por enviado",
  descartar: "descartarlo",
  reintentar: "reintentarlo",
};

export type Accion = "resolver" | "reenviar";

/**
 * Qué se ofrece:
 *
 *   · `resolver` solo para un envío incierto: una persona decide si darlo por
 *     enviado o descartarlo. NUNCA «reenviar» ahí, porque puede haber llegado
 *     y saldría duplicado.
 *   · `reenviar` solo para el seguimiento y solo cuando es seguro que NO llegó
 *     (fallido o no entregado según Twilio, omitido o caducado). Para los
 *     avisos de estado no se ofrece: llegarían fuera de momento.
 *   · Nada mientras pueda salir (pendiente, enviándose) ni cuando ya llegó.
 */
export function accionesDe(a: Pick<AvisoPanel, "tipo" | "estado" | "modo">): Accion[] {
  if (a.estado === "incierta") return ["resolver"];
  if (a.tipo === "seguimiento" && a.modo === "real" &&
      (a.estado === "fallida" || a.estado === "no_entregada" || a.estado === "omitida" || a.estado === "caducada")) {
    return ["reenviar"];
  }
  return [];
}

/** El último aviso de cada tipo (el que cuenta), en el orden en que pasan. */
export function ultimosPorTipo(avisos: AvisoPanel[]): AvisoPanel[] {
  const orden: TipoAviso[] = ["seguimiento", "asignada", "en_camino", "finalizada"];
  const ultimo = new Map<TipoAviso, AvisoPanel>();
  for (const a of [...avisos].sort((x, y) => x.id - y.id)) ultimo.set(a.tipo, a);
  return orden.filter((t) => ultimo.has(t)).map((t) => ultimo.get(t)!);
}

/**
 * Sin outbox (modo legado) solo se sabe lo que guarda la asistencia: cuándo se
 * pidió el envío y el último estado que mandó Twilio. Se cuenta con las mismas
 * palabras, sin dar por recibido lo que no consta.
 */
export function presentacionLegado(
  enviadoAtMs: number | null | undefined,
  waStatus: string | null | undefined,
): { texto: string; tono: Tono } {
  if (!enviadoAtMs) return { texto: "No enviado", tono: "gris" };
  switch (waStatus) {
    case "delivered": return { texto: "Entregado", tono: "verde" };
    case "read": return { texto: "Leído", tono: "verde" };
    case "failed": return { texto: "Fallido", tono: "rojo" };
    case "undelivered": return { texto: "No entregado", tono: "rojo" };
    case "sent": return { texto: "Enviado", tono: "azul" };
    default: return { texto: "Aceptado por Twilio", tono: "azul" };
  }
}

/**
 * Texto honesto para el diario del panel tras «enviar seguimiento»: con el
 * outbox, el estado del aviso encolado; sin él, «aceptado por Twilio», que es
 * lo único que consta cuando Twilio contesta al envío.
 */
export function textoEnvioLegado(
  aviso: { etiqueta: string; motivo: string | null } | null | undefined,
  telefono: string | null | undefined,
  quien: string | number,
): string {
  if (aviso) return `WhatsApp de seguimiento: ${aviso.etiqueta}${aviso.motivo ? ` (${aviso.motivo})` : ""} · ${quien}.`;
  return `WhatsApp de seguimiento aceptado por Twilio${telefono ? ` para ${telefono}` : ""} (sin confirmar la entrega todavía): ${quien}.`;
}
