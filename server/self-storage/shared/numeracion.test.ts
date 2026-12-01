import { describe, expect, it } from "vitest";
import { medianocheMadrid } from "./numeracion.ts";

const iso = (s: number) => new Date(s * 1000).toISOString();

describe("medianoche de Madrid", () => {
  it("invierno +01:00 y verano +02:00", () => {
    expect(iso(medianocheMadrid("2026-01-15"))).toBe("2026-01-14T23:00:00.000Z");
    expect(iso(medianocheMadrid("2026-07-15"))).toBe("2026-07-14T22:00:00.000Z");
  });

  it("los días de cambio de hora usan el desfase de su medianoche", () => {
    // 29/03/2026: a las 02:00 pasa a +02:00; su medianoche aún es +01:00.
    expect(iso(medianocheMadrid("2026-03-29"))).toBe("2026-03-28T23:00:00.000Z");
    expect(iso(medianocheMadrid("2026-03-30"))).toBe("2026-03-29T22:00:00.000Z");
    // 25/10/2026: a las 03:00 vuelve a +01:00; su medianoche aún es +02:00.
    expect(iso(medianocheMadrid("2026-10-25"))).toBe("2026-10-24T22:00:00.000Z");
    expect(iso(medianocheMadrid("2026-10-26"))).toBe("2026-10-25T23:00:00.000Z");
  });
});
