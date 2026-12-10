/**
 * Cliente de la API interna de Self Storage (`/api/self-storage/admin`).
 *
 * Único sitio donde el panel hace `fetch`, con la sesión unificada y los
 * errores del backend convertidos en una excepción con código. Misma forma que
 * `recepciones/services/api.ts`.
 *
 * Nada de reglas aquí: ni precios, ni estados, ni permisos. Todo eso lo decide
 * el servidor y llega en las respuestas.
 */

import { sessionHeaders } from "../../sessionHeaders";
import type {
  AccesosContrato,
  AccesoTemporal,
  DashboardCallCenter,
  DashboardIA,
  EntradaConocimiento,
  EstadoAsistente,
  HerramientaIA,
  LlamadaHerramienta,
  ProveedoresIA,
  SesionIA,
  SesionIADetalle,
  TurnoIA,
  DisponibilidadCentro,
  EntradaCatalogo,
  EstadoCallCenter,
  EventoCallCenter,
  Identificacion,
  Incidencia,
  InfoCentroCallCenter,
  Llamada,
  LlamadaDetalle,
  OperadorCallCenter,
  Pagina,
  Dispositivo,
  InfoPasarela,
  VistaTelefonos,
  EventoAcceso,
  MiembroContrato,
  Puerta,
  ResultadoApertura,
  DiagnosticoAcceso,
  VistaPreviaSync,
  EpisodioIncidencia,
  IncidenciaAcceso,
  Ajustes,
  Bootstrap,
  CasoImpago,
  Centro,
  ClaveAjuste,
  Cliente,
  CobrosCliente,
  Concepto,
  Contrato,
  ContratoDetalle,
  IndicadoresContratos,
  Comunicacion,
  ListaTareas,
  Tarea,
  CondicionesBaja,
  EntradaEstado,
  ResultadoBaja,
  Dashboard,
  FacturaAplicable,
  FianzaDetalle,
  ListaFianzas,
  EntradaHistorial,
  Factura,
  FacturaDetalle,
  FichaCliente,
  MetodoPago,
  Pago,
  Trabajo,
  Importacion,
  Plano,
  ResultadoAutoVinculo,
  CuentaStripe,
  ListaPlantillas,
  SolicitudFirma,
  PlantillaDetalle,
  DiffPlantillas,
  Telefono,
  TipoTrastero,
  Trastero,
  Zona,
} from "../types";

const BASE = "/api/self-storage/admin";

export class ApiError extends Error {
  code: string;
  status: number;
  detalle: unknown;
  constructor(message: string, code: string, status: number, detalle?: unknown) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.detalle = detalle;
  }
}

/**
 * Empresa elegida por el superadministrador (sólo a él le hace caso el
 * servidor, que además la valida). Para el resto no se manda nada.
 */
const CLAVE_EMPRESA = "self-storage.empresa";
export function empresaElegida(): string | null {
  try {
    return localStorage.getItem(CLAVE_EMPRESA);
  } catch {
    return null;
  }
}
export function fijarEmpresa(id: string | null): void {
  try {
    if (id) localStorage.setItem(CLAVE_EMPRESA, id);
    else localStorage.removeItem(CLAVE_EMPRESA);
  } catch {
    /* sin almacenamiento: se trabaja en la empresa propia */
  }
}
async function cabecerasSesion(extra?: Record<string, string>): Promise<Record<string, string>> {
  const c = (await sessionHeaders(extra)) as Record<string, string>;
  const empresa = empresaElegida();
  return empresa ? { ...c, "X-SS-Empresa": empresa } : c;
}

async function pedir<T>(ruta: string, init?: RequestInit): Promise<T> {
  const cabeceras = await cabecerasSesion(init?.body ? { "Content-Type": "application/json" } : undefined);
  let r: Response;
  try {
    r = await fetch(`${BASE}${ruta}`, { ...init, headers: { ...cabeceras, ...((init?.headers as Record<string, string>) ?? {}) } });
  } catch {
    throw new ApiError("No hay conexión con el servidor.", "SIN_CONEXION", 0);
  }
  const texto = await r.text();
  let cuerpo: { error?: string; code?: string; detalle?: unknown } | null;
  try {
    cuerpo = texto ? JSON.parse(texto) : null;
  } catch {
    cuerpo = null;
  }
  if (!r.ok) throw new ApiError(cuerpo?.error ?? `Error ${r.status}`, cuerpo?.code ?? "ERROR", r.status, cuerpo?.detalle);
  return cuerpo as T;
}

