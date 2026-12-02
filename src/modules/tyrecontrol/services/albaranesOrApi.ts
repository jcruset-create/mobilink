/**
 * Las llamadas de «Importar albaranes y OR». La lógica que decide está en
 * albaranesOr.ts (pura, con pruebas); aquí solo red y el troceado del PDF.
 */

import { PDFDocument } from "pdf-lib";
import { supabase } from "./supabase";
import { authHeaders, listarUsadosAlmacen } from "./data";
import { baseMedida } from "./medidas";
import type { LineaStock } from "./albaranesOr";

const API = import.meta.env.PROD ? "" : "http://localhost:4000";

async function pedir<T>(ruta: string, op: RequestInit = {}): Promise<T> {
  const r = await fetch(`${API}${ruta}`, {
    ...op, headers: { "Content-Type": "application/json", ...(await authHeaders()), ...(op.headers ?? {}) },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string })?.error ?? `Error ${r.status}`);
  return j as T;
}

const aBase64 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

/**
 * Parte el PDF en una página por documento, aquí en el navegador. El
 * servidor corta toda petición de más de 10 MB y un lote escaneado se queda
 * justo; una página suelta pesa unos 300 KB.
 */
export async function partirPdf(f: File): Promise<string[]> {
  const doc = await PDFDocument.load(new Uint8Array(await f.arrayBuffer()), { ignoreEncryption: true });
  const total = doc.getPageCount();
  if (total === 0) throw new Error("El PDF no tiene páginas");
  if (total > 60) throw new Error(`El PDF trae ${total} páginas y el tope son 60: pártelo en dos`);
  const out: string[] = [];
  for (let i = 0; i < total; i++) {
    const hoja = await PDFDocument.create();
    const [p] = await hoja.copyPages(doc, [i]);
    hoja.addPage(p);
    out.push(`data:application/pdf;base64,${aBase64(await hoja.save())}`);
  }
  return out;
}

/**
 * El stock del almacén del cliente: el nuevo por cantidades
 * (tc_stock_almacen_empresa) y el usado contando las gomas del «Almacén de
 * usados» (tc_almacen_usados, que incluye las de «A almacén de la flota»),
 * por marca y medida, que es como las elige el montaje.
 */
export async function stockAlmacen(empresaId: string): Promise<LineaStock[]> {
  const [{ data, error }, usados] = await Promise.all([
    supabase.rpc("tc_stock_almacen_empresa", { p_empresa: empresaId }),
    listarUsadosAlmacen(empresaId).catch(() => []),
  ]);
  if (error) throw new Error(error.message);
  const clave = (marca: string | null | undefined, medida: string | null | undefined) =>
    `${(marca ?? "").trim().toUpperCase()}|${medida ? baseMedida(medida) : ""}`;
  const usadosPor = new Map<string, number>();
  for (const u of usados) usadosPor.set(clave(u.marca, u.medida), (usadosPor.get(clave(u.marca, u.medida)) ?? 0) + 1);
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    producto_id: String(r.producto_id), marca: (r.marca as string) ?? null, modelo: (r.modelo as string) ?? null,
    medida: (r.medida as string) ?? null, nuevo: Number(r.nuevo) || 0,
    usado: Math.max(Number(r.usado) || 0, usadosPor.get(clave(r.marca as string, r.medida as string)) ?? 0),
  }));
}

export interface EstadoImportacion {
  importados: Array<{ tipo: "albaran" | "or"; numero: string; intervencionId: string; parte: string | null }>;
  salidasApuntadas: string[];
}
export const estadoImportacion = (empresaId: string, albaranes: string[], ors: string[]) =>
  pedir<EstadoImportacion>("/api/tyrecontrol/albaranes-or/estado", { method: "POST", body: JSON.stringify({ empresaId, albaranes, ors }) });

export interface DocumentoSubir { tipo: "albaran" | "or"; numero: string; fecha: string | null; importe: number | null; proveedor: string; paginas: string[] }
/** `extra`: el tipo («tacografo») y el resumen de una operación sin neumáticos; solo se ponen si están vacíos. */
export const guardarDocumentos = (intervencionId: string, fecha: string | null, documentos: DocumentoSubir[],
  extra: { tipoPrincipal?: "tacografo" | null; resumen?: string | null } = {}) =>
  pedir<{ guardados: unknown[]; salidasMarcadas: number }>("/api/tyrecontrol/albaranes-or/documentos", {
    method: "POST", body: JSON.stringify({ intervencionId, fecha, documentos, ...extra }),
  });

/** Cierra la operación (número de parte, informe y planos), como al acabar en la tablet. */
export const cerrarOperacion = (p: { vehiculoId: string; intervencionId: string; desde: string }) =>
  pedir<{ id: string | null; numero: string | null }>("/api/tyrecontrol/intervencion/cerrar", {
    method: "POST",
    body: JSON.stringify({ vehiculoId: p.vehiculoId, intervencionId: p.intervencionId, desde: p.desde, inicioAt: p.desde, finAt: new Date().toISOString() }),
  });

export interface DocumentoOperacion { tipo: "albaran" | "or"; numero: string; fecha: string | null; importe: number | null; paginas: number | null; url: string | null }
export const documentosDeOperacion = (intervencionId: string) =>
  pedir<{ documentos: DocumentoOperacion[] }>(`/api/tyrecontrol/albaranes-or/intervencion/${encodeURIComponent(intervencionId)}`).then((r) => r.documentos);
