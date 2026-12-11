/**
 * Alta móvil y WhatsApp · simulador de WhatsApp ENTRANTE para el piloto en STAGING.
 *
 * Una página para el iPhone (`/pruebas/simulador-whatsapp`) que hace llegar al
 * webhook `/api/whatsapp/inbound` lo mismo que mandaría Twilio: texto, varios
 * mensajes seguidos, ubicaciones, enlaces de Google Maps, fotos y documentos
 * de prueba, datos contradictorios, duplicados y mensajes retrasados.
 *
 * ── Por qué no puede tocar producción ──────────────────────────────────────
 *
 *   · Solo se MONTA si `simuladorPermitido()`: `MOBILINK_ENTORNO=staging`,
 *     `ALTA_SIMULADOR=1` y ninguna URL de base, Supabase o servicio de
 *     producción. En producción no existen ni la ruta ni la página.
 *   · Lo vuelve a comprobar en cada petición (por si cambian las variables).
 *   · Firma con el `TWILIO_AUTH_TOKEN` del propio servicio, en el servidor:
 *     el token nunca llega al navegador. Y llama al webhook por 127.0.0.1, el
 *     mismo proceso: no sale nada a la red ni a Twilio.
 *   · No envía NADA a nadie: solo simula mensajes que ENTRAN.
 *
 * ── Quién puede usarlo ─────────────────────────────────────────────────────
 *
 * Un operador con sesión personal del panel (la misma protección que la
 * captura v2). Solo puede simular mensajes desde sus propios teléfonos de
 * reenvío o desde números que no sean de otro operador: no puede inyectar
 * mensajes en las capturas de otro.
 *
 * ── Adjuntos reales, en almacén aislado ────────────────────────────────────
 *
 * Las fotos y el PDF (`ficheros/`, datos ficticios) se suben al bucket del
 * Supabase de PRUEBAS en `simulador/…`, y el mensaje lleva su enlace firmado
 * como `MediaUrl0`. Al archivar, `medioSimulado()` lo reconoce (solo con el
 * simulador permitido) y lo lee del propio almacén, así que se prueba el
 * archivado de verdad en lugar de quedarse en una URL ficticia que falla.
 */

import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import sharp from "sharp";
import express, { type Request, type RequestHandler, type Response, type Router } from "express";

import db from "../../db.ts";
import { supabase, SUPABASE_ROADSIDE_BUCKET } from "../../supabase.ts";
import { normalizarTelefono } from "../capturaV2/config.ts";
import { operadorDe, type Operador, type UsuarioDelPanel } from "../capturaV2/identidad.ts";
import { paginaSimulador } from "./pagina.ts";

type Env = Record<string, string | undefined>;

/** Lo que identifica producción. Si aparece en cualquier URL, el simulador no existe. */
const PRODUCCION = /qhbtpebfkckzmtdcutvv|sea-tarragona\.onrender\.com|(^|[./])app\.mobilink\.es|mobilink-solutions\.com/i;

export function simuladorPermitido(env: Env = process.env): boolean {
  if (env.MOBILINK_ENTORNO !== "staging") return false;
  if (env.ALTA_SIMULADOR !== "1") return false;
  if (!env.TWILIO_AUTH_TOKEN || !env.PUBLIC_APP_URL) return false;
  for (const k of ["DATABASE_URL", "SUPABASE_URL", "VITE_SUPABASE_URL", "PUBLIC_APP_URL"]) {
    if (PRODUCCION.test(String(env[k] ?? ""))) return false;
  }
  return true;
}

/* ── Ficheros de prueba ─────────────────────────────────────────────────── */

const DIR = join(dirname(fileURLToPath(import.meta.url)), "ficheros");

export const FICHEROS = {
  "foto-tractora": { fichero: "foto-tractora.jpg", tipo: "image/jpeg", ext: "jpg" },
  "foto-remolque": { fichero: "foto-remolque.jpg", tipo: "image/jpeg", ext: "jpg" },
  "parte-pdf": { fichero: "parte-prueba.pdf", tipo: "application/pdf", ext: "pdf" },
} as const;
export type NombreFichero = keyof typeof FICHEROS;

