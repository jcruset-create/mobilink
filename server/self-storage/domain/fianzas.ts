/**
 * Fianzas: reglas puras (sin base de datos).
 *
 * El saldo de una fianza es lo cobrado menos lo deducido, lo aplicado a
 * deudas y lo devuelto. Nunca puede salir más de lo que entró.
 *
 * Estado después de un movimiento de dinero:
 *   · saldo 0 y todo devuelto          → refunded (devuelta totalmente)
 *   · saldo 0 y algo devuelto          → partially_refunded (el resto, deducido o aplicado)
 *   · saldo 0 y nada devuelto          → applied_to_debt (todo deducido o aplicado)
 *   · queda saldo y ya se devolvió algo → partially_refunded
 *   · queda saldo y no se devolvió nada → el que tenía (retenida o pendiente de devolución)
 */

export const ESTADOS_FIANZA = ["pending_collection", "collected", "held", "pending_refund", "partially_refunded", "refunded", "applied_to_debt"] as const;
export type EstadoFianza = (typeof ESTADOS_FIANZA)[number];

export const CATEGORIAS_DEDUCCION = ["damage", "cleaning", "access_device", "legal_costs", "other"] as const;
export type CategoriaDeduccion = (typeof CATEGORIAS_DEDUCCION)[number];

export type Importes = { collected: number; deducted: number; applied: number; refunded: number };

const r2 = (v: number) => Math.round(v * 100) / 100 + 0; // + 0: sin «-0»

export function saldo(f: Importes): number {
  return r2(f.collected - f.deducted - f.applied - f.refunded);
}

export function estadoTrasMovimiento(actual: EstadoFianza, f: Importes): EstadoFianza {
  const queda = saldo(f);
  if (queda < 0) throw new Error("La fianza no puede quedar en negativo");
  if (queda === 0) {
    if (f.refunded > 0 && r2(f.refunded) === r2(f.collected)) return "refunded";
    if (f.refunded > 0) return "partially_refunded";
    return "applied_to_debt";
  }
  if (f.refunded > 0) return "partially_refunded";
  return actual;
}

/** Liquidada: ya no queda nada por devolver ni por deducir. */
export const fianzaLiquidada = (s: EstadoFianza, f: Importes) =>
  s === "refunded" || s === "applied_to_debt" || (s === "partially_refunded" && saldo(f) === 0);

/** Con el contrato acabado, se puede deducir, aplicar a deudas o (si no está retenida) devolver. */
export const admiteLiquidacion = (s: EstadoFianza) => s === "held" || s === "pending_refund" || s === "partially_refunded";
export const admiteDevolucion = (s: EstadoFianza) => s === "pending_refund" || s === "partially_refunded";
export const admiteRetencion = (s: EstadoFianza) => s === "collected" || s === "pending_refund" || s === "partially_refunded";

/** Fecha límite de devolución: X días naturales desde la entrega efectiva del trastero. */
export function fechaLimiteDevolucion(entrega: string, dias: number): string {
  const [y, m, d] = entrega.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + dias));
  return t.toISOString().slice(0, 10);
}