const json = (body: unknown, method = "POST"): RequestInit => ({ method, body: JSON.stringify(body) });

const query = (params: Record<string, string | number | undefined | null>): string => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

export const bootstrap = () => pedir<Bootstrap>("/bootstrap");
export const dashboard = (centerId?: string | null) => pedir<Dashboard>(`/dashboard${query({ centerId })}`);

// Centros y zonas
export const centros = () => pedir<Centro[]>("/centers");
export const crearCentro = (d: Partial<Centro>) => pedir<Centro>("/centers", json(d));
export const editarCentro = (id: string, d: Partial<Centro>) => pedir<Centro>(`/centers/${id}`, json(d, "PATCH"));
export const zonas = (centerId: string) => pedir<Zona[]>(`/centers/${centerId}/zones`);
export const crearZona = (centerId: string, d: Partial<Zona>) => pedir<Zona>(`/centers/${centerId}/zones`, json(d));
export const editarZona = (id: string, d: Partial<Zona>) => pedir<Zona>(`/zones/${id}`, json(d, "PATCH"));

// Tipos
export const tipos = (centerId?: string | null) => pedir<TipoTrastero[]>(`/unit-types${query({ centerId })}`);
export const crearTipo = (d: Partial<TipoTrastero>) => pedir<TipoTrastero>("/unit-types", json(d));
export const editarTipo = (id: string, d: Partial<TipoTrastero>) => pedir<TipoTrastero>(`/unit-types/${id}`, json(d, "PATCH"));

// Trasteros
export const trasteros = (f: { centerId?: string; zoneId?: string; status?: string; q?: string }) => pedir<Trastero[]>(`/units${query(f)}`);
export const trastero = (id: string) => pedir<Trastero>(`/units/${id}`);
export const crearTrastero = (d: Record<string, unknown>) => pedir<Trastero>("/units", json(d));
export const editarTrastero = (id: string, d: Record<string, unknown>) => pedir<Trastero>(`/units/${id}`, json(d, "PATCH"));
export const cambiarEstado = (id: string, status: string, reason?: string) => pedir<Trastero>(`/units/${id}/status`, json({ status, reason }));
export const vincularForma = (id: string, shapeId: string | null) => pedir<{ id: string }>(`/units/${id}/shape`, json({ shapeId }, "PUT"));

// Plano
export const plano = (centerId: string) => pedir<Plano>(`/centers/${centerId}/floor-plan`);
export const subirPlano = (centerId: string, svg: string, name?: string) =>
  pedir<{ version: number; shapeIds: string[]; removed: string[]; warnings: string[] }>(`/centers/${centerId}/floor-plan`, json({ svg, name }, "PUT"));
export const autoVincularPlano = (centerId: string) => pedir<ResultadoAutoVinculo>(`/centers/${centerId}/floor-plan/auto-link`, json({}));

// Clientes
export const clientes = (f: { q?: string; status?: string; limit?: number; offset?: number }) =>
  pedir<{ total: number; items: Cliente[] }>(`/customers${query(f)}`);
export const cliente = (id: string) => pedir<FichaCliente>(`/customers/${id}`);
export const crearCliente = (d: Record<string, unknown>) => pedir<Cliente>("/customers", json(d));
export const editarCliente = (id: string, d: Record<string, unknown>) => pedir<Cliente>(`/customers/${id}`, json(d, "PATCH"));
export const anadirTelefono = (id: string, d: { phone: string; label?: string; allowDoorAccess: boolean }) =>
  pedir<Telefono[]>(`/customers/${id}/phones`, json(d));
export const quitarTelefono = (id: string, phoneId: string) => pedir<Telefono[]>(`/customers/${id}/phones/${phoneId}`, { method: "DELETE" });

// Importación
export const importaciones = (centerId: string) => pedir<Importacion[]>(`/centers/${centerId}/imports`);
export const validarImportacion = (centerId: string, d: { fileName: string; content: string; defaultZoneId?: string | null; measureUnit?: string; createMissingTypes?: boolean }) =>
  pedir<Importacion>(`/centers/${centerId}/imports`, json(d));
