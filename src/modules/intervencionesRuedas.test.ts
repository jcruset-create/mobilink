import { describe, expect, it } from "vitest";
import {
  accionesPlanTc, limpiarIntervenciones, lineasIntervenciones, ruedasCambio, ruedasTocadas,
} from "./intervencionesRuedas";

const POS = [
  { id: "p1", codigo: "E1_IZQ", eje: 1, lado: "izq", interiorExterior: null },
  { id: "p2", codigo: "E1_DER", eje: 1, lado: "der", interiorExterior: null },
  { id: "p3", codigo: "E2_IZQ_EXT", eje: 2, lado: "izq", interiorExterior: "ext" },
  { id: "p4", codigo: "E2_DER_EXT", eje: 2, lado: "der", interiorExterior: "ext" },
];

describe("limpiar lo que manda el panel", () => {
  it("se queda con tipos y ruedas conocidos, una vez cada uno, y con sus datos", () => {
    const r = limpiarIntervenciones([
      { codigo: "E1_IZQ", tipo: "pinchazo", zona: "banda", lado: "interior", reparacion: "mecha_parche", mmAntes: 3 },
      { codigo: "E1_IZQ", tipo: "pinchazo" },
      { codigo: "E1_IZQ", tipo: "presion", barEncontrada: "6,5", barDejada: 9 },
      { codigo: "E9_X", tipo: "cambio" },
      { codigo: "E1_DER", tipo: "soldar" },
      { codigo: "E2_IZQ_EXT", tipo: "rayar", mmAntes: 6, mmDespues: 99 },
    ], POS);
    expect(r).toEqual([
      { codigo: "E1_IZQ", tipo: "pinchazo", zona: "banda", lado: "interior", reparacion: "mecha_parche" },
      { codigo: "E1_IZQ", tipo: "presion", barEncontrada: 6.5, barDejada: 9 },
      // 99 mm no es una profundidad: se queda sin valor.
      { codigo: "E2_IZQ_EXT", tipo: "rayar", mmAntes: 6, mmDespues: null },
    ]);
  });

  it("no deja cambiar y reparar el pinchazo de la misma rueda", () => {
    expect(() => limpiarIntervenciones([{ codigo: "E1_IZQ", tipo: "cambio" }, { codigo: "E1_IZQ", tipo: "pinchazo" }], POS))
      .toThrow(/E1_IZQ/);
  });

  it("cambio y presión en la misma rueda sí", () => {
    expect(limpiarIntervenciones([{ codigo: "E1_IZQ", tipo: "cambio" }, { codigo: "E1_IZQ", tipo: "presion", barDejada: 9 }], POS))
      .toHaveLength(2);
  });

  it("permutar pide un destino del plano, y dos ruedas no van al mismo sitio", () => {
    expect(() => limpiarIntervenciones([{ codigo: "E1_IZQ", tipo: "permutar" }], POS)).toThrow(/a qué rueda/);
    expect(() => limpiarIntervenciones([{ codigo: "E1_IZQ", tipo: "permutar", destino: "E1_IZQ" }], POS)).toThrow();
    expect(() => limpiarIntervenciones([
      { codigo: "E1_IZQ", tipo: "permutar", destino: "E2_IZQ_EXT" },
      { codigo: "E1_DER", tipo: "permutar", destino: "E2_IZQ_EXT" },
    ], POS)).toThrow(/misma posición/);
  });
});

