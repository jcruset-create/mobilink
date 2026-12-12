/**
 * Catálogo AVL. Lo que se protege aquí no es la tabla del fabricante (eso es
 * suyo) sino lo que hacemos con ella: que no se invente nada, que el signo y
 * las unidades salgan bien y que nadie pueda confundir un odómetro con otro.
 */

import { describe, expect, it } from "vitest";
import {
  definicionOficial,
  identificadoresOficiales,
  identificadoresRevisados,
  interpretar,
  interpretarElementos,
  revision,
} from "./catalogo.ts";
import { ERRATAS_FMC650, FILAS_FMC650 } from "./fmc650.generado.ts";

describe("tabla oficial", () => {
  it("no repite identificadores", () => {
    const ids = FILAS_FMC650.map((f) => f[0]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(1200);
  });

  it("solo lleva identificadores que caben en Codec 8 Extended (2 bytes)", () => {
    for (const id of identificadoresOficiales()) {
      expect(Number.isInteger(id)).toBe(true);
      expect(id).toBeGreaterThan(0);
      expect(id).toBeLessThanOrEqual(0xffff);
    }
  });

  it("aparta, sin corregirla, la fila con un identificador imposible", () => {
    // La página publica «124451» entre el 12450 y el 12452. Casi seguro quiso
    // decir 12451, pero eso lo confirma el fabricante, no nosotros.
    expect(ERRATAS_FMC650.map((e) => e.id)).toEqual([124451]);
    expect(definicionOficial(124451)).toBeNull();
    expect(definicionOficial(12451)).toBeNull();
  });

  it("conserva las erratas del fabricante en vez de arreglarlas en silencio", () => {
    // El «EBS Odometer» se publica en km/h. Si un día lo corrigen, esta prueba
    // avisará de que hay que revisar la nota de INTEGRACION_EBS.md.
    expect(definicionOficial(13412)).toMatchObject({ nombre: "EBS Odometer", unidad: "km/h" });
  });
});

describe("revisiones", () => {
  it("todas apuntan a un identificador que existe en la tabla oficial", () => {
    for (const id of identificadoresRevisados()) expect(definicionOficial(id), `id ${id}`).not.toBeNull();
  });

  it("cada odómetro declara de qué clase es", () => {
    expect(revision(216)?.naturaleza).toBe("odometro_equipo");
    expect(revision(199)?.naturaleza).toBe("odometro_trayecto");
    expect(revision(192)?.naturaleza).toBe("odometro_vehiculo");
    expect(revision(36)?.naturaleza).toBe("odometro_adaptador");
    expect(revision(16)?.naturaleza).toBe("odometro_adaptador");
  });
});

describe("interpretar", () => {
  it("la tensión de alimentación (66) llega en mV y se entrega en V", () => {
    expect(interpretar(66, 27_650, 2)).toMatchObject({ valor: 27.65, unidad: "V", revisado: true, avisos: [] });
  });

  it("la batería interna (67) también llega en mV: corrección de la Fase 0.1", () => {
    expect(interpretar(67, 4_012, 2)).toMatchObject({ valor: 4.012, unidad: "V" });
  });

  it("la corriente de la batería (68) va en mA sin multiplicador", () => {
    expect(interpretar(68, 150, 2)).toMatchObject({ valor: 150, unidad: "mA" });
  });

  it("los odómetros llegan en metros y se entregan en km", () => {
    expect(interpretar(216, 123_456_789, 4)).toMatchObject({ valor: 123_456.789, unidad: "km" });
    expect(interpretar(199, 1_500, 4)).toMatchObject({ valor: 1.5, unidad: "km" });
    expect(interpretar(192, 845_210_300, 4)).toMatchObject({ valor: 845_210.3, unidad: "km" });
  });

  it("aplica el complemento a dos según el tamaño con el que llegó", () => {
    // 70 = temperatura de la placa, con signo, multiplicador oficial 0,1.
    expect(interpretar(70, 0xffce, 2)).toMatchObject({ valor: -5, unidad: "°C" });
    expect(interpretar(70, 251, 2)).toMatchObject({ valor: 25.1 });
  });

  it("marca los factores oficiales que nadie ha revisado", () => {
    expect(interpretar(70, 251, 2).avisos).toContain("factor_oficial_sin_revisar");
    expect(interpretar(66, 1, 2).avisos).not.toContain("factor_oficial_sin_revisar");
  });

  it("no adivina un multiplicador con asterisco", () => {
    // 701 = «BLE Temperature 1», publicado como «0.01*».
    const v = interpretar(701, 2_150, 2);
    expect(v.avisos).toContain("multiplicador_ambiguo");
    expect(v.valor).toBe(2_150);
    expect(v.unidad).toBeNull();
  });

  it("no interpreta un identificador que no está en el catálogo", () => {
    const v = interpretar(64_999, 7, 1);
    expect(v).toMatchObject({ conocido: false, nombre: null, valor: null, crudo: 7 });
    expect(v.avisos).toEqual(["identificador_fuera_del_catalogo"]);
  });

  it("no convierte en número un dato binario", () => {
    const v = interpretar(548, "0201061aff4c00", "x");
    expect(v).toMatchObject({ conocido: true, valor: null, crudo: "0201061aff4c00" });
    expect(v.avisos).toEqual(["dato_no_numerico"]);
  });

  it("no convierte un entero de 8 bytes que llegó como cadena", () => {
    expect(interpretar(216, "18446744073709551615", 8).valor).toBeNull();
  });

  it("avisa cuando el tamaño real no es el publicado, y usa el real", () => {
    const v = interpretar(66, 12_000, 4);
    expect(v.valor).toBe(12);
    expect(v.avisos).toContain("tamano_distinto_del_publicado=2");
  });

  it("nada figura como validado en hardware", () => {
    for (const id of identificadoresOficiales().slice(0, 50)) expect(interpretar(id, 1, 1).validadoEnHardware).toBe(false);
  });
});

describe("interpretarElementos", () => {
  it("recorre todos los grupos y ordena por identificador", () => {
    const v = interpretarElementos({
      "1": { "239": 1, "240": 0 },
      "2": { "66": 27_650 },
      "4": { "216": 1_000 },
      "8": {},
      x: { "548": "00" },
    });
    expect(v.map((e) => e.id)).toEqual([66, 216, 239, 240, 548]);
    expect(v.find((e) => e.id === 239)).toMatchObject({ nombre: "Contacto", valor: 1 });
  });
});
