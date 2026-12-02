import { describe, expect, it } from "vitest";
import {
  contarMarcas, descripcionDelFiltro, detalleCheckpoint, esHabitualDelCheckpoint, filtrarPorMarcas,
  pasosDesdeFilas, semanasParaSerHabitual, textoCheckpoint, type Marcas, type PasoCheckpoint,
} from "./marcasDelRanking";

const paso = (semanas: number, semanasInforme: number, ultima: string | null = "2026-11-28T10:00:00Z"): PasoCheckpoint =>
  ({ semanas, pasadas: semanas, ultima, semanasInforme });

const flota = [
  { vehiculoId: "a", matricula: "1169NNC", numeroUnidad: "1800" },
  { vehiculoId: "b", matricula: "1172NNC", numeroUnidad: "1801" },
  { vehiculoId: "c", matricula: "3417MSK", numeroUnidad: "1710" },
  { vehiculoId: "d", matricula: null, numeroUnidad: null },
];

const marcas: Marcas = {
  seguidos: new Set(["a", "c", "baja"]),
  checkpoint: new Map([["a", paso(10, 12)], ["b", paso(7, 12)], ["c", paso(1, 12)]]),
};

describe("pasar habitualmente por el CheckPoint", () => {
  it("es haber pasado en al menos la mitad de las semanas en que el arco midió", () => {
    expect(esHabitualDelCheckpoint(paso(6, 12))).toBe(true);
    expect(esHabitualDelCheckpoint(paso(5, 12))).toBe(false);
    expect(esHabitualDelCheckpoint(paso(12, 12))).toBe(true);
  });

  it("con semanas impares la mitad se redondea hacia arriba", () => {
    expect(semanasParaSerHabitual(11)).toBe(6);
    expect(esHabitualDelCheckpoint(paso(6, 11))).toBe(true);
    expect(esHabitualDelCheckpoint(paso(5, 11))).toBe(false);
  });

  it("el denominador es lo que midió el arco, no las doce semanas: no penaliza las semanas sin informe", () => {
    // El informe solo llegó 8 de las 12 semanas. Quien pasó 4 pasó la mitad.
    expect(esHabitualDelCheckpoint(paso(4, 8))).toBe(true);
  });

  it("con una sola semana de informe no hay nadie habitual", () => {
    expect(esHabitualDelCheckpoint(paso(1, 1))).toBe(false);
    expect(esHabitualDelCheckpoint(paso(2, 2))).toBe(true);
    expect(esHabitualDelCheckpoint(paso(1, 2))).toBe(false);
    expect(esHabitualDelCheckpoint(paso(2, 3))).toBe(true);
  });

  it("quien no ha pasado no es habitual", () => {
    expect(esHabitualDelCheckpoint(null)).toBe(false);
    expect(esHabitualDelCheckpoint(undefined)).toBe(false);
    expect(esHabitualDelCheckpoint(paso(0, 12))).toBe(false);
    expect(esHabitualDelCheckpoint(paso(3, 0))).toBe(false);
  });
});

describe("lo que se enseña en la celda", () => {
  it("el número va siempre: cuántas de cuántas", () => {
    expect(textoCheckpoint(paso(9, 12))).toBe("9 de 12");
    expect(textoCheckpoint(paso(1, 12))).toBe("1 de 12");
  });

  it("quien no ha pasado no tiene número", () => {
    expect(textoCheckpoint(null)).toBeNull();
    expect(textoCheckpoint(paso(0, 12))).toBeNull();
  });

  it("el título lo cuenta entero, con la última pasada", () => {
    const t = detalleCheckpoint(paso(9, 12, "2026-11-28T10:00:00Z"));
    expect(t).toContain("9 semanas de las 12 semanas en que el arco midió");
    expect(t).toContain("28/11/2026");
    expect(t).toContain("Habitual.");
  });

  it("y dice cuántas veces pasó: «12 de 12» no distingue al que pasa a diario del que pasa los lunes", () => {
    const aDiario = detalleCheckpoint({ semanas: 12, pasadas: 44, ultima: null, semanasInforme: 12 });
    const losLunes = detalleCheckpoint({ semanas: 12, pasadas: 12, ultima: null, semanasInforme: 12 });
    expect(aDiario).toContain(": 44 pasadas.");
    expect(losLunes).toContain(": 12 pasadas.");
    expect(detalleCheckpoint({ semanas: 1, pasadas: 1, ultima: null, semanasInforme: 12 })).toContain(": 1 pasada.");
  });

  it("el título no dice «habitual» de quien no lo es, ni se rompe sin fecha", () => {
    const t = detalleCheckpoint(paso(1, 12, null));
    expect(t).toContain("1 semana de las 12");
    expect(t).not.toContain("Habitual");
    expect(t).not.toContain("Última");
    expect(detalleCheckpoint(paso(1, 12, "no es una fecha"))).not.toContain("Última");
  });

  it("y de quien no ha pasado dice eso", () => {
    expect(detalleCheckpoint(null)).toMatch(/No ha pasado/);
  });
});

