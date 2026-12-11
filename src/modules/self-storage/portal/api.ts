/**
 * Cliente de la API del portal (`/api/self-storage/portal`). El servidor
 * filtra todo por el cliente de la sesión: aquí no se pasa nunca un id de
 * cliente, y lo ajeno contesta 404.
 */

import { sessionHeaders } from "../../sessionHeaders";
import type { AccessMethod, AccessReason, ContractStage, ContractStatus, DoorType, ExecutionStatus, InvoiceStatus, OpenOutcome, PaymentMethod, PaymentStatus } from "../types/enums";

const BASE = "/api/self-storage/portal";

export class ErrorPortal extends Error {
  code: string;
  status: number;
  constructor(message: string, code: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function pedir<T>(ruta: string, init?: RequestInit): Promise<T> {
  const cabeceras = await sessionHeaders(init?.body ? { "Content-Type": "application/json" } : undefined);
  let r: Response;
  try {
    r = await fetch(`${BASE}${ruta}`, { ...init, headers: cabeceras });
  } catch {
    throw new ErrorPortal("No hay conexión con el servidor.", "SIN_CONEXION", 0);
  }
  const texto = await r.text();
  let cuerpo: { error?: string; code?: string } | null;
  try {
    cuerpo = texto ? JSON.parse(texto) : null;
  } catch {
    cuerpo = null;
  }
  if (!r.ok) throw new ErrorPortal(cuerpo?.error ?? `Error ${r.status}`, cuerpo?.code ?? "ERROR", r.status);
  return cuerpo as T;
}

const post = (body: unknown = {}): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

/** `member` = persona autorizada de un contrato: sólo ve y usa sus accesos. */
export type Yo =
  | { kind: "customer"; name: string; email: string; status: string; debt: { pendiente: number; vencida: number; facturas: number } }
  | { kind: "member"; name: string; email: string; status: string; debt: null };
export type ContratoPortal = {
  id: string;
  contractNumber: string;
  status: ContractStatus;
  stage: ContractStage;
  endDate: string | null;
  unitCode: string;
  centerName: string;
  startDate: string;
  monthlyPriceGross: number;
  pendingAmount: number;
};
export type DocumentoPortal = { id: string; documentType: "contract" | "annex"; version: number; status: "draft" | "final"; acceptedAt: string | null; sha256: string; termsVersion: string | null };
export type FacturaPortal = {
  id: string;
  invoiceNumber: string;
  issueDate: string;
  dueDate: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  total: number;
  status: InvoiceStatus;
  kind: string;
  contractNumber: string | null;
  amountPaid: number;
};
export type ContratoPortalDetalle = {
  id: string;
  contractNumber: string;
  status: ContractStatus;
  stage: ContractStage;
  /** Baja en curso (si la hay) y lo que el cliente puede hacer con ella. */
  cancellation: { requestedAt: string; effectiveEndDate: string } | null;
  canRequestCancellation: boolean;
  canWithdrawCancellation: boolean;
  centerName: string;
  unitCode: string;
  zoneName: string;
  startDate: string;
  endDate: string | null;
  monthlyPrice: number;
  taxRate: number;
  monthlyPriceGross: number;
  depositAmount: number;
  billingDay: number;
  paymentMethod: PaymentMethod | null;
  signedAt: string | null;
  canPayFirstOnline: boolean;
  firstPaymentStatus: string | null;
  items: { description: string; quantity: number; unitPrice: number; taxRate: number; isRecurring: boolean }[];
  documents: DocumentoPortal[];
  invoices: { id: string; invoiceNumber: string | null; status: InvoiceStatus; total: number; issueDate: string | null }[];
};
export type PagoPortal = {
  id: string;
  invoiceNumber: string | null;
  amount: number;
  refundedAmount: number;
  paymentMethod: PaymentMethod;
  status: PaymentStatus;
  paidAt: string | null;
  failureReason: string | null;
  createdAt: string;
};
export type MetodoPortal = { id: string; type: string; brand: string | null; last4: string | null; expMonth: number | null; expYear: number | null; isDefault: boolean };

export const yo = () => pedir<Yo>("/me");
export const contratos = () => pedir<ContratoPortal[]>("/contracts");
export const contrato = (id: string) => pedir<ContratoPortalDetalle>(`/contracts/${id}`);
export const aceptar = (id: string, d: { signerName: string; documentId?: string; accepted: true }) => pedir<ContratoPortalDetalle>(`/contracts/${id}/accept`, post(d));
export const pagarPrimero = (id: string) => pedir<{ url: string }>(`/contracts/${id}/checkout`, post());
export type FianzaPortal = {
  status: "pending_collection" | "collected" | "held" | "pending_refund" | "partially_refunded" | "refunded" | "applied_to_debt";
  amount: number;
  collectedAmount: number;
  deductedAmount: number;
  appliedAmount: number;
  refundedAmount: number;
  balance: number;
  collectedAt: string | null;
  refundDueDate: string | null;
  movements: { kind: "deduction" | "applied_to_debt" | "refund"; amount: number | null; category: string | null; description: string | null; invoiceNumber: string | null; createdAt: string }[];
};
export const fianza = (id: string) => pedir<FianzaPortal | null>("/contracts/" + id + "/deposit");
export type CondicionesBajaPortal = { noticeDays: number; earliestEndDate: string };
export const condicionesBaja = (id: string) => pedir<CondicionesBajaPortal>(`/contracts/${id}/cancellation`);
export const pedirBaja = (id: string, d: { desiredEndDate: string | null; reason: string | null }) =>
  pedir<{ effectiveEndDate: string; adjusted: boolean; noticeDays: number; contract: ContratoPortalDetalle }>(`/contracts/${id}/cancellation`, post(d));
export const retirarBaja = (id: string, reason: string) => pedir<ContratoPortalDetalle>(`/contracts/${id}/cancellation/withdraw`, post({ reason }));
export const facturas = () => pedir<FacturaPortal[]>("/invoices");
export const pagarFactura = (id: string) => pedir<{ url: string }>(`/invoices/${id}/pay`, post());
export const pagos = () => pedir<PagoPortal[]>("/payments");
export const metodos = () => pedir<MetodoPortal[]>("/payment-methods");
export const nuevoMetodo = () => pedir<{ url: string }>("/payment-methods/setup", post());

// ── Accesos ──
export type PuertaPortal = {
  id: string;
  name: string;
  doorType: DoorType;
  /** La puerta admite abrir desde la app. */
  appEnabled: boolean;
  canOpen: boolean;
  reason: AccessReason;
  /** Estado del botón antes de pulsar: disponible, o por qué no (denegado, suspendido, desconectado). */
  buttonState: "available" | OpenOutcome;
  schedule: { timezone?: string; rules: { days: number[]; from: string; to: string }[] } | null;
  /** Abre llamando a este número (la SIM de la puerta) desde un teléfono autorizado. */
  phone: { number: string | null; allowedNow: boolean; reason: AccessReason } | null;
};
export type TelefonoAcceso = { phone: string; label: string | null };
export type ResultadoAperturaPortal = {
  eventId: string;
  opened: boolean;
  decision: "granted" | "denied";
  reason: AccessReason;
  executionStatus: ExecutionStatus;
  /** Qué enseñar en el botón. «sent» = el EQUIPO confirmó la activación; no hay sensor de puerta. */
  outcome: OpenOutcome;
  activationConfirmed: boolean;
  repeated?: boolean;
  message: string;
};
export type EventoPortal = { id: string; requestedAt: string; doorName: string | null; method: AccessMethod; decision: "granted" | "denied"; reason: AccessReason; executionStatus: ExecutionStatus; actorName: string | null };

export const puertas = () => pedir<PuertaPortal[]>("/access/doors");
/** `requestId`: uno por pulsación; un reintento de la MISMA pulsación lo repite y el servidor no manda otra orden. */
export const abrir = (doorId: string, requestId: string) => pedir<ResultadoAperturaPortal>("/access/open", post({ doorId, requestId }));
export const telefonosAcceso = () => pedir<TelefonoAcceso[]>("/access/phones");
export const aperturas = () => pedir<EventoPortal[]>("/access/events");

/**
 * Enlace temporal (invitados): sin sesión, el token ES la credencial. Va en el
 * cuerpo (no en la URL de la API) para que no acabe en logs de acceso.
 */
export type EnlacePortal = { fullName: string; startsAt: string; endsAt: string; maxUses: number | null; usesCount: number; status: string; doors: { id: string; name: string }[] };
async function pedirSinSesion<T>(ruta: string, body: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${BASE}${ruta}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new ErrorPortal("No hay conexión con el servidor.", "SIN_CONEXION", 0);
  }
  const cuerpo = (await r.json().catch(() => null)) as { error?: string; code?: string } | null;
  if (!r.ok) throw new ErrorPortal(cuerpo?.error ?? `Error ${r.status}`, cuerpo?.code ?? "ERROR", r.status);
  return cuerpo as T;
}
export const enlace = (token: string) => pedirSinSesion<EnlacePortal>("/access/temporary/doors", { token });
export const abrirConEnlace = (token: string, doorId: string, requestId: string) =>
  pedirSinSesion<ResultadoAperturaPortal>("/access/temporary/open", { token, doorId, requestId });

/** PDF protegido (contrato o factura) en una pestaña nueva. */
export async function abrirPdf(ruta: string): Promise<void> {
  const ventana = window.open("", "_blank");
  try {
    const r = await fetch(`${BASE}${ruta}`, { headers: await sessionHeaders() });
    if (!r.ok) throw new ErrorPortal(r.status === 404 ? "Documento no encontrado." : `Error ${r.status}`, "PDF", r.status);
    const url = URL.createObjectURL(await r.blob());
    if (ventana) ventana.location.href = url;
    else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    ventana?.close();
    throw e;
  }
}
export const pdfFactura = (id: string) => abrirPdf(`/invoices/${id}/pdf`);
export const pdfDocumento = (contractId: string, docId: string) => abrirPdf(`/contracts/${contractId}/documents/${docId}/pdf`);
