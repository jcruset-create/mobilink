import { describe, expect, it } from "vitest";

import { armarInformeConsumos, lunes, problemaVida, type VehiculoMeta } from "./informeConsumos.ts";
import type { FilaLectura } from "./consumo.ts";

const f = (vehiculo_id: string, fecha: string, consumido_l: number | null, odometro_km: number | null): FilaLectura =>
  ({ vehiculo_id, fecha, leido_en: `${fecha}T03:00:00Z`, consumido_l, odometro_km });
const meta = new Map<string, VehiculoMeta>([
  ["a", { id: "a", matricula: "1111AAA", unidad: "1", tipo: "autobus", base: "Reus" }],
  ["b", { id: "b", matricula: "2222BBB", unidad: "2", tipo: "autobus", base: "Reus" }],
]);

describe("informe de consumos", () => {
  it("el lunes de cada semana", () => {
    expect(lunes("2026-11-30")).toBe("2026-11-30");
    expect(lunes("2026-12-06")).toBe("2026-11-30");
    expect(lunes("2026-11-29")).toBe("2026-11-23");
  });

  it("qué contador de toda la vida no sirve", () => {
    expect(problemaVida(9175, 36378)).toBeNull();
    expect(problemaVida(1990, 412300)).toBe("menos de 5 L/100 km");
    expect(problemaVida(48770, 3020)).toBe("más de 120 L/100 km");
    expect(problemaVida(31204, null)).toBe("el aparato no da los km");
  });

  it("vehículos con su consumo, semanas, días y la lista de Movertis", () => {
    const filas = [
      f("a", "2026-11-28", 1000, 5000), f("a", "2026-11-29", 1060, 5200), f("a", "2026-11-30", 1120, 5400), f("a", "2026-12-01", 1180, 5600),
      f("b", "2026-11-28", 50, 900000), f("b", "2026-11-29", 50, 900200), f("b", "2026-11-30", 50, 900400),
    ];
    const r = armarInformeConsumos(filas, meta, "2026-11-28", "2026-11-30");
    expect(r.diasPeriodo).toBe(3);
    expect(r.diasCubiertos).toBe(3);
    const a = r.vehiculos.find((v) => v.id === "a")!;
    expect(a.consumo).toMatchObject({ l100: 30, fiabilidad: "alta" });
    expect(a.dias).toBe(3);
    expect(a.semanas).toEqual({ "2026-11-23": { litros: 120, km: 400 }, "2026-11-30": { litros: 60, km: 200 } });
    const b = r.vehiculos.find((v) => v.id === "b")!;
    expect(b.consumo.fiabilidad).toBe("no_fiable");
    expect(r.contadores).toEqual([expect.objectContaining({ id: "b", motivo: "menos de 5 L/100 km", daria: 0 })]);
  });
});
