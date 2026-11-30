import { describe, expect, it } from "vitest";

import { armarInforme, estadoRevisionLegible, horaMadrid, notaBandas, type DetalleFila, type RevisionCabecera } from "./armar.ts";

const cab: RevisionCabecera = {
  id: "r1", fecha: "2026-11-30", hora: "12:37", matricula: "1111ABC", unidad: null, empresa: "Mobilink Tarragona",
  base: "TARRAGONA", configuracion: "2x4 Tractora", km: null, operario: "Jordi Cruset", estado: "completada", observaciones: null,
};
const rueda = (p: Partial<DetalleFila>): DetalleFila => ({
  posicionId: "p", codigo: "E1_DER", nombre: "Eje 1 derecha", orden: 2, caja: { x: 80, y: 16, w: 10, h: 13 },
  neumatico: "NT-1", marca: "Hankook", modelo: "AH51", medida: "385/65R22.5", profundidad: 10, int: null, ext: null,
  presion: 8.5, minimo: 3, aviso: 5, noAccesible: false, ausente: false, observaciones: null, estadoVisual: null, ...p,
});

describe("armarInforme", () => {
  it("ordena por la posición y clasifica cada rueda con su umbral", () => {
    const inf = armarInforme(cab, [
      rueda({ codigo: "E2_DER_INT", nombre: "Eje 2 der. interior", orden: 5, profundidad: 4.5 }),
      rueda({ codigo: "E1_IZQ", nombre: "Eje 1 izquierda", orden: 1, profundidad: 2.5 }),
      rueda({}),
    ], [], 2);
    expect(inf.ruedas.map((r) => r.codigo)).toEqual(["E1_IZQ", "E1_DER", "E2_DER_INT"]);
    expect(inf.ruedas.map((r) => r.estado)).toEqual(["bajo_minimo", "ok", "aviso"]);
    expect(inf.cuenta).toEqual({ ruedas: 3, bajoMinimo: 1, aviso: 1, sinMedir: 0 });
    expect(inf.ruedas[1].marcaModelo).toBe("Hankook AH51");
  });

  it("anota las bandas: una sola, o desgaste irregular por encima del umbral", () => {
    const inf = armarInforme(cab, [
      rueda({ int: 15, ext: 13, profundidad: 13 }),
      rueda({ codigo: "E2", orden: 3, int: 15, ext: null, profundidad: 15 }),
    ], [], 2);
    expect(inf.ruedas[0].observaciones).toBe("Desgaste irregular 2,0 mm");
    expect(inf.ruedas[1].observaciones).toBe("Una banda");
  });

  it("no accesible o sin neumático: sin medir, y se dice", () => {
    const inf = armarInforme(cab, [rueda({ profundidad: null, noAccesible: true })], [], null);
    expect(inf.ruedas[0].estado).toBe("sin_medir");
    expect(inf.ruedas[0].observaciones).toBe("No accesible");
  });

  it("las incidencias, legibles", () => {
    const inf = armarInforme(cab, [], [
      { posicion: "Eje 2 der. interior", gravedad: "leve", estado: "detectada", problemas: ["Desgaste irregular"], accion: "Revisar alineación" },
      { posicion: null, gravedad: null, estado: null, problemas: [], accion: null },
    ], null);
    expect(inf.incidencias).toEqual([
      { posicion: "Eje 2 der. interior", gravedad: "Leve", texto: "Desgaste irregular — Revisar alineación" },
      { posicion: "General del vehículo", gravedad: null, texto: "Incidencia" },
    ]);
  });
});

describe("ayudas", () => {
  it("notaBandas", () => {
    expect(notaBandas(15, 14, 2)).toBeNull();
    expect(notaBandas(15, 12.5, 2)).toBe("Desgaste irregular 2,5 mm");
    expect(notaBandas(15, 12, null)).toBeNull();
  });
  it("estado y hora", () => {
    expect(estadoRevisionLegible("completada")).toBe("Completada");
    expect(estadoRevisionLegible("otra_cosa")).toBe("Otra cosa");
    expect(horaMadrid("2026-11-30T11:37:00Z")).toBe("12:37");
    expect(horaMadrid(null)).toBeNull();
  });
});
