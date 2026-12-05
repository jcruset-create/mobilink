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
 * Todo con try/catch: en modo privado o con el almacenamiento bloqueado el
 * portal funciona igual, solo que sin recuperar.
 */

export type Valores = Record<string, unknown>;

export type Borrador = {
  valores: Valores;
  clave: string;
  fotos: { id: number; nombre: string }[];
};

/** La clave del borrador: un trozo del token, no el token entero. */
export function claveAlmacen(token: string): string {
  return `mobilink-driver:${token.slice(0, 12)}`;
}

export function nuevaClaveIdempotencia(): string {
  const a = new Uint8Array(16);
  globalThis.crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function leerBorrador(token: string): Borrador | null {
  try {
    const raw = localStorage.getItem(claveAlmacen(token));
    if (!raw) return null;
    const b = JSON.parse(raw);
    if (!b || typeof b !== "object" || typeof b.clave !== "string") return null;
    return { valores: b.valores ?? {}, clave: b.clave, fotos: Array.isArray(b.fotos) ? b.fotos : [] };
  } catch {
    return null;
  }
}

export function guardarBorrador(token: string, b: Borrador): void {
  try { localStorage.setItem(claveAlmacen(token), JSON.stringify(b)); } catch { /* sin almacenamiento */ }
}

export function borrarBorrador(token: string): void {
  try { localStorage.removeItem(claveAlmacen(token)); } catch { /* sin almacenamiento */ }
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
    out[c] = v;
  }
  return out;
}

/** ¿Se puede pulsar «Enviar»? Si solo se pide la ubicación, hace falta la ubicación. */
export function puedeEnviar(campos: readonly string[], valores: Valores, fotos: { id: number }[]): boolean {
  const d = datosAEnviar(campos, valores, fotos);
  if (campos.length === 1 && campos[0] === "ubicacion") return d.ubicacion != null;
  return Object.keys(d).length > 0;
}
