/**
 * Colores de estado del diseño nuevo de OTF, con un criterio único:
 *
 *   Planificada → amarillo   Pendiente → ámbar   En curso → azul
 *   Completada  → verde      Cancelada → rojo    Cerrada  → gris
 *
 * Los estados son los reales del sistema (otf.status y otf_trabajos.status);
 * aquí solo se decide cómo se ven y cómo se llaman.
 */

export type Tono = "amarillo" | "ambar" | "azul" | "verde" | "rojo" | "gris";

export const CLASE_TONO: Record<Tono, string> = {
  amarillo: "border-yellow-400/60 bg-yellow-400/10 text-yellow-300",
  ambar: "border-amber-500/60 bg-amber-500/15 text-amber-300",
  azul: "border-sky-400/60 bg-sky-500/15 text-sky-300",
  verde: "border-emerald-400/60 bg-emerald-500/15 text-emerald-300",
  rojo: "border-red-400/60 bg-red-500/15 text-red-300",
  gris: "border-slate-500/60 bg-slate-500/15 text-slate-300",
};

export const ESTADO_OTF: Record<string, { texto: string; tono: Tono }> = {
  planificada: { texto: "Planificada", tono: "amarillo" },
  en_curso: { texto: "En curso", tono: "azul" },
  finalizada: { texto: "Completada", tono: "verde" },
  cancelada: { texto: "Cancelada", tono: "rojo" },
  cerrada: { texto: "Cerrada", tono: "gris" },
};

export const ESTADO_TRABAJO: Record<string, { texto: string; tono: Tono }> = {
  pendiente: { texto: "Pendiente", tono: "ambar" },
  en_proceso: { texto: "En curso", tono: "azul" },
  finalizado: { texto: "Completado", tono: "verde" },
  no_realizado: { texto: "No realizado", tono: "rojo" },
};

/** El estado de una OTF tal como se enseña (la que espera a una asistencia sale «Pendiente»). */
export function estadoVisibleOtf(o: { status?: string | null; enEspera?: boolean | null }): { texto: string; tono: Tono } {
  if (o.enEspera) return { texto: "Pendiente", tono: "ambar" };
  return ESTADO_OTF[o.status ?? ""] ?? { texto: o.status ?? "—", tono: "gris" };
}

export function otfAbierta(o: { status?: string | null }): boolean {
  return o.status !== "finalizada" && o.status !== "cancelada";
}

/** Fondo, tarjeta y borde del diseño nuevo. */
export const COLOR = {
  fondo: "bg-[#0b1224]",
  tarjeta: "bg-[#111a2e]",
  borde: "border-white/[0.07]",
};
