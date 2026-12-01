/** Etiquetas de las fianzas (estados, deducciones, movimientos). */

import type { CategoriaDeduccion, EstadoFianza, MovimientoFianza } from "../types";

export const ETIQUETA_ESTADO_FIANZA: Record<EstadoFianza, string> = {
  pending_collection: "Pendiente de cobro",
  collected: "Cobrada",
  held: "Retenida",
  pending_refund: "Pendiente de devolución",
  partially_refunded: "Devuelta parcialmente",
  refunded: "Devuelta totalmente",
  applied_to_debt: "Aplicada a cantidades adeudadas",
};
export const ETIQUETA_DEDUCCION: Record<CategoriaDeduccion, string> = {
  damage: "Daños imputables al cliente",
  cleaning: "Limpieza extraordinaria",
  access_device: "Dispositivo de acceso perdido o dañado",
  legal_costs: "Gastos por incumplimiento del contrato",
  other: "Otros",
};
export const ETIQUETA_MOVIMIENTO: Record<MovimientoFianza["kind"], string> = {
  collected: "Cobrada",
  contract_ended: "Contrato acabado",
  held: "Retenida",
  released: "Retención levantada",
  deduction: "Deducción",
  applied_to_debt: "Aplicada a una factura",
  refund: "Devolución",
  statement_sent: "Detalle enviado al cliente",
};
export const ETIQUETA_DEVOLUCION = { bank_transfer: "Transferencia", cash: "Efectivo", card: "Devolución a la tarjeta" } as const;

