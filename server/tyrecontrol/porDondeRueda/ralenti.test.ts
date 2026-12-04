import { describe, expect, it } from "vitest";

import { repartirPorHora } from "./clasificar.ts";
import { ralentiPeriodo, segundosEnMarcha, tramosRalenti, type DiaGps } from "./ralenti.ts";

const foto = (fecha: string, leido_en: string, horas_motor: number | null, odometro_km = 0, consumido_l = 0) =>
  ({ fecha, leido_en, horas_motor, odometro_km, consumido_l });

describe("tiempo en marcha por horas", () => {
  it("un trozo que cruza la hora se reparte a prorrata", () => {
    const acc: Record<string, number> = {};
    repartirPorHora(Date.parse("2026-12-01T07:50:00Z"), Date.parse("2026-12-01T08:10:00Z"), 1200, acc);
    expect(acc).toEqual({ "2026-12-01T07": 600, "2026-12-01T08": 600 });
  });

  it("entre dos fotos solo cuenta la parte de la hora que cae dentro", () => {
    const h = new Map([["2026-12-01T07", 1800], ["2026-12-01T08", 3600]]);
    // De 07:30 a 08:30: media hora de la hora 7 (900 s) y media de la 8 (1800 s).
    expect(segundosEnMarcha(Date.parse("2026-12-01T07:30:00Z"), Date.parse("2026-12-01T08:30:00Z"), h)).toBe(2700);
  });
});

describe("ralentí entre dos fotos (0039LXV, 01→02/12/2026)", () => {
  // Foto a las 04:00 (03:00 UTC) de los dos días; 4,74 h en marcha entre medias.
  const dias: DiaGps[] = [
    { fecha: "2026-12-01", estado: "ok", mov_por_hora: { "2026-12-01T06": 3600, "2026-12-01T10": 3600, "2026-12-01T15": 3600, "2026-12-01T18": 6264 / 2.5 } },
    { fecha: "2026-12-02", estado: "ok", mov_por_hora: {} },
  ];
  const lect = [foto("2026-12-01", "2026-12-01T03:00:00Z", 13785, 533069, 169392), foto("2026-12-02", "2026-12-02T03:00:00Z", 13794.65, 533417.2, 169506.5)];

  it("horas de motor menos horas en marcha", () => {
    const [t] = tramosRalenti(lect, dias, "Europe/Madrid");
    expect(t).toMatchObject({ estado: "ok", horasMotor: 9.65, km: 348.2, litros: 114.5 });
    expect(t.horasMarcha).toBeCloseTo(3.7, 1);
    expect(t.horasRalenti).toBeCloseTo(5.95, 1);
  });

  it("sin el GPS de un día, no se calcula", () => {
    const [t] = tramosRalenti(lect, [dias[0]], "Europe/Madrid");
    expect(t).toMatchObject({ estado: "sin_gps", horasRalenti: null });
    expect(t.motivo).toContain("02/12");
  });

  it("un día sin puntos es un día parado, no un día sin dato", () => {
    const [t] = tramosRalenti(lect, [dias[0], { fecha: "2026-12-02", estado: "sin_puntos", mov_por_hora: null }], "Europe/Madrid");
    expect(t.estado).toBe("ok");
  });

  it("más horas en marcha que de motor: no fiable (9421NBR)", () => {
    const l = [foto("2026-11-30", "2026-11-30T03:00:00Z", 100), foto("2026-12-02", "2026-12-02T03:00:00Z", 111.8)];
    const d: DiaGps[] = ["2026-11-30", "2026-12-01", "2026-12-02"].map((f, i) => ({
      fecha: f, estado: "ok", mov_por_hora: i < 2 ? { [`${f}T10`]: 3600 * 6.8 / 1 } : {},
    }));
    // 13,6 h en marcha (repartidas en dos horas imposibles de 6,8 h, como en el dato real) contra 11,8 de motor.
    const [t] = tramosRalenti(l, d, "Europe/Madrid");
    expect(t.estado).toBe("no_fiable");
    expect(t.horasRalenti).toBeNull();
  });
});

describe("el periodo de un vehículo", () => {
  const dias = (fs: string[]): DiaGps[] => fs.map((f) => ({ fecha: f, estado: "ok", mov_por_hora: { [`${f}T10`]: 3600 } }));

  it("solo suman los tramos buenos, y la fiabilidad lo dice", () => {
    const l = [
      foto("2026-12-01", "2026-12-01T03:00:00Z", 10), foto("2026-12-02", "2026-12-02T03:00:00Z", 12),
      foto("2026-12-03", "2026-12-03T03:00:00Z", 14), foto("2026-12-04", "2026-12-04T03:00:00Z", 16),
    ];
    const r = ralentiPeriodo(l, dias(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]), "2026-12-01", "2026-12-04", "Europe/Madrid");
    expect(r).toMatchObject({ fiabilidad: "alta", tramosOk: 3, horasMotor: 6, horasMarcha: 3, horasRalenti: 3, pctRalenti: 50 });
    const r2 = ralentiPeriodo(l, dias(["2026-12-01", "2026-12-02", "2026-12-04"]), "2026-12-01", "2026-12-04", "Europe/Madrid");
    expect(r2).toMatchObject({ fiabilidad: "media", tramosOk: 1, tramosMalos: 2, horasRalenti: 1 });
  });

  it("un aparato sin horas de motor lo dice", () => {
    const l = [foto("2026-12-01", "2026-12-01T03:00:00Z", null), foto("2026-12-02", "2026-12-02T03:00:00Z", null)];
    expect(ralentiPeriodo(l, [], "2026-12-01", "2026-12-02").fiabilidad).toBe("sin_horas_motor");
    expect(ralentiPeriodo([], [], "2026-12-01", "2026-12-02").fiabilidad).toBe("sin_datos");
  });
});
