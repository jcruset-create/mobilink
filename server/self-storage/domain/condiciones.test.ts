import { describe, expect, it } from "vitest";
import { rellenarCondiciones } from "./condiciones.ts";

const d = { empresa: "Laser Boxes S.L.", nif: "B00000000", domicilio: "Calle 1, Reus", email: "hola@example.com", telefono: null, centro: "REUS" };

describe("condiciones con datos de la empresa", () => {
  it("rellena los campos, también con espacios y en mayúsculas", () => {
    expect(rellenarCondiciones("{{empresa}} ({{ nif }}) · {{EMAIL}} · centro {{centro}}", d)).toBe("Laser Boxes S.L. (B00000000) · hola@example.com · centro REUS");
  });
  it("un campo sin valor se ve en el documento; uno desconocido se deja tal cual", () => {
    expect(rellenarCondiciones("Tel. {{telefono}} {{otro}}", d)).toBe("Tel. [falta: telefono] {{otro}}");
  });
  it("sin campos, el texto no cambia", () => {
    expect(rellenarCondiciones("Texto sin campos.", d)).toBe("Texto sin campos.");
  });
});