describe("filtrar la lista", () => {
  const sin = { q: "", soloSeguimiento: false, soloCheckpoint: false };

  it("sin filtros salen todos, en su orden", () => {
    expect(filtrarPorMarcas(flota, sin, marcas).map((v) => v.vehiculoId)).toEqual(["a", "b", "c", "d"]);
  });

  it("solo los que están en seguimiento", () => {
    expect(filtrarPorMarcas(flota, { ...sin, soloSeguimiento: true }, marcas).map((v) => v.vehiculoId)).toEqual(["a", "c"]);
  });

  it("solo los habituales del arco: haber pasado una vez no basta", () => {
    expect(filtrarPorMarcas(flota, { ...sin, soloCheckpoint: true }, marcas).map((v) => v.vehiculoId)).toEqual(["a", "b"]);
  });

  it("los dos filtros se suman", () => {
    expect(filtrarPorMarcas(flota, { ...sin, soloSeguimiento: true, soloCheckpoint: true }, marcas).map((v) => v.vehiculoId)).toEqual(["a"]);
  });

  it("la búsqueda se suma a los filtros, por matrícula o por unidad", () => {
    expect(filtrarPorMarcas(flota, { ...sin, q: " nnc ", soloSeguimiento: true }, marcas).map((v) => v.vehiculoId)).toEqual(["a"]);
    expect(filtrarPorMarcas(flota, { ...sin, q: "1710" }, marcas).map((v) => v.vehiculoId)).toEqual(["c"]);
    expect(filtrarPorMarcas(flota, { ...sin, q: "zzz" }, marcas)).toEqual([]);
  });

  it("un vehículo sin matrícula ni unidad no rompe la búsqueda", () => {
    expect(filtrarPorMarcas(flota, { ...sin, q: "x" }, marcas)).toEqual([]);
  });
});

describe("contar para los botones", () => {
  it("cuenta solo entre los vehículos de la pantalla: el dado de baja no suma", () => {
    // «baja» está en seguimiento pero no está en la lista.
    expect(contarMarcas(flota, marcas)).toEqual({ seguidos: 2, habituales: 2 });
  });

  it("sin marcas, cero", () => {
    expect(contarMarcas(flota, { seguidos: new Set(), checkpoint: new Map() })).toEqual({ seguidos: 0, habituales: 0 });
  });
});

describe("cómo se nombra lo filtrado", () => {
  it("cada combinación tiene su frase", () => {
    expect(descripcionDelFiltro({ soloSeguimiento: false, soloCheckpoint: false })).toBe("");
    expect(descripcionDelFiltro({ soloSeguimiento: true, soloCheckpoint: false })).toBe("en seguimiento");
    expect(descripcionDelFiltro({ soloSeguimiento: false, soloCheckpoint: true })).toBe("habituales del CheckPoint");
    expect(descripcionDelFiltro({ soloSeguimiento: true, soloCheckpoint: true })).toBe("en seguimiento y habituales del CheckPoint");
  });

  it("con uno solo va en singular", () => {
    expect(descripcionDelFiltro({ soloSeguimiento: false, soloCheckpoint: true }, 1)).toBe("habitual del CheckPoint");
    expect(descripcionDelFiltro({ soloSeguimiento: true, soloCheckpoint: true }, 1)).toBe("en seguimiento y habitual del CheckPoint");
    expect(descripcionDelFiltro({ soloSeguimiento: true, soloCheckpoint: false }, 1)).toBe("en seguimiento");
    expect(descripcionDelFiltro({ soloSeguimiento: false, soloCheckpoint: true }, 0)).toBe("habituales del CheckPoint");
  });
});

describe("leer lo que contesta la base", () => {
  it("convierte las filas", () => {
    const m = pasosDesdeFilas([
      { vehiculo_id: "a", semanas: 9, pasadas: 11, ultima: "2026-11-28T10:00:00+00:00", semanas_informe: 12 },
    ]);
    expect(m.get("a")).toEqual({ semanas: 9, pasadas: 11, ultima: "2026-11-28T10:00:00+00:00", semanasInforme: 12 });
  });

  it("tolera números como texto, que es como llegan algunos", () => {
    const m = pasosDesdeFilas([{ vehiculo_id: "a", semanas: "3", pasadas: "3", ultima: null, semanas_informe: "8" }]);
    expect(m.get("a")).toEqual({ semanas: 3, pasadas: 3, ultima: null, semanasInforme: 8 });
  });

  it("descarta lo que no sirve y nunca enseña más semanas pasadas que medidas", () => {
    const m = pasosDesdeFilas([
      { vehiculo_id: "", semanas: 3, semanas_informe: 8 },
      { vehiculo_id: "cero", semanas: 0, semanas_informe: 8 },
      { vehiculo_id: "roto", semanas: 9, pasadas: 2, semanas_informe: 3 },
      null,
    ]);
    expect([...m.keys()]).toEqual(["roto"]);
    expect(m.get("roto")).toEqual({ semanas: 9, pasadas: 9, ultima: null, semanasInforme: 9 });
  });

  it("si no llega una lista, no hay pasos", () => {
    expect(pasosDesdeFilas(null).size).toBe(0);
    expect(pasosDesdeFilas({ error: "x" }).size).toBe(0);
  });
});
