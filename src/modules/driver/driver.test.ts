import { beforeEach, describe, expect, it } from "vitest";

import { barrerBorradores, caducidadBorrador, claveAlmacen, datosAEnviar, guardarBorrador, leerBorrador, nuevaClaveIdempotencia, puedeEnviar, VIDA_MAXIMA_MS } from "./borrador";
import { decisionesParaEnviar, decisionInicial, presetDe, PRESETS, type Fila } from "./campos";
import { direccion, IDIOMAS_ACTIVOS, idiomaValido, traductor } from "./i18n";

describe("borrador del conductor", () => {
  const memoria = new Map<string, string>();
  beforeEach(() => {
    memoria.clear();
    (globalThis as any).localStorage = {
      getItem: (k: string) => memoria.get(k) ?? null,
      setItem: (k: string, v: string) => void memoria.set(k, v),
      removeItem: (k: string) => void memoria.delete(k),
      key: (i: number) => [...memoria.keys()][i] ?? null,
      get length() { return memoria.size; },
    };
  });

  it("guarda y recupera con la MISMA clave de idempotencia", () => {
    const token = "A".repeat(43);
    const clave = nuevaClaveIdempotencia();
    guardarBorrador(token, { valores: { matricula: "1234ABC" }, clave, fotos: [{ id: 3, nombre: "IMG_0001.jpg" } as any], caducaAtMs: Date.now() + 60_000 });
    const b = leerBorrador(token);
    expect(b?.clave).toBe(clave);
    expect(b?.valores).toEqual({ matricula: "1234ABC" });
    // De las fotos, solo el id: el nombre del fichero no se queda en el móvil.
    expect([...memoria.values()].join("")).not.toContain("IMG_0001");
  });

  it("caduca: a las 24 h o con el enlace, lo que llegue antes; caducado se borra al leer", () => {
    expect(caducidadBorrador(Date.now() + 72 * 3_600_000, 1000)).toBe(1000 + VIDA_MAXIMA_MS);
    expect(caducidadBorrador(5000, 1000)).toBe(5000);
    const token = "D".repeat(43);
    guardarBorrador(token, { valores: { a: 1 }, clave: "k", fotos: [], caducaAtMs: Date.now() - 1 });
    expect(leerBorrador(token)).toBeNull();
    expect(memoria.size).toBe(0);
  });

  it("al abrir se barren los caducados de OTRAS solicitudes, no los vigentes", () => {
    guardarBorrador("E".repeat(43), { valores: {}, clave: "k1", fotos: [], caducaAtMs: Date.now() - 1 });
    guardarBorrador("F".repeat(43), { valores: {}, clave: "k2", fotos: [], caducaAtMs: Date.now() + 60_000 });
    memoria.set("otra-app", "no se toca");
    expect(barrerBorradores()).toBe(1);
    expect(leerBorrador("F".repeat(43))?.clave).toBe("k2");
    expect(memoria.get("otra-app")).toBe("no se toca");
  });

  it("solicitudes distintas no se mezclan", () => {
    guardarBorrador("G".repeat(43), { valores: { matricula: "G" }, clave: "kg", fotos: [], caducaAtMs: Date.now() + 60_000 });
    expect(leerBorrador("H".repeat(43))).toBeNull();
  });

  it("la clave del almacén no lleva el token entero", () => {
    const token = "B".repeat(43);
    expect(claveAlmacen(token)).not.toContain(token);
  });

  it("sin almacenamiento disponible no rompe", () => {
    (globalThis as any).localStorage = { getItem: () => { throw new Error("bloqueado"); }, setItem: () => { throw new Error("x"); } };
    expect(leerBorrador("C".repeat(43))).toBeNull();
    expect(() => guardarBorrador("C".repeat(43), { valores: {}, clave: "k", fotos: [], caducaAtMs: Date.now() + 1 })).not.toThrow();
  });

  it("claves de idempotencia distintas y con el formato que acepta el servidor", () => {
    const a = nuevaClaveIdempotencia();
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
    expect(nuevaClaveIdempotencia()).not.toBe(a);
  });

  it("solo se manda lo pedido y con contenido", () => {
    expect(datosAEnviar(["matricula", "fotos"], { matricula: "X1", mercanciasPeligrosas: "si", observaciones: "" }, [{ id: 1 }])).toEqual({ matricula: "X1", fotos: [1] });
  });

  it("si solo se pide la ubicación, sin ubicación no se puede enviar", () => {
    expect(puedeEnviar(["ubicacion"], {}, [])).toBe(false);
    expect(puedeEnviar(["ubicacion"], { ubicacion: { lat: 1, lng: 2 } }, [])).toBe(true);
    expect(puedeEnviar(["matricula", "observaciones"], {}, [])).toBe(false);
  });
});

