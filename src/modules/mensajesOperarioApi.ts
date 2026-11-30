import { API_BASE } from "./workshopApi";
import { getAdminHeaders } from "./adminHeaders";
import type { MensajeOperario } from "./mensajesOperario";

function cabeceras(extra: Record<string, string> = {}) {
  // Quién lo manda: el nombre del usuario del panel, si se sabe.
  let nombre = "";
  try {
    nombre = window.localStorage.getItem("sea-user-name") || "";
  } catch {
    /* sin almacenamiento */
  }
  return getAdminHeaders({ ...extra, ...(nombre ? { "x-user-name": nombre } : {}) });
}

export async function cargarMensajesOperario(dias = 2): Promise<MensajeOperario[]> {
  const res = await fetch(`${API_BASE}/api/mensajes-operario?dias=${dias}`, { headers: cabeceras() });
  if (!res.ok) throw new Error("No se pudieron cargar los mensajes.");
  return res.json();
}

export async function enviarMensajeOperario(cuerpo: {
  para: string[];
  texto: string;
  urgente: boolean;
  workshopId: string | null;
}): Promise<MensajeOperario> {
  const res = await fetch(`${API_BASE}/api/mensajes-operario`, {
    method: "POST",
    headers: cabeceras({ "Content-Type": "application/json" }),
    body: JSON.stringify(cuerpo),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error || "No se pudo enviar el mensaje.");
  return body;
}

/** Quién tiene la app del taller. Sin respuesta: null (no se avisa de nada). */
export async function cargarConApp(): Promise<string[] | null> {
  try {
    const res = await fetch(`${API_BASE}/api/mensajes-operario/con-app`, { headers: cabeceras() });
    if (!res.ok) return null;
    const body = await res.json();
    return Array.isArray(body) ? body.map(String) : null;
  } catch {
    return null;
  }
}
