import { describe, expect, it } from "vitest";
import { aE164, calcularLista, cumplePlan, enmascarar, formatoEquipo, TelefonoNoValido } from "../src/adapters/teltonika/telefonos.ts";

const ES = { formato: "es_nacional" as const };

describe("teléfonos · formato del RUT241 con Orange (sin +34)", () => {
  it("los ejemplos comprobados en el equipo", () => {
    expect(formatoEquipo("+34 611 222 333", ES)).toBe("611222333");
    expect(formatoEquipo("0034611222333", ES)).toBe("611222333");
    expect(formatoEquipo("611 222 333", ES)).toBe("611222333");
    expect(formatoEquipo("977000111", ES)).toBe("977000111");
  });

  it("número corto de centralita: sólo si un administrador lo ha verificado", () => {
    expect(() => formatoEquipo("20999", ES)).toThrow(TelefonoNoValido);
    expect(formatoEquipo("20999", { ...ES, permitirCortos: true })).toBe("20999");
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
