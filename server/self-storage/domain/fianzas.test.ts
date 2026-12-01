import { describe, expect, it } from "vitest";
import { admiteDevolucion, admiteLiquidacion, admiteRetencion, estadoTrasMovimiento, fechaLimiteDevolucion, fianzaLiquidada, saldo } from "./fianzas.ts";

const f = (collected: number, deducted = 0, applied = 0, refunded = 0) => ({ collected, deducted, applied, refunded });

describe("fianzas · saldo y estado", () => {
  it("el saldo es lo cobrado menos lo que ha salido, sin errores de redondeo", () => {
    expect(saldo(f(100))).toBe(100);
    expect(saldo(f(100, 10.1, 20.2, 69.7))).toBe(0);
    expect(saldo(f(0.3, 0.1, 0.1, 0.1))).toBe(0);
  });

  it("devuelta entera → devuelta totalmente", () => {
    expect(estadoTrasMovimiento("pending_refund", f(100, 0, 0, 100))).toBe("refunded");
  });

  it("devuelta en parte y el resto deducido → devuelta parcialmente (y liquidada)", () => {
    expect(estadoTrasMovimiento("pending_refund", f(100, 30, 0, 70))).toBe("partially_refunded");
    expect(fianzaLiquidada("partially_refunded", f(100, 30, 0, 70))).toBe(true);
  });

  it("todo deducido o aplicado a deudas, sin devolución → aplicada a cantidades adeudadas", () => {
    expect(estadoTrasMovimiento("held", f(100, 40, 60))).toBe("applied_to_debt");
  });

  it("queda saldo: si ya se devolvió algo, parcialmente; si no, sigue como estaba", () => {
    expect(estadoTrasMovimiento("pending_refund", f(100, 0, 0, 50))).toBe("partially_refunded");
    expect(fianzaLiquidada("partially_refunded", f(100, 0, 0, 50))).toBe(false);
    expect(estadoTrasMovimiento("held", f(100, 20))).toBe("held");
    expect(estadoTrasMovimiento("pending_refund", f(100, 20))).toBe("pending_refund");
  });

  it("nunca sale más de lo que entró", () => {
    expect(() => estadoTrasMovimiento("pending_refund", f(100, 50, 0, 60))).toThrow();
  });

  it("qué admite cada estado", () => {
    expect(admiteRetencion("collected")).toBe(true);
    expect(admiteRetencion("pending_collection")).toBe(false);
    expect(admiteLiquidacion("collected")).toBe(false);
    expect(admiteLiquidacion("held")).toBe(true);
    expect(admiteDevolucion("held")).toBe(false);
    expect(admiteDevolucion("pending_refund")).toBe(true);
  });

  it("plazo de devolución: días naturales desde la entrega, cruzando meses y años", () => {
    expect(fechaLimiteDevolucion("2026-12-15", 30)).toBe("2027-01-14");
    expect(fechaLimiteDevolucion("2027-02-01", 30)).toBe("2027-03-03");
  });
});
