import { describe, expect, it } from "vitest";

import { esCandidato, gastoRalenti, kmRodados, litrosHoraDe, planificar, proximoLunes } from "./tandas.ts";

const foto = (fecha: string, horas: number | null, litros: number | null, km: number | null) =>
  ({ fecha, leido_en: `${fecha}T04:00:00Z`, horas_motor: horas, consumido_l: litros, odometro_km: km });

describe("esCandidato", () => {
  it("consumo y horas de motor que suben: sí", () => {
    expect(esCandidato([foto("2026-12-01", 100, 5000, 1000), foto("2026-12-02", 108, 5090, 1300)])).toBe(true);
  });
  it("sin horas de motor: no (no se puede calcular el ralentí)", () => {
    expect(esCandidato([foto("2026-12-01", null, 5000, 1000), foto("2026-12-02", null, 5090, 1300)])).toBe(false);
  });
  it("contadores clavados: no", () => {
    expect(esCandidato([foto("2026-12-01", 100, 5000, 1000), foto("2026-12-02", 100, 5000, 1300)])).toBe(false);
  });
  it("una sola foto: aún no se sabe", () => {
    expect(esCandidato([foto("2026-12-01", 100, 5000, 1000)])).toBe(false);
  });
});

describe("kmRodados", () => {
  it("último odómetro menos el primero", () => {
    expect(kmRodados([foto("2026-12-01", 1, 1, 1000), foto("2026-12-05", 1, 1, 1800)])).toBe(800);
  });
});

describe("proximoLunes", () => {
  it("de un viernes, el lunes siguiente", () => expect(proximoLunes("2026-12-11")).toBe("2026-12-14"));
  it("de un lunes, el de la semana que viene (no el mismo día)", () => expect(proximoLunes("2026-12-14")).toBe("2026-12-21"));
  it("de un domingo, el día siguiente", () => expect(proximoLunes("2026-12-13")).toBe("2026-12-14"));
});

describe("planificar", () => {
  const c = Array.from({ length: 5 }, (_, i) => ({ vehiculoId: `v${i}`, km: i * 100 }));
  it("los que más ruedan primero, de [tamaño] en [tamaño], un lunes cada semana", () => {
    const p = planificar(c, 2, "2026-12-14");
    expect(p.map((f) => [f.vehiculo_id, f.tanda, f.entra_el])).toEqual([
      ["v4", 1, "2026-12-14"], ["v3", 1, "2026-12-14"],
      ["v2", 2, "2026-12-21"], ["v1", 2, "2026-12-21"],
      ["v0", 3, "2026-12-28"],
    ]);
  });
  it("sigue la numeración si ya había tandas", () => {
    expect(planificar(c.slice(0, 1), 50, "2026-12-14", 5)[0].tanda).toBe(5);
  });
});

describe("gasto", () => {
  it("horas × L/h × €/L", () => {
    expect(gastoRalenti(61.4, 2.5, 1.45)).toEqual({ litros: 153.5, euros: 222.58 });
  });
  it("los litros por hora de su tipo, o los de por defecto", () => {
    expect(litrosHoraDe("t1", { t1: 1.5 }, 2.5)).toBe(1.5);
    expect(litrosHoraDe("t2", { t1: 1.5 }, 2.5)).toBe(2.5);
    expect(litrosHoraDe(null, {}, 2.5)).toBe(2.5);
  });
});
