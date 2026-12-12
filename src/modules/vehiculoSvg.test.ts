import { describe, expect, it } from "vitest";

import { esRemolque, etiquetaRueda, geometriaVehiculo, textoPosicion, type PosicionGeo } from "./vehiculoSvg";

const p = (codigo: string, eje: number | null, lado: string | null, ie: string | null = null): PosicionGeo =>
  ({ codigo, eje, lado, interiorExterior: ie });

// Tractora 4x2: eje 1 simple, eje 2 gemelas.
const TRACTORA = [
  p("E1_IZQ", 1, "IZQ"), p("E1_DER", 1, "DER"),
  p("E2_IZQ_EXT", 2, "IZQ", "EXT"), p("E2_IZQ_INT", 2, "IZQ", "INT"),
  p("E2_DER_INT", 2, "DER", "INT"), p("E2_DER_EXT", 2, "DER", "EXT"),
];

describe("geometriaVehiculo", () => {
  it("dibuja una rueda por posición real y un eje por eje", () => {
    const g = geometriaVehiculo(TRACTORA, "Tractora 4x2");
    expect(g.ruedas).toHaveLength(6);
    expect(g.ejes.map((e) => e.eje)).toEqual([1, 2]);
    expect(g.ejes.find((e) => e.eje === 2)?.gemelas).toBe(true);
    expect(g.ejes.find((e) => e.eje === 1)?.gemelas).toBe(false);
    expect(g.cabina).toBe(true);
  });

  it("con el morro a la izquierda: el lado izquierdo abajo y el derecho arriba", () => {
    const g = geometriaVehiculo(TRACTORA, "Tractora");
    const r = (c: string) => g.ruedas.find((x) => x.codigo === c)!;
    expect(r("E1_IZQ").y).toBeGreaterThan(r("E1_DER").y);
    expect(r("E2_IZQ_EXT").x).toBe(r("E2_IZQ_INT").x);
    // La exterior queda más lejos del centro que la interior.
    expect(r("E2_IZQ_EXT").y).toBeGreaterThan(r("E2_IZQ_INT").y);
    expect(r("E2_DER_EXT").y).toBeLessThan(r("E2_DER_INT").y);
    // El eje 1 va delante (más a la izquierda) que el 2.
    expect(r("E1_IZQ").x).toBeLessThan(r("E2_IZQ_EXT").x);
  });

  it("un remolque no lleva cabina y sus ejes empiezan más atrás", () => {
    const semi = [1, 2, 3].flatMap((e) => [p(`E${e}_IZQ`, e, "IZQ"), p(`E${e}_DER`, e, "DER")]);
    const g = geometriaVehiculo(semi, "Semirremolque 3 ejes");
    expect(g.cabina).toBe(false);
    expect(g.ejes).toHaveLength(3);
    const t = geometriaVehiculo(semi, "Rígido");
    expect(Math.min(...g.ejes.map((e) => e.x))).toBeGreaterThan(Math.min(...t.ejes.map((e) => e.x)));
  });

  it("las ruedas de repuesto (sin eje) se colocan al final y ensanchan el plano", () => {
    const sin = geometriaVehiculo(TRACTORA, "Tractora");
    const con = geometriaVehiculo([...TRACTORA, p("REP1", null, null)], "Tractora");
    const rep = con.ruedas.find((r) => r.codigo === "REP1")!;
    expect(con.ancho).toBeGreaterThan(sin.ancho);
    expect(rep.x).toBeGreaterThan(Math.max(...sin.ruedas.map((r) => r.x)));
  });

  it("todas las ruedas caben dentro del dibujo", () => {
    const g = geometriaVehiculo([...TRACTORA, p("REP1", null, null)], "Tractora");
    for (const r of g.ruedas) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(g.ancho);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.y + r.h).toBeLessThanOrEqual(g.alto);
    }
  });
});

describe("textos de posición", () => {
  it("etiqueta corta y texto largo", () => {
    const g = geometriaVehiculo(TRACTORA, "Tractora");
    const r = g.ruedas.find((x) => x.codigo === "E2_DER_EXT")!;
    expect(etiquetaRueda(r)).toBe("E2 DER EXT");
    expect(textoPosicion(g.ruedas.find((x) => x.codigo === "E1_IZQ")!)).toBe("Eje 1 · Izquierda");
    expect(textoPosicion(g.ruedas.find((x) => x.codigo === "E2_IZQ_INT")!)).toBe("Eje 1 · Izquierda interior".replace("1", "2"));
  });

  it("reconoce remolques por el nombre del tipo", () => {
    expect(esRemolque("Semirremolque")).toBe(true);
    expect(esRemolque("Dolly")).toBe(true);
    expect(esRemolque("Tractora 4x2")).toBe(false);
    expect(esRemolque(null)).toBe(false);
  });
});
