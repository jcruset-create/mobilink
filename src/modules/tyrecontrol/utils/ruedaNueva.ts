// Ruedas NUEVAS recién montadas: entran con la profundidad de nuevo del
// catálogo («Profundidad de nuevo», `profundidad_dibujo_mm` de la referencia)
// y no hace falta medirlas en la revisión que sigue al plan de trabajo.
//
// En el plano se marcan «NUEVA» hasta que una revisión les mide algo distinto
// de esa profundidad de nuevo: la revisión que sigue al plan guarda justo esa
// cifra, así que no les quita la marca; la primera medición real, sí.

/** Origen con el que las RPC de montaje dan de alta una goma nueva (las usadas llevan `_usado`). */
const ORIGENES_NUEVA = new Set(["almacen_generico", "catalogo_sin_stock"]);

/** Pasado este tiempo desde el montaje ya no se enseña como nueva, la midan o no. */
export const DIAS_NUEVA = 120;

/** Clave marca|modelo|medida con la que se buscan los datos del catálogo. */
export function claveCatalogo(neu: { marca?: string | null; modelo?: string | null; medida?: string | null } | null | undefined): string {
  return neu?.marca && neu.modelo && neu.medida ? `${neu.marca}|${neu.modelo}|${neu.medida}`.toLowerCase().replace(/\s+/g, "") : "";
}

/**
 * La profundidad de nuevo del catálogo para esta goma: la de su referencia (si
 * está enlazada a un producto de almacén) o la de su marca|modelo|medida.
 * null = el catálogo no la tiene: hay que medirla.
 */
export function profundidadDeNuevo(
  neu: { marca?: string | null; modelo?: string | null; medida?: string | null; producto_almacen?: { referencia?: { profundidad_dibujo_mm?: number | null } | null } | null } | null | undefined,
  catalogo: Record<string, number>,
): number | null {
  if (!neu) return null;
  return neu.producto_almacen?.referencia?.profundidad_dibujo_mm ?? catalogo[claveCatalogo(neu)] ?? null;
}

/**
 * ¿Se enseña como NUEVA en el plano?
 *
 * Montada como nueva (no como usada), hace menos de DIAS_NUEVA, y su
 * profundidad vigente es todavía la de nuevo (o no tiene ninguna).
 */
export function esRuedaNueva(params: {
  origen: string | null | undefined;
  fechaMontaje: string | null | undefined;
  profundidadVigente: number | null;
  profundidadDeNuevo: number | null;
  hoy?: Date;
}): boolean {
  if (!params.origen || !ORIGENES_NUEVA.has(params.origen)) return false;
  const t = params.fechaMontaje ? Date.parse(params.fechaMontaje) : NaN;
  if (Number.isNaN(t)) return false;
  const dias = ((params.hoy ?? new Date()).getTime() - t) / 86_400_000;
  if (dias < -1 || dias > DIAS_NUEVA) return false;
  if (params.profundidadVigente == null) return true;
  if (params.profundidadDeNuevo == null) return false;
  return Math.abs(params.profundidadVigente - params.profundidadDeNuevo) < 0.05;
}