export const importacion = (id: string) => pedir<Importacion>(`/imports/${id}`);
export const aplicarImportacion = (id: string) => pedir<Importacion>(`/imports/${id}/apply`, json({}));
export const invitarAlPortal = (id: string) => pedir<{ invited: boolean; email: string }>(`/customers/${id}/portal-invite`, json({}));

/**
 * Abre un PDF protegido (contrato, factura) en una pestaña nueva. No vale un
 * enlace normal: la descarga necesita la cabecera de sesión.
 */
export async function abrirPdf(ruta: string): Promise<void> {
  // La pestaña se abre ANTES del await: si no, el navegador la toma por un
  // popup no solicitado y la bloquea.
  const ventana = window.open("", "_blank");
  try {
    const r = await fetch(`${BASE}${ruta}`, { headers: await cabecerasSesion() });
    if (!r.ok) {
      let msg = `Error ${r.status}`;
      try {
        msg = ((await r.json()) as { error?: string }).error ?? msg;
      } catch {
        /* cuerpo no JSON */
      }
      throw new ApiError(msg, "PDF", r.status);
    }
    const url = URL.createObjectURL(await r.blob());
    if (ventana) ventana.location.href = url;
    else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    ventana?.close();
    throw e;
  }
}

// ── Fase 2 · Contratos ──
export type FiltroContratos = { status?: string; stage?: string; customerId?: string; unitId?: string; centerId?: string; q?: string };
export const contratos = (f: FiltroContratos) => pedir<Contrato[]>(`/contracts${query(f)}`);
export const contrato = (id: string) => pedir<ContratoDetalle>(`/contracts/${id}`);
export const crearContrato = (d: Record<string, unknown>) => pedir<ContratoDetalle>("/contracts", json(d));
export const editarContrato = (id: string, d: Record<string, unknown>) => pedir<ContratoDetalle>(`/contracts/${id}`, json(d, "PATCH"));
export const historialContrato = (id: string) => pedir<EntradaHistorial[]>(`/contracts/${id}/history`);
export const emitirContrato = (id: string) => pedir<ContratoDetalle>(`/contracts/${id}/issue`, json({}));
export const firmarContrato = (id: string, d: { signerName: string; documentId?: string; accepted: true }) =>
  pedir<ContratoDetalle>(`/contracts/${id}/sign`, json(d));
export const checkoutContrato = (id: string) => pedir<{ url: string; sessionId: string }>(`/contracts/${id}/checkout`, json({}));
export const activarContrato = (id: string, reason: string) => pedir<ContratoDetalle>(`/contracts/${id}/activate`, json({ reason }));
export const suspenderContrato = (id: string, reason: "security" | "incident" | "manual", notes: string) =>
  pedir<ContratoDetalle>(`/contracts/${id}/suspend`, json({ reason, notes }));
export const levantarBloqueo = (id: string, blockId: string, reason: string) =>
  pedir<ContratoDetalle>(`/contracts/${id}/blocks/${blockId}/lift`, json({ reason }));
/** Finalizar y cancelar devuelven `warning` si Stripe no ha cancelado la suscripción. */
export const finalizarContrato = (id: string, d: { endDate?: string | null; reason: string }) =>
  pedir<ContratoDetalle & { warning: string | null }>(`/contracts/${id}/terminate`, json(d));
export const cancelarContrato = (id: string, reason: string) => pedir<ContratoDetalle & { warning: string | null }>(`/contracts/${id}/cancel`, json({ reason }));
export const anexoContrato = (id: string, text: string) => pedir<{ documentId: string; version: number; sha256: string }>(`/contracts/${id}/annexes`, json({ text }));
export const pdfDocumento = (id: string, docId: string) => abrirPdf(`/contracts/${id}/documents/${docId}/pdf`);

// ── Fase 2 · Facturas, pagos e impagos ──
export type FiltroFacturas = { customerId?: string; contractId?: string; status?: string; q?: string; limit?: number; offset?: number };
export const facturas = (f: FiltroFacturas) => pedir<{ total: number; items: Factura[] }>(`/invoices${query(f)}`);
export const factura = (id: string) => pedir<FacturaDetalle>(`/invoices/${id}`);
export const crearFactura = (d: Record<string, unknown>) => pedir<FacturaDetalle>("/invoices", json(d));
export const emitirFactura = (id: string) => pedir<FacturaDetalle>(`/invoices/${id}/issue`, json({}));
export const borrarFactura = (id: string) => pedir<void>(`/invoices/${id}`, { method: "DELETE" });
export const rectificarFactura = (id: string, reason: string) => pedir<{ id: string; numero: string }>(`/invoices/${id}/rectify`, json({ reason }));
export const enlacePago = (id: string) => pedir<{ url: string }>(`/invoices/${id}/pay-link`, json({}));
export const pdfFactura = (id: string) => abrirPdf(`/invoices/${id}/pdf`);

