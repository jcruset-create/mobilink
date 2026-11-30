import { describe, expect, it } from "vitest";
import { esRuedaNueva, profundidadDeNuevo } from "./ruedaNueva";

const hoy = new Date("2026-11-30T12:00:00Z");
const base = { origen: "catalogo_sin_stock", fechaMontaje: "2026-11-30", profundidadVigente: 17, profundidadDeNuevo: 17, hoy };

describe("esRuedaNueva", () => {
  it("recién montada con la profundidad de nuevo: NUEVA", () => {
    expect(esRuedaNueva(base)).toBe(true);
    expect(esRuedaNueva({ ...base, origen: "almacen_generico" })).toBe(true);
  });
  it("la revisión del plan guarda los 17,0 del catálogo: sigue NUEVA", () => {
    expect(esRuedaNueva({ ...base, profundidadVigente: 17.0 })).toBe(true);
  });
  it("la primera medición real (16,4) le quita la marca", () => {
    expect(esRuedaNueva({ ...base, profundidadVigente: 16.4 })).toBe(false);
  });
  it("montada como usada: no", () => {
    expect(esRuedaNueva({ ...base, origen: "catalogo_usado" })).toBe(false);
    expect(esRuedaNueva({ ...base, origen: null })).toBe(false);
  });
  it("montada hace más de 120 días: no", () => {
    expect(esRuedaNueva({ ...base, fechaMontaje: "2026-06-01" })).toBe(false);
  });
  it("sin profundidad ninguna (el catálogo no la tiene): sigue siendo nueva", () => {
    expect(esRuedaNueva({ ...base, profundidadVigente: null, profundidadDeNuevo: null })).toBe(true);
  });
});

describe("profundidadDeNuevo", () => {
  const neu = { marca: "Hankook", modelo: "TH31+", medida: "385/65 R22.5" };
  it("la de la referencia enlazada manda", () => {
    expect(profundidadDeNuevo({ ...neu, producto_almacen: { referencia: { profundidad_dibujo_mm: 18 } } }, { "hankook|th31+|385/65r22.5": 17 })).toBe(18);
  });
  it("si no, la del catálogo por marca|modelo|medida", () => {
    expect(profundidadDeNuevo(neu, { "hankook|th31+|385/65r22.5": 17 })).toBe(17);
  });
  it("si el catálogo no la tiene: null (hay que medirla)", () => {
    expect(profundidadDeNuevo(neu, {})).toBeNull();
  });
});