const RE_RUTA_SIMULADA = /^simulador\/[A-Za-z0-9_-]{8,80}\.(jpg|png|pdf)$/;

/** Tipos de fichero propio que acepta el simulador (por su contenido, no por el nombre). */
export const MAX_FICHERO_PROPIO = 7 * 1024 * 1024; // en base64 cabe en el límite global de 10 MB del JSON
export function tipoDeContenido(b: Buffer): { tipo: string; ext: "jpg" | "png" | "pdf" } | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { tipo: "image/jpeg", ext: "jpg" };
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { tipo: "image/png", ext: "png" };
  if (b.length >= 5 && b.subarray(0, 5).toString("latin1") === "%PDF-") return { tipo: "application/pdf", ext: "pdf" };
  return null;
}
const TIPO_POR_EXT: Record<string, string> = { jpg: "image/jpeg", png: "image/png", pdf: "application/pdf" };

/** HEIC/HEIF/AVIF (contenedor ISO con «ftyp» y una marca de imagen). */
export function esHeic(b: Buffer): boolean {
  if (b.length < 12 || b.subarray(4, 8).toString("latin1") !== "ftyp") return false;
  return /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|avif|avis)$/.test(b.subarray(8, 12).toString("latin1"));
}
export const MENSAJE_HEIC =
  "La foto está en formato HEIC del iPhone y no se admite. Al tocar el botón, elige «Fototeca» o «Hacer foto» " +
  "(Safari la convierte a JPEG; desde «Seleccionar archivo» no) o pon Ajustes › Cámara › Formatos › «Más compatible».";

/**
 * Las fotos se vuelven a codificar sin metadatos: se quitan la ubicación GPS,
 * el modelo de teléfono, la fecha y el resto del EXIF/XMP/IPTC. La orientación
 * se aplica antes de quitarla, para que la foto no salga girada. Los PDF se
 * dejan tal cual (no llevan ubicación de la cámara).
 */
export async function sinMetadatos(cuerpo: Buffer, ext: "jpg" | "png" | "pdf"): Promise<Buffer> {
  if (ext === "pdf") return cuerpo;
  try {
    const img = sharp(cuerpo, { limitInputPixels: 50_000_000, failOn: "error" }).rotate();
    return ext === "png" ? await img.png().toBuffer() : await img.jpeg({ quality: 88, mozjpeg: true }).toBuffer();
  } catch {
    throw new ErrorSimulador(400, "La foto está dañada o es demasiado grande para leerla. Prueba con otra.");
  }
}

/**
 * Si `url` es un adjunto subido por el simulador, su ruta en el bucket; si no,
 * null. Solo con el simulador permitido y solo el host del Supabase de pruebas:
 * en producción devuelve SIEMPRE null y el adjunto sigue el camino de Twilio.
 */
export function medioSimulado(url: string, env: Env = process.env): string | null {
  if (!simuladorPermitido(env)) return null;
  let u: URL;
  let base: URL;
  try {
    u = new URL(url);
    base = new URL(String(env.SUPABASE_URL ?? ""));
  } catch {
    return null;
  }
  // Mismo esquema y host que el Supabase configurado (en staging, https y el proyecto de pruebas).
  if (u.protocol !== base.protocol || u.host !== base.host) return null;
  const prefijo = `/storage/v1/object/sign/${SUPABASE_ROADSIDE_BUCKET}/`;
  if (!u.pathname.startsWith(prefijo)) return null;
  const ruta = decodeURIComponent(u.pathname.slice(prefijo.length));
  return RE_RUTA_SIMULADA.test(ruta) ? ruta : null;
}

/** Lee del almacén de pruebas un adjunto del simulador. */
export async function descargarMedioSimulado(ruta: string): Promise<{ cuerpo: Buffer; contentType: string }> {
  const { data, error } = await supabase.storage.from(SUPABASE_ROADSIDE_BUCKET).download(ruta);
  if (error || !data) throw new Error(`Almacén de pruebas: ${error?.message ?? "sin datos"}`);
  return { cuerpo: Buffer.from(await data.arrayBuffer()), contentType: TIPO_POR_EXT[ruta.split(".").pop() ?? ""] ?? "application/octet-stream" };
}

