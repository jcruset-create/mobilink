import { describe, expect, it } from "vitest";

import {
  enmascararTelefono, MAX_FOTOS, normalizarCampos, normalizarMatricula, normalizarTelefono, PRESETS,
  validarRespuesta, valorLegible,
} from "./campos.ts";

describe("normalizarCampos", () => {
  it("se queda solo con los del catálogo, sin repetir y en orden de catálogo", () => {
    expect(normalizarCampos(["fotos", "ubicacion", "coste", "ubicacion", "__proto__"])).toEqual(["ubicacion", "fotos"]);
  });
  it("lo que no es una lista no pide nada", () => {
    expect(normalizarCampos("ubicacion")).toEqual([]);
    expect(normalizarCampos(null)).toEqual([]);
  });
  it("todos los presets son campos válidos", () => {
    for (const lista of Object.values(PRESETS)) expect(normalizarCampos(lista)).toHaveLength(lista.length);
  });
});

describe("matrículas y teléfonos", () => {
  it("normaliza la matrícula a mayúsculas sin separadores", () => {
    expect(normalizarMatricula(" 6088-frg ")).toBe("6088FRG");
    expect(normalizarMatricula("R 9264 BDN")).toBe("R9264BDN");
  });
  it("rechaza lo que no puede ser una matrícula", () => {
    expect(normalizarMatricula("A")).toBeNull();
    expect(normalizarMatricula("<script>")).toBeNull();
    expect(normalizarMatricula(1234)).toBeNull();
  });
  it("teléfono: nueve cifras españolas reciben +34; 00 pasa a +", () => {
    expect(normalizarTelefono("600 11 22 33")).toBe("+34600112233");
    expect(normalizarTelefono("0033612345678")).toBe("+33612345678");
    expect(normalizarTelefono("hola")).toBeNull();
  });
  it("el teléfono tapado no enseña el número entero", () => {
    const t = enmascararTelefono("+34600112233");
    expect(t).not.toContain("600112");
    expect(t.endsWith("233")).toBe(true);
  });
});

