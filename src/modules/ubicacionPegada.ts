/**
 * Ubicación pegada (Alta móvil y WhatsApp · C1): sacar unas coordenadas de lo
 * que alguien pega en el alta — un enlace de Google Maps, coordenadas
 * decimales o coordenadas en grados, minutos y segundos (lo que comparte
 * Google Maps al reenviar una ubicación por WhatsApp).
 *
 * Lógica pura, sin red: la usan el panel (al pegar, sin esperar a nadie) y el
 * servidor (para la URL final de un enlace corto, que solo se puede expandir
 * desde allí). Probada en `ubicacionPegada.test.ts`.
 *
 * Reglas:
 *   · No se adivina: si el texto tiene dos ubicaciones distintas, no se elige
 *     ninguna (`ambiguo`).
 *   · Fuera de rango, o (0, 0), no es una ubicación.
 *   · El origen va siempre con el resultado: quien lo enseña tiene que poder
 *     decir de dónde salió cada coordenada.
 */

export type OrigenUbicacion = "dms" | "coordenadas" | "enlace_maps";

export type Coordenadas = { lat: number; lng: number };

export type UbicacionLeida =
  | { tipo: "coordenadas"; lat: number; lng: number; origen: OrigenUbicacion }
  | { tipo: "enlace"; url: string }
  | { tipo: "ambiguo"; motivo: string }
  | { tipo: "nada" };

