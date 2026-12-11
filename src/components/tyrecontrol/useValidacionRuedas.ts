/**
 * F2-5 · ¿Está encendida la validación de ruedas y qué puede hacer quien mira?
 * Una sola petición por carga de página (la comparten el menú, la bandeja y la
 * gestión de usuarios). Llave apagada → la ruta no existe (404) → `null`, y
 * nada de la validación se pinta.
 */
import { useEffect, useState } from "react";

import { apiFetch } from "../../modules/apiFetch";
import { API_BASE, getAdminHeaders } from "../../modules/workshopApi";

export type ValidacionYo = { validacion: true; esValidador: boolean; puedeAsignarValidador: boolean };

let pendiente: Promise<ValidacionYo | null> | null = null;

export function cargarValidacionYo(): Promise<ValidacionYo | null> {
  if (!pendiente) {
    pendiente = apiFetch(`${API_BASE}/api/tyrecontrol/ruedas/validacion/yo`, { headers: getAdminHeaders() })
      .then(async (r) => (r.ok ? ((await r.json()) as ValidacionYo) : null))
      .catch(() => null);
  }
  return pendiente;
}

export function useValidacionRuedas(): ValidacionYo | null {
  const [yo, setYo] = useState<ValidacionYo | null>(null);
  useEffect(() => {
    let vivo = true;
    void cargarValidacionYo().then((x) => { if (vivo) setYo(x); });
    return () => { vivo = false; };
  }, []);
  return yo;
}