async function subirFichero(nombre: NombreFichero): Promise<string> {
  const f = FICHEROS[nombre];
  return subirContenido(readFileSync(join(DIR, f.fichero)), f.tipo, f.ext);
}

async function subirContenido(cuerpo: Buffer, tipo: string, ext: string): Promise<string> {
  const ruta = `simulador/${randomBytes(12).toString("hex")}.${ext}`;
  const { error } = await supabase.storage.from(SUPABASE_ROADSIDE_BUCKET).upload(ruta, cuerpo, { contentType: tipo, upsert: false });
  if (error) throw new Error(`No se ha podido subir el fichero de prueba: ${error.message}`);
  const { data, error: e2 } = await supabase.storage.from(SUPABASE_ROADSIDE_BUCKET).createSignedUrl(ruta, 3600);
  if (e2 || !data?.signedUrl) throw new Error(`No se ha podido firmar el fichero de prueba: ${e2?.message ?? "sin enlace"}`);
  return data.signedUrl;
}

/* ── Avisos push simulados ──────────────────────────────────────────────── */

/**
 * En staging no hay Firebase. Con el simulador, el aviso push al técnico se
 * reclama y se anota como uno real (A2), no sale a ninguna parte y queda aquí
 * para verlo en la página del simulador.
 */
const pushSimulados: { atMs: number; tecnico: string; titulo: string; texto: string }[] = [];

export function anotarPushSimulado(tecnico: string, titulo: string, texto: string): void {
  pushSimulados.unshift({ atMs: Date.now(), tecnico: tecnico.slice(0, 80), titulo: titulo.slice(0, 120), texto: texto.slice(0, 200) });
  pushSimulados.splice(30);
}

/* ── Mensajes ───────────────────────────────────────────────────────────── */

export type MensajeSimulado =
  | { tipo: "texto"; texto: string; reenviado?: boolean }
  | { tipo: "ubicacion"; lat: number; lng: number; direccion?: string }
  | { tipo: "fichero"; fichero: NombreFichero; texto?: string }
  | { tipo: "propio"; cuerpo: Buffer; contentType: string; ext: string; texto?: string };

export function validarMensajes(v: unknown): MensajeSimulado[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > 10) throw new ErrorSimulador(400, "Entre 1 y 10 mensajes por envío.");
  return v.map((m: Record<string, unknown>) => {
    if (m?.tipo === "texto") {
      const texto = String(m.texto ?? "").trim();
      if (!texto || texto.length > 2000) throw new ErrorSimulador(400, "Texto vacío o demasiado largo.");
      return { tipo: "texto", texto, reenviado: m.reenviado === true };
    }
    if (m?.tipo === "ubicacion") {
      const lat = Number(m.lat), lng = Number(m.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new ErrorSimulador(400, "Coordenadas no válidas.");
      return { tipo: "ubicacion", lat, lng, direccion: m.direccion ? String(m.direccion).slice(0, 200) : undefined };
    }
    if (m?.tipo === "propio") {
      // Foto o PDF elegido en el iPhone, en base64. Se mira el contenido real.
      const b64 = String(m.datos ?? "").replace(/^data:[^,]*,/, "");
      if (!b64) throw new ErrorSimulador(400, "El fichero está vacío.");
      if (b64.length > Math.ceil(MAX_FICHERO_PROPIO / 3) * 4 + 8) throw new ErrorSimulador(400, "El fichero pasa de 7 MB. Elige una foto más pequeña o reduce el PDF.");
      const cuerpo = Buffer.from(b64, "base64");
      if (!cuerpo.length) throw new ErrorSimulador(400, "El fichero está vacío.");
      if (cuerpo.length > MAX_FICHERO_PROPIO) throw new ErrorSimulador(400, "El fichero pasa de 7 MB. Elige una foto más pequeña o reduce el PDF.");
      if (esHeic(cuerpo)) throw new ErrorSimulador(400, MENSAJE_HEIC);
      const t = tipoDeContenido(cuerpo);
      if (!t) throw new ErrorSimulador(400, "Ese tipo de fichero no se admite: solo fotos JPEG o PNG, o documentos PDF.");
      return { tipo: "propio", cuerpo, contentType: t.tipo, ext: t.ext, texto: m.texto ? String(m.texto).slice(0, 500) : undefined };
    }
    if (m?.tipo === "fichero" && typeof m.fichero === "string" && m.fichero in FICHEROS) {
      return { tipo: "fichero", fichero: m.fichero as NombreFichero, texto: m.texto ? String(m.texto).slice(0, 500) : undefined };
    }
    throw new ErrorSimulador(400, "Tipo de mensaje no válido.");
  });
}

