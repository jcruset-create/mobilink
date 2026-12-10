import { describe, expect, it } from "vitest";

import {
  historialAsistenciasEncendido, paginacion, presentarFila, ubicacionResumida, type FilaHistorial,
} from "./historialAsistencias.ts";

describe("historial de asistencias · llaves", () => {
  it("hacen falta las dos", () => {
    expect(historialAsistenciasEncendido({})).toBe(false);
    expect(historialAsistenciasEncendido({ TC_HISTORIAL_ASISTENCIAS: "1" })).toBe(false);
    expect(historialAsistenciasEncendido({ TC_VINCULO_EMPRESA: "1" })).toBe(false);
    expect(historialAsistenciasEncendido({ TC_VINCULO_EMPRESA: "1", TC_HISTORIAL_ASISTENCIAS: "true" })).toBe(false);
    expect(historialAsistenciasEncendido({ TC_VINCULO_EMPRESA: "1", TC_HISTORIAL_ASISTENCIAS: " 1 " })).toBe(true);
  });
});

describe("paginacion", () => {
  it("por defecto 1 y 20; con tope de 50", () => {
    expect(paginacion({})).toEqual({ pagina: 1, porPagina: 20 });
    expect(paginacion({ pagina: "3", porPagina: "10" })).toEqual({ pagina: 3, porPagina: 10 });
    expect(paginacion({ pagina: "-2", porPagina: "500" })).toEqual({ pagina: 1, porPagina: 50 });
    expect(paginacion({ pagina: "abc", porPagina: "0" })).toEqual({ pagina: 1, porPagina: 20 });
    expect(paginacion({ pagina: "2.7" })).toEqual({ pagina: 2, porPagina: 20 });
  });
});

describe("ubicacionResumida", () => {
  it("se queda con la localidad, sin calle, número ni código postal", () => {
    expect(ubicacionResumida("Calle Mayor 3, 43001 Tarragona, España")).toBe("Tarragona");
    expect(ubicacionResumida("Carrer de Pere Martell, 12, 43005 Tarragona, Spain")).toBe("Tarragona");
    expect(ubicacionResumida("AP-7 km 245, Vilafranca del Penedès, Barcelona")).toBe("Vilafranca del Penedès, Barcelona");
    expect(ubicacionResumida("Polígono Riu Clar, Calle Hierro 5, Tarragona, Tarragona")).toBe("Tarragona");
  });
  it("sin comas no se puede separar la calle: null, nunca la dirección exacta", () => {
    expect(ubicacionResumida("Calle Mayor 3 Tarragona")).toBeNull();
    expect(ubicacionResumida("")).toBeNull();
    expect(ubicacionResumida(null)).toBeNull();
  });
});

describe("presentarFila", () => {
  const fila: FilaHistorial = {
    assistance_id: 7, rol: "remolque", estado_vinculo: "VINCULADO_OFICINA", matricula: "R1234BBB",
    created_at_ms: "1700000000000", finished_at_ms: null, status: "llegada_taller", tipo: "asistencia",
    address: "Calle Mayor 3, 43001 Tarragona, España", lugar: null, taller: "Taller Uno", taller_id: 3,
    descripcion_averia: "Pinchazo eje 2", trabajos: "x".repeat(800),
  };
  it("solo los campos permitidos, con la ubicación resumida", () => {
    const p = presentarFila(fila, false);
    expect(Object.keys(p).sort()).toEqual([
      "asistenciaId", "descripcion", "enlaceAssist", "estado", "estadoVinculo", "fechaMs", "finalizadaMs",
      "rol", "taller", "tipoServicio", "trabajos", "ubicacion",
    ]);
    expect(p).toMatchObject({ asistenciaId: 7, fechaMs: 1700000000000, rol: "remolque", ubicacion: "Tarragona", enlaceAssist: null });
    expect(p.trabajos!.length).toBe(500);
  });
  it("del lugar conocido, solo la localidad de su dirección; el enlace solo si se puede ver en Assist", () => {
    const p = presentarFila({ ...fila, lugar: "Av. de la Pau 2, 43204 Reus, Tarragona" }, true);
    expect(p.ubicacion).toBe("Reus, Tarragona");
    expect(p.enlaceAssist).toBe("/vehiculo?plate=R1234BBB");
  });
});