describe("validarRespuesta", () => {
  it("ignora lo que no se pidió y no lo guarda", () => {
    const r = validarRespuesta(["matricula"], { matricula: "1234 abc", observaciones: "hola", costes: 99 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.datos).toEqual({ matricula: "1234ABC" });
      expect(r.ignorados.sort()).toEqual(["costes", "observaciones"]);
    }
  });

  it("acepta una ubicación de GPS y redondea", () => {
    const r = validarRespuesta(["ubicacion"], { ubicacion: { lat: 41.1234567891, lng: 1.2345678912, precisionM: 8.4, fuente: "gps" } });
    expect(r.ok && r.datos.ubicacion).toEqual({ lat: 41.123457, lng: 1.234568, precisionM: 8, direccion: null, fuente: "gps" });
  });

  it("rechaza 0,0 y coordenadas imposibles", () => {
    expect(validarRespuesta(["ubicacion"], { ubicacion: { lat: 0, lng: 0 } }).ok).toBe(false);
    expect(validarRespuesta(["ubicacion"], { ubicacion: { lat: 120, lng: 1 } }).ok).toBe(false);
  });

  it("si solo se pide la ubicación, es obligatoria", () => {
    const r = validarRespuesta(["ubicacion"], {});
    expect(r.ok).toBe(false);
  });

  it("acepta una dirección escrita sin GPS", () => {
    const r = validarRespuesta(["ubicacion"], { ubicacion: { direccion: "AP-7 km 148" } });
    expect(r.ok && r.datos.ubicacion).toMatchObject({ direccion: "AP-7 km 148", fuente: "texto", lat: null });
  });

  it("valores cerrados: solo los de la lista", () => {
    expect(validarRespuesta(["tipoIncidencia"], { tipoIncidencia: "pinchazo" }).ok).toBe(true);
    expect(validarRespuesta(["tipoIncidencia"], { tipoIncidencia: "DROP TABLE" }).ok).toBe(false);
    expect(validarRespuesta(["vehiculoCargado"], { vehiculoCargado: "no_se" }).ok).toBe(false);
    expect(validarRespuesta(["puedeCircular"], { puedeCircular: "no_se" }).ok).toBe(true);
  });

  it("las fotos tienen que ser de ESTA solicitud", () => {
    expect(validarRespuesta(["fotos"], { fotos: [1, 2] }, [1, 2, 3]).ok).toBe(true);
    const r = validarRespuesta(["fotos"], { fotos: [1, 99] }, [1, 2]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect((r as any).errores.fotos).toBe("foto_ajena");
  });

  it("no más de MAX_FOTOS", () => {
    const ids = Array.from({ length: MAX_FOTOS + 1 }, (_, i) => i + 1);
    expect(validarRespuesta(["fotos"], { fotos: ids }, ids).ok).toBe(false);
  });

  it("quita caracteres de control y recorta las observaciones", () => {
    const r = validarRespuesta(["observaciones"], { observaciones: "a\u0000b\nc" + "x".repeat(5000) });
    expect(r.ok && r.datos.observaciones!.startsWith("ab\nc")).toBe(true);
    expect(r.ok && r.datos.observaciones!.length).toBe(1000);
  });

  it("una respuesta sin nada no es una respuesta", () => {
    expect(validarRespuesta(["matricula", "observaciones"], {}).ok).toBe(false);
  });
});

describe("valorLegible", () => {
  it("traduce los valores cerrados", () => {
    expect(valorLegible("tipoIncidencia", "pinchazo")).toBe("Pinchazo / rueda");
    expect(valorLegible("ubicacion", { lat: 41.1, lng: 1.2, precisionM: 8, direccion: null, fuente: "gps" })).toContain("GPS ±8 m");
  });
});

describe("campos estructurados nuevos", () => {
  it("punto kilométrico: carretera normalizada, km con coma, sentido opcional", () => {
    const r = validarRespuesta(["puntoCarretera"], { puntoCarretera: { carretera: " ap-7 ", km: "148,25", sentido: "Barcelona" } });
    expect(r.ok && r.datos.puntoCarretera).toEqual({ carretera: "AP-7", km: 148.3, sentido: "Barcelona" });
    expect(validarRespuesta(["puntoCarretera"], { puntoCarretera: { carretera: "AP-7", km: "9999" } }).ok).toBe(false);
    expect(validarRespuesta(["puntoCarretera"], { puntoCarretera: { km: "12" } }).ok).toBe(false);
    expect(valorLegible("puntoCarretera", { carretera: "AP-7", km: 148.3, sentido: "Barcelona" })).toBe("AP-7 · km 148,3 · sentido Barcelona");
  });
  it("tipo de vehículo (lista o texto con «Otro»), rueda y zona peligrosa", () => {
    expect(validarRespuesta(["tipoVehiculo"], { tipoVehiculo: "remolque" }).ok).toBe(true);
    // «Otro»: se guarda lo que escribe el conductor, limpio y con tope.
    const otro = validarRespuesta(["tipoVehiculo"], { tipoVehiculo: "  Grúa\u0007 portacoches " });
    expect(otro.ok && otro.datos.tipoVehiculo).toBe("Grúa portacoches");
    const largo = validarRespuesta(["tipoVehiculo"], { tipoVehiculo: "x".repeat(80) });
    expect(largo.ok && largo.datos.tipoVehiculo?.length).toBe(40);
    expect(validarRespuesta(["tipoVehiculo"], { tipoVehiculo: "   " }).ok).toBe(false);
    expect(validarRespuesta(["tipoVehiculo"], { tipoVehiculo: 5 }).ok).toBe(false);
    // «Heridos» ya no se pide: si llega, se ignora.
    const h = validarRespuesta(["matricula"], { matricula: "1234ABC", heridos: "si" });
    expect(h.ok && h.ignorados).toEqual(["heridos"]);
    expect(validarRespuesta(["ruedaGemela"], { ruedaGemela: "gemela" }).ok).toBe(true);
    expect(validarRespuesta(["zonaPeligrosa"], { zonaPeligrosa: "no_se" }).ok).toBe(true);
  });
});
