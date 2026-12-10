import { describe, expect, it } from "vitest";

import type { PorTipo, TipoVia, VehiculoFlotaVias } from "./porDondeRueda";
import { resumenGlobal } from "./resumenPorDondeRuedan";

const TIPOS_VIA: TipoVia[] = ["autopista", "autovia", "nacional", "autonomica", "local", "urbana", "sin_via"];
const porTipo = (p: Partial<Record<string, [number, number]>>): PorTipo =>
  Object.fromEntries(TIPOS_VIA.map((t) => [t, { km: p[t]?.[0] ?? 0, segundos: (p[t]?.[1] ?? 0) * 3600 }])) as PorTipo;

const veh = (o: Partial<VehiculoFlotaVias>): VehiculoFlotaVias =>
  ({ vehiculoId: "v", activo: true, dias: 1, km: 0, porTipo: null, pctUrbana: null, ...o });

describe("resumen global de la flota marcada", () => {
  const vs = [
    veh({ porTipo: porTipo({ autopista: [900, 9.5], urbana: [100, 4] }),
      consumo: { l100: 30, km: 1000, litros: 300, vida: null, fiabilidad: "alta", motivo: null },
      ralenti: { horasMotor: 20, horasMarcha: 12, horasRalenti: 8, pctRalenti: 40, fiabilidad: "alta", tramosOk: 3, tramosMalos: 0, tramos: [] } }),
    veh({ porTipo: porTipo({ autovia: [500, 6.5] }),
      // Contador de litros parado: no baja la media.
      consumo: { l100: 2, km: 500, litros: 10, vida: null, fiabilidad: "no_fiable", motivo: "parado" },
      ralenti: { horasMotor: 0, horasMarcha: 0, horasRalenti: 0, pctRalenti: null, fiabilidad: "sin_horas_motor", tramosOk: 0, tramosMalos: 0, tramos: [] } }),
  ];

  it("suma km, tiempo y velocidad media de todos", () => {
    const r = resumenGlobal(vs);
    expect(r).toMatchObject({ vehiculos: 2, km: 1500, horasMarcha: 20, velocidadMedia: 75 });
    expect(r.porTipo.autopista.km).toBe(900);
  });

  it("la ciudad: pocos km, mucho tiempo", () => {
    expect(resumenGlobal(vs).ciudad).toEqual({ pctKm: 7, pctTiempo: 20 });
  });

  it("el consumo medio solo con los fiables; el ralentí, de los que dan horas de motor", () => {
    const r = resumenGlobal(vs);
    expect(r.consumo).toEqual({ litros: 300, km: 1000, l100: 30, vehiculos: 1 });
    expect(r.ralenti).toEqual({ horasMotor: 20, horasMarcha: 12, horasRalenti: 8, pct: 40, vehiculos: 1 });
  });

  it("sin datos, nada inventado", () => {
    const r = resumenGlobal([]);
    expect(r).toMatchObject({ km: 0, velocidadMedia: null, consumo: { l100: null }, ralenti: { pct: null }, ciudad: { pctKm: null } });
  });
});
