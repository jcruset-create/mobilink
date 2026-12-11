/**
 * Mobilink Driver · dirección aproximada de unas coordenadas, desde el móvil.
 *
 * Se pregunta a OpenStreetMap (Nominatim), el mismo servicio cuyo mapa ya
 * pinta el portal: el móvil ya le pide las teselas de ese punto, así que no
 * se le cuenta nada nuevo a nadie más. Se hace desde el navegador y no desde
 * el servidor por eso mismo, y porque en el entorno de pruebas el servidor
 * tiene cerradas las salidas a internet.
 *
 * Es una ayuda: si no contesta (sin cobertura, lento, límite de uso), no pasa
 * nada y se quedan las coordenadas.
 */

const cache = new Map<string, string | null>();

/** Lo esencial de la dirección: las tres primeras partes («AP-7, Vila-seca, Tarragonès»). */
export function direccionCorta(displayName: unknown): string | null {
  if (typeof displayName !== "string") return null;
  const partes = displayName.split(",").map((p) => p.trim()).filter(Boolean);
  return partes.length ? partes.slice(0, 3).join(", ") : null;
}

export async function direccionDe(lat: number, lng: number, idioma = "es"): Promise<string | null> {
  const clave = `${lat.toFixed(4)},${lng.toFixed(4)},${idioma}`;
  if (cache.has(clave)) return cache.get(clave) ?? null;
  try {
    const r = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&zoom=17&lat=${lat}&lon=${lng}&accept-language=${encodeURIComponent(idioma)}`,
      { referrerPolicy: "no-referrer", signal: AbortSignal.timeout(6000) },
    );
    const j = r.ok ? await r.json() : null;
    const d = direccionCorta(j?.display_name);
    cache.set(clave, d);
    return d;
  } catch {
    return null;
  }
}

/** «41.13913, 1.21860» */
export function textoCoordenadas(lat: number, lng: number): string {
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}
