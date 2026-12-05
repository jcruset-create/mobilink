import { beforeEach, describe, expect, it } from "vitest";

import { claveAlmacen, datosAEnviar, guardarBorrador, leerBorrador, nuevaClaveIdempotencia, puedeEnviar } from "./borrador";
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
    };
  });

  it("guarda y recupera con la MISMA clave de idempotencia", () => {
    const token = "A".repeat(43);
    const clave = nuevaClaveIdempotencia();
    guardarBorrador(token, { valores: { matricula: "1234ABC" }, clave, fotos: [{ id: 3, nombre: "a.jpg" }] });
    const b = leerBorrador(token);
    expect(b?.clave).toBe(clave);
    expect(b?.valores).toEqual({ matricula: "1234ABC" });
  });

  it("la clave del almacén no lleva el token entero", () => {
    const token = "B".repeat(43);
    expect(claveAlmacen(token)).not.toContain(token);
  });

  it("sin almacenamiento disponible no rompe", () => {
    (globalThis as any).localStorage = { getItem: () => { throw new Error("bloqueado"); }, setItem: () => { throw new Error("x"); } };
    expect(leerBorrador("C".repeat(43))).toBeNull();
    expect(() => guardarBorrador("C".repeat(43), { valores: {}, clave: "k", fotos: [] })).not.toThrow();
  });

  it("claves de idempotencia distintas y con el formato que acepta el servidor", () => {
    const a = nuevaClaveIdempotencia();
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
    expect(nuevaClaveIdempotencia()).not.toBe(a);
  });

  it("solo se manda lo pedido y con contenido", () => {
    expect(datosAEnviar(["matricula", "fotos"], { matricula: "X1", heridos: "si", observaciones: "" }, [{ id: 1 }])).toEqual({ matricula: "X1", fotos: [1] });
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
    { campo: "heridos", marca: "pendiente", actual: "", aportado: "", tieneColumna: false },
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
    expect(presetDe(["heridos"])).toBe("personalizada");
  });
});
