/**
 * A3 · Lectura de los avisos de WhatsApp para la lista del panel.
 *
 * Cada ficha se apunta a su asistencia y un único cargador pide las de todas
 * las fichas visibles en UNA petición (`?asistenciaIds=`), al momento y cada
 * 30 s mientras la pestaña está a la vista. Sin red o con error, cada ficha
 * conserva lo último que sabía: no se inventa un estado.
 */

import { API_BASE, fetchWithTimeout, getAdminHeaders } from "../workshopApi";
import type { AvisoPanel } from "./estados";

export type Instantanea = { modo: string | null; avisos: AvisoPanel[] | null; error: boolean };

type Oyente = (i: Instantanea) => void;

const CADA_MS = 30_000;
const oyentes = new Map<number, Set<Oyente>>();
const ultimo = new Map<number, Instantanea>();
let modo: string | null = null;
let programado: ReturnType<typeof setTimeout> | null = null;
let intervalo: ReturnType<typeof setInterval> | null = null;

async function cargar(ids: number[]): Promise<void> {
  if (!ids.length) return;
  const avisar = (id: number, i: Instantanea) => {
    ultimo.set(id, i);
    for (const o of oyentes.get(id) ?? []) o(i);
  };
  for (let i = 0; i < ids.length; i += 200) {
    const trozo = ids.slice(i, i + 200);
    try {
      const r = await fetchWithTimeout(
        `${API_BASE}/api/assist/avisos-whatsapp?asistenciaIds=${trozo.join(",")}`,
        { headers: getAdminHeaders() },
      );
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as { modo?: string; porAsistencia?: Record<string, AvisoPanel[]> };
      modo = j.modo ?? null;
      for (const id of trozo) avisar(id, { modo, avisos: j.porAsistencia?.[id] ?? [], error: false });
    } catch {
      for (const id of trozo) avisar(id, { ...(ultimo.get(id) ?? { modo, avisos: null }), error: true });
    }
  }
}

function programar(): void {
  if (programado) return;
  // Las fichas se montan casi a la vez: se juntan en una petición.
  programado = setTimeout(() => {
    programado = null;
    void cargar([...oyentes.keys()]);
  }, 50);
}

function arrancar(): void {
  if (intervalo) return;
  intervalo = setInterval(() => {
    if (typeof document === "undefined" || document.visibilityState === "visible") void cargar([...oyentes.keys()]);
  }, CADA_MS);
}

/** Una ficha se apunta a los avisos de su asistencia. Devuelve cómo desapuntarse. */
export function suscribir(asistenciaId: number, oyente: Oyente): () => void {
  let set = oyentes.get(asistenciaId);
  if (!set) oyentes.set(asistenciaId, (set = new Set()));
  set.add(oyente);
  const ya = ultimo.get(asistenciaId);
  if (ya) oyente(ya);
  programar();
  arrancar();
  return () => {
    set!.delete(oyente);
    if (!set!.size) oyentes.delete(asistenciaId);
    if (!oyentes.size && intervalo) {
      clearInterval(intervalo);
      intervalo = null;
    }
  };
}

/** Volver a leer una asistencia ya (tras resolver o reenviar). */
export function refrescar(asistenciaId: number): Promise<void> {
  return cargar([asistenciaId]);
}

export type Decision = "dar_por_enviada" | "descartar";

/**
 * Decisión de una persona sobre un envío incierto. El panel solo ofrece dar
 * por enviado o descartar: reintentar podría mandar un segundo WhatsApp.
 */
export async function resolverIncierto(avisoId: number, decision: Decision, nota: string | null): Promise<void> {
  const r = await fetchWithTimeout(`${API_BASE}/api/assist/avisos-whatsapp/${avisoId}/resolver`, {
    method: "POST",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ decision, nota }),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => null);
    throw new Error(j?.error || "No se pudo guardar la decisión.");
  }
}
