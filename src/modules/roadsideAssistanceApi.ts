import { API_BASE, fetchWithTimeout, getAdminHeaders } from "./workshopApi";
import { sessionHeaders } from "./sessionHeaders";
import type {
  RoadsideAssistance,
  RoadsideAssistanceDraft,
  RoadsideAssistanceEditDraft,
  RoadsideAssistanceStatus,
  RoadsideOperatorCode,
  RoadsideTrackingResponse,
  RoadsideVehicle,
  RoadsideVehicleDraft,
  KnownPlace,
} from "./roadsideAssistanceTypes";

export async function fetchKnownPlaces(clientId?: number | null): Promise<KnownPlace[]> {
  const url = new URL(`${API_BASE}/api/roadside-known-places`, window.location.origin);
  if (clientId) url.searchParams.set("clientId", String(clientId));
  const res = await fetchWithTimeout(url.pathname + url.search, { headers: getAdminHeaders() });
  if (!res.ok) return [];
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export async function createKnownPlace(body: Partial<KnownPlace>) {
  const res = await fetchWithTimeout(`${API_BASE}/api/roadside-known-places`, {
    method: "POST",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("No se pudo crear el lugar");
  return res.json();
}

export async function updateKnownPlace(id: number, body: Partial<KnownPlace>) {
  const res = await fetchWithTimeout(`${API_BASE}/api/roadside-known-places/${id}`, {
    method: "PUT",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("No se pudo actualizar el lugar");
  return res.json();
}

export async function deleteKnownPlace(id: number) {
  const res = await fetchWithTimeout(`${API_BASE}/api/roadside-known-places/${id}`, {
    method: "DELETE",
    headers: getAdminHeaders(),
  });
  if (!res.ok) throw new Error("No se pudo eliminar el lugar");
  return res.json();
}

export async function fetchRoadsideVehiclesSimple(): Promise<any[]> {
  const res = await fetchWithTimeout(`${API_BASE}/api/roadside-vehicles`, { headers: getAdminHeaders() });
  if (!res.ok) return [];
  return (await res.json().catch(() => [])) as any[];
}

export async function fetchRoadsideTechsSimple(): Promise<any[]> {
  const res = await fetchWithTimeout(`${API_BASE}/api/roadside-operator/techs`, { headers: getAdminHeaders() });
  if (!res.ok) return [];
  return (await res.json().catch(() => [])) as any[];
}

// ── OTF (Órdenes de Trabajo de Flota) ──
export async function fetchOtfList() {
  const res = await fetchWithTimeout(`${API_BASE}/api/otf`, { headers: getAdminHeaders() });
  if (!res.ok) return [];
  return (await res.json().catch(() => [])) as any[];
}

export async function fetchOtf(id: number) {
  const res = await fetchWithTimeout(`${API_BASE}/api/otf/${id}`, { headers: getAdminHeaders() });
  if (!res.ok) throw new Error("No se pudo cargar la OTF");
  return res.json();
}

export async function createOtf(body: Record<string, unknown>) {
  const res = await fetchWithTimeout(`${API_BASE}/api/otf`, {
    method: "POST",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error || "No se pudo crear la OTF");
  }
  return res.json();
}

export async function updateOtf(id: number, body: Record<string, unknown>) {
  const res = await fetchWithTimeout(`${API_BASE}/api/otf/${id}`, {
    method: "PUT",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error || "No se pudo actualizar la OTF");
  }
  return res.json();
}

/**
 * Duplicar una OTF (POST /api/otf/:id/duplicar): una nueva, sin fecha, con la
 * misma planificación. `avisoOperario` dice por qué salió sin operario, si fue así.
 */
export async function duplicarOtf(id: number): Promise<{ id: number; avisoOperario?: string | null } & Record<string, unknown>> {
  const res = await fetchWithTimeout(`${API_BASE}/api/otf/${id}/duplicar`, {
    method: "POST",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error || (res.status === 404 ? "Duplicar todavía no está disponible en el servidor" : "No se pudo duplicar la OTF"));
  }
  return res.json();
}

export async function cancelOtf(id: number) {
  const res = await fetchWithTimeout(`${API_BASE}/api/otf/${id}/cancelar`, {
    method: "POST",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error || "No se pudo cancelar la OTF");
  }
  return res.json();
}

// ── Plantillas de trabajos OTF ──
export type OtfPlantilla = {
  id: number;
  nombre: string;
  descripcion: string | null;
  activo: boolean;
  /** Puntos a comprobar en un trabajo de esta plantilla (presiones, par…). */
  checklist?: string[];
};

export async function fetchOtfPlantillas(all = false): Promise<OtfPlantilla[]> {
  const res = await fetchWithTimeout(`${API_BASE}/api/otf-plantillas${all ? "?all=true" : ""}`, {
    headers: getAdminHeaders(),
  });
  if (!res.ok) return [];
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export async function createOtfPlantilla(nombre: string, descripcion?: string) {
  const res = await fetchWithTimeout(`${API_BASE}/api/otf-plantillas`, {
    method: "POST",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ nombre, descripcion: descripcion || null }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error || "No se pudo crear la plantilla");
  }
  return res.json();
}

export async function updateOtfPlantilla(id: number, body: Record<string, unknown>) {
  const res = await fetchWithTimeout(`${API_BASE}/api/otf-plantillas/${id}`, {
    method: "PATCH",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("No se pudo actualizar la plantilla");
  return res.json();
}

// ── TyreControl por matrícula (tarjeta en la OTF) ──
export type TyreControlInfo = {
  found: boolean;
  vehiculo?: { id: string; matricula: string; marca: string | null; modelo: string | null; kmActual: number | null; activo: boolean };
  ultimaRevision?: { fecha: string; km: number | null; posiciones: number; alertas: number; minProfundidadMm: number | null } | null;
};

export async function fetchTyreControlInfo(plate: string, otfId: number): Promise<TyreControlInfo | null> {
  const res = await fetchWithTimeout(
    `${API_BASE}/api/otf-tyrecontrol-info?otfId=${encodeURIComponent(String(otfId))}&plate=${encodeURIComponent(plate)}`,
    { headers: getAdminHeaders() }
  );
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

export async function addOtfTrabajo(otfId: number, body: Record<string, unknown>) {
  const res = await fetchWithTimeout(`${API_BASE}/api/otf/${otfId}/trabajos`, {
    method: "POST",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("No se pudo añadir el trabajo");
  return res.json();
}

export async function updateOtfTrabajo(tid: number, body: Record<string, unknown>) {
  const res = await fetchWithTimeout(`${API_BASE}/api/otf/trabajos/${tid}`, {
    method: "PUT",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "No se pudo actualizar el trabajo");
  return res.json();
}

export async function fetchDashboardKpis(days = 30) {
  const res = await fetchWithTimeout(`${API_BASE}/api/dashboard/kpis?days=${days}`, { headers: getAdminHeaders() });
  if (!res.ok) throw new Error("No se pudieron cargar los KPIs");
  return res.json();
}

export async function fetchVehiculoHistorial(plate: string) {
  const res = await fetchWithTimeout(`${API_BASE}/api/vehiculo-historial?plate=${encodeURIComponent(plate)}`, {
    headers: getAdminHeaders(),
  });
  if (!res.ok) {
    const e = await res.json().catch(() => null);
    throw new Error(e?.error || "No se pudo cargar el historial");
  }
  return res.json();
}

export async function deleteOtfTrabajo(tid: number) {
  const res = await fetchWithTimeout(`${API_BASE}/api/otf/trabajos/${tid}`, {
    method: "DELETE",
    headers: getAdminHeaders(),
  });
  if (!res.ok) throw new Error("No se pudo eliminar el trabajo");
  return res.json();
}

export async function geocodeAddress(address: string) {
  const response = await fetchWithTimeout(`${API_BASE}/api/geocode`, {
    method: "POST",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ address }),
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(data?.error || "No se pudo geocodificar la dirección.");
  }

  return data as { lat: number; lng: number; formattedAddress: string };
}

export async function loadRoadsideAssistancesFromBackend(
  includeClosed = true,
  tallerId?: number | null
) {
  const qs = new URLSearchParams({ includeClosed: String(includeClosed) });
  if (tallerId != null) qs.set("tallerId", String(tallerId));
  const response = await fetchWithTimeout(
    `${API_BASE}/api/roadside-assistances?${qs.toString()}`,
    { headers: await sessionHeaders() }
  );

  if (!response.ok) {
    throw new Error(`Error cargando asistencias. Codigo ${response.status}.`);
  }

  const data = await response.json();
  return Array.isArray(data) ? (data as RoadsideAssistance[]) : [];
}

export type AsistenciasContexto = {
  esAdmin: boolean;
  tallerId: number | null;
  sinContexto: boolean;
  talleres: { id: number; nombre: string }[];
};

/** Contexto del usuario del panel: si es admin (selector) o taller fijo. */
export async function fetchAsistenciasContexto(): Promise<AsistenciasContexto> {
  const response = await fetchWithTimeout(
    `${API_BASE}/api/roadside-assistances/mi-contexto`,
    { headers: await sessionHeaders() }
  );
  if (!response.ok) {
    // Sin contexto → comportamiento actual (ve todo, sin selector)
    return { esAdmin: true, tallerId: null, sinContexto: true, talleres: [] };
  }
  return (await response.json()) as AsistenciasContexto;
}

export async function loadRoadsideVehiclesFromBackend(includeInactive = true) {
  const response = await fetchWithTimeout(
    `${API_BASE}/api/roadside-vehicles?includeInactive=${includeInactive}`,
    { headers: getAdminHeaders() }
  );

  if (!response.ok) {
    throw new Error(`Error cargando furgonetas. Codigo ${response.status}.`);
  }

  const data = await response.json();
  return Array.isArray(data) ? (data as RoadsideVehicle[]) : [];
}

export async function createRoadsideVehicleInBackend(
  draft: RoadsideVehicleDraft & { workshopId?: string | null }
) {
  const response = await fetchWithTimeout(`${API_BASE}/api/roadside-vehicles`, {
    method: "POST",
    headers: getAdminHeaders({
      "Content-Type": "application/json",
    }),
    body: JSON.stringify(draft),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "No se pudo crear la furgoneta.");
  }

  return (await response.json()) as RoadsideVehicle;
}

export async function updateRoadsideVehicleInBackend(
  id: number,
  draft: RoadsideVehicleDraft & { workshopId?: string | null }
) {
  const response = await fetchWithTimeout(
    `${API_BASE}/api/roadside-vehicles/${id}`,
    {
      method: "PUT",
      headers: getAdminHeaders({
        "Content-Type": "application/json",
      }),
      body: JSON.stringify(draft),
    }
  );

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "No se pudo actualizar la furgoneta.");
  }

  return (await response.json()) as RoadsideVehicle;
}

export async function deactivateRoadsideVehicleInBackend(id: number) {
  const response = await fetchWithTimeout(
    `${API_BASE}/api/roadside-vehicles/${id}`,
    {
      method: "DELETE",
      headers: getAdminHeaders({
        "Content-Type": "application/json",
      }),
    }
  );

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "No se pudo desactivar la furgoneta.");
  }

  return (await response.json()) as RoadsideVehicle;
}

export async function loadRoadsideOperatorCodesFromBackend() {
  const response = await fetchWithTimeout(
    `${API_BASE}/api/roadside-operator-codes`,
    {
      headers: getAdminHeaders(),
    }
  );

  if (!response.ok) {
    throw new Error(
      `Error cargando codigos de operario. Codigo ${response.status}.`
    );
  }

  const data = await response.json();
  return Array.isArray(data) ? (data as RoadsideOperatorCode[]) : [];
}

export async function updateRoadsideOperatorCodeInBackend(
  techName: string,
  code: string
) {
  const response = await fetchWithTimeout(
    `${API_BASE}/api/roadside-operator-codes/${encodeURIComponent(techName)}`,
    {
      method: "PUT",
      headers: getAdminHeaders({
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({ code }),
    }
  );

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "No se pudo guardar el codigo.");
  }

  return (await response.json()) as RoadsideOperatorCode;
}

export async function deleteRoadsideOperatorCodeInBackend(techName: string) {
  const response = await fetchWithTimeout(
    `${API_BASE}/api/roadside-operator-codes/${encodeURIComponent(techName)}`,
    {
      method: "DELETE",
      headers: getAdminHeaders({
        "Content-Type": "application/json",
      }),
    }
  );

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "No se pudo dar de baja el operario.");
  }

  return (await response.json()) as RoadsideOperatorCode;
}

/** El servidor contestó al alta con un error: lleva el código y el cuerpo. */
export class ErrorAltaHttp extends Error {
  status: number;
  cuerpo: Record<string, unknown> | null;
  constructor(status: number, cuerpo: Record<string, unknown> | null) {
    super(typeof cuerpo?.error === "string" && cuerpo.error ? cuerpo.error : "No se pudo crear la asistencia.");
    this.status = status;
    this.cuerpo = cuerpo;
  }
}

export async function createRoadsideAssistanceInBackend(
  draft: RoadsideAssistanceDraft & { workshopId?: string | null },
  opciones: { claveIdempotencia?: string } = {}
) {
  const extra: Record<string, string> = { "Content-Type": "application/json" };
  // Alta segura (A2): la misma clave en todos los reintentos de esta alta.
  if (opciones.claveIdempotencia) extra["Idempotency-Key"] = opciones.claveIdempotencia;
  const response = await fetchWithTimeout(
    `${API_BASE}/api/roadside-assistances`,
    {
      method: "POST",
      headers: getAdminHeaders(extra),
      body: JSON.stringify({
        ...draft,
        latitude: draft.latitude.trim() ? Number(draft.latitude) : null,
        longitude: draft.longitude.trim() ? Number(draft.longitude) : null,
      }),
    },
    // Con clave, reintentar es seguro y se puede esperar más a una red lenta.
    opciones.claveIdempotencia ? 25_000 : undefined
  );

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new ErrorAltaHttp(response.status, error);
  }

  return (await response.json()) as RoadsideAssistance & { altaRepetida?: boolean; altaIncompleta?: boolean };
}

/** ¿Está activa el alta segura en el servidor? `false` si no contesta o está apagada. */
/** ¿Tiene el servidor activa el alta idempotente? Y cuánto guarda las claves. */
export async function estadoAltaSeguraEnServidor(): Promise<{ activa: boolean; retencionMs: number | null }> {
  try {
    const r = await fetchWithTimeout(`${API_BASE}/api/assist/alta-idempotente/estado`, { headers: getAdminHeaders() });
    if (!r.ok) return { activa: false, retencionMs: null };
    const j = await r.json();
    const ret = Number(j?.retencionMs);
    return { activa: j?.activa === true, retencionMs: Number.isFinite(ret) && ret > 0 ? ret : null };
  } catch {
    return { activa: false, retencionMs: null };
  }
}

/**
 * Descartar un alta de resultado incierto: el servidor reserva la clave como
 * anulada, de modo que si la petición original llega tarde no crea nada. Si
 * ya se creó, devuelve la asistencia.
 */
export async function anularAltaPorClave(
  clave: string
): Promise<
  | { estado: "anulada" }
  | { estado: "creada"; asistencia: RoadsideAssistance }
  | { estado: "apagada" }
  | { estado: "sin_conexion" }
> {
  try {
    const r = await fetchWithTimeout(
      `${API_BASE}/api/assist/alta-idempotente/clave/${encodeURIComponent(clave)}/anular`,
      { method: "POST", headers: getAdminHeaders() },
      10_000
    );
    if (r.ok) {
      const j = await r.json();
      return j?.estado === "creada" ? { estado: "creada", asistencia: j.asistencia } : { estado: "anulada" };
    }
    const cuerpo = await r.json().catch(() => null);
    if (r.status === 404 && cuerpo?.codigo === "IDEMPOTENCIA_APAGADA") return { estado: "apagada" };
    return { estado: "sin_conexion" };
  } catch {
    return { estado: "sin_conexion" };
  }
}

/**
 * Modo legado: ¿mando yo el WhatsApp de seguimiento de esta alta? El servidor
 * contesta que sí solo una vez por clave, aunque el alta se repita o se
 * recupere. Ante cualquier duda, no (y la ficha permite mandarlo a mano).
 */
export async function reclamarSeguimientoDeAlta(clave: string): Promise<boolean> {
  try {
    const r = await fetchWithTimeout(
      `${API_BASE}/api/assist/alta-idempotente/clave/${encodeURIComponent(clave)}/seguimiento`,
      { method: "POST", headers: getAdminHeaders() },
      10_000
    );
    if (!r.ok) return false;
    return (await r.json())?.enviar === true;
  } catch {
    return false;
  }
}

/** La asistencia creada con esta clave, si el servidor la tiene. */
export async function consultarAltaPorClave(
  clave: string
): Promise<
  | { estado: "creada"; asistencia: RoadsideAssistance }
  | { estado: "no_consta" }
  | { estado: "apagada" }
  | { estado: "sin_conexion" }
> {
  try {
    const r = await fetchWithTimeout(
      `${API_BASE}/api/assist/alta-idempotente/clave/${encodeURIComponent(clave)}`,
      { headers: getAdminHeaders() },
      10_000
    );
    if (r.ok) return { estado: "creada", asistencia: (await r.json()).asistencia };
    if (r.status === 404) {
      const cuerpo = await r.json().catch(() => null);
      return cuerpo?.codigo === "IDEMPOTENCIA_APAGADA" ? { estado: "apagada" } : { estado: "no_consta" };
    }
    return { estado: "sin_conexion" };
  } catch {
    return { estado: "sin_conexion" };
  }
}

export async function updateRoadsideAssistanceInBackend(
  id: number,
  draft: RoadsideAssistanceEditDraft & { workshopId?: string | null }
) {
  const response = await fetchWithTimeout(
    `${API_BASE}/api/roadside-assistances/${id}`,
    {
      method: "PUT",
      headers: getAdminHeaders({
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({
        ...draft,
        latitude: draft.latitude.trim() ? Number(draft.latitude) : null,
        longitude: draft.longitude.trim() ? Number(draft.longitude) : null,
      }),
    }
  );

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "No se pudo actualizar la asistencia.");
  }

  return (await response.json()) as RoadsideAssistance;
}

export async function updateRoadsideAssistanceStatusInBackend(
  id: number,
  status: RoadsideAssistanceStatus
) {
  const response = await fetchWithTimeout(
    `${API_BASE}/api/roadside-assistances/${id}/status`,
    {
      method: "POST",
      headers: getAdminHeaders({
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({ status }),
    }
  );

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "No se pudo cambiar el estado.");
  }

  return (await response.json()) as RoadsideAssistance;
}

/**
 * El envío del seguimiento falló. `incierto`: no hubo respuesta, o el
 * servidor falló a medias (5xx), así que pudo salir: NO se reintenta solo;
 * se mira su estado en la ficha. Si no es incierto (4xx), no salió seguro.
 */
export class ErrorEnvioSeguimiento extends Error {
  readonly incierto: boolean;
  constructor(mensaje: string, incierto: boolean) {
    super(mensaje);
    this.name = "ErrorEnvioSeguimiento";
    this.incierto = incierto;
  }
}

export async function sendRoadsideTrackingWhatsappInBackend(id: number) {
  const trackingBaseUrl =
    typeof window === "undefined" ? undefined : window.location.origin;

  let response: Response;
  try {
    response = await fetchWithTimeout(
    `${API_BASE}/api/roadside-assistances/${id}/send-tracking-whatsapp`,
    {
      method: "POST",
      headers: getAdminHeaders({
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({
        trackingBaseUrl,
      }),
    },
    15000
  );
  } catch {
    throw new ErrorEnvioSeguimiento("No hubo respuesta al enviar el WhatsApp.", true);
  }

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new ErrorEnvioSeguimiento(
      error?.message || error?.error || "No se pudo enviar el WhatsApp.",
      response.status >= 500
    );
  }

  const data = await response.json();

  return {
    ...data,
    assistance: data.assistance as RoadsideAssistance,
  } as {
    success: boolean;
    sid: string;
    trackingUrl: string;
    assistance: RoadsideAssistance;
    /** Con el outbox activo: el aviso encolado y su estado (no «enviado»). */
    aviso?: { etiqueta: string; motivo: string | null };
  };
}

export async function loadWebfleetVehiclesFromBackend(): Promise<
  { id: string; name: string }[]
> {
  const response = await fetchWithTimeout(`${API_BASE}/api/webfleet/vehicles`, { headers: getAdminHeaders() });
  if (!response.ok) return [];
  const data = await response.json();
  if (!Array.isArray(data)) return [];
  return data.map((v: any) => ({
    id: String(v.objectno ?? ""),
    name: [v.objectno, v.objectname].filter(Boolean).join(" — "),
  }));
}

export async function enCaminoRoadsideAssistanceInBackend(
  id: number
): Promise<RoadsideAssistance> {
  const response = await fetchWithTimeout(
    `${API_BASE}/api/asistencias/${id}/en-camino`,
    {
      method: "POST",
      headers: getAdminHeaders({ "Content-Type": "application/json" }),
    }
  );

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "No se pudo calcular ETA.");
  }

  return (await response.json()) as RoadsideAssistance;
}

export type WorkshopConfig = {
  taller_lat: string;
  taller_lng: string;
  taller_direccion: string;
  taller_radio_m: string;
};

export async function loadWorkshopConfigFromBackend(): Promise<WorkshopConfig> {
  const response = await fetchWithTimeout(
    `${API_BASE}/api/workshop-config`,
    { headers: getAdminHeaders({}) }
  );
  if (!response.ok) throw new Error("No se pudo cargar la configuración del taller.");
  return (await response.json()) as WorkshopConfig;
}

export async function saveWorkshopConfigToBackend(config: WorkshopConfig): Promise<void> {
  const response = await fetchWithTimeout(`${API_BASE}/api/workshop-config`, {
    method: "POST",
    headers: getAdminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(config),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "No se pudo guardar la configuración.");
  }
}

export async function loadRoadsideTrackingFromBackend(token: string) {
  const response = await fetchWithTimeout(
    `${API_BASE}/api/roadside-tracking/${encodeURIComponent(token)}`,
    undefined,
    10000
  );

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "No se pudo cargar el seguimiento.");
  }

  return (await response.json()) as RoadsideTrackingResponse;
}
