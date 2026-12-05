/**
 * Mobilink Driver · la foto se prepara en el móvil antes de subirla.
 *
 *   · Se decodifica con el navegador, se endereza según su orientación y se
 *     reduce a 2000 px de lado como mucho, en JPEG. Un canvas no copia
 *     metadatos: el EXIF (con la posición GPS) no sale del móvil. El
 *     servidor la vuelve a limpiar igualmente (`server/driver/almacen.ts`).
 *   · En 3G, subir 400 kB en vez de 4 MB es la diferencia entre que la foto
 *     llegue o no.
 *   · HEIC/HEIF (iPhone): Safari sabe decodificarlo, así que sale convertido
 *     a JPEG. Si el navegador no puede (p. ej. Chrome en Android), se avisa y
 *     se ofrece la cámara, que siempre da JPEG.
 *
 * Sin dependencias: solo APIs del navegador.
 */

export const LADO_MAXIMO = 2000;
export const CALIDAD = 0.85;

export function esHeic(tipo: string, nombre: string): boolean {
  return /image\/hei[cf]/i.test(tipo) || /\.(heic|heif)$/i.test(nombre);
}

/** Medidas finales manteniendo la proporción y sin agrandar nunca. */
export function medidasReducidas(ancho: number, alto: number, max = LADO_MAXIMO): { ancho: number; alto: number } {
  const lado = Math.max(ancho, alto);
  if (lado <= max) return { ancho, alto };
  const f = max / lado;
  return { ancho: Math.round(ancho * f), alto: Math.round(alto * f) };
}

export class FotoNoCompatible extends Error {}

/**
 * Devuelve la foto lista para subir. Si el navegador no sabe decodificarla:
 * con HEIC lanza `FotoNoCompatible`; con otro formato devuelve el original y
 * que decida el servidor (que valida por contenido).
 */
export async function prepararFoto(f: File): Promise<Blob> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(f, { imageOrientation: "from-image" });
  } catch {
    if (esHeic(f.type, f.name)) throw new FotoNoCompatible("heic");
    return f;
  }
  const { ancho, alto } = medidasReducidas(bmp.width, bmp.height);
  const canvas = document.createElement("canvas");
  canvas.width = ancho;
  canvas.height = alto;
  const ctx = canvas.getContext("2d");
  if (!ctx) { bmp.close?.(); return f; }
  ctx.drawImage(bmp, 0, 0, ancho, alto);
  bmp.close?.();
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", CALIDAD));
  return blob ?? f;
}