describe("idiomas", () => {
  it("cinco activos, el resto cae al inglés", () => {
    expect(IDIOMAS_ACTIVOS).toEqual(["es", "ca", "en", "fr", "pt"]);
    expect(traductor("de")("enviar")).toBe(traductor("en")("enviar"));
  });
  it("sustituye variables", () => {
    expect(traductor("es")("gpsOk", { m: 8 })).toBe("Posición encontrada (±8 m)");
  });
  it("el árabe no se maqueta RTL hasta tener su diccionario", () => {
    expect(direccion("ar")).toBe("ltr");
    expect(direccion("es")).toBe("ltr");
  });
  it("idioma desconocido → castellano", () => {
    expect(idiomaValido("klingon")).toBe("es");
  });
});

describe("revisión en el panel", () => {
  const filas: Fila[] = [
    { campo: "matricula", marca: "discrepancia", actual: "1111AAA", aportado: "2222BBB", tieneColumna: true },
    { campo: "observaciones", marca: "aportado", actual: "", aportado: "x", tieneColumna: false },
    { campo: "vehiculoCargado", marca: "pendiente", actual: "", aportado: "", tieneColumna: false },
  ];

  it("la discrepancia arranca SIN decisión; lo no contestado, descartado", () => {
    expect(filas.map(decisionInicial)).toEqual([null, "aceptar", "descartar"]);
  });

  it("mientras falte una decisión no se puede incorporar", () => {
    const acciones = Object.fromEntries(filas.map((f) => [f.campo, decisionInicial(f)]));
    expect(decisionesParaEnviar(filas, acciones, {})).toBeNull();
    const d = decisionesParaEnviar(filas, { ...acciones, matricula: "corregir" }, { matricula: " 3333CCC " });
    expect(d?.[0]).toEqual({ campo: "matricula", accion: "corregir", valor: "3333CCC", actualVisto: "1111AAA" });
  });

  it("los presets se reconocen; lo demás es personalizada", () => {
    for (const p of PRESETS) if (p.campos) expect(presetDe(p.campos)).toBe(p.id);
    expect(presetDe(["vehiculoCargado"])).toBe("personalizada");
  });
});

describe("foto preparada en el móvil", () => {
  it("reduce a 2000 px sin agrandar y manteniendo la proporción", async () => {
    const { medidasReducidas } = await import("./fotoCliente");
    expect(medidasReducidas(4032, 3024)).toEqual({ ancho: 2000, alto: 1500 });
    expect(medidasReducidas(3024, 4032)).toEqual({ ancho: 1500, alto: 2000 });
    expect(medidasReducidas(800, 600)).toEqual({ ancho: 800, alto: 600 });
  });
  it("reconoce HEIC/HEIF por tipo o por nombre", async () => {
    const { esHeic } = await import("./fotoCliente");
    expect(esHeic("image/heic", "a")).toBe(true);
    expect(esHeic("", "IMG_0001.HEIF")).toBe(true);
    expect(esHeic("image/jpeg", "a.jpg")).toBe(false);
  });
});

import { direccionCorta, textoCoordenadas } from "./direccion";

describe("dirección aproximada de la ubicación", () => {
  it("se queda con las tres primeras partes de la dirección de OpenStreetMap", () => {
    expect(direccionCorta("Autopista de la Mediterrània, Vila-seca, Tarragonès, Tarragona, Catalunya, 43480, España"))
      .toBe("Autopista de la Mediterrània, Vila-seca, Tarragonès");
    expect(direccionCorta("")).toBeNull();
    expect(direccionCorta(undefined)).toBeNull();
  });
  it("coordenadas con cinco decimales", () => {
    expect(textoCoordenadas(41.139131, 1.2186)).toBe("41.13913, 1.21860");
  });
});

import { faltanDeVerdad } from "./borrador";

describe("qué falta de verdad antes de enviar", () => {
  const campos = ["ubicacion", "puntoCarretera", "matricula", "observaciones"];
  it("«algo más» nunca falta, y con GPS tampoco la carretera", () => {
    expect(faltanDeVerdad(campos, { ubicacion: { lat: 41.1, lng: 1.2 } })).toEqual(["matricula"]);
  });
  it("con la ubicación escrita (sin coordenadas), la carretera sí falta", () => {
    expect(faltanDeVerdad(campos, { ubicacion: { lat: null, lng: null, direccion: "Riu Clar" } })).toEqual(["puntoCarretera", "matricula"]);
  });
  it("si solo queda «algo más», no falta nada", () => {
    expect(faltanDeVerdad(campos, { ubicacion: { lat: 41.1, lng: 1.2 }, matricula: "1234ABC" })).toEqual([]);
  });
});

import { porRevisar, resumenDe } from "./resumen";

describe("aviso del conductor en la lista de Assist", () => {
  const r = resumenDe([
    { id: 1, estado: "respondida", atMs: 10 },
    { id: 2, estado: "esperando", atMs: null },
    { id: 3, estado: "otra cosa", atMs: null },
    null,
  ]);
  it("solo entran estados conocidos", () => {
    expect([...r.keys()].sort()).toEqual([1, 2]);
    expect(resumenDe(undefined).size).toBe(0);
  });
  it("cuenta solo las respondidas de la lista que se ve", () => {
    expect(porRevisar([1, 2, 4], r)).toBe(1);
    expect(porRevisar([2], r)).toBe(0);
  });
});
