import { describe, expect, it } from "vitest";

import {
  analizarPresionConsumo, desviacion, grupoDe, objetivoDe,
  type ObjetivoConfig, type RevisionPresion, type VehiculoPresion,
} from "./presionConsumo.ts";
import type { FilaLectura } from "./consumo.ts";

const bus = (id: string): VehiculoPresion => ({ id, tipoId: "t-bus", tipo: "autobus" });
const dia = (n: number) => new Date(Date.UTC(2026, 9, 1 + n)).toISOString().slice(0, 10);

describe("presión objetivo", () => {
  const config: ObjetivoConfig[] = [{ vehiculoId: "v9", tipoId: null, eje: 1, bar: 9 }];
  it("la del vehículo y eje manda; si no, 8 bar para autobús y autocar; los demás, sin objetivo", () => {
    expect(objetivoDe(bus("v9"), 1, config)).toBe(9);
    expect(objetivoDe(bus("v9"), 2, config)).toBe(8);
    expect(objetivoDe({ id: "c", tipoId: null, tipo: "Autocar" }, 1, [])).toBe(8);
    expect(objetivoDe({ id: "f", tipoId: null, tipo: "furgoneta" }, 1, [])).toBeNull();
  });
  it("desviación media y grupos", () => {
    const r: RevisionPresion = { vehiculoId: "a", fecha: "2026-10-01", ruedas: [{ eje: 1, presion: 7.2 }, { eje: 2, presion: 8.0 }] };
    expect(desviacion(r, bus("a"), [])).toBeCloseTo(-5, 5);
    expect(grupoDe(-4.9)).toBe("correcta");
    expect(grupoDe(-7)).toBe("algo_baja");
    expect(grupoDe(-12)).toBe("baja");
  });
});

/** Una flota sintética: cada vehículo alterna semanas de presión buena y baja, y gasta un `efecto` % más por cada 10 % bajo. */
function flota(nVeh: number, nDias: number, efecto: number) {
  const filas: FilaLectura[] = [];
  const revisiones: RevisionPresion[] = [];
  const vehiculos = new Map<string, VehiculoPresion>();
  for (let v = 0; v < nVeh; v++) {
    const id = `v${v}`;
    vehiculos.set(id, bus(id));
    let litros = 1000, km = 50000;
    const base = 30 + (v % 5);
    for (let d = 0; d <= nDias; d++) {
      filas.push({ vehiculo_id: id, fecha: dia(d), leido_en: `${dia(d)}T03:00:00Z`, consumido_l: litros, odometro_km: km });
      const baja = Math.floor((d + v) / 7) % 2 === 1;
      const presion = baja ? 7.1 : 8.2;     // −11 % o +2,5 %
      revisiones.push({ vehiculoId: id, fecha: dia(d), ruedas: [{ eje: 1, presion }, { eje: 2, presion }] });
      const desv = (presion - 8) / 8 * 100;
      const ruido = ((d * 7 + v * 13) % 11 - 5) / 5;   // ±1 L/100 determinista
      const l100 = base * (1 - (efecto / 10) * desv / 100) + ruido;
      const kmDia = 200;
      km += kmDia; litros += Math.round(l100 * kmDia / 100 * 10) / 10;
    }
  }
  return { filas, revisiones, vehiculos };
}

describe("presión y consumo", () => {
  it("con pocos datos dice que faltan", () => {
    const f = flota(3, 10, 2);
    const r = analizarPresionConsumo(f.filas, f.revisiones, f.vehiculos, [], dia(0), dia(9));
    expect(r.estado).toBe("faltan_datos");
    expect(r.veredicto).toContain("Todavía no hay datos suficientes");
  });

  it("con datos y un efecto real, lo encuentra (≈ +2 % por cada 10 % bajo)", () => {
    const f = flota(20, 40, 2);
    const r = analizarPresionConsumo(f.filas, f.revisiones, f.vehiculos, [], dia(0), dia(39));
    expect(r.estado).toBe("efecto");
    expect(-r.pendiente!.porPunto * 10).toBeGreaterThan(1.5);
    expect(-r.pendiente!.porPunto * 10).toBeLessThan(2.5);
    const baja = r.grupos.find((g) => g.grupo === "baja")!;
    expect(baja.vsSusDiasBuenos!).toBeGreaterThan(1.5);
    expect(r.porVehiculo[0].litrosExtra!).toBeGreaterThan(0);
  });

  it("sin efecto real, no se lo inventa", () => {
    const f = flota(20, 40, 0);
    const r = analizarPresionConsumo(f.filas, f.revisiones, f.vehiculos, [], dia(0), dia(39));
    expect(r.estado).not.toBe("efecto");
    expect(r.porVehiculo.every((v) => v.litrosExtra == null)).toBe(true);
  });

  it("una revisión de hace más de 7 días no vale, y sin objetivo el vehículo queda fuera", () => {
    const f = flota(1, 20, 2);
    const viejas = f.revisiones.filter((r) => r.fecha === dia(0));
    const r = analizarPresionConsumo(f.filas, viejas, f.vehiculos, [], dia(0), dia(19));
    expect(r.tramos).toBe(8);          // días 0 a 7
    expect(r.sinPresion).toBe(12);
    f.vehiculos.set("v0", { id: "v0", tipoId: null, tipo: "furgoneta" });
    expect(analizarPresionConsumo(f.filas, f.revisiones, f.vehiculos, [], dia(0), dia(19)).sinObjetivo).toBe(1);
  });
});
