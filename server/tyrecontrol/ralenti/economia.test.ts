import { describe, expect, it } from "vitest";

import type { DiaGps } from "../porDondeRueda/ralenti.ts";
import {
  CONFIG_POR_DEFECTO, configDeFila, diasAtras, diasDelPeriodo, precioEn, resumenRalenti,
  type EntradaResumen, type VehiculoDeFlota,
} from "./economia.ts";

const foto = (fecha: string, horas_motor: number | null, odometro_km: number | null = null, consumido_l: number | null = null) =>
  ({ fecha, leido_en: `${fecha}T03:00:00Z`, horas_motor, odometro_km, consumido_l }) as never;
/** Un día de GPS con `h` horas en marcha, de las 06:00 en adelante. */
const gps = (fecha: string, h: number): DiaGps => {
  const mov: Record<string, number> = {};
  for (let i = 0; i < h; i++) mov[`${fecha}T${String(6 + i).padStart(2, "0")}`] = 3600;
  return { fecha, estado: "ok", mov_por_hora: mov };
};
const veh = (id: string, tipo: string | null = null): VehiculoDeFlota => ({ id, matricula: `M-${id}`, numeroUnidad: null, tipoVehiculoId: tipo });

const entrada = (p: Partial<EntradaResumen>): EntradaResumen => ({
  vehiculos: [], lecturasPor: new Map(), gpsPor: new Map(), conGps: new Set(),
  desde: "2026-12-01", hasta: "2026-12-03", config: { ...CONFIG_POR_DEFECTO }, litrosPorTipo: new Map(), precios: [],
  zona: "Europe/Madrid", ...p,
});

describe("precio del gasóleo con histórico", () => {
  const precios = [{ desde: "2026-12-03", eurLitro: 1.5 }, { desde: "2026-11-01", eurLitro: 1.4 }];
  it("vale el último que empieza ese día o antes", () => {
    expect(precioEn("2026-12-02", precios)).toEqual({ eurLitro: 1.4, porDefecto: false });
    expect(precioEn("2026-12-03", precios)).toEqual({ eurLitro: 1.5, porDefecto: false });
    expect(precioEn("2027-01-01", precios).eurLitro).toBe(1.5);
  });
  it("antes del primero vale el más antiguo; sin ninguno, el de por defecto y se dice", () => {
    expect(precioEn("2026-01-01", precios).eurLitro).toBe(1.4);
    expect(precioEn("2026-12-02", [])).toEqual({ eurLitro: 1.4, porDefecto: true });
  });
});

describe("fechas del periodo", () => {
  it("cuenta los dos extremos y sabe ir atrás", () => {
    expect(diasDelPeriodo("2026-12-01", "2026-12-03")).toBe(3);
    expect(diasAtras("2026-12-01", 3)).toBe("2026-11-28");
  });
});

