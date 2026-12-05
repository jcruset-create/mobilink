/**
 * Mobilink Driver · dónde se guardan las fotos del conductor y cómo se validan.
 *
 * Van a un bucket PRIVADO (por defecto el de documentos, `SUPABASE_DOCS_BUCKET`,
 * o el que diga `DRIVER_BUCKET`) y se sirven a través del servidor, con la
 * guarda del operador. No se genera URL pública: una foto de un accidente
 * puede llevar caras, matrículas de terceros y heridos.
 *
 * Validación por CONTENIDO, no por la extensión ni por el `Content-Type` que
 * diga el navegador: se miran los primeros bytes.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export const MAX_BYTES_FOTO = 8 * 1024 * 1024;

export type TipoImagen = { mime: string; ext: string };

/** Qué imagen es de verdad, mirando la cabecera. `null` si no es una que aceptemos. */
export function tipoDeImagen(buf: Buffer): TipoImagen | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return { mime: "image/webp", ext: "webp" };
  if (buf.subarray(4, 8).toString("latin1") === "ftyp") {
    const marca = buf.subarray(8, 12).toString("latin1");
    if (["heic", "heix", "hevc", "mif1", "msf1"].includes(marca)) return { mime: "image/heic", ext: "heic" };
  }
  return null;
}

export function huella(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

export interface AlmacenFotos {
  guardar(ruta: string, buf: Buffer, mime: string): Promise<void>;
  leer(ruta: string): Promise<Buffer | null>;
}

const almacenSupabase: AlmacenFotos = {
  async guardar(ruta, buf, mime) {
    const { supabase, SUPABASE_DOCS_BUCKET } = await import("../supabase.ts");
    const bucket = process.env.DRIVER_BUCKET || SUPABASE_DOCS_BUCKET;
    const { error } = await supabase.storage.from(bucket).upload(ruta, buf, { contentType: mime, upsert: false });
    if (error) throw new Error(error.message);
  },
  async leer(ruta) {
    const { supabase, SUPABASE_DOCS_BUCKET } = await import("../supabase.ts");
    const bucket = process.env.DRIVER_BUCKET || SUPABASE_DOCS_BUCKET;
    const { data, error } = await supabase.storage.from(bucket).download(ruta);
    if (error || !data) return null;
    return Buffer.from(await data.arrayBuffer());
  },
};

/** Para pruebas: guarda en memoria. */
export function almacenEnMemoria(): AlmacenFotos & { cuantos(): number } {
  const m = new Map<string, Buffer>();
  return {
    async guardar(ruta, buf) { m.set(ruta, Buffer.from(buf)); },
    async leer(ruta) { return m.get(ruta) ?? null; },
    cuantos: () => m.size,
  };
}

/**
 * Para desarrollo y pruebas sin Supabase (`DRIVER_ALMACEN=disco`): guarda en
 * una carpeta temporal FUERA de `uploads/`, que se sirve en abierto. En
 * producción no se usa: allí manda el bucket privado.
 */
function almacenEnDisco(): AlmacenFotos {
  const raiz = path.join(tmpdir(), "mobilink-driver");
  const ruta = (r: string) => path.join(raiz, r.replace(/\.\.+/g, "").replace(/^\/+/, ""));
  return {
    async guardar(r, buf) {
      await mkdir(path.dirname(ruta(r)), { recursive: true });
      await writeFile(ruta(r), buf);
    },
    async leer(r) {
      try { return await readFile(ruta(r)); } catch { return null; }
    },
  };
}

const porDefecto = (): AlmacenFotos =>
  process.env.DRIVER_ALMACEN === "disco" && process.env.NODE_ENV !== "production" ? almacenEnDisco() : almacenSupabase;

let almacenActual: AlmacenFotos = porDefecto();

export function almacen(): AlmacenFotos {
  return almacenActual;
}

/** Solo para pruebas. */
export function usarAlmacen(a: AlmacenFotos | null): void {
  almacenActual = a ?? porDefecto();
}
