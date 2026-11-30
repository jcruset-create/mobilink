/**
 * El aviso de «trabajo nuevo» como urgente: suena en la app hasta que el
 * técnico pulsa «Ver la tarea», y la oficina ve si lo ha visto.
 *
 * Lógica pura: el estado que se pinta en el PC y cuándo volver a avisar.
 */

export type AvisoTrabajo = {
  jobId: number;
  techName: string;
  avisadoAtMs: number;
  vistoAtMs: number | null;
  reenvios: number;
  ultimoAvisoAtMs: number;
  /** Si el técnico tiene la app del taller en algún móvil. Sin dato: sí. */
  tieneApp?: boolean;
};

/** Cuánto vale haber abierto la app para contar como «tiene la app». */
export const APP_RECIENTE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * ¿Tiene este técnico la app del taller? Sí si el móvil se ha dado de alta
 * para avisos push, o si ha abierto la app en los últimos 30 días.
 */
export function tieneAppTaller(token: unknown, appVistoAtMs: unknown, ahoraMs: number): boolean {
  if (String(token ?? "").trim()) return true;
  const visto = Number(appVistoAtMs);
  return Number.isFinite(visto) && visto > 0 && ahoraMs - visto <= APP_RECIENTE_MS;
}

export const REAVISO_CADA_MS = 2 * 60 * 1000;
export const MAX_REENVIOS = 5;
export const SIN_VER_ROJO_MS = 10 * 60 * 1000;

export type EstadoAviso = { texto: string; tono: "visto" | "espera" | "tarde" | "sinapp" };

const hora = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** «📱 José visto 16:43», «⏳ Alejandro sin ver · hace 2 min» o en rojo pasados 10 min. */
export function estadoDeAviso(a: AvisoTrabajo, ahoraMs: number, horaDe: (ms: number) => string = hora): EstadoAviso {
  if (a.vistoAtMs) return { texto: `📱 ${a.techName} visto ${horaDe(a.vistoAtMs)}`, tono: "visto" };
  // Sin app no puede verlo: gris, para avisarle de palabra, no rojo.
  if (a.tieneApp === false) return { texto: `📵 ${a.techName} sin app`, tono: "sinapp" };
  const min = Math.max(0, Math.floor((ahoraMs - a.avisadoAtMs) / 60000));
  const hace = min < 1 ? "ahora" : `hace ${min} min`;
  if (ahoraMs - a.avisadoAtMs >= SIN_VER_ROJO_MS) return { texto: `⚠ ${a.techName} sin ver · ${hace}`, tono: "tarde" };
  return { texto: `⏳ ${a.techName} sin ver · ${hace}`, tono: "espera" };
}

/** ¿Hay que volver a mandarle el aviso? Solo si sigue en el trabajo activo y no lo ha visto. */
export function debeReavisar(
  a: AvisoTrabajo,
  ahoraMs: number,
  trabajo: { status?: string | null; assignedNames?: string[] | null } | null
): boolean {
  if (a.vistoAtMs) return false;
  if (a.tieneApp === false) return false;
  if (!trabajo || trabajo.status !== "activo") return false;
  if (!(trabajo.assignedNames ?? []).includes(a.techName)) return false;
  if (a.reenvios >= MAX_REENVIOS) return false;
  return ahoraMs - a.ultimoAvisoAtMs >= REAVISO_CADA_MS;
}

/** Los avisos de un trabajo, en el orden de sus técnicos (responsable primero). */
export function avisosDelTrabajo(avisos: AvisoTrabajo[], jobId: number, nombres: string[]): AvisoTrabajo[] {
  const delTrabajo = avisos.filter((a) => a.jobId === jobId);
  return nombres.map((n) => delTrabajo.find((a) => a.techName === n)).filter((a): a is AvisoTrabajo => Boolean(a));
}
