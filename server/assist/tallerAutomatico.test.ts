import { describe, expect, it } from "vitest";

import { decidirTaller, tallerAutomaticoEncendido } from "./tallerAutomatico.ts";
import { avisoTaller } from "../../src/modules/tallerAsistencia.ts";

describe("decidirTaller (la misma regla que el disparador)", () => {
  it("sin taller y de acuerdo → asignar", () => {
    expect(decidirTaller({ tallerActual: null, tec: 1, fur: 1 })).toEqual({ accion: "asignar", tallerId: 1 });
  });
  it("sin taller y en desacuerdo → revisar conflicto", () => {
    expect(decidirTaller({ tallerActual: null, tec: 1, fur: 2 })).toEqual({ accion: "revisar", motivo: "conflicto" });
  });
  it("una sola evidencia → nada", () => {
    expect(decidirTaller({ tallerActual: null, tec: 1, fur: null })).toEqual({ accion: "nada" });
    expect(decidirTaller({ tallerActual: null, tec: null, fur: 2 })).toEqual({ accion: "nada" });
  });
  it("con taller nunca asigna; si apuntan juntos a otro → revisar reasignación", () => {
    expect(decidirTaller({ tallerActual: 1, tec: 2, fur: 2 })).toEqual({ accion: "revisar", motivo: "reasignacion" });
    expect(decidirTaller({ tallerActual: 1, tec: 1, fur: 2 })).toEqual({ accion: "nada" });
    expect(decidirTaller({ tallerActual: 1, tec: 1, fur: 1 })).toEqual({ accion: "nada" });
  });
  it("llave: solo «1» enciende", () => {
    expect(tallerAutomaticoEncendido({ ASSIST_TALLER_AUTO: "1" })).toBe(true);
    expect(tallerAutomaticoEncendido({ ASSIST_TALLER_AUTO: "true" })).toBe(false);
    expect(tallerAutomaticoEncendido({})).toBe(false);
  });
});

describe("avisoTaller (lo que dice la tarjeta)", () => {
  const n = { 1: "Tarragona", 2: "Reus" };
  it("conflicto", () => {
    const a = avisoTaller({ tallerId: null, tallerRevisar: "conflicto", tallerRevisarDetalle: { tecnico: 1, furgoneta: 2, actual: null } }, n);
    expect(a).toMatchObject({ aviso: true, texto: "⚠ Taller por revisar" });
    expect(a?.detalle).toContain("Tarragona");
    expect(a?.detalle).toContain("Reus");
  });
  it("reasignación", () => {
    expect(avisoTaller({ tallerId: 1, tallerRevisar: "reasignacion", tallerRevisarDetalle: { tecnico: 2, furgoneta: 2, actual: 1 } }, n))
      .toMatchObject({ aviso: true, texto: "⚠ Tarragona · revisar" });
  });
  it("asignado por la regla y sin taller", () => {
    expect(avisoTaller({ tallerId: 2, tallerOrigen: "auto_tecnico_furgoneta" }, n)).toMatchObject({ aviso: false, texto: "Reus · auto" });
    expect(avisoTaller({ tallerId: null }, n)).toBeNull();
    expect(avisoTaller({ tallerId: 9 }, {})).toMatchObject({ texto: "taller 9" });
  });
});
