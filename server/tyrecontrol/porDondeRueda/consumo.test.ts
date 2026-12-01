import { describe, expect, it } from "vitest";

import { consumoPorDias, mediaDeTodaLaVida, type FilaLectura } from "./consumo.ts";

const f = (vehiculo_id: string, fecha: string, consumido_l: number | null, odometro_km: number | null): FilaLectura =>
  ({ vehiculo_id, fecha, leido_en: `${fecha}T03:00:00Z`, consumido_l, odometro_km });

describe("gasóleo en «Por dónde ruedan»", () => {
  it("la media de toda la vida sale de la última foto con litros y km", () => {
    const m = mediaDeTodaLaVida([
      f("a", "2026-11-27", 19000, 78000), f("a", "2026-11-30", 19267, 78909), f("a", "2026-12-01", null, 79000),
      f("b", "2026-11-30", 50, 100000),      // 0,05 l/100 km: unidad equivocada, no se enseña
      f("c", "2026-11-30", null, 5000),
    ]);
    expect(m.get("a")).toBe(24.4);
    expect(m.has("b")).toBe(false);
    expect(m.has("c")).toBe(false);
  });

  it("el día a día: cada tramo con la fecha de su primera foto, y el total", () => {
    const filas = [
      f("a", "2026-11-27", 1000, 5000), f("a", "2026-11-28", 1041, 5142),
      f("a", "2026-11-29", 1090, 5310), f("a", "2026-11-30", 1090, 5310), f("a", "2026-12-01", 1110, 5352),
    ];
    const r = consumoPorDias(filas, "2026-11-27", "2026-11-30");
    expect(r.dias.map((d) => d.fecha)).toEqual(["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30"]);
    expect(r.dias[0]).toMatchObject({ km: 142, litros: 41, l100: 28.9 });
    expect(r.dias[2]).toMatchObject({ km: 0, litros: 0, l100: null });
    expect(r.dias[3]).toMatchObject({ km: 42, litros: 20, l100: null });   // menos de 50 km
    expect(r.total).toMatchObject({ km: 352, litros: 110, l100: 31.3 });
    expect(consumoPorDias(filas, "2026-11-29", "2026-11-29").dias).toHaveLength(1);
  });

  it("un contador que baja deja el día sin dato y con aviso", () => {
    const r = consumoPorDias([f("a", "2026-11-27", 1000, 5000), f("a", "2026-11-28", 900, 5100)], "2026-11-27", "2026-11-27");
    expect(r.dias[0].litros).toBeNull();
    expect(r.dias[0].aviso).toContain("litros");
  });
});