export const pagos = (f: { customerId?: string; contractId?: string; invoiceId?: string; status?: string }) => pedir<Pago[]>(`/payments${query(f)}`);
export const registrarPago = (d: { invoiceId: string; paymentMethod: "bank_transfer" | "cash"; paidAt?: string; notes?: string }) =>
  pedir<{ id: string }>("/payments/manual", json(d));
export const cobrosCliente = (id: string) => pedir<CobrosCliente>(`/customers/${id}/billing`);
export const metodosCliente = (id: string) => pedir<MetodoPago[]>(`/customers/${id}/payment-methods`);

export const impagos = (status?: string) => pedir<CasoImpago[]>(`/dunning${query({ status })}`);

// ── Fase 2 · Catálogo y configuración ──
export const conceptos = () => pedir<Concepto[]>("/billing-items");
export const crearConcepto = (d: Record<string, unknown>) => pedir<Concepto>("/billing-items", json(d));
export const editarConcepto = (id: string, d: Record<string, unknown>) => pedir<Concepto>(`/billing-items/${id}`, json(d, "PATCH"));

// Firma por enlace
export const solicitudesFirma = (contractId: string) => pedir<SolicitudFirma[]>(`/contracts/${contractId}/signature-requests`);
export const pedirFirma = (contractId: string, email?: string | null) =>
  pedir<{ id: string; url: string; expiresAt: string; email: string; emailed: boolean }>(`/contracts/${contractId}/signature-requests`, json({ email: email || null }));
export const anularFirma = (contractId: string, requestId: string) => pedir<{ revoked: boolean }>(`/contracts/${contractId}/signature-requests/${requestId}/revoke`, json({}));

// Plantillas de contrato
export const plantillas = () => pedir<ListaPlantillas>("/contract-templates");
export const plantilla = (id: string) => pedir<PlantillaDetalle>(`/contract-templates/${id}`);
export const crearPlantilla = (d: { versionLabel: string; name?: string; centerId?: string | null; copyFrom?: string | null; fromModel?: boolean }) =>
  pedir<PlantillaDetalle>("/contract-templates", json(d));
export const guardarPlantilla = (id: string, d: { versionLabel?: string; name?: string; body?: string; notes?: string | null }) =>
  pedir<PlantillaDetalle>(`/contract-templates/${id}`, json(d, "PATCH"));
export const borrarPlantilla = (id: string) => pedir<{ deleted: boolean }>(`/contract-templates/${id}`, { method: "DELETE" });
export const publicarPlantilla = (id: string, effectiveFrom: string) => pedir<PlantillaDetalle>(`/contract-templates/${id}/publish`, json({ effectiveFrom }));
export const archivarPlantilla = (id: string) => pedir<PlantillaDetalle>(`/contract-templates/${id}/archive`, json({}));
export const compararPlantillas = (from: string, to: string) => pedir<DiffPlantillas>(`/contract-templates/compare${query({ from, to })}`);
export const vistaPreviaPlantilla = (id: string) => abrirPdf(`/contract-templates/${id}/preview.pdf`);

// Cobros con Stripe (cuenta conectada de la empresa)
export const cuentaStripe = () => pedir<CuentaStripe>("/stripe/account");
export const conectarStripe = () => pedir<{ url: string }>("/stripe/account/connect", json({}));
export const refrescarStripe = () => pedir<CuentaStripe>("/stripe/account/refresh", json({}));
export const desconectarStripe = () => pedir<CuentaStripe>("/stripe/account/disconnect", json({}));

export const ajustes = (centerId?: string | null) => pedir<Ajustes>(`/settings${query({ centerId })}`);
export const guardarAjuste = <K extends ClaveAjuste>(key: K, value: Ajustes[K]["value"], centerId?: string | null) =>
  pedir<{ key: K; value: Ajustes[K]["value"] }>(`/settings/${encodeURIComponent(key)}`, json({ value, centerId: centerId ?? null }, "PUT"));
export const ejecutarTrabajo = (name: Trabajo) => pedir<unknown>(`/jobs/${name}/run`, json({}));

