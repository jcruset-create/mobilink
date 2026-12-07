/**
 * Las cuentas de la hoja de cambio para el banco, sin base de datos ni PDF.
 *
 * Aparte del dibujo porque es lo que decide qué número sale en cada casilla, y
 * eso merece pruebas propias: una hoja bonita con un cartucho de más es dinero
 * que el banco da y nadie ha pedido.
 */

import type { Denominacion } from "./denominations.ts";

/** El billete más grande que sale en la hoja aunque no se pida: 50 €. */
const VALOR_MAXIMO_HOJA = 5000;

/** Una línea de lo que se le pide al banco: `cantidad` son SIEMPRE piezas. */
export type LineaSolicitada = {
  valor: number;
  cantidad: number;
  cartuchos: number;
  bolsas?: number;
};

/** Una fila de «El banco nos da». */
export type FilaHoja = {
  valor: number;
  etiqueta: string;
  tipo: "BILLETE" | "MONEDA";
  /** Piezas por cartucho; `null` = esa pieza no va en cartucho (billetes). */
  porCartucho: number | null;
  cartuchos: number;
  sueltas: number;
  /** Total de piezas: sueltas + las de dentro de los cartuchos (y bolsas viejas). */
  piezas: number;
  importe: number;
  /** Solo pedidos antiguos: las bolsas que llevaban, para que la hoja cuadre. */
  bolsas: number;
};

/**
 * Las filas de la hoja: todas las denominaciones activas, pedidas o no.
 *
 * Un mismo valor puede venir en varias líneas —una de cartuchos y otra de
 * sueltas, porque el libro mayor guarda cada formato aparte— y aquí se juntan
 * en una sola fila. Las sueltas son lo que sobra al quitar los envases, igual
 * que en la pantalla de pedir.
 *
 * Billetes de menor a mayor y monedas de mayor a menor, como en la hoja que se
 * aprobó: arriba lo que se cuenta en fajos y debajo los cartuchos.
 */
export function filasDeHoja(
  denominaciones: readonly Pick<Denominacion, "valor" | "etiqueta" | "tipo" | "activa" | "piezasPorCartucho" | "piezasPorBolsa">[],
  solicitado: readonly LineaSolicitada[]
): { billetes: FilaHoja[]; monedas: FilaHoja[] } {
  const suma = new Map<number, { cantidad: number; cartuchos: number; bolsas: number }>();
  for (const l of solicitado) {
    if (!(l.cantidad > 0)) continue;
    const a = suma.get(l.valor) ?? { cantidad: 0, cartuchos: 0, bolsas: 0 };
    a.cantidad += l.cantidad;
    a.cartuchos += l.cartuchos > 0 ? l.cartuchos : 0;
    a.bolsas += l.bolsas && l.bolsas > 0 ? l.bolsas : 0;
    suma.set(l.valor, a);
  }

  /*
   * Las activas hasta el billete de 50 € y, además, cualquier pieza pedida
   * aunque hoy esté desactivada o sea más grande: un pedido viejo de una
   * moneda que se dejó de usar tiene que seguir sumando lo que sumaba. Los
   * billetes de 100 € para arriba no son cambio: a cero solo ocupaban sitio.
   */
  const visibles = denominaciones.filter(
    (d) => (d.activa && d.valor <= VALOR_MAXIMO_HOJA) || suma.has(d.valor)
  );

  const filas = visibles.map((d): FilaHoja => {
    const s = suma.get(d.valor);
    const porCartucho = d.piezasPorCartucho && d.piezasPorCartucho > 0 ? d.piezasPorCartucho : null;
    const piezas = s?.cantidad ?? 0;
    const cartuchos = porCartucho ? (s?.cartuchos ?? 0) : 0;
    const bolsas = s?.bolsas ?? 0;
    const enEnvases = cartuchos * (porCartucho ?? 0) + bolsas * (d.piezasPorBolsa ?? 0);
    return {
      valor: d.valor,
      etiqueta: d.etiqueta,
      tipo: d.tipo,
      porCartucho,
      cartuchos,
      sueltas: Math.max(0, piezas - enEnvases),
      piezas,
      importe: piezas * d.valor,
      bolsas,
    };
  });

  return {
    billetes: filas.filter((f) => f.tipo === "BILLETE").sort((a, b) => a.valor - b.valor),
    monedas: filas.filter((f) => f.tipo === "MONEDA").sort((a, b) => b.valor - a.valor),
  };
}
