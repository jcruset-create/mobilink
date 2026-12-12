import { describe, expect, it } from "vitest";

import { kmPorOdometro } from "./kmPorOdometro.ts";

describe("kmPorOdometro", () => {
  it("5038JXX (noviembre): 427 km de viajes con el odómetro avanzando 5.511 → el odómetro", () => {
    expect(kmPorOdometro({ km: 427, odometroInicial: 835_434, odometroFinal: 840_946, dias: 30, finMesAnterior: 835_352 }))
      .toBe(840_946 - 835_434);
  });

  it("sin mes anterior guardado también vale, si el odómetro es posible", () => {
    expect(kmPorOdometro({ km: 1000, odometroInicial: 10_000, odometroFinal: 15_000, dias: 30 })).toBe(5000);
  });

  it("si los viajes cuadran con el odómetro, nada", () => {
    expect(kmPorOdometro({ km: 5000, odometroInicial: 10_000, odometroFinal: 15_200, dias: 30 })).toBeNull();
  });

  it("una diferencia de menos de 300 km, nada aunque pase del 10 %", () => {
    expect(kmPorOdometro({ km: 100, odometroInicial: 10_000, odometroFinal: 10_350, dias: 30 })).toBeNull();
  });

  it("1653GPS (octubre): un odómetro que avanza 277.196 km en un mes no se usa", () => {
    expect(kmPorOdometro({ km: 17, odometroInicial: 1_176_516, odometroFinal: 1_453_712, dias: 31 })).toBeNull();
  });

  it("un odómetro que va hacia atrás o que falta no se usa", () => {
    expect(kmPorOdometro({ km: 17, odometroInicial: 20_000, odometroFinal: 10_000, dias: 31 })).toBeNull();
    expect(kmPorOdometro({ km: 17, odometroInicial: null, odometroFinal: 10_000, dias: 31 })).toBeNull();
  });

  it("si no empieza donde acabó el mes anterior, no se fía", () => {
    expect(kmPorOdometro({ km: 1000, odometroInicial: 10_000, odometroFinal: 15_000, dias: 30, finMesAnterior: 9_000 })).toBeNull();
  });
});
