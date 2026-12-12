import { describe, expect, it } from "vitest";

import { elegirAtrasados, rangoAtrasados, type FilaAtrasada } from "./mesesAtrasados.ts";

const fila = (mobilinkId: string, year: number, month: number, updatedAtMs: number, system = "movertis"): FilaAtrasada =>
  ({ system, accountKey: "default", mobilinkId, year, month, updatedAtMs });

describe("rangoAtrasados", () => {
  it("en diciembre: de diciembre del año anterior a octubre (noviembre y diciembre ya van en la pasada)", () => {
    expect(rangoAtrasados({ year: 2026, month: 12 })).toEqual({ desde: { year: 2025, month: 12 }, hasta: { year: 2026, month: 11 } });
  });

  it("en enero cruza el año", () => {
    expect(rangoAtrasados({ year: 2027, month: 1 })).toEqual({ desde: { year: 2026, month: 1 }, hasta: { year: 2026, month: 12 } });
  });
});

describe("elegirAtrasados", () => {
  it("toma los del intento más viejo y los agrupa por mes, del más viejo al más nuevo", () => {
    const g = elegirAtrasados([
      fila("a", 2026, 10, 300),
      fila("b", 2026, 6, 100),
      fila("c", 2026, 10, 200),
      fila("d", 2026, 9, 900),
    ], 3);
    expect(g).toEqual([
      { connectorKey: "movertis", accountKey: "default", mes: { year: 2026, month: 6 }, mobilinkIds: ["b"] },
      { connectorKey: "movertis", accountKey: "default", mes: { year: 2026, month: 10 }, mobilinkIds: ["c", "a"] },
    ]);
  });

  it("el que acaba de fallar (hora nueva) pasa al final de la cola", () => {
    const filas = [fila("roto", 2026, 10, 5_000), fila("x", 2026, 7, 1_000), fila("y", 2026, 8, 2_000)];
    expect(elegirAtrasados(filas, 2).flatMap((g) => g.mobilinkIds)).toEqual(["x", "y"]);
  });

  it("separa cuentas distintas del mismo mes", () => {
    const g = elegirAtrasados([fila("a", 2026, 10, 1), fila("b", 2026, 10, 2, "webfleet")]);
    expect(g.map((x) => x.connectorKey)).toEqual(["movertis", "webfleet"]);
  });

  it("sin pendientes o con tope 0, nada", () => {
    expect(elegirAtrasados([])).toEqual([]);
    expect(elegirAtrasados([fila("a", 2026, 10, 1)], 0)).toEqual([]);
  });
});
