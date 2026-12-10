/**
 * Captura WhatsApp v2 · forma de las filas que se leen de la base.
 *
 * `pg` devuelve los BIGINT como texto (para no perder precisión) y los
 * INTEGER como número: por eso las horas en milisegundos son `Ms`, que se
 * pasan siempre por `Number()` antes de usarlas.
 */

import type { Datos } from "./campos.ts";
import type { Payload } from "./mensaje.ts";

/** BIGINT tal como lo devuelve `pg`. */
export type Ms = string | number;

export type FilaBorrador = {
  id: string;
  usuario: string;
  ambito: string;
  claveAlta: string;
  /** JSONB: `pg` lo devuelve ya convertido. */
  datos: Datos | null;
  revision: number;
  estado: "abierto" | "enviando" | "convertido" | "caducado" | "descartado" | "purgado";
  asistenciaId: number | null;
  creadoAtMs: Ms;
  actualizadoAtMs: Ms;
  caducaAtMs: Ms;
  finAtMs: Ms | null;
  purgadoAtMs: Ms | null;
};

export type FilaCaptura = {
  sesionId: number;
  borradorId: string | null;
  asistenciaId: number | null;
  usuario: string;
  ambito: string;
  estado: "activa" | "pausada" | "cerrada";
  creadaAtMs: Ms;
  ultimoMensajeAtMs: Ms | null;
  estadoAtMs: Ms;
  archivado: "no_aplica" | "pendiente" | "completo" | "con_errores";
  archivadoIntentos: number;
  archivadoError: string | null;
  archivandoAtMs: Ms | null;
  purgadaAtMs: Ms | null;
  /** Solo cuando la consulta se une a whatsapp_capture_sessions. */
  estadoSesion?: string;
};

/** Un mensaje de whatsapp_capture_messages con lo propio de la v2. */
export type FilaMensaje = {
  id: number;
  session_id?: number;
  message_sid: string;
  message_type: string;
  text_content: string | null;
  media_url?: string | null;
  media_stored_url: string | null;
  media_error?: string | null;
  latitude: number | null;
  longitude: number | null;
  address: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  transcript: string | null;
  transcript_status?: string | null;
  received_at: number;
  telefonoReenvio?: string | null;
  remitenteOriginal?: string | null;
  reenviado?: boolean;
  repetidoDe: number | null;
  mediaSha256?: string | null;
  asignacion?: string;
};

export type FilaTelefono = {
  id: number;
  usuario: string;
  ambito: string;
  telefono: string;
  etiqueta: string | null;
  estado: "pendiente" | "verificado" | "revocado";
  codigoHash: string | null;
  codigoCaducaAtMs: Ms | null;
  codigoIntentos: number;
  creadoAtMs: Ms;
  verificadoAtMs: Ms | null;
  revocadoAtMs: Ms | null;
};

export type FilaSinAsignar = {
  messageSid: string;
  whatsappMessageId: number | null;
  telefono: string;
  recibidoAtMs: Ms;
  motivo: string;
  candidatas: number[] | null;
  payload: Payload | null;
  mediaStoredUrl: string | null;
  mediaError: string | null;
  mediaSha256: string | null;
  estado: string;
};

/** El motivo de un error, sin suponer que sea un `Error`. */
export function motivo(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** El código de PostgreSQL de un error (23505, …), si lo trae. */
export function codigoPg(e: unknown): string | undefined {
  return typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : undefined;
}
