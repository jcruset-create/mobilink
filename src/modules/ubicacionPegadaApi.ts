import { API_BASE, fetchWithTimeout, getAdminHeaders } from "./workshopApi";
import type { OrigenUbicacion } from "./ubicacionPegada";

/** Alta móvil y WhatsApp · C1. Apagado salvo `VITE_ALTA_RAPIDA_UBICACION=1`. */
export const UBICACION_PEGADA = import.meta.env.VITE_ALTA_RAPIDA_UBICACION === "1";

export type UbicacionResuelta = { lat: number; lng: number; direccion: string | null; origen: OrigenUbicacion; enlace: string | null };

/** Para enlaces cortos (y para proponer la dirección). Error con el texto que da el servidor. */
export async function resolverUbicacionPegada(texto: string): Promise<UbicacionResuelta> {
  const res = await fetchWithTimeout(`${API_BASE}/api/assist/ubicacion/resolver`, {
    method: "POST",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ texto }),
  });
  const cuerpo = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(
      res.status === 404 ? "La interpretación de ubicaciones no está activada en el servidor."
        : typeof cuerpo?.error === "string" ? cuerpo.error : "No se ha podido interpretar la ubicación.",
    );
  }
  return cuerpo as UbicacionResuelta;
}