// ── Fase 3 · Accesos físicos ──
export const dispositivos = (centerId?: string | null) => pedir<Dispositivo[]>(`/devices${query({ centerId })}`);
export const crearDispositivo = (d: Record<string, unknown>) => pedir<Dispositivo>("/devices", json(d));
export const editarDispositivo = (id: string, d: Record<string, unknown>) => pedir<Dispositivo>(`/devices/${id}`, json(d, "PATCH"));
export const probarDispositivo = (id: string) =>
  pedir<{ ok: boolean; latencyMs: number; code: string | null; message: string | null; diagnosis?: DiagnosticoAcceso | null }>(`/devices/${id}/test`, json({}));
/** Vista previa: NO escribe en el router. */
export const vistaPreviaSync = (id: string) => pedir<VistaPreviaSync>(`/devices/${id}/sync-preview`);
/** Escribe en el router SÓLO el plan confirmado (su `planHash`). Si ha cambiado, 409 PLAN_CAMBIADO. */
export const sincronizarDispositivo = (id: string, planHash: string) => pedir<Dispositivo>(`/devices/${id}/sync`, json({ planHash }));
export const historialIncidencias = (f: { centerId?: string | null; deviceId?: string | null; desde?: string; hasta?: string; severity?: string; state?: string } = {}) =>
  pedir<EpisodioIncidencia[]>(`/access-incidents/history${query(f)}`);
export const crearSalida = (deviceId: string, d: Record<string, unknown>) => pedir<Dispositivo>(`/devices/${deviceId}/outputs`, json(d));
export const infoPasarela = () => pedir<InfoPasarela>("/access-gateway");
export const telefonosDispositivo = (id: string) => pedir<VistaTelefonos>(`/devices/${id}/phones`);
export const leerTelefonosRouter = (id: string) => pedir<VistaTelefonos>(`/devices/${id}/phones/read`, json({}));
export const registrarTelefonoDispositivo = (id: string, d: { phone: string; kind: "protected" | "imported"; label?: string | null; shortVerified?: boolean; notes?: string | null }) =>
  pedir<VistaTelefonos>(`/devices/${id}/phones`, json(d));
export const importarTelefonosDispositivo = (id: string, d: { phones: string[]; kind: "protected" | "imported"; label?: string | null; shortVerified?: boolean }) =>
  pedir<VistaTelefonos>(`/devices/${id}/phones/import`, json(d));
export const bajaTelefonoDispositivo = (id: string, phoneId: string, d: { removeFromDevice: boolean; reason: string }) =>
  pedir<VistaTelefonos>(`/devices/${id}/phones/${phoneId}/remove`, json(d));
export const editarSalida = (id: string, d: Record<string, unknown>) => pedir<Dispositivo>(`/outputs/${id}`, json(d, "PATCH"));

export const puertas = (centerId?: string | null) => pedir<Puerta[]>(`/doors${query({ centerId })}`);
export const crearPuerta = (d: Record<string, unknown>) => pedir<Puerta>("/doors", json(d));
export const editarPuerta = (id: string, d: Record<string, unknown>) => pedir<Puerta>(`/doors/${id}`, json(d, "PATCH"));
/** `requestId`: el mismo para los reintentos de una misma pulsación; el servidor nunca manda dos órdenes con él. */
export const abrirPuerta = (id: string, reason: string | undefined, requestId: string) =>
  pedir<ResultadoApertura>(`/doors/${id}/open`, json({ reason: reason || null, requestId }));
/** El personal ha comprobado la puerta: aclara una orden incierta (no manda nada al equipo). */
export const aclararOrdenIncierta = (eventId: string, note: string) =>
  pedir<{ eventId: string; resolved: true }>(`/access-events/${eventId}/clear-uncertain`, json({ note }));
export const incidenciasAccesos = (f: { centerId?: string | null; dias?: number } = {}) => pedir<IncidenciaAcceso[]>(`/access-incidents${query(f)}`);

export const eventosAcceso = (f: { doorId?: string; customerId?: string; contractId?: string; centerId?: string; decision?: string; method?: string; limit?: number }) =>
  pedir<EventoAcceso[]>(`/access-events${query(f)}`);

