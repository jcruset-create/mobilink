/**
 * Cliente del historial de asistencias en carretera de un vehículo de TC
 * (servidor: server/tyrecontrol/historialAsistencias.ts).
 *
 * Con la llave apagada, o sin permiso sobre el vehículo, el servidor contesta
 * 404 y aquí se devuelve `null`: la ficha no enseña la sección.
 */

import { authHeaders } from "./data";

const API = import.meta.env.PROD ? "" : "http://localhost:4000";

export type AsistenciaDelVehiculo = {
  asistenciaId: number;
  fechaMs: number;
  finalizadaMs: number | null;
  rol: "tractora" | "remolque";
  estadoVinculo: "VINCULADO_AUTO" | "VINCULADO_OFICINA" | string;
  estado: string | null;
  tipoServicio: string | null;
  ubicacion: string | null;
  taller: string | null;
  descripcion: string | null;
  trabajos: string | null;
  enlaceAssist: string | null;
};

export type HistorialAsistencias = {
  vehiculoId: string;
  total: number;
  pagina: number;
  porPagina: number;
  asistencias: AsistenciaDelVehiculo[];
};

export async function historialAsistenciasVehiculo(
  vehiculoId: string, pagina = 1, porPagina = 10,
): Promise<HistorialAsistencias | null> {
  const qs = new URLSearchParams({ pagina: String(pagina), porPagina: String(porPagina) });
  const r = await fetch(`${API}/api/tyrecontrol/vehiculos/${encodeURIComponent(vehiculoId)}/asistencias?${qs}`, {
    headers: await authHeaders(),
  });
  if (r.status === 404) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string })?.error || "No se ha podido leer el historial de asistencias");
  return j as HistorialAsistencias;
}
