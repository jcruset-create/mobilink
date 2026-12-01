import { describe, expect, it } from "vitest";
import { camposDesconocidos, diffLineas, plantillaVigente } from "./plantillas.ts";

const p = (id: string, centerId: string | null, status: "draft" | "published" | "archived", effectiveFrom: string | null) => ({ id, centerId, status, effectiveFrom });

describe("plantilla vigente", () => {
  const lista = [
    p("e1", null, "published", "2026-01-01"),
    p("e2", null, "published", "2026-12-15"), // programada
    p("e3", null, "archived", "2026-06-01"),
    p("b", null, "draft", null),
    p("c1", "REUS", "published", "2026-03-01"),
  ];
  it("la publicada más reciente que ya rige; las borradores y archivadas no", () => {
    expect(plantillaVigente(lista, null, "2026-12-01")?.id).toBe("e1");
    expect(plantillaVigente(lista, null, "2026-12-15")?.id).toBe("e2");
  });
  it("la del centro gana a la de la empresa", () => {
    expect(plantillaVigente(lista, "REUS", "2026-12-20")?.id).toBe("c1");
    expect(plantillaVigente(lista, "OTRO", "2026-12-20")?.id).toBe("e2");
    expect(plantillaVigente(lista, "REUS", "2026-02-01")?.id).toBe("e1"); // la del centro aún no rige
  });
  it("sin ninguna en vigor: null", () => {
    expect(plantillaVigente(lista, null, "2025-12-31")).toBeNull();
  });
});

describe("revisar el texto", () => {
  it("detecta campos que no existen", () => {
    expect(camposDesconocidos("{{empresa}} {{ NIF }} {{emial}} {{emial}} {{fecha}}")).toEqual(["emial", "fecha"]);
  });
  it("compara dos versiones línea a línea", () => {
    expect(diffLineas("A\nB\nC", "A\nB2\nC\nD")).toEqual([
      { tipo: "igual", texto: "A" },
      { tipo: "quitada", texto: "B" },
      { tipo: "nueva", texto: "B2" },
      { tipo: "igual", texto: "C" },
      { tipo: "nueva", texto: "D" },
    ]);
  });
});

import { fianzaPorDefecto } from "./comercial.ts";

describe("fianza por defecto", () => {
  it("una mensualidad de renta sin IVA: 100 € → 100 € (primer pago 221 €)", () => {
    expect(fianzaPorDefecto(0, 100, { depositMonths: 1 })).toBe(100);
    expect(fianzaPorDefecto(0, 49.59, { depositMonths: 2 })).toBe(99.18);
  });
  it("la del trastero, si tiene una, manda; 0 meses = sin fianza", () => {
    expect(fianzaPorDefecto(60, 100, { depositMonths: 1 })).toBe(60);
    expect(fianzaPorDefecto(0, 100, { depositMonths: 0 })).toBe(0);
  });
});
