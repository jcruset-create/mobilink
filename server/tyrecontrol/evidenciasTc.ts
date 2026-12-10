/**
 * Fase 2 · F2-2 — Evidencias de neumáticos en un bucket PRIVADO (decisión D2).
 *
 * ── Por qué un bucket nuevo y no `roadside` ─────────────────────────────────
 *
 * `roadside` es público (las fotos se guardan con `getPublicUrl`) y su
 * privacidad depende de una casilla del panel de Supabase
 * (`server/core/fotosFirmadas.ts`). Firmar URL sobre un bucket público no
 * protege nada: la URL pública sigue funcionando. Las fotos de neumáticos van
 * a `assist-tc-evidencias`, que se crea privado desde aquí y solo se lee con
 * URL firmada de vida corta, emitida tras comprobar permisos.
 *
 * Aquí no hay ni una llamada a `getPublicUrl`: la interfaz `AlmacenEvidencias`
 * ni siquiera la ofrece. `roadside` y sus fotos no se tocan.
 *
 * ── Por qué una tabla propia y no `roadside_assistance_files` ───────────────
 *
 * `roadside_assistance_files` la leen la galería de la asistencia (y la firma
 * con el bucket `roadside`), la APK, las estadísticas («conFotos»), el registro
 * de documentos y los informes. Una fila de evidencia allí aparecería en todos
 * esos sitios, a cualquiera que vea la asistencia, con una `url` que no se
 * puede abrir. La tabla `asistencia_tc_evidencias` deja las evidencias fuera
 * de todo eso hasta que cada pantalla decida enseñarlas con su permiso. Se
 * enlaza con la operación por `client_op_id` (UUID que genera la APK o el
 * panel), sin clave ajena: la tabla de operaciones la crea otra unidad y una
 * foto puede llegar antes que su operación (cola offline).
 *
 * Llaves: `TC_RUEDAS_EVIDENCIAS=1` y `TC_VINCULO_EMPRESA=1`. Apagadas, las
 * rutas no existen (404) y no se crea nada.
 */

import type { PoolClient } from "pg";

import db from "../db.ts";
import { vinculoEmpresaEncendido } from "./vinculoEmpresa.ts";

type Consulta = Pick<PoolClient, "query">;

export function evidenciasEncendidas(env: Record<string, string | undefined> = process.env): boolean {
  return String(env.TC_RUEDAS_EVIDENCIAS ?? "").trim() === "1" && vinculoEmpresaEncendido(env);
}

/** Nombre del bucket privado. Nunca puede ser el de las fotos públicas de siempre. */
export function bucketEvidencias(env: Record<string, string | undefined> = process.env): string {
  const b = String(env.SUPABASE_TC_EVIDENCIAS_BUCKET ?? "").trim() || "assist-tc-evidencias";
  const publico = String(env.SUPABASE_ROADSIDE_BUCKET ?? "").trim() || "roadside";
  if (b === publico || b === "roadside") throw new Error("El bucket de evidencias no puede ser el de las fotos públicas");
  return b;
}

/** Cuánto vale un enlace firmado: lo justo para abrir la foto. */
export const CADUCIDAD_URL_S = 5 * 60;

export const TAMANO_MAXIMO_BYTES = 10 * 1024 * 1024;

export const TIPOS_IMAGEN: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
};

/** Qué es cada foto. `tc_km`: el cuadro de instrumentos (D8, nunca obligatoria). */
export const KINDS_EVIDENCIA = ["tc_antes", "tc_despues", "tc_dot", "tc_profundimetro", "tc_serie", "tc_dano", "tc_km"] as const;
export type KindEvidencia = (typeof KINDS_EVIDENCIA)[number];

