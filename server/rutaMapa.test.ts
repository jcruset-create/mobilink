import { describe, expect, it } from "vitest";

import { decodificarPolyline, reducirPuntos, type Punto } from "./rutaMapa.ts";

describe("las líneas del mapa de seguimiento", () => {
  it("decodifica el trazado de Google (ejemplo de su documentación)", () => {
    const p = decodificarPolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
    expect(p).toHaveLength(3);
    expect(p[0][0]).toBeCloseTo(38.5);
    expect(p[0][1]).toBeCloseTo(-120.2);
    expect(p[1][0]).toBeCloseTo(40.7);
    expect(p[1][1]).toBeCloseTo(-120.95);
    expect(p[2][0]).toBeCloseTo(43.252);
    expect(p[2][1]).toBeCloseTo(-126.453);
  });

  it("vacío o roto, sin romper", () => {
    expect(decodificarPolyline("")).toEqual([]);
    expect(decodificarPolyline(null)).toEqual([]);
    expect(decodificarPolyline("_p~iF~ps|U_ulL")).toHaveLength(1);
  });

  it("aligera la lista sin perder el primero ni el último", () => {
    const muchos: Punto[] = Array.from({ length: 1000 }, (_, i) => [41 + i / 1000, 1 + i / 1000]);
    const r = reducirPuntos(muchos, 50);
    expect(r).toHaveLength(50);
    expect(r[0]).toEqual(muchos[0]);
    expect(r[49]).toEqual(muchos[999]);
  });

  it("quita puntos sin sentido (0,0 o no numéricos)", () => {
    expect(reducirPuntos([[0, 0], [41, 1], [NaN, 2]])).toEqual([[41, 1]]);
  });
});
