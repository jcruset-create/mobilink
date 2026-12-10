import { describe, expect, it } from "vitest";
import { sinTelefonos } from "./incidencias.ts";

describe("incidencias · el detalle no guarda teléfonos", () => {
  it("enmascara teléfonos (con espacios, puntos, guiones o prefijo) y deja fechas, horas e identificadores", () => {
    expect(sinTelefonos("El router rechazó +34 611 222 333")).toBe("El router rechazó ***333");
    expect(sinTelefonos("rechazado 611222333 y +34-611-222-444")).toBe("rechazado ***333 y ***444");
    expect(sinTelefonos("baja de 600-123-456")).toBe("baja de ***456");
    const neutro = "2026-12-08 15:30:00 · HTTP 502 · op 6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b · 5 baja(s)";
    expect(sinTelefonos(neutro)).toBe(neutro);
  });
});
