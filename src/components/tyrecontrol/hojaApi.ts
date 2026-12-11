/**
 * F2-4 · Llamadas del panel para la hoja de ruedas: operaciones (unidad 1),
 * evidencias en el bucket privado (unidad 2) y stock de la empresa del
 * vehículo (unidad 4). Devuelven siempre `{ ok, status, body }`: los errores
 * los traduce `errorEnClaro` (shared/hojaRuedas.ts).
 */
import { apiFetch } from "../../modules/apiFetch";
import { API_BASE, getAdminHeaders } from "../../modules/workshopApi";
import type { KindFoto, OperacionHoja } from "../../../shared/hojaRuedas";

export type Respuesta<T> = { ok: boolean; status: number; body: T & { error?: string } };

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- cuerpo JSON del servidor
async function llamar<T = any>(ruta: string, init: { method?: string; body?: unknown } = {}): Promise<Respuesta<T>> {
  try {
    const r = await apiFetch(`${API_BASE}${ruta}`, {
      method: init.method ?? "GET",
      headers: getAdminHeaders(init.body !== undefined ? { "Content-Type": "application/json" } : undefined),
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const body = (await r.json().catch(() => ({}))) as T & { error?: string };
    return { ok: r.ok, status: r.status, body };
  } catch {
    return { ok: false, status: 0, body: { error: "sin_conexion" } as T & { error?: string } };
  }
}

const base = (id: number) => `/api/tyrecontrol/asistencias/${id}`;
const ops = (id: number, resto = "") => `${base(id)}/ruedas/operaciones${resto}`;

type ConOp = { operacion: OperacionHoja; creada?: boolean };

export const hojaApi = {
  listar: (id: number) => llamar<{ operaciones: OperacionHoja[]; fueraDePiloto?: boolean }>(ops(id)),
  leer: (id: number, opId: number) => llamar<ConOp>(ops(id, `/${opId}`)),
  crear: (id: number, cuerpo: Record<string, unknown>) => llamar<ConOp>(ops(id), { method: "POST", body: cuerpo }),
  editar: (id: number, opId: number, cuerpo: Record<string, unknown>) => llamar<ConOp>(ops(id, `/${opId}`), { method: "PATCH", body: cuerpo }),
  enviar: (id: number, opId: number, version: number) => llamar<ConOp>(ops(id, `/${opId}/enviar-validar`), { method: "POST", body: { version } }),
  recomprobar: (id: number, opId: number, version: number) => llamar<ConOp>(ops(id, `/${opId}/recomprobar`), { method: "POST", body: { version } }),
  anular: (id: number, opId: number, version: number, motivo: string) =>
    llamar<ConOp>(ops(id, `/${opId}`), { method: "DELETE", body: { version, motivo } }),
  stock: (id: number, rol: string) => llamar<{ productos: ProductoStock[] }>(`${base(id)}/ruedas/stock?rol=${encodeURIComponent(rol)}`),
  evidencias: (id: number, clientOpId: string) =>
    llamar<{ evidencias: Evidencia[] }>(`${base(id)}/evidencias?clientOpId=${encodeURIComponent(clientOpId)}`),
  urlEvidencia: (id: number, eid: number) => llamar<{ url: string }>(`${base(id)}/evidencias/${eid}/url`),

  /** Sube una foto al bucket privado con el `clientOpId` de la operación (aunque aún no exista). */
  async subirFoto(id: number, p: { clientOpId: string; rol: string; kind: KindFoto; fichero: File }): Promise<Respuesta<{ evidencia: Evidencia }>> {
    const fd = new FormData();
    fd.append("clientOpId", p.clientOpId);
    fd.append("rol", p.rol);
    fd.append("kind", p.kind);
    fd.append("clientActionId", nuevoUuid());
    if (p.fichero.lastModified) fd.append("capturadaAtMs", String(p.fichero.lastModified));
    fd.append("file", p.fichero);
    try {
      const r = await apiFetch(`${API_BASE}${base(id)}/evidencias`, { method: "POST", headers: getAdminHeaders(), body: fd });
      return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
    } catch {
      return { ok: false, status: 0, body: { error: "sin_conexion" } as { evidencia: Evidencia; error?: string } };
    }
  },
};

export type ProductoStock = { productoId: string; marca: string | null; modelo: string | null; medida: string | null; nuevo: number; usado: number };
export type Evidencia = { id: number; clientOpId: string; rol: string; kind: KindFoto; createdAtMs: number; subidoPor: string };

/** UUID v4 generado en el cliente (el `clientOpId` de cada operación y el id de cada subida). */
export function nuevoUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
