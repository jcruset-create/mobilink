/**
 * Condiciones comerciales por defecto de la empresa (configurables en
 * Configuración → Condiciones comerciales). Puro.
 */

import { redondear2 } from "./pricing.ts";

export type CondicionesComerciales = {
  /** Duración mínima del contrato, en meses. */
  minDurationMonths: number;
  /** Renovación automática por meses. */
  autoRenewal: boolean;
  /** Días de preaviso para no renovar (la baja). */
  noticeDays: number;
  /** Fianza por defecto: meses de renta ordinaria SIN IVA (0 = sin fianza por defecto). */
  depositMonths: number;
  /** Días máximos para devolver la fianza desde la entrega del trastero. */
  depositRefundDays: number;
  /** Días de antelación para avisar de una subida de precio. */
  priceIncreaseNoticeDays: number;
  /** Revisión anual del precio según el IPC. */
  annualCpiRevision: boolean;
};

export const CONDICIONES_COMERCIALES_DEFECTO: CondicionesComerciales = {
  minDurationMonths: 1,
  autoRenewal: true,
  noticeDays: 7,
  depositMonths: 1,
  depositRefundDays: 30,
  priceIncreaseNoticeDays: 30,
  annualCpiRevision: true,
};

/**
 * La fianza de un contrato nuevo, si no se indica otra:
 *   · la propia del trastero, si tiene una (> 0);
 *   · si no, `depositMonths` mensualidades de su renta ordinaria SIN IVA.
 * Ejemplo: renta 100 € + 21 % IVA → fianza 100 € → primer pago 221 €.
 */
export function fianzaPorDefecto(depositoDelTrastero: number, rentaOrdinariaBase: number, c: Pick<CondicionesComerciales, "depositMonths">): number {
  if (depositoDelTrastero > 0) return depositoDelTrastero;
  return c.depositMonths > 0 ? redondear2(rentaOrdinariaBase * c.depositMonths) : 0;
}
