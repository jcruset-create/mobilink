import { describe, expect, it } from "vitest";
import { calcularKpis, ultimosMeses, type ContratoKpi } from "./kpis.ts";

const k = (o: Partial<ContratoKpi>): ContratoKpi => ({
  stage: "active",
  status: "active",
  activatedOn: "2026-01-10",
  terminatedOn: null,
  startDate: "2026-01-10",
  monthlyNet: 100,
  monthlyGross: 121,
  recurringNet: 0,
  recurringGross: 0,
  ...o,
});
const HOY = "2026-12-15";

describe("indicadores de contratos", () => {
  it("los últimos 12 meses, en orden y cruzando de año", () => {
    expect(ultimosMeses("2026-03-31", 4)).toEqual(["2025-12", "2026-01", "2026-02", "2026-03"]);
    expect(ultimosMeses(HOY, 12)[0]).toBe("2026-01");
  });

  it("sin contratos: ceros y ninguna tasa inventada", () => {
    const r = calcularKpis([], HOY);
    expect(r).toMatchObject({ activeContracts: 0, liveContracts: 0, mrrNet: 0, mrrGross: 0, churnRateMonth: null, churnRateAvg12: null, avgDurationMonths: null, avgTenureMonths: null });
    expect(r.series).toHaveLength(12);
  });

  it("recuentos por situación; «en vigor» son activos y suspendidos, con baja o impago incluidos", () => {
    const r = calcularKpis(
      [
        k({}),
        k({ stage: "ending" }),
        k({ stage: "in_arrears", status: "suspended" }),
        k({ stage: "pending_return" }),
        k({ stage: "suspended", status: "suspended" }),
        k({ stage: "pending_signature", status: "pending_signature", activatedOn: null }),
        k({ stage: "pending_payment", status: "pending_payment", activatedOn: null }),
        k({ stage: "cancelled", status: "cancelled", activatedOn: null }),
        k({ stage: "draft", status: "draft", activatedOn: null }),
      ],
      HOY
    );
    expect(r).toMatchObject({ activeContracts: 1, liveContracts: 5, scheduledCancellations: 1, inArrears: 1, pendingReturn: 1, suspended: 1, pendingSignature: 1, pendingPayment: 1 });
  });

  it("MRR: cuota de los contratos en vigor más sus conceptos recurrentes; lo no activado y lo finalizado no suman", () => {
    const r = calcularKpis(
      [
        k({ monthlyNet: 100, monthlyGross: 121, recurringNet: 5, recurringGross: 5 }),
        k({ monthlyNet: 49.59, monthlyGross: 60, stage: "in_arrears", status: "suspended" }),
        k({ monthlyNet: 80, monthlyGross: 96.8, stage: "pending_payment", status: "pending_payment", activatedOn: null }),
        k({ monthlyNet: 70, monthlyGross: 84.7, stage: "terminated", status: "terminated", terminatedOn: "2026-06-30" }),
      ],
      HOY
    );
    expect(r.mrrNet).toBe(154.59);
    expect(r.mrrGross).toBe(186);
  });

  it("nuevos del mes: los ACTIVADOS este mes", () => {
    const r = calcularKpis([k({ activatedOn: "2026-12-01" }), k({ activatedOn: "2026-12-15" }), k({ activatedOn: "2026-11-30" }), k({ status: "pending_payment", stage: "pending_payment", activatedOn: null })], HOY);
    expect(r.newThisMonth).toBe(2);
  });

  it("tasa de cancelación: bajas del mes ÷ en vigor al empezar el mes", () => {
    // Al empezar diciembre hay 4 en vigor (activados antes del día 1); uno termina en diciembre.
    const base = [k({}), k({}), k({}), k({ stage: "terminated", status: "terminated", terminatedOn: "2026-12-10" })];
    const r = calcularKpis([...base, k({ activatedOn: "2026-12-05" })], HOY);
    expect(r.series.at(-1)).toEqual({ month: "2026-12", starts: 1, ends: 1, liveAtStart: 4, churnRate: 25 });
    expect(r).toMatchObject({ churnRateMonth: 25, endedThisMonth: 1 });
    // Enero: no había nada en vigor al empezar → sin tasa (no un 0 % engañoso).
    expect(r.series[0]).toMatchObject({ month: "2026-01", starts: 4, liveAtStart: 0, churnRate: null });
  });

  it("media de 12 meses: sólo meses cerrados y con contratos al empezar", () => {
    const r = calcularKpis(
      [
        k({ activatedOn: "2026-01-10" }),
        k({ activatedOn: "2026-01-10" }),
        k({ activatedOn: "2026-01-10", stage: "terminated", status: "terminated", terminatedOn: "2026-03-20" }),
        k({ activatedOn: "2026-01-10", stage: "terminated", status: "terminated", terminatedOn: "2026-12-02" }),
      ],
      HOY
    );
    // Feb: 0/4; mar: 1/4 = 25 %; abr–nov: 0/3. Diciembre (en curso) no entra. Media de 10 meses.
    expect(r.churnRateAvg12).toBe(2.5);
    expect(r.churnRateMonth).toBe(33.33);
  });

  it("duración media de los finalizados y antigüedad media de los que siguen", () => {
    const r = calcularKpis(
      [
        k({ activatedOn: "2026-01-01", stage: "terminated", status: "terminated", terminatedOn: "2026-07-02" }), // ~6 meses
        k({ activatedOn: "2026-06-01", stage: "resolved", status: "terminated", terminatedOn: "2026-08-01" }), // ~2 meses
        k({ activatedOn: "2026-09-15" }), // 3 meses hasta hoy
      ],
      HOY
    );
    expect(r.endedContracts).toBe(2);
    expect(r.avgDurationMonths).toBeCloseTo(4, 1);
    expect(r.avgTenureMonths).toBeCloseTo(2.99, 1);
  });

  it("un cancelado antes de activarse no cuenta como baja ni en la duración", () => {
    const r = calcularKpis([k({}), k({ stage: "cancelled", status: "cancelled", activatedOn: null, terminatedOn: null })], HOY);
    expect(r.endedContracts).toBe(0);
    expect(r.series.every((s) => s.ends === 0)).toBe(true);
  });
});