export class ErrorSimulador extends Error {
  constructor(public status: number, mensaje: string) {
    super(mensaje);
  }
}

/** Firma de Twilio: HMAC-SHA1 de la URL + cada parámetro (ordenados) nombre+valor, en base64. */
export function firmaTwilio(token: string, url: string, p: Record<string, string>): string {
  return createHmac("sha1", token).update(url + Object.keys(p).sort().map((k) => k + p[k]).join("")).digest("base64");
}

async function aPayload(m: MensajeSimulado, de: string, sid: string): Promise<Record<string, string>> {
  const p: Record<string, string> = {
    MessageSid: sid, AccountSid: "ACsimulador000000000000000000000", From: `whatsapp:${de}`, To: "whatsapp:+00000000000",
    NumMedia: "0", ProfileName: "Simulador de pruebas",
  };
  if (m.tipo === "texto") {
    p.Body = m.texto;
    if (m.reenviado) p.Forwarded = "true";
  } else if (m.tipo === "ubicacion") {
    p.Latitude = String(m.lat);
    p.Longitude = String(m.lng);
    if (m.direccion) p.Address = m.direccion;
  } else if (m.tipo === "propio") {
    p.NumMedia = "1";
    p.MediaContentType0 = m.contentType;
    p.MediaUrl0 = await subirContenido(await sinMetadatos(m.cuerpo, m.ext as "jpg" | "png" | "pdf"), m.contentType, m.ext);
    if (m.texto) p.Body = m.texto;
  } else {
    p.NumMedia = "1";
    p.MediaContentType0 = FICHEROS[m.fichero].tipo;
    p.MediaUrl0 = await subirFichero(m.fichero);
    if (m.texto) p.Body = m.texto;
  }
  return p;
}

async function alWebhook(p: Record<string, string>, env: Env = process.env): Promise<number> {
  const firmadaComo = `${String(env.PUBLIC_APP_URL).replace(/\/+$/, "")}/api/whatsapp/inbound`;
  const r = await fetch(`http://127.0.0.1:${env.PORT || 4000}/api/whatsapp/inbound`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": firmaTwilio(String(env.TWILIO_AUTH_TOKEN), firmadaComo, p) },
    body: new URLSearchParams(p).toString(),
  });
  return r.status;
}

/** ¿Es de otro operador este teléfono? (Para no meter mensajes en capturas ajenas.) */
async function deOtroOperador(op: Operador, telefono: string): Promise<boolean> {
  const r = await db.query(
    `SELECT 1 FROM assist_telefonos_reenvio WHERE telefono = $1 AND estado <> 'revocado' AND NOT (usuario = $2 AND ambito = $3) LIMIT 1`,
    [telefono, op.usuario, op.ambito],
  ).catch(() => ({ rowCount: 0 }));
  return (r.rowCount ?? 0) > 0;
}

async function telefonosPropios(op: Operador): Promise<{ telefono: string; estado: string }[]> {
  const r = await db.query<{ telefono: string; estado: string }>(
    `SELECT telefono, estado FROM assist_telefonos_reenvio WHERE usuario = $1 AND ambito = $2 AND estado <> 'revocado' ORDER BY "creadoAtMs" DESC`,
    [op.usuario, op.ambito],
  ).catch(() => ({ rows: [] as { telefono: string; estado: string }[] }));
  return r.rows;
}

type Evento = { atMs: number; tipo: string; sid: string; http: number | null; nota?: string };

