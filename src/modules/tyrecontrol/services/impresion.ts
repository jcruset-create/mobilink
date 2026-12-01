/**
 * Cliente de la cola de impresión: el «Puesto de impresión» del PC y los
 * envíos desde la web. La tablet usa las mismas rutas (impresion_service.dart).
 */

import { supabase } from "./supabase";

const API = import.meta.env.PROD ? "" : "http://localhost:4000";
const RAIZ = `${API}/api/tyrecontrol/impresion`;

export interface Impresora { id: string; nombre: string; ultimoLatido: string | null; enLinea: boolean }
export interface TrabajoCola {
  id: string; tipo: "revision" | "dia"; descripcion: string | null; ruta: string | null;
}
export interface TrabajoListado {
  id: string; tipo: string; descripcion: string | null; estado: "pendiente" | "imprimiendo" | "impreso" | "error";
  error: string | null; pedido_desde: string | null; created_at: string; impreso_at: string | null;
}

export async function token(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  const t = data.session?.access_token;
  if (!t) throw new Error("Sesión no válida");
  return t;
}

async function pedir<T>(ruta: string, op: RequestInit = {}): Promise<T> {
  const r = await fetch(`${RAIZ}${ruta}`, {
    ...op,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token()}`, ...(op.headers ?? {}) },
  });
  const cuerpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((cuerpo as { error?: string })?.error ?? `Error ${r.status}`);
  return cuerpo as T;
}

export const listarImpresoras = () => pedir<{ impresoras: Impresora[] }>("/impresoras").then((r) => r.impresoras);
export const altaImpresora = (nombre: string) =>
  pedir<{ id: string; nombre: string }>("/impresoras", { method: "POST", body: JSON.stringify({ nombre }) });
export const latido = (id: string) =>
  pedir<{ trabajos: TrabajoCola[] }>(`/impresoras/${encodeURIComponent(id)}/latido`, { method: "POST" }).then((r) => r.trabajos);
export const trabajosDe = (id: string) =>
  pedir<{ impresora: { id: string; nombre: string }; trabajos: TrabajoListado[] }>(`/impresoras/${encodeURIComponent(id)}/trabajos`);
export const marcarTrabajo = (id: string, estado: "impreso" | "error", error?: string) =>
  pedir<{ ok: boolean }>(`/trabajos/${encodeURIComponent(id)}/estado`, { method: "POST", body: JSON.stringify({ estado, error }) });
export const enviarAImprimir = (b: { impresoraId: string; revisionId?: string; fecha?: string; tecnicoId?: string }) =>
  pedir<{ id: string; impresora: string; enLinea: boolean }>("/trabajos", { method: "POST", body: JSON.stringify({ ...b, desde: "Web" }) });

/** Baja el PDF de un trabajo con la sesión de este PC. */
export async function bajarPdf(ruta: string): Promise<Blob> {
  const r = await fetch(`${API}${ruta}`, { headers: { Authorization: `Bearer ${await token()}` } });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error((j as { error?: string })?.error ?? `Error ${r.status}`);
  }
  return r.blob();
}

/**
 * Manda un PDF a la impresora predeterminada del PC: lo carga en un iframe
 * oculto y llama a print(). Con Chrome abierto con --kiosk-printing no sale
 * ningún diálogo; sin eso, sale el de imprimir y hay que aceptar.
 */
export function imprimirPdf(pdf: Blob): Promise<void> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(pdf);
    const f = document.createElement("iframe");
    f.style.position = "fixed"; f.style.right = "0"; f.style.bottom = "0";
    f.style.width = "1px"; f.style.height = "1px"; f.style.border = "0"; f.style.opacity = "0";
    f.src = url;
    const limpiar = () => setTimeout(() => { f.remove(); URL.revokeObjectURL(url); }, 60_000);
    f.onload = () => {
      // El visor de PDF del navegador tarda un poco en estar listo para imprimir.
      setTimeout(() => {
        try { f.contentWindow?.focus(); f.contentWindow?.print(); resolve(); }
        catch (e) { reject(e instanceof Error ? e : new Error(String(e))); }
        finally { limpiar(); }
      }, 800);
    };
    document.body.appendChild(f);
  });
}