export const miembros = (contractId: string) => pedir<MiembroContrato[]>(`/contracts/${contractId}/members`);
export const crearMiembro = (contractId: string, d: Record<string, unknown>) => pedir<MiembroContrato[]>(`/contracts/${contractId}/members`, json(d));
export const editarMiembro = (contractId: string, id: string, d: Record<string, unknown>) => pedir<MiembroContrato[]>(`/contracts/${contractId}/members/${id}`, json(d, "PATCH"));
export const invitarMiembro = (contractId: string, id: string) => pedir<{ invited: boolean; email: string }>(`/contracts/${contractId}/members/${id}/portal-invite`, json({}));

export const accesosContrato = (contractId: string) => pedir<AccesosContrato>(`/contracts/${contractId}/access`);
export const concederPermiso = (contractId: string, d: Record<string, unknown>) => pedir<AccesosContrato>(`/contracts/${contractId}/permissions`, json(d));
export const revocarPermiso = (contractId: string, permId: string) => pedir<AccesosContrato>(`/contracts/${contractId}/permissions/${permId}`, { method: "DELETE" });

export const temporales = (f: { contractId?: string; centerId?: string; active?: string }) => pedir<AccesoTemporal[]>(`/temporary-accesses${query(f)}`);
export const crearTemporal = (d: Record<string, unknown>) => pedir<AccesoTemporal>("/temporary-accesses", json(d));
export const revocarTemporal = (id: string) => pedir<{ id: string }>(`/temporary-accesses/${id}/revoke`, json({}));

// ── Call Center ─────────────────────────────────────────────────────────────

export type FiltroLlamadas = Partial<Record<
  | "from" | "to" | "centerId" | "customerId" | "phone" | "language" | "reasonCode" | "resultCode" | "status" | "priority"
  | "handledBy" | "direction" | "operatorUserId" | "telephonyProvider" | "pendingFollowUp" | "interested" | "limit" | "offset",
  string | number
>>;

export const estadoCallCenter = () => pedir<EstadoCallCenter>("/call-center/status");
export const catalogoLlamadas = () => pedir<EntradaCatalogo[]>("/call-center/catalog");
export const crearEntradaCatalogo = (d: Record<string, unknown>) => pedir<EntradaCatalogo>("/call-center/catalog", json(d));
export const editarEntradaCatalogo = (id: string, d: Record<string, unknown>) => pedir<EntradaCatalogo>(`/call-center/catalog/${id}`, json(d, "PATCH"));
export const dashboardCallCenter = (f: { from?: string; to?: string; centerId?: string | null }) => pedir<DashboardCallCenter>(`/call-center/dashboard${query(f)}`);
export const operadoresCallCenter = (f: { from?: string; to?: string }) => pedir<OperadorCallCenter[]>(`/call-center/operators${query(f)}`);
export const identificarTelefono = (phone: string) => pedir<Identificacion>(`/call-center/customer-by-phone${query({ phone })}`);
export const infoCentroCallCenter = (centerId?: string | null) => pedir<InfoCentroCallCenter>(`/call-center/center-info${query({ centerId })}`);
export const disponibilidadCentro = (centerId: string) => pedir<DisponibilidadCentro>(`/call-center/availability${query({ centerId })}`);
export const eventosCallCenter = (f: { callId?: string; eventType?: string; limit?: number }) => pedir<EventoCallCenter[]>(`/call-center/events${query(f)}`);
export const llamadas = (f: FiltroLlamadas) => pedir<Pagina<Llamada>>(`/call-center/calls${query(f)}`);
export const llamada = (id: string) => pedir<LlamadaDetalle>(`/call-center/calls/${id}`);
export const crearLlamada = (d: Record<string, unknown>) => pedir<LlamadaDetalle>("/call-center/calls", json(d));
export const editarLlamada = (id: string, d: Record<string, unknown>) => pedir<LlamadaDetalle>(`/call-center/calls/${id}`, json(d, "PATCH"));
export const resultadoLlamada = (id: string, d: Record<string, unknown>) => pedir<LlamadaDetalle>(`/call-center/calls/${id}/result`, json(d));
export const escalarLlamada = (id: string, d: Record<string, unknown>) => pedir<LlamadaDetalle>(`/call-center/calls/${id}/escalate`, json(d));
export const seguimientoLlamada = (id: string, d: Record<string, unknown>) => pedir<LlamadaDetalle>(`/call-center/calls/${id}/follow-up`, json(d));
export const finalizarLlamada = (id: string) => pedir<LlamadaDetalle>(`/call-center/calls/${id}/finish`, json({}));
export const cerrarLlamada = (id: string) => pedir<LlamadaDetalle>(`/call-center/calls/${id}/close`, json({}));
export const incidenciaDesdeLlamada = (id: string, d: Record<string, unknown>) => pedir<Incidencia>(`/call-center/calls/${id}/incident`, json(d));

