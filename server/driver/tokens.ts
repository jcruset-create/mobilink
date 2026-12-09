/**
 * Mobilink Driver · el enlace del conductor como credencial.
 *
 * ── Por qué no se reutiliza el `trackingToken` de la asistencia ─────────────
 *
 * El `trackingToken` de `roadside_assistances` es un UUID que no caduca, no se
 * puede revocar y da LECTURA del seguimiento, que hoy devuelve la fila casi
 * entera (notas, solicitante, teléfono). Convertirlo además en credencial de
 * ESCRITURA juntaría dos permisos muy distintos en un valor que ya circula por
 * WhatsApp sin fecha de fin. Este módulo emite su propio token, con su
 * caducidad, su revocación y su alcance.
 *
 * ── Cómo es el token ────────────────────────────────────────────────────────
 *
 * 32 bytes aleatorios en base64url (43 caracteres, 256 bits). En la base se
 * guarda SOLO su SHA-256: quien lea la tabla no puede abrir ningún enlace. El
 * token en claro se devuelve una única vez, al crearlo, para poder mandarlo.
 * Es el mismo patrón que las encuestas de satisfacción (`satisfaction/servicio.ts`).
 *
 * ── Por qué viaja en el fragmento (#) y en una cabecera ─────────────────────
 *
 * El enlace es `https://…/conductor#<token>`. Lo que va detrás de `#` no lo
 * manda el navegador al servidor ni lo pone en el `Referer`, así que no acaba
 * en los logs de Render ni en los de ningún tercero. La página lo lee y lo
 * manda en la cabecera `x-driver-token`, que tampoco se registra.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const PERMISOS = ["completar", "fotos", "seguimiento", "crear", "actualizar_ubicacion"] as const;
export type Permiso = (typeof PERMISOS)[number];

/** Lo que da un enlace de la Fase 1: rellenar lo pedido y subir fotos si se pidieron. */
export function permisosParaCampos(campos: readonly string[]): Permiso[] {
  const p: Permiso[] = ["completar"];
  if (campos.includes("fotos")) p.push("fotos");
  if (campos.includes("ubicacion")) p.push("actualizar_ubicacion");
  return p;
}

export function generarToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Forma exacta de un token emitido aquí. Lo demás ni se busca en la base. */
export function formatoValido(token: unknown): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
}

/** Comparación en tiempo constante de dos hashes hex. */
export function mismosHash(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/* ── Vida de una solicitud ───────────────────────────────────────────────── */

export const ESTADOS = [
  "pendiente",    // creada, enviada o no
  "abierta",      // el conductor ha abierto el enlace
  "respondida",   // el conductor ha enviado sus datos
  "incorporada",  // la central ha revisado y decidido campo a campo
  "caducada",     // pasó la hora sin respuesta (estado calculado, no se escribe)
  "cancelada",    // revocada por la central
] as const;
export type EstadoSolicitud = (typeof ESTADOS)[number];

export const HORAS_CADUCIDAD_DEFECTO = 12;
export const HORAS_CADUCIDAD_MAX = 72;

export function caducidadMs(horas: unknown, ahoraMs = Date.now()): number {
  const h = Number(horas);
  const valida = Number.isFinite(h) && h >= 1 ? Math.min(Math.round(h), HORAS_CADUCIDAD_MAX) : HORAS_CADUCIDAD_DEFECTO;
  return ahoraMs + valida * 3_600_000;
}

export type FilaEstado = {
  estado: string;
  expiraAtMs: number | string;
  revocadaAtMs?: number | string | null;
};

/**
 * El estado que de verdad tiene, contando la hora.
 *
 * «Caducada» no se escribe con un proceso aparte: se calcula al leer. Así no
 * hay una ventana en la que un enlace vencido siga sirviendo porque el barrido
 * no ha pasado todavía.
 */
export function estadoEfectivo(s: FilaEstado, ahoraMs = Date.now()): EstadoSolicitud {
  if (s.revocadaAtMs != null || s.estado === "cancelada") return "cancelada";
  if (s.estado === "incorporada") return "incorporada";
  if (s.estado === "respondida") return "respondida";
  if (Number(s.expiraAtMs) <= ahoraMs) return "caducada";
  return s.estado === "abierta" ? "abierta" : "pendiente";
}

/** ¿Puede el conductor todavía escribir con este enlace? */
export function admiteRespuesta(s: FilaEstado, ahoraMs = Date.now()): boolean {
  const e = estadoEfectivo(s, ahoraMs);
  return e === "pendiente" || e === "abierta";
}

/**
 * ¿Puede el conductor AÑADIR lo que le faltó con este enlace?
 *
 * Solo si ya contestó, la central todavía no ha incorporado la respuesta y el
 * enlace sigue vivo (ni caducado ni revocado). Lo ya contestado no se toca:
 * solo se aceptan los campos que quedaron en blanco.
 */
export function admiteComplemento(s: FilaEstado, ahoraMs = Date.now()): boolean {
  if (s.revocadaAtMs != null || s.estado !== "respondida") return false;
  return Number(s.expiraAtMs) > ahoraMs;
}

/** ¿Puede el conductor al menos ver la página (para leer «ya lo has enviado»)? */
export function admiteLectura(s: FilaEstado, ahoraMs = Date.now()): boolean {
  const e = estadoEfectivo(s, ahoraMs);
  return e !== "cancelada" && e !== "caducada";
}

/** Clave de idempotencia aceptable: la genera el móvil, la guardamos tal cual. */
export function claveIdempotenciaValida(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(v);
}
