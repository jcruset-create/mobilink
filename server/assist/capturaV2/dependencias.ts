/**
 * Captura WhatsApp v2 · lo que se hace fuera de la base (red, almacén, IA).
 *
 * Todo pasa por aquí para que las pruebas usen dobles y NINGUNA salga a la
 * red: ni a Twilio, ni al almacén, ni a la IA. Las implementaciones reales
 * reutilizan lo que ya usa la captura de siempre:
 *   · descarga de adjuntos de Twilio con lista blanca (`core/medioTwilio.ts`);
 *   · almacén de Supabase (mismo bucket);
 *   · enlaces firmados al leer (`core/fotosFirmadas.ts`);
 *   · catálogo de documentos de la asistencia (`documentos/servicio.ts`);
 *   · la capa central de IA (`core/ai.ts`).
 * La transcripción de audios la registra `index.ts`, que es donde vive.
 */

import { createHash } from "node:crypto";

import { extractJson } from "../../core/ai.ts";
import { firmarEnFilas } from "../../core/fotosFirmadas.ts";
import { descargarMedioTwilio } from "../../core/medioTwilio.ts";
import { registrarFicheroDeAssist } from "../../documentos/servicio.ts";
import { supabase, SUPABASE_ROADSIDE_BUCKET } from "../../supabase.ts";
import { descargarMedioSimulado, medioSimulado } from "../simulador/index.ts";
import { dependenciasReales as ubicacionReal } from "../ubicacion/index.ts";
import { motivo } from "./filas.ts";

export type AdjuntoGuardado = { url: string | null; sha256: string | null; error: string | null };

export type Dependencias = {
  /** Descarga el adjunto de Twilio y lo deja en el almacén en `ruta` (sin extensión). */
  guardarAdjunto: (mediaUrl: string, ruta: string) => Promise<AdjuntoGuardado>;
  borrarAdjuntos: (urls: string[]) => Promise<void>;
  firmar: <T extends object>(filas: T[], campos: string[]) => Promise<T[]>;
  alGuardarFichero: (f: { fileId: number; assistanceId: number; kind: string; url: string; fileName: string; createdAtMs: number }) => Promise<unknown>;
  transcribir: (mensajeId: number, mediaUrl: string) => void;
  /** Extracción con IA. Con `strict`: lanza con el motivo si falla. */
  extraer: (opts: { system: string; text: string; images: string[] }) => Promise<Record<string, unknown>>;
  /** Sigue un enlace corto de Google Maps (lista blanca de hosts de C1) y devuelve la URL final. */
  expandirEnlace: (url: string) => Promise<string>;
};

function rutaEnBucket(url: string): string | null {
  const m = url.match(new RegExp(`/object/(?:public|sign)/${SUPABASE_ROADSIDE_BUCKET}/([^?]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

export const dependenciasReales: Dependencias = {
  guardarAdjunto: async (mediaUrl, ruta) => {
    try {
      // Staging: los adjuntos del simulador se leen del almacén de pruebas (en producción, siempre null).
      const simulado = medioSimulado(mediaUrl);
      const medio = simulado ? { ok: true, status: 200, ...(await descargarMedioSimulado(simulado)) } : await descargarMedioTwilio(mediaUrl);
      if (!medio.ok) return { url: null, sha256: null, error: `Twilio contesta ${medio.status} al descargar el adjunto` };
      const contentType = medio.contentType || "application/octet-stream";
      const ext = contentType.split("/")[1]?.split(";")[0]?.replace(/[^a-z0-9]/gi, "") || "bin";
      const sha256 = createHash("sha256").update(medio.cuerpo).digest("hex");
      const completa = `${ruta}.${ext}`;
      // upsert: repetir (reintento, reconciliador) deja el mismo fichero, no otro.
      const { error } = await supabase.storage.from(SUPABASE_ROADSIDE_BUCKET).upload(completa, medio.cuerpo, { contentType, upsert: true });
      if (error) return { url: null, sha256, error: `Almacén: ${error.message}` };
      const { data } = supabase.storage.from(SUPABASE_ROADSIDE_BUCKET).getPublicUrl(completa);
      return { url: data.publicUrl ?? null, sha256, error: data.publicUrl ? null : "El almacén no ha devuelto dirección" };
    } catch (e) {
      return { url: null, sha256: null, error: String(motivo(e)).slice(0, 200) };
    }
  },
  borrarAdjuntos: async (urls) => {
    const rutas = urls.map(rutaEnBucket).filter((r): r is string => !!r);
    if (!rutas.length) return;
    const { error } = await supabase.storage.from(SUPABASE_ROADSIDE_BUCKET).remove(rutas);
    if (error) throw new Error(error.message);
  },
  firmar: (filas, campos) => firmarEnFilas(filas, campos),
  alGuardarFichero: (f) => registrarFicheroDeAssist(f),
  transcribir: () => {},
  extraer: (o) => extractJson({ system: o.system, text: o.text, images: o.images, maxTokens: 4000, strict: true }),
  expandirEnlace: (url) => ubicacionReal.expandir(url),
};

let actuales: Dependencias = dependenciasReales;

export function dependencias(): Dependencias {
  return actuales;
}

/** `index.ts` registra la transcripción; las pruebas, sus dobles. */
export function registrarDependencias(parciales: Partial<Dependencias>): void {
  actuales = { ...actuales, ...parciales };
}

export function restaurarDependencias(): void {
  actuales = dependenciasReales;
}
