/**
 * Mobilink Driver · lo que el portal guarda en el móvil para no perder nada.
 *
 * El conductor está en el arcén, con mala cobertura. Si se corta la conexión
 * o se cierra el navegador:
 *
 *   · lo que había escrito sigue ahí al volver (borrador en localStorage);
 *   · la clave de idempotencia es LA MISMA en cada reintento, así que si el
 *     primer envío sí llegó y lo que se perdió fue la respuesta, el servidor
 *     contesta «ya lo tengo» en vez de duplicar o de dar error.
 *
 * Y lo que NO se queda en un móvil que puede ser compartido (la cabina de un
 * camión de flota la usan varios conductores):
 *
 *   · cada borrador caduca: a las 24 horas o cuando caduque el enlace, lo que
 *     llegue antes. Al abrir el portal se barren los caducados de CUALQUIER
 *     solicitud, no solo de la actual;
 *   · al confirmarse el envío se borra en el acto;
 *   · cada solicitud tiene su clave: no se mezclan;
 *   · de las fotos solo se guarda el id que dio el servidor, no la imagen ni
 *     el nombre del fichero.
 *
 * Todo con try/catch: en modo privado o con el almacenamiento bloqueado el
 * portal funciona igual, solo que sin recuperar.
 */

export type Valores = Record<string, unknown>;

export type Borrador = {
  valores: Valores;
  clave: string;
  fotos: { id: number }[];
  /** Cuándo deja de valer este borrador (ms). */
  caducaAtMs: number;
};

const PREFIJO = "mobilink-driver:";
export const VIDA_MAXIMA_MS = 24 * 3_600_000;

/** La clave del borrador: un trozo del token, no el token entero. */
export function claveAlmacen(token: string): string {
  return `${PREFIJO}${token.slice(0, 12)}`;
}

/** Hasta cuándo puede vivir un borrador de un enlace que caduca a esta hora. */
export function caducidadBorrador(expiraEnlaceMs: number, ahoraMs = Date.now()): number {
  return Math.min(ahoraMs + VIDA_MAXIMA_MS, expiraEnlaceMs);
}

export function nuevaClaveIdempotencia(): string {
  const a = new Uint8Array(16);
  globalThis.crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

function parsear(raw: string | null, ahoraMs: number): Borrador | null {
  if (!raw) return null;
  try {
    const b = JSON.parse(raw);
    if (!b || typeof b !== "object" || typeof b.clave !== "string") return null;
    if (typeof b.caducaAtMs !== "number" || b.caducaAtMs <= ahoraMs) return null;
    return {
      valores: b.valores && typeof b.valores === "object" ? b.valores : {},
      clave: b.clave,
      fotos: Array.isArray(b.fotos) ? b.fotos.filter((f: any) => Number.isInteger(f?.id)).map((f: any) => ({ id: f.id })) : [],
      caducaAtMs: b.caducaAtMs,
    };
  } catch {
    return null;
  }
}

export function leerBorrador(token: string, ahoraMs = Date.now()): Borrador | null {
  try {
    const clave = claveAlmacen(token);
    const b = parsear(localStorage.getItem(clave), ahoraMs);
    // Caducado o ilegible: fuera, no se deja en el móvil.
    if (!b) localStorage.removeItem(clave);
    return b;
  } catch {
    return null;
  }
}

export function guardarBorrador(token: string, b: Borrador): void {
  try {
    localStorage.setItem(claveAlmacen(token), JSON.stringify({
      valores: b.valores, clave: b.clave, fotos: b.fotos.map((f) => ({ id: f.id })), caducaAtMs: b.caducaAtMs,
    }));
  } catch { /* sin almacenamiento */ }
}

export function borrarBorrador(token: string): void {
  try { localStorage.removeItem(claveAlmacen(token)); } catch { /* sin almacenamiento */ }
}

/** Barre los borradores caducados de cualquier solicitud. Devuelve cuántos ha quitado. */
export function barrerBorradores(ahoraMs = Date.now()): number {
  let n = 0;
  try {
    const claves: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PREFIJO)) claves.push(k);
    }
    for (const k of claves) {
      if (!parsear(localStorage.getItem(k), ahoraMs)) { localStorage.removeItem(k); n++; }
    }
  } catch { /* sin almacenamiento */ }
  return n;
}

/** Solo lo pedido y con contenido: el servidor ignoraría lo demás, pero mejor no mandarlo. */
export function datosAEnviar(campos: readonly string[], valores: Valores, fotos: { id: number }[]): Valores {
  const out: Valores = {};
  for (const c of campos) {
    if (c === "fotos") {
      if (fotos.length) out.fotos = fotos.map((f) => f.id);
      continue;
    }
    const v = valores[c];
    if (v == null || v === "") continue;
    if (c === "puntoCarretera") {
      const p = v as Record<string, unknown>;
      if (!String(p.carretera ?? "").trim()) continue;
    }
    out[c] = v;
  }
  return out;
}

/** ¿Se puede pulsar «Enviar»? Si solo se pide la ubicación, hace falta la ubicación. */
/**
 * Lo que de verdad falta, de entre lo pedido y no contestado (09/12/2026):
 *
 *   · «¿Algo más que debamos saber?» nunca «falta»: es un extra. Se ofrece
 *     aparte, con un botón discreto.
 *   · «Carretera, km y sentido» no falta si ya hay ubicación con coordenadas:
 *     el GPS ya dice dónde está.
 *
 * La misma regla en el servidor (server/driver/campos.ts) y en el portal.
 */
export function faltanDeVerdad(campos: readonly string[], enviados: Valores): string[] {
  const u = enviados.ubicacion as { lat?: unknown; lng?: unknown } | null | undefined;
  const conCoordenadas = u != null && u.lat != null && u.lng != null;
  return campos.filter((c) => !(c in enviados) && c !== "observaciones" && !(c === "puntoCarretera" && conCoordenadas));
}

export function puedeEnviar(campos: readonly string[], valores: Valores, fotos: { id: number }[]): boolean {
  const d = datosAEnviar(campos, valores, fotos);
  if (campos.length === 1 && campos[0] === "ubicacion") return d.ubicacion != null;
  return Object.keys(d).length > 0;
}