/** CSV de llamadas con los filtros de la lista (descarga con la sesión). */
export async function exportarLlamadas(f: FiltroLlamadas): Promise<void> {
  const r = await fetch(`${BASE}/call-center/calls/export${query(f)}`, { headers: await cabecerasSesion() });
  if (!r.ok) throw new ApiError(`Error ${r.status}`, "EXPORTAR", r.status);
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = `llamadas-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ── Incidencias ──
export const incidencias = (f: Partial<Record<"centerId" | "customerId" | "callId" | "status" | "open" | "priority" | "incidentType" | "limit" | "offset", string | number>>) =>
  pedir<Pagina<Incidencia>>(`/incidents${query(f)}`);
export const crearIncidencia = (d: Record<string, unknown>) => pedir<Incidencia>("/incidents", json(d));
export const editarIncidencia = (id: string, d: Record<string, unknown>) => pedir<Incidencia>(`/incidents/${id}`, json(d, "PATCH"));

// ── Asistente IA ──
export const estadoAsistente = () => pedir<EstadoAsistente>("/ai-assistant/status");
export const dashboardIA = (f: { from?: string; to?: string }) => pedir<DashboardIA>(`/ai-assistant/dashboard${query(f)}`);
export const proveedoresIA = () => pedir<ProveedoresIA>("/ai-assistant/providers");
export const reglasIA = () => pedir<{ mandatory: string[]; extra: string[] }>("/ai-assistant/rules");
export const herramientasIA = () => pedir<HerramientaIA[]>("/ai-assistant/tools");
export const editarHerramientaIA = (nombre: string, d: { active?: boolean; requiresConfirmation?: boolean }) => pedir<HerramientaIA>(`/ai-assistant/tools/${nombre}`, json(d, "PATCH"));
export const conocimientoIA = (f: { language?: string; category?: string; centerId?: string; q?: string }) => pedir<EntradaConocimiento[]>(`/ai-assistant/knowledge${query(f)}`);
export const crearConocimiento = (d: Record<string, unknown>) => pedir<EntradaConocimiento>("/ai-assistant/knowledge", json(d));
export const editarConocimiento = (id: string, d: Record<string, unknown>) => pedir<EntradaConocimiento>(`/ai-assistant/knowledge/${id}`, json(d, "PATCH"));
export const borrarConocimiento = (id: string) => pedir<{ ok: true }>(`/ai-assistant/knowledge/${id}`, { method: "DELETE" });
export const cargarConocimientoInicial = (d: { pack: "tlc"; centerId?: string | null }) => pedir<{ pack: string; nuevas: number; total: number; yaExistian: number }>("/ai-assistant/knowledge/seed", json(d));
export const sesionesIA = (f: Record<string, string | number | undefined>) => pedir<Pagina<SesionIA>>(`/ai-assistant/sessions${query(f)}`);
export const sesionIA = (id: string) => pedir<SesionIADetalle>(`/ai-assistant/sessions/${id}`);
export const iniciarSesionIA = (d: Record<string, unknown>) => pedir<SesionIADetalle>("/ai-assistant/sessions", json(d));
export const mensajeIA = (id: string, text: string) => pedir<TurnoIA>(`/ai-assistant/sessions/${id}/message`, json({ text }));
export const finalizarSesionIA = (id: string) => pedir<SesionIADetalle>(`/ai-assistant/sessions/${id}/finish`, json({}));
export const escalarSesionIA = (id: string, reason: string) => pedir<SesionIADetalle>(`/ai-assistant/sessions/${id}/escalate`, json({ reason }));
export const revisarSesionIA = (id: string, d: { reviewStatus: string; notes?: string | null }) => pedir<SesionIADetalle>(`/ai-assistant/sessions/${id}/review`, json(d));
export const logsHerramientasIA = (f: { outcome?: string; tool?: string; sessionId?: string; limit?: number }) => pedir<LlamadaHerramienta[]>(`/ai-assistant/tool-calls${query(f)}`);

// ── Fianzas ──
export const fianzas = (f: { status?: string; centerId?: string | null; overdue?: boolean; q?: string }) =>
  pedir<ListaFianzas>(`/deposits${query({ status: f.status, centerId: f.centerId, overdue: f.overdue ? "1" : undefined, q: f.q })}`);
export const fianzaDeContrato = (contractId: string) => pedir<FianzaDetalle | null>(`/contracts/${contractId}/deposit`);
export const facturasAplicables = (id: string) => pedir<FacturaAplicable[]>(`/deposits/${id}/applicable-invoices`);
export const retenerFianza = (id: string, reason: string) => pedir<FianzaDetalle>(`/deposits/${id}/hold`, json({ reason }));
export const liberarFianza = (id: string, reason: string) => pedir<FianzaDetalle>(`/deposits/${id}/release`, json({ reason }));
export const deducirFianza = (id: string, d: { category: string; amount: number; description: string }) =>
  pedir<FianzaDetalle & { movementId: string }>(`/deposits/${id}/deductions`, json(d));
export const aplicarFianza = (id: string, invoiceId: string) => pedir<FianzaDetalle>(`/deposits/${id}/apply`, json({ invoiceId }));
export const devolverFianza = (id: string, d: { amount: number; method: string; reference?: string | null; refundedOn?: string | null }) =>
  pedir<FianzaDetalle>(`/deposits/${id}/refunds`, json(d));
export const enviarLiquidacionFianza = (id: string) => pedir<FianzaDetalle>(`/deposits/${id}/statement`, json({}));
/** Justificante (foto o PDF): el fichero va tal cual en el cuerpo. */
export const adjuntarFianza = (id: string, fichero: File, d: { movementId?: string | null; description?: string | null } = {}) => {
  const cab: Record<string, string> = { "Content-Type": fichero.type || "application/octet-stream", "X-File-Name": encodeURIComponent(fichero.name) };
  if (d.movementId) cab["X-Movement-Id"] = d.movementId;
  if (d.description) cab["X-Description"] = encodeURIComponent(d.description);
  return pedir<{ id: string }>(`/deposits/${id}/attachments`, { method: "POST", body: fichero, headers: cab });
};
export const abrirAdjuntoFianza = (id: string, adjuntoId: string) => abrirPdf(`/deposits/${id}/attachments/${adjuntoId}`);

// ── Bajas e historial de estados ──
export const historialEstados = (contractId: string) => pedir<EntradaEstado[]>(`/contracts/${contractId}/status-history`);
export const condicionesBaja = (contractId: string) => pedir<{ terms: CondicionesBaja }>(`/contracts/${contractId}/cancellation`);
export const pedirBaja = (contractId: string, d: { desiredEndDate?: string | null; reason?: string | null; waiveNotice?: boolean; waiverReason?: string | null }) =>
  pedir<ResultadoBaja>(`/contracts/${contractId}/cancellation`, json(d));
export const retirarBaja = (contractId: string, reason: string) => pedir<ContratoDetalle>(`/contracts/${contractId}/cancellation/withdraw`, json({ reason }));
export const confirmarDevolucion = (contractId: string, d: { returnedOn?: string | null; notes?: string | null }) =>
  pedir<ContratoDetalle & { warning?: string | null }>(`/contracts/${contractId}/confirm-return`, json(d));
export const resolverContrato = (contractId: string, reason: string) =>
  pedir<ContratoDetalle & { warning?: string | null }>(`/contracts/${contractId}/resolve`, json({ reason }));

// ── Flujo de deuda: comunicaciones y tareas ──
export const comunicacionesImpago = (caseId: string) => pedir<Comunicacion[]>(`/dunning/${caseId}/communications`);
export const apuntarComunicacion = (caseId: string, d: { channel: string; direction: "outbound" | "inbound"; summary: string; occurredAt?: string | null }) =>
  pedir<{ id: string }>(`/dunning/${caseId}/communications`, json(d));
export const tareas = (f: { status?: "open" | "closed"; kind?: string; contractId?: string; centerId?: string | null }) => pedir<ListaTareas>(`/tasks${query(f)}`);
export const cerrarTarea = (id: string, d: { outcome: "done" | "dismissed"; notes: string }) => pedir<Tarea>(`/tasks/${id}/close`, json(d));

// ── Indicadores ──
export const indicadores = (centerId?: string | null) => pedir<IndicadoresContratos>(`/kpis${query({ centerId })}`);
