/**
 * Avisos al operario: mensajes desde el PC a la app del taller y el aviso de
 * «trabajo nuevo». Lógica pura, la misma en el servidor y en el panel.
 */

export const MAX_TEXTO_MENSAJE = 500;

/** Los botones de mensaje rápido del PC. */
export const MENSAJES_RAPIDOS = [
  "Pasa por oficina",
  "Llama a la oficina",
  "Cliente esperando",
  "Revisa la tablet",
];

export const PARA_TODOS = "todos";

export type DestinoMensaje = {
  techName: string;
  entregadoAtMs: number | null;
  leidoAtMs: number | null;
  /** Si tiene la app del taller. Sin dato: sí. */
  tieneApp?: boolean;
};

export type MensajeOperario = {
  id: number;
  workshopId: string | null;
  autor: string;
  texto: string;
  urgente: boolean;
  createdAtMs: number;
  destinos: DestinoMensaje[];
};

/** El texto, limpio; o el motivo por el que no se puede enviar. */
export function validarMensaje(texto: unknown, para: unknown): { texto: string } | { error: string } {
  const t = String(texto ?? "").replace(/\s+/g, " ").trim();
  if (!t) return { error: "Escribe el mensaje." };
  if (t.length > MAX_TEXTO_MENSAJE) return { error: `El mensaje no puede pasar de ${MAX_TEXTO_MENSAJE} caracteres.` };
  const lista = Array.isArray(para) ? para : [para];
  if (!lista.some((p) => String(p ?? "").trim())) return { error: "Elige al menos un operario." };
  return { texto: t };
}

/**
 * A quién va de verdad: los nombres elegidos que existen y están de alta, o
 * todos los de alta del taller si se eligió «todos». Sin repetidos.
 */
export function destinatarios(
  para: unknown,
  tecnicos: ReadonlyArray<{ name: string; activo?: boolean | null; workshopId?: string | null }>,
  workshopId: string | null
): string[] {
  const deAlta = tecnicos.filter((t) => t?.name && t.activo !== false);
  const lista = (Array.isArray(para) ? para : [para]).map((p) => String(p ?? "").trim()).filter(Boolean);
  if (lista.includes(PARA_TODOS)) {
    return [...new Set(deAlta.filter((t) => !workshopId || !t.workshopId || t.workshopId === workshopId).map((t) => t.name))];
  }
  const nombres = new Set(deAlta.map((t) => t.name));
  return [...new Set(lista.filter((n) => nombres.has(n)))];
}

/**
 * A quién hay que avisar de «trabajo nuevo» al guardar un trabajo: los que
 * están en él ahora y no lo estaban antes, solo si el trabajo está activo.
 * Si antes no estaba activo (pendiente de validar, en cola), todos son nuevos.
 */
export function nuevosEnTrabajo(
  antes: { status?: string | null; assignedNames?: string[] | null } | null,
  despues: { status?: string | null; assignedNames?: string[] | null }
): string[] {
  if (despues.status !== "activo") return [];
  const ahora = (despues.assignedNames ?? []).filter(Boolean);
  if (!antes || antes.status !== "activo") return [...new Set(ahora)];
  const previos = new Set((antes.assignedNames ?? []).filter(Boolean));
  return [...new Set(ahora.filter((n) => !previos.has(n)))];
}

/** «✓✓ 16:43», «✓ entregado», «○ sin leer». */
export function estadoDeDestino(d: DestinoMensaje, hora: (ms: number) => string): { texto: string; leido: boolean } {
  if (d.leidoAtMs) return { texto: `✓✓ ${d.techName} ${hora(d.leidoAtMs)}`, leido: true };
  if (d.entregadoAtMs) return { texto: `✓ ${d.techName} sin leer`, leido: false };
  if (d.tieneApp === false) return { texto: `📵 ${d.techName} sin app: avísale de palabra`, leido: false };
  return { texto: `○ ${d.techName} sin abrir la app`, leido: false };
}

/** Por si la columna llega como texto JSON o como array. */
export function nombresDe(valor: unknown): string[] {
  if (Array.isArray(valor)) return valor.map(String);
  try {
    const v = JSON.parse(String(valor ?? "[]"));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}