const RE_DMS = /(\d{1,3})\s*°\s*(\d{1,2})\s*['′]\s*([\d.,]+)\s*(?:"|″|'')?\s*([NS])[\s,;+]+(\d{1,3})\s*°\s*(\d{1,2})\s*['′]\s*([\d.,]+)\s*(?:"|″|'')?\s*([EWO])/gi;
/** Dos decimales con punto, separados por coma, espacio o ambos. Exige decimales para no confundir con otros números. */
const RE_DECIMAL = /(?<![\d.-])(-?\d{1,2}\.\d{3,})\s*[,;\s]\s*(-?\d{1,3}\.\d{3,})(?![\d.])/g;

/** Mismas expresiones que el webhook, sobre la URL final de Google Maps. */
const RE_URL = [
  /@(-?\d+\.\d+),(-?\d+\.\d+)/,
  /[?&](?:q|query|ll|center|destination)=(-?\d+\.\d+)(?:,|%2C)\s*(-?\d+\.\d+)/i,
  /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
];

/** Solo un enlace que empieza una palabra: no uno metido en la query de otro dominio. */
const DOMINIOS_MAPA = /(?<![^\s(<"'«])https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl|maps\.google\.[a-z.]+|www\.google\.[a-z.]+|google\.[a-z.]+|share\.google)(?=[/?#]|$)[^\s<>"]*/i;

export function valida(c: Coordenadas): boolean {
  return Number.isFinite(c.lat) && Number.isFinite(c.lng)
    && Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180
    && !(Math.abs(c.lat) < 1e-6 && Math.abs(c.lng) < 1e-6);
}

function redondear(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function dmsA(g: string, m: string, s: string, h: string, esLat: boolean): number | null {
  const grados = Number(g), minutos = Number(m), segundos = Number(s.replace(",", "."));
  if (minutos >= 60 || segundos >= 60) return null;
  const abs = grados + minutos / 60 + segundos / 3600;
  const neg = esLat ? h.toUpperCase() === "S" : /[WO]/i.test(h);
  return redondear(neg ? -abs : abs);
}

/** Coordenadas escritas en el texto (DMS o decimales), sin red. */
export function coordenadasDeTexto(texto: string): UbicacionLeida {
  const halladas: Array<Coordenadas & { origen: OrigenUbicacion }> = [];
  for (const m of texto.matchAll(RE_DMS)) {
    const lat = dmsA(m[1], m[2], m[3], m[4], true);
    const lng = dmsA(m[5], m[6], m[7], m[8], false);
    if (lat != null && lng != null && valida({ lat, lng })) halladas.push({ lat, lng, origen: "dms" });
  }
  // Sin DMS, decimales. Con DMS, los decimales que acompañan suelen ser la misma
  // ubicación (Maps pone las dos): no se cuentan como otra.
  if (!halladas.length) {
    for (const m of texto.replace(DOMINIOS_MAPA, " ").matchAll(RE_DECIMAL)) {
      const c = { lat: redondear(Number(m[1])), lng: redondear(Number(m[2])) };
      if (valida(c)) halladas.push({ ...c, origen: "coordenadas" });
    }
  }
  const distintas = halladas.filter((c, i) => halladas.findIndex((d) => distanciaM(c, d) < 30) === i);
  if (distintas.length > 1) return { tipo: "ambiguo", motivo: "El texto tiene más de una ubicación: pega solo la del vehículo." };
  if (distintas.length === 1) return { tipo: "coordenadas", ...distintas[0] };
  return { tipo: "nada" };
}

/** Coordenadas dentro de una URL de Google Maps (la final, ya expandida). */
export function coordenadasDeUrl(url: string): Coordenadas | null {
  let u = url;
  try { u = decodeURIComponent(url); } catch { /* se usa tal cual */ }
  for (const re of RE_URL) {
    const m = u.match(re);
    if (m) {
      const c = { lat: redondear(Number(m[1])), lng: redondear(Number(m[2])) };
      if (valida(c)) return c;
    }
  }
  const dms = coordenadasDeTexto(u.replace(/\+/g, " "));
  return dms.tipo === "coordenadas" ? { lat: dms.lat, lng: dms.lng } : null;
}

/**
 * Lo que se puede sacar del texto pegado SIN red. Un enlace de Maps que ya
 * lleva las coordenadas se resuelve aquí; uno corto (`maps.app.goo.gl/…`) se
 * devuelve como `enlace` para que lo expanda el servidor.
 */
export function leerUbicacionPegada(texto: string | null | undefined): UbicacionLeida {
  const t = String(texto ?? "").trim().slice(0, 4000);
  if (!t) return { tipo: "nada" };
  const enTexto = coordenadasDeTexto(t);
  if (enTexto.tipo !== "nada") return enTexto;
  const enlace = t.match(DOMINIOS_MAPA)?.[0] ?? null;
  if (enlace) {
    const c = coordenadasDeUrl(enlace);
    return c ? { tipo: "coordenadas", ...c, origen: "enlace_maps" } : { tipo: "enlace", url: enlace };
  }
  return { tipo: "nada" };
}

/** Distancia aproximada en metros (para no dar por distintas dos lecturas del mismo punto). */
export function distanciaM(a: Coordenadas, b: Coordenadas): number {
  const R = 6_371_000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export const NOMBRE_ORIGEN: Record<OrigenUbicacion, string> = {
  dms: "coordenadas pegadas (grados)",
  coordenadas: "coordenadas pegadas",
  enlace_maps: "enlace de Google Maps pegado",
};

/** Lo que ya hay en el formulario de alta. */
export type UbicacionDelFormulario = { address: string; googleMapsUrl: string; latitude: string; longitude: string };
/** Lo que propone la ubicación pegada. */
export type UbicacionPropuesta = { lat: number; lng: number; direccion: string | null; enlace: string | null };

/**
 * Qué se puede rellenar sin preguntar y qué pisaría algo ya escrito.
 *
 * Regla: lo vacío se rellena; lo escrito NO se pisa sin confirmación. Unas
 * coordenadas a menos de 30 m de las que ya hay cuentan como las mismas.
 */
export function planDeUbicacion(actual: UbicacionDelFormulario, p: UbicacionPropuesta): {
  cambios: Partial<UbicacionDelFormulario>;
  pisaria: Partial<UbicacionDelFormulario>;
} {
  const cambios: Partial<UbicacionDelFormulario> = {};
  const pisaria: Partial<UbicacionDelFormulario> = {};
  const lat = String(p.lat), lng = String(p.lng);
  const latAct = Number(String(actual.latitude).replace(",", "."));
  const lngAct = Number(String(actual.longitude).replace(",", "."));
  const hayCoords = actual.latitude.trim() !== "" && actual.longitude.trim() !== "" && valida({ lat: latAct, lng: lngAct });
  if (!hayCoords) Object.assign(cambios, { latitude: lat, longitude: lng });
  else if (distanciaM({ lat: latAct, lng: lngAct }, p) > 30) Object.assign(pisaria, { latitude: lat, longitude: lng });

  if (p.direccion) {
    if (!actual.address.trim()) cambios.address = p.direccion;
    else if (actual.address.trim() !== p.direccion.trim()) pisaria.address = p.direccion;
  }
  if (p.enlace) {
    if (!actual.googleMapsUrl.trim()) cambios.googleMapsUrl = p.enlace;
    else if (actual.googleMapsUrl.trim() !== p.enlace.trim()) pisaria.googleMapsUrl = p.enlace;
  }
  return { cambios, pisaria };
}
