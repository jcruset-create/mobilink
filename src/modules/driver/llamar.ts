/**
 * Mobilink Driver · llamada del panel a las rutas del operador.
 *
 * En Assist hay quien entra con el token de administrador del panel en vez de
 * con sesión: se manda también, igual que hace el resto de la vista.
 */
import { apiFetch } from "../apiFetch";

export function llamarDriver(url: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  try {
    const admin = localStorage.getItem("sea-admin-token");
    if (admin && url.includes("/api/driver/assist") && !headers.has("x-admin-token")) headers.set("x-admin-token", admin);
  } catch { /* sin almacenamiento */ }
  return apiFetch(url, { ...init, headers });
}
