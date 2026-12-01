/**
 * Bajas: la fecha de fin que resulta de una petición (puro, sin base de datos).
 *
 *   · sin fecha pedida → la primera posible (hoy + preaviso);
 *   · una fecha anterior a la primera posible se lleva a esa (y se avisa);
 *   · sin preaviso (decisión de la empresa, con motivo) vale cualquier fecha
 *     desde hoy; sin fecha pedida, hoy.
 *
 * Nunca una fecha pasada.
 */

import { ErrorSelfStorage } from "../errors.ts";
import { sumarDias } from "./facturacion.ts";

export type FechaBaja = { primera: string; efectiva: string; ajustada: boolean };

export function fechaFinDeBaja(d: { hoy: string; pedida: string | null; preaviso: number; sinPreaviso?: boolean }): FechaBaja {
  if (d.pedida && d.pedida < d.hoy) {
    throw new ErrorSelfStorage("FECHA_PASADA", "La fecha de baja no puede ser anterior a hoy.", 422);
  }
  // Un año es margen de sobra: más allá es casi seguro un error al teclear.
  if (d.pedida && d.pedida > sumarDias(d.hoy, 366)) {
    throw new ErrorSelfStorage("FECHA_LEJANA", "La fecha de baja no puede ser a más de un año vista.", 422);
  }
  const primera = sumarDias(d.hoy, d.preaviso);
  if (d.sinPreaviso) return { primera, efectiva: d.pedida ?? d.hoy, ajustada: false };
  if (!d.pedida) return { primera, efectiva: primera, ajustada: false };
  return d.pedida < primera ? { primera, efectiva: primera, ajustada: true } : { primera, efectiva: d.pedida, ajustada: false };
}
