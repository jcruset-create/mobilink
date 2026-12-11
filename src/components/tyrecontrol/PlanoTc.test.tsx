/**
 * F2-1 · Plano de ruedas del panel. El repo no usa React Testing Library (ni
 * jsdom): se prueba la lógica pura y el HTML que pinta `PlanoTc` con
 * `renderToStaticMarkup`, que no necesita navegador.
 */
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PlanoTc } from "./PlanoTc";
import { decorarCaja } from "./CajaRueda";
import {
  COLOR_GOMA, alternar, alternarEje, estadoGoma, etiquetaEje, formatoMm, factorSinSolape, modoPlano, nombreCorto, ordenEnLado, type RuedaPanel,
} from "./ruedasLogica";

const rueda = (codigo: string, eje: number, lado: string, ie: string | null, mm: number | null | "vacia", xy: [number, number] | null = null,
  alerta = false): RuedaPanel => ({
  posicionId: `p-${codigo}`, codigo, nombre: codigo, eje, lado, interiorExterior: ie,
  x: xy?.[0] ?? null, y: xy?.[1] ?? null, w: xy ? 14 : null, h: xy ? 14 : null, montajeActualId: mm === "vacia" ? null : `m-${codigo}`,
  neumatico: mm === "vacia" ? null : { marca: "Goodyear", modelo: "KMAX D", medida: "315/70R22.5", dot: "2423", serie: null, rfid: null, estado: "montado", profActualMm: mm },
  revision: alerta ? { profMm: 6, presionBar: 8, fecha: "2026-12-02", alerta: true, neumaticoAusente: false, noAccesible: false } : null,
});

const TRACTORA = [
  rueda("E1_IZQ", 1, "izq", null, 6.5, [7, 10]), rueda("E1_DER", 1, "der", null, 4, [79, 10]),
  rueda("E2_IZQ_EXT", 2, "izq", "ext", 2.4, [0, 76]), rueda("E2_IZQ_INT", 2, "izq", "int", null, [14, 76]),
  rueda("E2_DER_INT", 2, "der", "int", 7, [72, 76]), rueda("E2_DER_EXT", 2, "der", "ext", "vacia", [86, 76]),
];

const pintar = (props: Partial<Parameters<typeof PlanoTc<RuedaPanel>>[0]>) => renderToStaticMarkup(h(PlanoTc<RuedaPanel>, {
  posiciones: TRACTORA, imagenUrl: "https://img/chasis.png", seleccion: [], onToggle: () => {},
  decorar: (p, on) => decorarCaja(p, on, false), ...props,
}));

describe("color por umbral (los de TC)", () => {
  it("> 5 mm bien, 3–5 vigilar, < 3 cambiar, sin dato o sin neumático: sin datos", () => {
    expect(estadoGoma(rueda("a", 1, "izq", null, 6.5))).toBe("bien");
    expect(estadoGoma(rueda("a", 1, "izq", null, 5))).toBe("vigilar");
    expect(estadoGoma(rueda("a", 1, "izq", null, 3))).toBe("vigilar");
    expect(estadoGoma(rueda("a", 1, "izq", null, 2.9))).toBe("cambiar");
    expect(estadoGoma(rueda("a", 1, "izq", null, null))).toBe("sin_datos");
    expect(estadoGoma(rueda("a", 1, "izq", null, "vacia"))).toBe("sin_datos");
  });
  it("una alerta en la última revisión pasa a «cambiar» aunque la profundidad sea buena", () => {
    expect(estadoGoma(rueda("a", 1, "izq", null, 8, null, true))).toBe("cambiar");
  });
  it("cada caja lleva el color de su estado en el borde, y discontinuo si no hay datos", () => {
    const html = pintar({});
    expect(html).toContain(`border-color:${COLOR_GOMA.bien}`);
    expect(html).toContain(`border-color:${COLOR_GOMA.vigilar}`);
    expect(html).toContain(`border-color:${COLOR_GOMA.cambiar}`);
    expect(html).toContain(`border-color:${COLOR_GOMA.sin_datos}`);
    expect(html.match(/border-dashed/g)?.length).toBe(2); // E2_IZQ_INT (sin mm) y E2_DER_EXT (vacía)
    expect(html).toContain(">6,5<span"); // cifra grande + «mm» pequeño
    expect(html).toContain("E1 IZQ, Goodyear KMAX D, 6,5 mm"); // y entera para el lector de pantalla
    expect(html).toContain(">2,4<span");
  });
});

