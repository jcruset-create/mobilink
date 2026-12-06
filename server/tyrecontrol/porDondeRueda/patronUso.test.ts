import { describe, expect, it } from "vitest";

import { patronUso } from "./patronUso.ts";

describe("patrón de uso de la flota marcada", () => {
  it("pasa las horas UTC a la hora y el día de la semana de Madrid", () => {
    // Miércoles 02/12/2026: 06:00 UTC son las 07:00 de Madrid; 13:00 UTC, las 14:00.
    const p = patronUso([{ fecha: "2026-12-02", estado: "ok", mov_por_hora: { "2026-12-02T06": 3600, "2026-12-02T13": 1800 } }], [], "Europe/Madrid");
    expect(p.porHora[7]).toBe(1);
    expect(p.porHora[14]).toBe(0.5);
    expect(p.porDiaSemana).toEqual([0, 0, 1.5, 0, 0, 0, 0]);
  });

  it("de domingo a lunes a medianoche, cada hora va a su día", () => {
    // 22:30 UTC del domingo 06/12 son las 23:30 del domingo; 23:30 UTC, las 00:30 del lunes.
    const p = patronUso([{ fecha: "2026-12-06", estado: "ok", mov_por_hora: { "2026-12-06T22": 3600, "2026-12-06T23": 3600 } }], [], "Europe/Madrid");
    expect(p.porDiaSemana[6]).toBe(1);
    expect(p.porDiaSemana[0]).toBe(1);
  });

  it("las carreteras con más km, juntando todos los días y vehículos; sin referencia no cuentan", () => {
    const fila = (ref: string, tipo: string, km: number) => ({ vehiculo_id: "v", fecha: "2026-12-01", tipo: tipo as never, ref, km, segundos: 0 });
    const p = patronUso([], [fila("C-32", "autopista", 100), fila("AP-7", "autopista", 150), fila("C-32", "autopista", 80), fila("", "urbana", 999)], "Europe/Madrid", 2);
    expect(p.carreteras).toEqual([{ ref: "C-32", tipo: "autopista", km: 180 }, { ref: "AP-7", tipo: "autopista", km: 150 }]);
  });
});