describe("resumen de ralentí con coste", () => {
  // Tres días: 10 h de motor cada uno, 6 h en marcha → 4 h de ralentí al día.
  const lecturas = [foto("2026-12-01", 1000, 5000, 900), foto("2026-12-02", 1010, 5200, 960), foto("2026-12-03", 1020, 5400, 1020), foto("2026-12-04", 1030, 5600, 1080)];
  const dias = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map((f) => gps(f, f === "2026-12-04" ? 0 : 6));
  const base = entrada({ vehiculos: [veh("a")], lecturasPor: new Map([["a", lecturas]]), gpsPor: new Map([["a", dias]]), conGps: new Set(["a"]) });

  it("litros, euros y CO₂ salen de las horas al ralentí, y el día es el que se trabajó", () => {
    const r = resumenRalenti(base, false);
    const [v] = r.vehiculos;
    expect(v).toMatchObject({ horasMotor: 30, km: 600, litros: 180, horasRalenti: 12, horasMarcha: 18, pctRalenti: 40, fiabilidad: "alta" });
    expect(v.litrosRalenti).toBe(42); // 12 h × 3,5 L/h
    expect(v.costeRalenti).toBe(58.8); // × 1,40 €
    expect(v.kgCo2Ralenti).toBe(112.56); // × 2,68 kg
    expect(v.kmPorHoraMotor).toBe(20);
    expect(r.dias.map((d) => [d.fecha, d.horasRalenti])).toEqual([["2026-12-01", 4], ["2026-12-02", 4], ["2026-12-03", 4]]);
    expect(r.totales).toMatchObject({ conRalentiMedido: 1, horasRalenti: 12, pctRalenti: 40, litrosRalenti: 42, costeRalenti: 58.8 });
    expect(r.precioPorDefecto).toBe(true);
  });

  it("cada día se valora con el precio de ESE día: subirlo no cambia lo anterior", () => {
    const r = resumenRalenti({ ...base, precios: [{ desde: "2026-01-01", eurLitro: 1 }, { desde: "2026-12-03", eurLitro: 2 }] }, false);
    // 14 L al día: 14 + 14 a 1 € y 14 a 2 €.
    expect(r.dias.map((d) => d.costeRalenti)).toEqual([14, 14, 28]);
    expect(r.totales.costeRalenti).toBe(56);
    expect(r.precioPorDefecto).toBe(false);
  });

  it("los litros por hora del tipo de vehículo mandan sobre los de la empresa", () => {
    const r = resumenRalenti({ ...base, vehiculos: [veh("a", "articulado")], litrosPorTipo: new Map([["articulado", 5]]) }, false);
    expect(r.vehiculos[0]).toMatchObject({ litrosHora: 5, litrosRalenti: 60 });
  });

  it("sin GPS analizado NO hay ralentí ni coste: solo lo real y el indicio", () => {
    const r = resumenRalenti({ ...base, conGps: new Set(), gpsPor: new Map() }, false);
    expect(r.vehiculos[0]).toMatchObject({
      conGps: false, horasMotor: 30, km: 600, kmPorHoraMotor: 20,
      horasRalenti: null, pctRalenti: null, litrosRalenti: null, costeRalenti: null, kgCo2Ralenti: null, fiabilidad: null,
    });
    expect(r.totales).toMatchObject({ conHorasMotor: 1, conRalentiMedido: 0, horasRalenti: 0, costeRalenti: 0, pctRalenti: null, horasMotorFlota: 30 });
  });

  it("un día sin GPS no se cuenta como ralentí confirmado ni baja el porcentaje", () => {
    const r = resumenRalenti({ ...base, gpsPor: new Map([["a", dias.filter((d) => d.fecha !== "2026-12-02")]]) }, false);
    // El tramo del 2 y el del 1→2 tocan el día 2: solo queda bueno el del 3.
    const [v] = r.vehiculos;
    expect(v.tramosOk).toBe(1);
    expect(v.tramosMalos).toBe(2);
    expect(v.horasRalenti).toBe(4);
    expect(v.pctRalenti).toBe(40);
    expect(v.fiabilidad).toBe("media");
    expect(v.horasMotor).toBe(30); // lo real del contador sigue entero
    expect(r.totales.pctRalenti).toBe(40);
  });

  it("un salto imposible del contador no suma horas de motor", () => {
    const malas = [foto("2026-12-01", 1000, 5000), foto("2026-12-02", 1500, 5200), foto("2026-12-03", 1510, 5400)];
    const r = resumenRalenti({ ...base, lecturasPor: new Map([["a", malas]]), conGps: new Set() }, false);
    expect(r.vehiculos[0].horasMotor).toBe(10);
  });

  it("con pocas horas de motor no se da el indicio", () => {
    const pocas = [foto("2026-12-01", 1000, 5000), foto("2026-12-02", 1002, 5010)];
    const r = resumenRalenti({ ...base, lecturasPor: new Map([["a", pocas]]), conGps: new Set() }, false);
    expect(r.vehiculos[0]).toMatchObject({ horasMotor: 2, kmPorHoraMotor: null });
  });

  it("compara con el periodo anterior de la misma duración", () => {
    // 28→30/11: 10 h de motor al día y 8 en marcha → 2 h de ralentí al día.
    const antes = [foto("2026-11-28", 970, 4400, 720), foto("2026-11-29", 980, 4600, 780), foto("2026-11-30", 990, 4800, 840)];
    const gpsAntes = ["2026-11-28", "2026-11-29", "2026-11-30"].map((f) => gps(f, 8));
    const r = resumenRalenti({ ...base, lecturasPor: new Map([["a", [...antes, ...lecturas]]]), gpsPor: new Map([["a", [...gpsAntes, ...dias]]]) });
    expect(r.totales.horasRalenti).toBe(12);
    expect(r.anterior).toMatchObject({ horasRalenti: 6, pctRalenti: 20, litrosRalenti: 21 });
  });
});

describe("configuración", () => {
  it("sin fila, los valores por defecto; con fila, lo guardado y lo que falte por defecto", () => {
    expect(configDeFila(null)).toEqual(CONFIG_POR_DEFECTO);
    expect(configDeFila({ litros_hora: "4.2", objetivo_pct: 12, alerta_1_min: null })).toMatchObject({ litrosHora: 4.2, objetivoPct: 12, alerta1Min: 5, kgCo2Litro: 2.68 });
  });
});