describe("selección múltiple", () => {
  it("tocar alterna, y se pueden marcar varias", () => {
    let s: string[] = [];
    s = alternar(s, "E1_IZQ");
    s = alternar(s, "E2_IZQ_EXT");
    expect(s).toEqual(["E1_IZQ", "E2_IZQ_EXT"]);
    expect(alternar(s, "E1_IZQ")).toEqual(["E2_IZQ_EXT"]);
  });
  it("el eje entero: añade lo que falte; si ya estaba entero, lo quita", () => {
    const s = alternarEje(["E1_IZQ"], TRACTORA, 2);
    expect(s).toEqual(["E1_IZQ", "E2_IZQ_EXT", "E2_IZQ_INT", "E2_DER_INT", "E2_DER_EXT"]);
    expect(alternarEje(s, TRACTORA, 2)).toEqual(["E1_IZQ"]);
    expect(alternarEje(s, TRACTORA, 9)).toBe(s);
  });
  it("las seleccionadas se pintan pulsadas, con anillo y marca", () => {
    const html = pintar({ seleccion: ["E1_IZQ", "E2_DER_INT"] });
    expect(html.match(/aria-pressed="true"/g)?.length).toBe(2);
    expect(html.match(/aria-pressed="false"/g)?.length).toBe(4);
    expect(html.match(/ring-cyan-400/g)?.length).toBe(2);
    expect(html.match(/✓/g)?.length).toBe(2);
  });
  it("sin onToggle es solo lectura", () => {
    expect(pintar({ onToggle: undefined })).toMatch(/<button[^>]*disabled/);
  });
});

describe("respaldo en rejilla", () => {
  it("calibrado: sobre la imagen, cada caja en su sitio", () => {
    const html = pintar({});
    expect(html).toContain('data-modo="imagen"');
    expect(html).toContain('src="https://img/chasis.png"');
    expect(html).toContain("position:absolute");
  });
  it("sin coordenadas: rejilla por eje, sin imagen", () => {
    const html = pintar({ posiciones: TRACTORA.map((p) => ({ ...p, x: null, y: null })) });
    expect(html).toContain('data-modo="rejilla"');
    expect(html).not.toContain("<img");
  });
  it("forzada (móvil o sin imagen): por eje, con el centro entre los dos lados y de fuera hacia dentro", () => {
    const html = pintar({ modo: "rejilla", centroEje: (e) => h("span", null, `CENTRO-${e}`) });
    expect(html).toContain('data-modo="rejilla"');
    expect(html).not.toContain("position:absolute");
    // Eje 2: IZQ EXT, IZQ INT, centro, DER INT, DER EXT.
    const eje2 = html.slice(html.indexOf('data-eje="2"'));
    const orden = ["E2 IZQ EXT", "E2 IZQ INT", "CENTRO-2", "E2 DER INT", "E2 DER EXT"].map((t) => eje2.indexOf(t));
    expect(orden.every((x) => x >= 0)).toBe(true);
    expect([...orden].sort((a, b) => a - b)).toEqual(orden);
  });
  it("sin calibrar o en pantalla estrecha (< 480 px), por ejes", () => {
    expect(modoPlano({ calibrado: false, posiciones: TRACTORA }, 1200).rejilla).toBe(true);
    expect(modoPlano({ calibrado: true, posiciones: TRACTORA }, 390)).toEqual({ rejilla: true, compacta: true, escala: 1 });
  });
  it("sobre la imagen, las gemelas se encogen lo justo para no pisarse", () => {
    const f = factorSinSolape(TRACTORA);
    expect(f).toBeGreaterThan(0.5);
    expect(f).toBeLessThan(1);
    // Sin gemelas (solo el eje 1, muy separadas) no hace falta encoger.
    expect(factorSinSolape(TRACTORA.slice(0, 2))).toBe(1);
    // Separadas (sin gemelas): sobre la imagen y con la caja completa.
    expect(modoPlano({ calibrado: true, posiciones: TRACTORA.slice(0, 2) }, 720)).toEqual({ rejilla: false, compacta: false, escala: 1 });
    // Gemelas un poco más separadas que las de serie: caben encogidas y compactas.
    const separadas = TRACTORA.map((p) => (p.codigo.includes("EXT") ? { ...p, x: p.x! + (p.lado === "izq" ? -2 : 2) } : p));
    const m = modoPlano({ calibrado: true, posiciones: separadas }, 720);
    expect(m.rejilla).toBe(false);
    expect(m.compacta).toBe(true);
    expect(m.escala).toBeCloseTo(factorSinSolape(separadas));
  });
  it("si encogidas no se leen (gemelas de serie), por ejes", () => {
    expect(modoPlano({ calibrado: true, posiciones: TRACTORA }, 720).rejilla).toBe(true);
  });
});

describe("textos", () => {
  it("nombre corto, orden en el lado, mm y etiquetas de eje", () => {
    expect(nombreCorto(TRACTORA[2])).toBe("E2 IZQ EXT");
    expect(nombreCorto(TRACTORA[1])).toBe("E1 DER");
    expect(ordenEnLado(TRACTORA[2])).toBeLessThan(ordenEnLado(TRACTORA[3]));
    expect(ordenEnLado(TRACTORA[4])).toBeLessThan(ordenEnLado(TRACTORA[5]));
    expect(formatoMm(6.5)).toBe("6,5 mm");
    expect(formatoMm(null)).toBe("— mm");
    expect(etiquetaEje("tractora", 1)).toBe("E1 · dirección");
    expect(etiquetaEje("tractora", 2)).toBe("E2 · motriz");
    expect(etiquetaEje("remolque", 3)).toBe("E3 · remolque");
  });
});
