import { describe, expect, it } from "vitest";
import { filasDeHoja } from "./hojaCambio.ts";

/** Catálogo como el real: billetes sin cartucho, monedas con sus tubos. */
const den = (
  valor: number,
  tipo: "BILLETE" | "MONEDA",
  piezasPorCartucho: number | null,
  extra: { activa?: boolean; piezasPorBolsa?: number | null } = {}
) => ({
  valor,
  tipo,
  etiqueta: valor >= 100 ? `${valor / 100} €` : `${valor} c`,
  activa: extra.activa ?? true,
  piezasPorCartucho,
  piezasPorBolsa: extra.piezasPorBolsa ?? null,
});

const CATALOGO = [
  den(50000, "BILLETE", null),
  den(10000, "BILLETE", null),
  den(5000, "BILLETE", null),
  den(2000, "BILLETE", null),
  den(1000, "BILLETE", null),
  den(500, "BILLETE", null),
  den(200, "MONEDA", 25),
  den(100, "MONEDA", 25, { piezasPorBolsa: 500 }),
  den(50, "MONEDA", 25),
  den(20, "MONEDA", 25),
  den(10, "MONEDA", 50),
  den(5, "MONEDA", 50),
  den(2, "MONEDA", 50),
  den(1, "MONEDA", 50),
];

describe("hoja de cambio para el banco", () => {
  it("salen todas las piezas activas, las no pedidas a cero", () => {
    const { billetes, monedas } = filasDeHoja(CATALOGO, [
      { valor: 200, cantidad: 25, cartuchos: 1 },
    ]);
    expect(billetes.map((f) => f.valor)).toEqual([500, 1000, 2000, 5000]);
    expect(monedas.map((f) => f.valor)).toEqual([200, 100, 50, 20, 10, 5, 2, 1]);
    expect(monedas.find((f) => f.valor === 10)).toMatchObject({
      cartuchos: 0,
      sueltas: 0,
      piezas: 0,
      importe: 0,
    });
  });

  it("junta en una fila los cartuchos y las sueltas de la misma moneda", () => {
    // El libro mayor guarda cada formato en su línea; la hoja los suma.
    const { monedas } = filasDeHoja(CATALOGO, [
      { valor: 20, cantidad: 50, cartuchos: 2 },
      { valor: 20, cantidad: 7, cartuchos: 0 },
    ]);
    expect(monedas.find((f) => f.valor === 20)).toMatchObject({
      porCartucho: 25,
      cartuchos: 2,
      sueltas: 7,
      piezas: 57,
      importe: 57 * 20,
    });
  });

  it("los billetes no llevan cartucho: todo son sueltas", () => {
    const { billetes } = filasDeHoja(CATALOGO, [{ valor: 1000, cantidad: 12, cartuchos: 0 }]);
    expect(billetes.find((f) => f.valor === 1000)).toMatchObject({
      porCartucho: null,
      cartuchos: 0,
      sueltas: 12,
      piezas: 12,
      importe: 12000,
    });
  });

  it("un pedido antiguo con bolsa sigue sumando lo que sumaba, sin contarla como sueltas", () => {
    const { monedas } = filasDeHoja(CATALOGO, [{ valor: 100, cantidad: 500, cartuchos: 0, bolsas: 1 }]);
    expect(monedas.find((f) => f.valor === 100)).toMatchObject({
      bolsas: 1,
      sueltas: 0,
      piezas: 500,
      importe: 50000,
    });
  });

  it("los billetes de 100 € para arriba no salen a cero: no son cambio", () => {
    expect(filasDeHoja(CATALOGO, []).billetes.map((f) => f.valor)).toEqual([500, 1000, 2000, 5000]);
    // Pero si alguien los pide, salen: la hoja tiene que sumar lo pedido.
    const { billetes } = filasDeHoja(CATALOGO, [{ valor: 10000, cantidad: 1, cartuchos: 0 }]);
    expect(billetes.map((f) => f.valor)).toEqual([500, 1000, 2000, 5000, 10000]);
  });

  it("una pieza desactivada no sale, salvo que el pedido la lleve", () => {
    const catalogo = CATALOGO.map((d) => (d.valor === 1 || d.valor === 2 ? { ...d, activa: false } : d));
    const { monedas } = filasDeHoja(catalogo, [{ valor: 2, cantidad: 50, cartuchos: 1 }]);
    expect(monedas.some((f) => f.valor === 1)).toBe(false);
    expect(monedas.find((f) => f.valor === 2)).toMatchObject({ cartuchos: 1, piezas: 50 });
  });
});