export function createSimuladorRouter(opts: {
  proteger: RequestHandler;
  usuarioDelPanel: (req: Request) => Promise<UsuarioDelPanel | null>;
}): Router {
  const r = express.Router();
  const registro = new Map<string, Evento[]>();
  const cuenta = new Map<string, { desde: number; n: number }>();

  function anotar(op: Operador, e: Evento) {
    const l = registro.get(op.usuario) ?? [];
    l.unshift(e);
    registro.set(op.usuario, l.slice(0, 40));
  }

  async function operador(req: Request, res: Response): Promise<Operador | null> {
    if (!simuladorPermitido()) {
      res.status(404).json({ error: "No disponible." });
      return null;
    }
    const op = operadorDe(await opts.usuarioDelPanel(req).catch(() => null));
    if (!op) {
      res.status(403).json({ error: "Entra en el panel con tu usuario personal de pruebas." });
      return null;
    }
    const ahora = Date.now();
    const c = cuenta.get(op.usuario);
    if (!c || ahora - c.desde > 60_000) cuenta.set(op.usuario, { desde: ahora, n: 1 });
    else if (++c.n > 60) {
      res.status(429).json({ error: "Demasiados envíos seguidos. Espera un minuto." });
      return null;
    }
    return op;
  }

  r.get("/pruebas/simulador-whatsapp", (_req, res) => {
    if (!simuladorPermitido()) return res.status(404).send("No disponible");
    res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Content-Type": "text/html; charset=utf-8" });
    res.send(paginaSimulador());
  });

  r.get("/api/pruebas/simulador/estado", opts.proteger, async (req, res) => {
    const op = await operador(req, res);
    if (!op) return;
    res.json({ operador: op.nombre, telefonos: await telefonosPropios(op), registro: registro.get(op.usuario) ?? [], push: pushSimulados.slice(0, 10) });
  });

  r.post("/api/pruebas/simulador/enviar", opts.proteger, express.json({ limit: "10mb" }), async (req, res) => {
    const op = await operador(req, res);
    if (!op) return;
    try {
      const de = normalizarTelefono(req.body?.de);
      if (!de) throw new ErrorSimulador(400, "Teléfono de origen no válido.");
      if (await deOtroOperador(op, de)) throw new ErrorSimulador(403, "Ese teléfono es de otro operador. Usa uno tuyo o uno libre.");
      const mensajes = validarMensajes(req.body?.mensajes);
      const duplicar = req.body?.duplicar === true;
      const retrasoSeg = Math.max(0, Math.min(900, Math.round(Number(req.body?.retrasoSeg) || 0)));

      // Los adjuntos se suben ya, para que un retraso no dependa de que el almacén conteste después.
      const preparados: { tipo: string; p: Record<string, string> }[] = [];
      for (const m of mensajes) {
        const sid = `SMsim${randomBytes(14).toString("hex")}`;
        preparados.push({ tipo: m.tipo === "fichero" ? m.fichero : m.tipo === "propio" ? `propio (${m.ext})` : m.tipo, p: await aPayload(m, de, sid) });
      }
      const enviar = async () => {
        for (const { tipo, p } of preparados) {
          const veces = duplicar ? 2 : 1;
          for (let i = 0; i < veces; i++) {
            const http = await alWebhook(p).catch(() => null);
            anotar(op, { atMs: Date.now(), tipo, sid: p.MessageSid, http, nota: i > 0 ? "duplicado (mismo MessageSid)" : retrasoSeg ? `retrasado ${retrasoSeg} s` : undefined });
          }
          await new Promise((ok) => setTimeout(ok, 600));
        }
      };
      // Sin datos personales en el log: quién, cuántos y de qué tipo.
      console.log(`[simulador] ${op.usuario} simula ${preparados.length} mensaje(s)${duplicar ? " duplicados" : ""}${retrasoSeg ? ` con ${retrasoSeg} s de retraso` : ""}`);
      if (retrasoSeg > 0) {
        setTimeout(() => { void enviar(); }, retrasoSeg * 1000);
        return res.status(202).json({ ok: true, programado: true, retrasoSeg, mensajes: preparados.length });
      }
      await enviar();
      res.json({ ok: true, registro: (registro.get(op.usuario) ?? []).slice(0, preparados.length * (duplicar ? 2 : 1)) });
    } catch (e) {
      const status = e instanceof ErrorSimulador ? e.status : 500;
      res.status(status).json({ error: e instanceof Error ? e.message : "No se ha podido simular." });
    }
  });

  return r;
}