export const OPCIONES_BUCKET = {
  public: false,
  allowedMimeTypes: Object.keys(TIPOS_IMAGEN),
  fileSizeLimit: TAMANO_MAXIMO_BYTES,
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const esUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** `<assistanceId>/<clientOpId>/<kind>_<ts>.<ext>`. Todo validado: nada de fuera entra en la ruta sin comprobar. */
export function rutaEvidencia(assistanceId: number, clientOpId: string, kind: KindEvidencia, ts: number, mime: string): string {
  if (!Number.isInteger(assistanceId) || assistanceId <= 0) throw new Error("asistencia no válida");
  if (!esUuid(clientOpId)) throw new Error("clientOpId no válido");
  if (!KINDS_EVIDENCIA.includes(kind)) throw new Error("tipo de evidencia no válido");
  const ext = TIPOS_IMAGEN[mime];
  if (!ext) throw new Error("tipo de imagen no admitido");
  if (!Number.isInteger(ts) || ts <= 0) throw new Error("marca de tiempo no válida");
  return `${assistanceId}/${clientOpId.toLowerCase()}/${kind}_${ts}.${ext}`;
}

/**
 * ¿Los primeros bytes son de verdad del tipo que dice? El `Content-Type` lo
 * pone el cliente; esto evita guardar cualquier cosa con la etiqueta de foto.
 */
export function coincideFirma(mime: string, b: Uint8Array): boolean {
  const ascii = (i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));
  switch (mime) {
    case "image/jpeg": return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case "image/png": return b.length > 8 && b[0] === 0x89 && ascii(1, 3) === "PNG";
    case "image/webp": return b.length > 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP";
    case "image/heic": return b.length > 12 && ascii(4, 4) === "ftyp" && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(ascii(8, 4));
    default: return false;
  }
}

/* ── Almacén ─────────────────────────────────────────────────────────────── */

type Fallo = { message: string } | null;

/**
 * Lo único que este módulo puede pedirle a Supabase Storage. Sin
 * `getPublicUrl` a propósito. En producción es `supabase.storage`; en las
 * pruebas, un doble.
 */
export type AlmacenEvidencias = {
  getBucket(id: string): Promise<{ data: { public?: boolean } | null; error: Fallo }>;
  createBucket(id: string, o: typeof OPCIONES_BUCKET): Promise<{ error: Fallo }>;
  updateBucket(id: string, o: typeof OPCIONES_BUCKET): Promise<{ error: Fallo }>;
  subir(bucket: string, ruta: string, cuerpo: Buffer, contentType: string): Promise<{ error: Fallo }>;
  firmar(bucket: string, ruta: string, caducidadS: number): Promise<{ url: string | null; error: Fallo }>;
  borrar(bucket: string, ruta: string): Promise<{ error: Fallo }>;
};

/** El almacén real, sobre el cliente de servicio. Se importa tarde: sin llave no se toca Supabase. */
export async function almacenSupabase(): Promise<AlmacenEvidencias> {
  const { supabase } = await import("../supabase.ts");
  const s = supabase.storage;
  return {
    getBucket: async (id) => {
      const r = await s.getBucket(id);
      return { data: r.data ? { public: r.data.public } : null, error: r.error ? { message: r.error.message } : null };
    },
    createBucket: async (id, o) => {
      const r = await s.createBucket(id, { ...o, allowedMimeTypes: [...o.allowedMimeTypes] });
      return { error: r.error ? { message: r.error.message } : null };
    },
    updateBucket: async (id, o) => {
      const r = await s.updateBucket(id, { ...o, allowedMimeTypes: [...o.allowedMimeTypes] });
      return { error: r.error ? { message: r.error.message } : null };
    },
    subir: async (bucket, ruta, cuerpo, contentType) => {
      const r = await s.from(bucket).upload(ruta, cuerpo, { contentType, upsert: false });
      return { error: r.error ? { message: r.error.message } : null };
    },
    firmar: async (bucket, ruta, caducidadS) => {
      const r = await s.from(bucket).createSignedUrl(ruta, caducidadS);
      return { url: r.data?.signedUrl ?? null, error: r.error ? { message: r.error.message } : null };
    },
    borrar: async (bucket, ruta) => {
      const r = await s.from(bucket).remove([ruta]);
      return { error: r.error ? { message: r.error.message } : null };
    },
  };
}

/**
 * Crea el bucket privado si no existe; si existe, le vuelve a imponer las
 * opciones (privado, tipos, tamaño). Idempotente. Si después de eso sigue
 * siendo público, se niega a usarlo.
 */
