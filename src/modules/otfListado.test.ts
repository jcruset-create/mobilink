import { describe, expect, it } from "vitest";

import { agruparPorDia, coincideBusqueda, tituloDia } from "./otfListado";

const AHORA = new Date(2026, 11, 12, 10, 0).getTime();
const dia = (d: number, h = 9) => new Date(2026, 11, d, h, 0).getTime();

describe("listado de OTF", () => {
  it("busca por cliente, ubicación y operario sin importar acentos ni mayúsculas", () => {
    const o = { id: 1, clientName: "Bertschi", baseName: "Parking Inflamables Riu Clar", assignedTechName: "David Martínez" };
    expect(coincideBusqueda(o, "bert")).toBe(true);
    expect(coincideBusqueda(o, "riu clar")).toBe(true);
    expect(coincideBusqueda(o, "martinez")).toBe(true);
    expect(coincideBusqueda(o, "transportes")).toBe(false);
    expect(coincideBusqueda(o, "  ")).toBe(true);
  });

  it("busca la matrícula sin espacios ni guiones cuando la lista la trae", () => {
    const o = { id: 1, clientName: "X", matriculas: ["2427MLK"] };
    expect(coincideBusqueda(o, "2427 mlk")).toBe(true);
    expect(coincideBusqueda(o, "2427-MLK")).toBe(true);
    expect(coincideBusqueda({ id: 2, clientName: "X" }, "2427")).toBe(false);
  });

  it("títulos de día: hoy, mañana y el resto con mayúscula", () => {
    expect(tituloDia(dia(12), AHORA)).toBe("Hoy · sábado, 12 de diciembre");
    expect(tituloDia(dia(13), AHORA)).toBe("Mañana · domingo, 13 de diciembre");
    expect(tituloDia(dia(15), AHORA)).toBe("Martes, 15 de diciembre");
  });

  it("agrupa por día respetando el orden y deja «Sin fecha» aparte", () => {
    const lista = [
      { id: 1, fechaProgramadaMs: dia(12, 8) },
      { id: 2, fechaProgramadaMs: dia(12, 17) },
      { id: 3, fechaProgramadaMs: dia(14) },
      { id: 4, fechaProgramadaMs: null },
    ];
    const g = agruparPorDia(lista, "programadas", AHORA);
    expect(g.map((x) => [x.titulo, x.otf.map((o) => o.id)])).toEqual([
      ["Hoy · sábado, 12 de diciembre", [1, 2]],
      ["Lunes, 14 de diciembre", [3]],
      ["Sin fecha", [4]],
    ]);
  });
});
