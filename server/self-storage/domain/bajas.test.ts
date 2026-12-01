import { describe, expect, it } from "vitest";
import { fechaFinDeBaja } from "./bajas.ts";

describe("bajas · fecha de fin", () => {
  const hoy = "2026-12-01";
  it("sin fecha pedida: la primera posible (hoy + preaviso)", () => {
    expect(fechaFinDeBaja({ hoy, pedida: null, preaviso: 7 })).toEqual({ primera: "2026-12-08", efectiva: "2026-12-08", ajustada: false });
  });
  it("una fecha dentro del preaviso se lleva a la primera posible, y se dice", () => {
    expect(fechaFinDeBaja({ hoy, pedida: "2026-12-03", preaviso: 7 })).toEqual({ primera: "2026-12-08", efectiva: "2026-12-08", ajustada: true });
  });
  it("una fecha posterior se respeta (cruzando de año)", () => {
    expect(fechaFinDeBaja({ hoy: "2026-12-28", pedida: "2027-01-15", preaviso: 7 })).toEqual({ primera: "2027-01-04", efectiva: "2027-01-15", ajustada: false });
  });
  it("sin preaviso (decisión de la empresa): vale desde hoy", () => {
    expect(fechaFinDeBaja({ hoy, pedida: "2026-12-02", preaviso: 7, sinPreaviso: true }).efectiva).toBe("2026-12-02");
    expect(fechaFinDeBaja({ hoy, pedida: null, preaviso: 7, sinPreaviso: true }).efectiva).toBe(hoy);
  });
  it("nunca una fecha pasada ni a más de un año", () => {
    expect(() => fechaFinDeBaja({ hoy, pedida: "2026-11-30", preaviso: 7 })).toThrow();
    expect(() => fechaFinDeBaja({ hoy, pedida: "2026-11-30", preaviso: 7, sinPreaviso: true })).toThrow();
    expect(() => fechaFinDeBaja({ hoy, pedida: "2028-01-01", preaviso: 7 })).toThrow();
  });
});