describe("el texto del trabajo", () => {
  it("una línea por rueda, en el orden del plano", () => {
    const i = limpiarIntervenciones([
      { codigo: "E2_IZQ_EXT", tipo: "rayar", mmAntes: 6, mmDespues: 9 },
      { codigo: "E1_IZQ", tipo: "presion", barDejada: 9 },
      { codigo: "E1_IZQ", tipo: "pinchazo", zona: "banda", lado: "interior", reparacion: "mecha_parche" },
      { codigo: "E1_DER", tipo: "permutar", destino: "E2_DER_EXT" },
      { codigo: "E2_DER_EXT", tipo: "cambio" },
    ], POS);
    expect(lineasIntervenciones(i, POS, "Michelin X Multi D 315/70R22.5 (nuevo)")).toEqual([
      "E1 IZQ: reparar pinchazo en la banda, interior · mecha-parche · ajustar presión · dejada 9,0 bar",
      "E1 DER: pasa a E2 DER EXT",
      "E2 IZQ EXT: rayar · de 6 a 9 mm",
      "E2 DER EXT: cambio · Michelin X Multi D 315/70R22.5 (nuevo)",
    ]);
    expect(ruedasTocadas(i).sort()).toEqual(["E1_DER", "E1_IZQ", "E2_DER_EXT", "E2_IZQ_EXT"]);
    expect(ruedasCambio(i)).toEqual(["E2_DER_EXT"]);
  });
});

describe("las acciones de TyreControl", () => {
  it("traduce cada cosa a su acción del plan de trabajo; el cambio y revisar no van", () => {
    const i = limpiarIntervenciones([
      { codigo: "E1_IZQ", tipo: "pinchazo" },
      { codigo: "E1_IZQ", tipo: "presion", barDejada: 9 },
      { codigo: "E1_DER", tipo: "permutar", destino: "E2_DER_EXT" },
      { codigo: "E2_DER_EXT", tipo: "permutar", destino: "E1_DER" },
      { codigo: "E2_IZQ_EXT", tipo: "rayar", mmDespues: 9 },
      { codigo: "E2_IZQ_EXT", tipo: "girar" },
      { codigo: "E2_IZQ_EXT", tipo: "revisar", nota: "corte" },
      { codigo: "E1_DER", tipo: "equilibrar" },
      { codigo: "E2_DER_EXT", tipo: "valvula" },
    ], POS);
    const montajes: Record<string, string> = { p1: "m1", p2: "m2", p3: "m3", p4: "m4" };
    const { acciones, sinMontaje } = accionesPlanTc(i, POS, (p) => montajes[p] ?? null);
    expect(sinMontaje).toEqual([]);
    expect(acciones).toEqual([
      { tipo: "pinchazo", montaje: "m1", posicion: null, valor: null },
      { tipo: "presion", montaje: "m1", posicion: null, valor: 9 },
      { tipo: "mover", montaje: "m2", posicion: "p4", valor: null },
      { tipo: "mover", montaje: "m4", posicion: "p2", valor: null },
      { tipo: "reescultura", montaje: "m3", posicion: null, valor: 9 },
      { tipo: "giro", montaje: "m3", posicion: null, valor: null },
      { tipo: "equilibrado", montaje: "m2", posicion: null, valor: null },
      { tipo: "valvula", montaje: "m4", posicion: null, valor: null },
    ]);
  });

  it("una rueda sin neumático en TyreControl se aparta", () => {
    const i = limpiarIntervenciones([{ codigo: "E1_IZQ", tipo: "pinchazo" }, { codigo: "E1_DER", tipo: "presion" }], POS);
    const r = accionesPlanTc(i, POS, (p) => (p === "p2" ? "m2" : null));
    expect(r.sinMontaje).toEqual(["E1_IZQ"]);
    expect(r.acciones).toEqual([{ tipo: "presion", montaje: "m2", posicion: null, valor: null }]);
  });
});

describe("la herramienta al abrir", () => {
  it("sale del texto del trabajo", async () => {
    const { herramientaDeTexto } = await import("./intervencionesRuedas");
    expect(herramientaDeTexto("Pérdida de aire")).toBe("pinchazo");
    expect(herramientaDeTexto("Rayar eje 2")).toBe("rayar");
    expect(herramientaDeTexto("Revisar presiones")).toBe("presion");
    expect(herramientaDeTexto("Cambio de neumáticos")).toBe("cambio");
  });
});
