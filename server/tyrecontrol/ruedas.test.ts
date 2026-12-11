/**
 * F2-1 · Fusión del plano de TC con el estado del vehículo, y lista blanca del
 * técnico (D3). Sin base de datos ni red.
 */
import { describe, expect, it } from "vitest";

import type { Plano } from "../otf/neumaticosTcServicio.ts";
import { fusionarPlano, planoParaTecnico, posicionDelPlano, ruedasEncendido, soloGeometria, ultimaProfundidad } from "./ruedas.ts";
import type { EstadoVehiculoTc, PosicionTc } from "./types.ts";

const pos = (id: string, codigo: string, eje: number, lado: string, ie: string | null, xy: [number, number] | null) => ({
  id, codigo, nombre: codigo, eje, lado, interiorExterior: ie,
  x: xy?.[0] ?? null, y: xy?.[1] ?? null, w: xy ? 14 : null, h: xy ? 14 : null, montado: null,
});

const plano = (config: string | null, posiciones: Plano["posiciones"], imagenUrl: string | null = "https://img/chasis.png"): Plano => ({
  tipo: { id: "tipo-1", nombre: "Tractora", config, imagenUrl }, imagenUrl, posiciones,
});

const neum = (marca: string, mm: number | null) => ({
  neumaticoId: `n-${marca}`, marca, modelo: "KMAX D", medida: "315/70R22.5", dot: "2423", numeroSerie: "SER-1", rfid: "E200",
  estado: "montado", profundidadActualMm: mm, reesculturado: false, giradoEnLlanta: false,
});

const estado = (posiciones: Partial<PosicionTc>[]): EstadoVehiculoTc => ({
  vehiculo: {} as EstadoVehiculoTc["vehiculo"], ejes: [],
  posiciones: posiciones.map((p, i) => ({
    posicionId: `p${i}`, codigoPosicion: "", nombre: null, eje: null, lado: null, interiorExterior: null, ordenVisual: i,
    montajeActualId: null, neumatico: null, fechaMontaje: null, kmMontaje: null, ultimaRevision: null, ...p,
  })),
  resumen: { posiciones: 0, montados: 0, alertas: 0, profundidadMinimaMm: null, ultimaRevisionFecha: null },
});

const TRACTORA_4X2 = [
  pos("p0", "E1_IZQ", 1, "izq", null, [7, 10]), pos("p1", "E1_DER", 1, "der", null, [79, 10]),
  pos("p2", "E2_IZQ_EXT", 2, "izq", "ext", [0, 76]), pos("p3", "E2_IZQ_INT", 2, "izq", "int", [14, 76]),
  pos("p4", "E2_DER_INT", 2, "der", "int", [72, 76]), pos("p5", "E2_DER_EXT", 2, "der", "ext", [86, 76]),
];

describe("llave", () => {
  it("TC_RUEDAS solo con «1»", () => {
    expect(ruedasEncendido({})).toBe(false);
    expect(ruedasEncendido({ TC_RUEDAS: "0" })).toBe(false);
    expect(ruedasEncendido({ TC_RUEDAS: " 1 " })).toBe(true);
  });
});

