import { describe, expect, it, vi } from "vitest";

vi.mock("./supabase", () => ({ supabase: {} }));
vi.mock("./data", () => ({ authHeaders: async () => ({}) }));

import { ahorroConseguido, evitable, precioVigente, variacionPct, type TotalesRalenti } from "./ralenti";

const t = (p: Partial<TotalesRalenti>): TotalesRalenti => ({
  vehiculos: 10, conHorasMotor: 10, conRalentiMedido: 10, horasMotorFlota: 1000, litrosFlota: 0, kmFlota: 0,
  horasMotorMedidos: 1000, horasMarcha: 700, horasRalenti: 300, pctRalenti: 30, litrosRalenti: 1050, costeRalenti: 1470, kgCo2Ralenti: 2814, ...p,
});

describe("cuentas de la pantalla de ralentí", () => {
  it("la variación es sobre el periodo anterior, y sin anterior no hay", () => {
    expect(variacionPct(110, 100)).toBe(10);
    expect(variacionPct(90, 100)).toBe(-10);
    expect(variacionPct(5, 0)).toBeNull();
    expect(variacionPct(5, null)).toBeNull();
  });

  it("lo evitable son las horas por encima del objetivo, a su coste medio", () => {
    // 300 h de ralentí con objetivo del 20 % de 1000 h → sobran 100 h, un tercio.
    expect(evitable(t({}), 20)).toEqual({ horas: 100, litros: 350, coste: 490, kgCo2: 938 });
    // Por debajo del objetivo no hay nada evitable (y no sale negativo).
    expect(evitable(t({}), 40)).toMatchObject({ horas: 0, coste: 0 });
    // Sin objetivo no se inventa uno.
    expect(evitable(t({}), null)).toBeNull();
  });

  it("el ahorro conseguido compara porcentajes, no horas", () => {
    // Antes 40 %: con 1000 h habrían sido 400 h. Han sido 300 → 100 h menos.
    expect(ahorroConseguido(t({}), t({ pctRalenti: 40 }))).toEqual({ horas: 100, coste: 490 });
    // Si ha ido a peor, sale negativo: no se disfraza.
    expect(ahorroConseguido(t({}), t({ pctRalenti: 20 }))).toEqual({ horas: -100, coste: -490 });
    expect(ahorroConseguido(t({}), null)).toBeNull();
    expect(ahorroConseguido(t({}), t({ pctRalenti: null }))).toBeNull();
  });

  it("el precio vigente es el último que ya ha empezado", () => {
    const p = [{ desde: "2026-12-10", eurLitro: 1.6 }, { desde: "2026-11-01", eurLitro: 1.4 }];
    expect(precioVigente(p, "2026-12-06")?.eurLitro).toBe(1.4);
    expect(precioVigente(p, "2026-12-10")?.eurLitro).toBe(1.6);
    expect(precioVigente(p, "2026-01-01")).toBeNull();
  });
});
