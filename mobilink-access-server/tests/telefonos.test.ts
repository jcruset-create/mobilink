import { describe, expect, it } from "vitest";
import { aE164, calcularLista, claveComparacion, cumplePlan, enmascarar, formatoEquipo, TelefonoNoValido } from "../src/adapters/teltonika/telefonos.ts";

const ES = { formato: "es_nacional" as const };

describe("teléfonos · formato del RUT241 con Orange (sin +34)", () => {
  it("los ejemplos comprobados en el equipo", () => {
    expect(formatoEquipo("+34 611 222 333", ES)).toBe("611222333");
    expect(formatoEquipo("0034611222333", ES)).toBe("611222333");
    expect(formatoEquipo("611 222 333", ES)).toBe("611222333");
    expect(formatoEquipo("977000111", ES)).toBe("977000111");
  });

  it("número corto corporativo: sólo si el dispositivo admite esa longitud", () => {
    expect(() => formatoEquipo("20999", ES)).toThrow(/no admite números cortos/);
    expect(formatoEquipo("20999", { ...ES, cortos: [5] })).toBe("20999");
    expect(formatoEquipo(" 20 999 ", { ...ES, cortos: [5] })).toBe("20999");
    expect(formatoEquipo("20999", { formato: "e164", cortos: [5] })).toBe("20999");
    expect(() => formatoEquipo("2099", { ...ES, cortos: [5] })).toThrow(/sólo admite números cortos de 5 cifras/);
    expect(formatoEquipo("2099", { ...ES, cortos: [4, 5] })).toBe("2099");
  });

  it("admitir cortos de 5 cifras no debilita los nacionales: con una cifra de más o de menos, no pasa", () => {
    const C = { ...ES, cortos: [5] };
    for (const malo of ["61122233", "6112223", "6112223334", "+34 61122233", "+34 12345", "512345678", "0034 12345"]) {
      expect(() => formatoEquipo(malo, C), malo).toThrow(TelefonoNoValido);
    }
    expect(formatoEquipo("+34 611 222 333", C)).toBe("611222333");
    expect(formatoEquipo("977000111", C)).toBe("977000111");
  });

  it("no recorta a ciegas los números de otros países", () => {
    expect(() => formatoEquipo("+33 6 12 34 56 78", ES)).toThrow(/otro país/);
    expect(formatoEquipo("+33 6 12 34 56 78", { ...ES, extranjeros: "e164" })).toBe("+33612345678");
    expect(formatoEquipo("0044 7700 900123", { ...ES, extranjeros: "e164" })).toBe("+447700900123");
  });

  it("formato internacional, para un equipo u operador que lo pida", () => {
    expect(formatoEquipo("611222333", { formato: "e164" })).toBe("+34611222333");
  });

  it("rechaza lo que no es un teléfono", () => {
    for (const malo of ["", "abc", "+34 12345", "123456789012345678", "+34 545 773 317"]) {
      expect(() => formatoEquipo(malo, ES), malo).toThrow(TelefonoNoValido);
    }
    expect(aE164("622 33 44 55")).toBe("+34622334455");
    expect(aE164("20999")).toBeNull();
  });
});