describe("fusionarPlano", () => {
  it("cruza plano y estado por posicionId: geometría de uno, goma del otro", () => {
    const e = estado([
      { posicionId: "p0", montajeActualId: "m-0", neumatico: neum("Goodyear", 6.5),
        ultimaRevision: { fecha: "2026-12-02", profundidadMm: 6.1, ultimaPresionBar: 8.5, estadoVisual: null, alertaGenerada: false,
          noAccesible: false, neumaticoAusente: false, fotoUrl: null } },
      { posicionId: "p3", montajeActualId: "m-3", neumatico: neum("Michelin", 2.4) },
    ]);
    const f = fusionarPlano(plano("2x4", TRACTORA_4X2), e)!;
    expect(f.coordenadas).toBe("tc");
    expect(f.calibrado).toBe(true);
    expect(f.cuadra).toBe(true);
    expect(f.posiciones).toHaveLength(6);
    const e1 = f.posiciones.find((p) => p.codigo === "E1_IZQ")!;
    expect(e1).toMatchObject({ posicionId: "p0", x: 7, y: 10, montajeActualId: "m-0" });
    expect(e1.neumatico).toMatchObject({ marca: "Goodyear", modelo: "KMAX D", dot: "2423", serie: "SER-1", profActualMm: 6.5 });
    // Las dos profundidades, separadas: la de TC y la de la revisión.
    expect(e1.revision).toMatchObject({ profMm: 6.1, presionBar: 8.5, fecha: "2026-12-02" });
    expect(f.posiciones.find((p) => p.codigo === "E2_IZQ_INT")!.neumatico!.marca).toBe("Michelin");
    // Una posición sin montaje sale vacía, no desaparece.
    expect(f.posiciones.find((p) => p.codigo === "E1_DER")).toMatchObject({ neumatico: null, montajeActualId: null });
  });

  it("sin coordenadas en TC toma las de la configuración por código, y sin imagen no está calibrado", () => {
    const sinCoords = TRACTORA_4X2.map((p) => ({ ...p, x: null, y: null, w: null, h: null }));
    const f = fusionarPlano(plano("2x4", sinCoords, null), estado([]))!;
    expect(f.coordenadas).toBe("configuracion");
    expect(f.calibrado).toBe(false);
    expect(f.posiciones.every((p) => p.x != null && p.y != null)).toBe(true);
    expect(f.posiciones[0].posicionId).toBe("p0"); // sigue siendo la posición de TC
  });

  it("un tipo sin posiciones en TC da el plano geométrico de la configuración, sin goma ni ids", () => {
    const f = fusionarPlano(plano("2x2x2", []), null)!;
    expect(f.posiciones.map((p) => p.codigo)).toEqual(["E1_IZQ", "E1_DER", "E2_IZQ", "E2_DER", "E3_IZQ", "E3_DER"]);
    expect(f.posiciones.every((p) => p.posicionId === null && p.neumatico === null)).toBe(true);
    expect(f.coordenadas).toBe("configuracion");
  });

  it("avisa si el plano no cuadra con la configuración", () => {
    const f = fusionarPlano(plano("2x2", TRACTORA_4X2), null)!;
    expect(f.cuadra).toBe(false);
    expect(f.sobran).toContain("E2_IZQ_EXT");
    expect(f.faltan).toContain("E2_IZQ");
  });

  it("sin plano ni configuración no hay nada que pintar", () => {
    expect(fusionarPlano(plano(null, []), null)).toBeNull();
    expect(fusionarPlano(null, null)).toBeNull();
  });

  it("si no llega el plano, usa las posiciones del estado (sin coordenadas)", () => {
    const f = fusionarPlano(null, estado([{ posicionId: "p0", codigoPosicion: "E1_IZQ", eje: 1, lado: "izq" }]))!;
    expect(f.posiciones[0]).toMatchObject({ codigo: "E1_IZQ", x: null });
    expect(f.calibrado).toBe(false);
  });

  it("soloGeometria quita la goma y los ids de TC", () => {
    const f = fusionarPlano(plano("2x4", TRACTORA_4X2), estado([{ posicionId: "p0", montajeActualId: "m-0", neumatico: neum("Goodyear", 6) }]));
    const g = soloGeometria(f)!;
    expect(g.posiciones.every((p) => p.posicionId === null && p.montajeActualId === null && p.neumatico === null && p.revision === null)).toBe(true);
    expect(g.posiciones[0].x).toBe(7);
  });
});