export async function asegurarBucket(a: AlmacenEvidencias, bucket = bucketEvidencias()): Promise<void> {
  const actual = await a.getBucket(bucket);
  if (actual.data) {
    const u = await a.updateBucket(bucket, OPCIONES_BUCKET);
    if (u.error) throw new Error(`No se ha podido asegurar el bucket privado: ${u.error.message}`);
  } else {
    const c = await a.createBucket(bucket, OPCIONES_BUCKET);
    if (c.error && !/already exists|duplicate/i.test(c.error.message)) {
      throw new Error(`No se ha podido crear el bucket privado: ${c.error.message}`);
    }
  }
  const despues = await a.getBucket(bucket);
  if (!despues.data || despues.data.public !== false) throw new Error("El bucket de evidencias no es privado");
}

/** Se asegura una vez por proceso; si falla, se vuelve a intentar en la siguiente subida. */
let asegurado: Promise<void> | null = null;
export function asegurarBucketUnaVez(a: AlmacenEvidencias): Promise<void> {
  if (!asegurado) asegurado = asegurarBucket(a).catch((e) => { asegurado = null; throw e; });
  return asegurado;
}
/** Solo para pruebas. */
export function _olvidarBucketAsegurado(): void { asegurado = null; }

/* ── Esquema ─────────────────────────────────────────────────────────────── */

export async function initEvidencias(c: Consulta = db): Promise<void> {
  await c.query(`
    CREATE TABLE IF NOT EXISTS asistencia_tc_evidencias (
      id               BIGSERIAL PRIMARY KEY,
      assistance_id    INTEGER NOT NULL REFERENCES roadside_assistances(id) ON DELETE CASCADE,
      client_op_id     UUID    NOT NULL,
      rol              TEXT    NOT NULL CHECK (rol IN ('tractora','remolque')),
      kind             TEXT    NOT NULL CHECK (kind IN ('tc_antes','tc_despues','tc_dot','tc_profundimetro','tc_serie','tc_dano','tc_km')),
      bucket           TEXT    NOT NULL CHECK (bucket <> 'roadside'),
      ruta             TEXT    NOT NULL,
      mime_type        TEXT    NOT NULL,
      tamano_bytes     INTEGER NOT NULL CHECK (tamano_bytes > 0),
      tc_empresa_id    UUID,
      origen           TEXT    NOT NULL CHECK (origen IN ('apk','panel')),
      subido_por       TEXT    NOT NULL,
      client_action_id TEXT,
      capturada_at_ms  BIGINT,
      created_at_ms    BIGINT  NOT NULL,
      UNIQUE (bucket, ruta)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_tc_evid_client_action
      ON asistencia_tc_evidencias (client_action_id) WHERE client_action_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_tc_evid_op ON asistencia_tc_evidencias (assistance_id, client_op_id);
  `);
  // Igual que los vínculos: cerrada a la API pública; solo el servidor.
  await c.query(`ALTER TABLE asistencia_tc_evidencias ENABLE ROW LEVEL SECURITY`);
  await c.query(`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON asistencia_tc_evidencias FROM anon; END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON asistencia_tc_evidencias FROM authenticated; END IF;
  END $$`);
}

export type FilaEvidencia = {
  id: number; assistance_id: number; client_op_id: string; rol: "tractora" | "remolque"; kind: KindEvidencia;
  bucket: string; ruta: string; mime_type: string; tamano_bytes: number; tc_empresa_id: string | null;
  origen: "apk" | "panel"; subido_por: string; client_action_id: string | null;
  capturada_at_ms: number | null; created_at_ms: number;
};

/** Lo que se enseña de una evidencia: sin bucket, ruta ni empresa. */
export function presentarEvidencia(f: FilaEvidencia) {
  return {
    id: Number(f.id), clientOpId: f.client_op_id, rol: f.rol, kind: f.kind, mimeType: f.mime_type,
    tamanoBytes: Number(f.tamano_bytes), origen: f.origen, subidoPor: f.subido_por,
    capturadaAtMs: f.capturada_at_ms == null ? null : Number(f.capturada_at_ms), createdAtMs: Number(f.created_at_ms),
  };
}