describe("teléfonos · lista final del grupo", () => {
  // Los números reales del equipo no se ponen aquí: estos son de prueba.
  const ADMIN = ["600000001", "600000002", "20999", "900000003"];

  it("alta: se añade sólo el nuevo y se conservan todos los demás, en su orden", () => {
    const r = calcularLista(ADMIN, { asegurar: ["611111111"], quitar: [], protegidos: ADMIN });
    expect(r.final).toEqual([...ADMIN, "611111111"]);
    expect(r).toMatchObject({ anadidos: ["611111111"], quitados: [], cambia: true, desconocidos: [] });
  });

  it("baja: se quita sólo el pedido", () => {
    const r = calcularLista([...ADMIN, "611111111", "622222222"], { asegurar: ["622222222"], quitar: ["611111111"], protegidos: ADMIN });
    expect(r.final).toEqual([...ADMIN, "622222222"]);
    expect(r.quitados).toEqual(["611111111"]);
  });

  it("un protegido no se quita nunca, aunque se pida", () => {
    const r = calcularLista(ADMIN, { asegurar: [], quitar: ["600000001"], protegidos: ADMIN });
    expect(r.final).toEqual(ADMIN);
    expect(r).toMatchObject({ protegidosRespetados: ["600000001"], quitados: [], cambia: false });
  });

  it("un número del equipo que Mobilink no conoce se deja y se informa", () => {
    const r = calcularLista(["600000001", "633333333"], { asegurar: ["611111111"], quitar: [], protegidos: ["600000001"] });
    expect(r.final).toEqual(["600000001", "633333333", "611111111"]);
    expect(r.desconocidos).toEqual(["633333333"]);
  });

  it("sin duplicados, aunque el equipo o el plan los traigan", () => {
    const r = calcularLista(["600000001", "600000001"], { asegurar: ["611111111", "611111111"], quitar: [], protegidos: ["600000001"] });
    expect(r.final).toEqual(["600000001", "611111111"]);
  });

  it("asegurar gana a quitar: un número con otro permiso vigente se queda", () => {
    const r = calcularLista(["611111111"], { asegurar: ["611111111"], quitar: ["611111111"], protegidos: [] });
    expect(r.final).toEqual(["611111111"]);
    expect(r.cambia).toBe(false);
  });

  it("una baja quita el NÚMERO aunque el equipo lo tenga escrito de otra forma (+34…, 0034…)", () => {
    const plan = { asegurar: [], quitar: ["611111111", "622222222"], protegidos: ["600000001"] };
    const r = calcularLista(["600000001", "+34611111111", "0034 622 222 222"], plan);
    expect(r.final).toEqual(["600000001"]);
    expect(r.quitados).toEqual(["+34611111111", "0034622222222"]);
    expect(r.desconocidos).toEqual([]);
    // Y la comprobación posterior no da por bueno un router que aún lo tiene con +34.
    expect(cumplePlan(["600000001", "+34611111111"], plan)).toMatchObject({ ok: false, sobran: ["+34611111111"] });
    expect(cumplePlan(["600000001"], plan).ok).toBe(true);
  });

  it("un protegido está protegido en cualquiera de sus formas; el corto corporativo, también", () => {
    const r = calcularLista(["+34600000001", "20999", "611111111"], { asegurar: [], quitar: ["+34 600 000 001", "20999", "611111111"], protegidos: ["600000001", "20999"] });
    expect(r.quitados).toEqual(["611111111"]);
    expect(r.final).toContain("+34600000001");
    expect(r.final).toContain("20999");
    expect(r.protegidosRespetados).toEqual(["+34600000001", "20999"]);
  });

  it("un corto que no está protegido sólo sale si se pide quitar ESE número", () => {
    expect(calcularLista(["600000001", "20999"], { asegurar: ["611111111"], quitar: [], protegidos: ["600000001"] })).toMatchObject({ quitados: [], desconocidos: ["20999"] });
    expect(calcularLista(["600000001", "20999"], { asegurar: [], quitar: ["2099", "209990"], protegidos: ["600000001"] }).final).toEqual(["600000001", "20999"]);
    expect(calcularLista(["600000001", "20999"], { asegurar: [], quitar: ["20999"], protegidos: ["600000001"] }).final).toEqual(["600000001"]);
  });

  it("claveComparacion: el mismo número, se escriba como se escriba", () => {
    expect(new Set(["611222333", "+34611222333", "0034 611 222 333", "+34 611-222-333"].map(claveComparacion)).size).toBe(1);
    expect(claveComparacion("20999")).toBe("20999");
    expect(claveComparacion("no es un número")).toBe("noesunnúmero");
  });

  it("sin cambios no hay nada que escribir", () => {
    expect(calcularLista(ADMIN, { asegurar: ["600000002"], quitar: ["644444444"], protegidos: ADMIN }).cambia).toBe(false);
  });

  it("la comprobación después de escribir detecta lo que falta y lo que sobra", () => {
    const plan = { asegurar: ["611111111"], quitar: ["622222222"], protegidos: ["600000001"] };
    expect(cumplePlan(["600000001", "611111111"], plan)).toEqual({ ok: true, faltan: [], sobran: [] });
    expect(cumplePlan(["611111111", "622222222"], plan)).toEqual({ ok: false, faltan: ["600000001"], sobran: ["622222222"] });
  });

  it("en los registros sólo se ven las tres últimas cifras", () => {
    expect(enmascarar("611222333")).toBe("***333");
    expect(enmascarar("20999")).toBe("***999");
  });
});