describe("vista del técnico (D3)", () => {
  const f = fusionarPlano(plano("2x4", TRACTORA_4X2), estado([
    { posicionId: "p0", montajeActualId: "m-0", neumatico: neum("Goodyear", 6.5),
      ultimaRevision: { fecha: "2026-12-02", profundidadMm: 6.1, ultimaPresionBar: 8.5, estadoVisual: "bien", alertaGenerada: true,
        noAccesible: false, neumaticoAusente: false, fotoUrl: "https://foto" } },
    { posicionId: "p1", montajeActualId: "m-1", neumatico: neum("Bridgestone", null),
      ultimaRevision: { fecha: "2026-11-20", profundidadMm: 4.2, ultimaPresionBar: 9, estadoVisual: null, alertaGenerada: false,
        noAccesible: false, neumaticoAusente: false, fotoUrl: null } },
  ]));

  it("solo los campos de la lista blanca, ni uno más", () => {
    const t = planoParaTecnico(f, true)!;
    expect(Object.keys(t).sort()).toEqual(["calibrado", "cuadra", "imagenUrl", "posiciones"]);
    const p = t.posiciones[0];
    expect(Object.keys(p).sort()).toEqual(["codigo", "eje", "h", "interiorExterior", "lado", "neumatico", "ultimaProfundidad", "w", "x", "y"]);
    expect(Object.keys(p.neumatico!).sort()).toEqual(["dot", "identificacion", "marca", "medida", "modelo"]);
    expect(p.neumatico!.identificacion).toEqual({ serie: "SER-1", rfid: "E200" });
    // Nada de presión, alertas, fotos, estados, ids de TC ni empresa, en ningún nivel.
    const texto = JSON.stringify(t);
    for (const prohibido of ["presion", "alerta", "foto", "montaje", "posicionId", "empresa", "estado", "revision\":", "8.5"]) {
      expect(texto).not.toContain(prohibido);
    }
  });

  it("la última profundidad dice de dónde sale: TC si la hay, si no la revisión", () => {
    const t = planoParaTecnico(f, true)!;
    expect(t.posiciones.find((p) => p.codigo === "E1_IZQ")!.ultimaProfundidad).toEqual({ mm: 6.5, origen: "tc", fecha: null });
    expect(t.posiciones.find((p) => p.codigo === "E1_DER")!.ultimaProfundidad).toEqual({ mm: 4.2, origen: "revision", fecha: "2026-11-20" });
    expect(t.posiciones.find((p) => p.codigo === "E2_IZQ_EXT")!.ultimaProfundidad).toBeNull();
  });

  it("sin neumático montado no se da la profundidad de una revisión antigua", () => {
    expect(ultimaProfundidad({ ...f!.posiciones[0], neumatico: null })).toBeNull();
  });

  it("restringido: geometría sin goma", () => {
    const t = planoParaTecnico(f, false)!;
    expect(t.posiciones).toHaveLength(6);
    expect(t.posiciones.every((p) => p.neumatico === null && p.ultimaProfundidad === null)).toBe(true);
  });
});

describe("posicionDelPlano: el código tiene que existir TAL CUAL en el plano", () => {
  const f = fusionarPlano(plano("2x4", TRACTORA_4X2), estado([{ posicionId: "p0", montajeActualId: "m-0", neumatico: neum("Goodyear", 6) }]))!;

  it("encuentra la posición solo con trim y mayúsculas", () => {
    expect(posicionDelPlano(f, "E1_IZQ")).toMatchObject({ posicionId: "p0", montajeActualId: "m-0", neumaticoId: "n-Goodyear" });
    expect(posicionDelPlano(f, "  e1_izq ")).toMatchObject({ posicionId: "p0" });
  });

  it("no convierte E1IZQ ni E1-IZQ ni «E1 IZQ» en E1_IZQ", () => {
    for (const c of ["E1IZQ", "E1-IZQ", "E1 IZQ", "E1_IZQ_", "", null, undefined, 7]) expect(posicionDelPlano(f, c)).toBeNull();
  });

  it("una posición generada por la configuración (sin id de TC) no cuenta; sin plano, nada", () => {
    const generado = fusionarPlano(plano("2x4", []), null);
    expect(generado?.posiciones.length).toBeGreaterThan(0);
    expect(posicionDelPlano(generado, generado!.posiciones[0].codigo)).toBeNull();
    expect(posicionDelPlano(null, "E1_IZQ")).toBeNull();
  });

  it("neumaticoId acompaña al montaje y se quita en la vista solo geométrica", () => {
    expect(f.posiciones.find((p) => p.codigo === "E1_DER")).toMatchObject({ montajeActualId: null, neumaticoId: null });
    expect(soloGeometria(f)!.posiciones.every((p) => p.neumaticoId === null)).toBe(true);
  });
});
