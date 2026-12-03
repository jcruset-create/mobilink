import { describe, expect, it } from "vitest";
import { buscarCombinacion, cambiarPaso, etiquetaLlanta, faltaEnLlanta, pasosDeLlanta, PASOS_VACIOS } from "./llanta";

describe("pasosDeLlanta (lo que hay en producción)", () => {
  it("la «X» mayúscula y el «acero» viejo se leen bien", () => {
    expect(pasosDeLlanta({ material: "acero", medida: "11.75X22.5", centrado: "centrada", tapacubo: false, agujeros: 8 }))
      .toEqual({ material: "hierro", tapacubo: false, medida: "11.75x22.5", centrado: "centrada", agujeros: 8 });
  });
  it("aluminio no tiene tapacubo, y el offset solo cuenta en 11.75", () => {
    expect(pasosDeLlanta({ material: "aluminio", medida: "8.25x22.5", tapacubo: true, centrado: "centrada", agujeros: 10 }))
      .toEqual({ material: "aluminio", tapacubo: null, medida: "8.25x22.5", centrado: null, agujeros: 10 });
  });
});

describe("faltaEnLlanta", () => {
  it("11.75 sin offset: falta centrada o desplazada", () => {
    expect(faltaEnLlanta(pasosDeLlanta({ material: "hierro", medida: "11.75x22.5", tapacubo: false, agujeros: 10 }))).toEqual(["centrada o desplazada"]);
  });
  it("sin agujeros: faltan", () => {
    expect(faltaEnLlanta(pasosDeLlanta({ material: "aluminio", medida: "9.00x22.5" }))).toEqual(["los agujeros"]);
  });
  it("vacía: falta todo lo que se pregunta de entrada", () => {
    expect(faltaEnLlanta(PASOS_VACIOS)).toEqual(["hierro o aluminio", "la medida", "los agujeros"]);
  });
});

describe("cambiarPaso", () => {
  it("pasar de hierro a aluminio quita el tapacubo; de 11.75 a 9.00, el offset", () => {
    const h = { material: "hierro" as const, tapacubo: true, medida: "11.75x22.5", centrado: "desplazada" as const, agujeros: 10 };
    expect(cambiarPaso(h, { material: "aluminio" }).tapacubo).toBeNull();
    expect(cambiarPaso(h, { medida: "9.00x22.5" }).centrado).toBeNull();
  });
});

describe("etiqueta y combinación", () => {
  const lista = [
    { id: "a", material: "hierro", medida: "11.75x22.5", tapacubo: false, centrado: "desplazada", agujeros: 10 },
    { id: "b", material: "hierro", medida: "11.75X22.5", tapacubo: false, centrado: "centrada", agujeros: 10 },
  ];
  it("encuentra la fila exacta aunque la medida esté escrita distinto", () => {
    expect(buscarCombinacion(lista, { material: "hierro", tapacubo: false, medida: "11.75x22.5", centrado: "centrada", agujeros: 10 })?.id).toBe("b");
    expect(buscarCombinacion(lista, { material: "hierro", tapacubo: true, medida: "11.75x22.5", centrado: "centrada", agujeros: 10 })).toBeNull();
  });
  it("etiqueta legible", () => {
    expect(etiquetaLlanta(pasosDeLlanta(lista[0]))).toBe("Hierro · sin tapacubo · 11.75x22.5 · desplazada · 10 aguj.");
  });
});
