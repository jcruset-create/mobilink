import { describe, expect, it } from "vitest";

import { comparar, distanciaM, revisarDecisiones } from "./comparar.ts";

const conocidos = {
  ubicacion: { lat: 41.1, lng: 1.2, direccion: "AP-7 km 148" },
  matricula: "6088FRG",
  matriculaRemolque: null,
  nombreConductor: "Ana",
};

describe("comparar", () => {
  it("marca confirmado, aportado, discrepancia y pendiente", () => {
    const filas = comparar(
      ["ubicacion", "matricula", "matriculaRemolque", "nombreConductor", "observaciones", "tipoIncidencia"],
      conocidos,
      {
        ubicacion: { lat: 41.1005, lng: 1.2, precisionM: 8, direccion: null, fuente: "gps" },
        matricula: "6088 frg",
        matriculaRemolque: "R9264BDN",
        nombreConductor: "Pedro",
        observaciones: "rueda trasera",
      },
    );
    const m = Object.fromEntries(filas.map((f) => [f.campo, f.marca]));
    expect(m).toEqual({
      ubicacion: "confirmado",          // a ~55 m
      matricula: "confirmado",
      matriculaRemolque: "aportado",
      nombreConductor: "discrepancia",
      observaciones: "aportado",
      tipoIncidencia: "pendiente",
    });
  });

  it("una ubicación lejos es discrepancia", () => {
    const [f] = comparar(["ubicacion"], conocidos, { ubicacion: { lat: 41.2, lng: 1.2, precisionM: 5, direccion: null, fuente: "gps" } });
    expect(f.marca).toBe("discrepancia");
  });

  it("un campo sin columna en ese sistema nunca discrepa", () => {
    const [f] = comparar(["nombreConductor"], conocidos, { nombreConductor: "Pedro" }, ["ubicacion", "matricula"]);
    expect(f.marca).toBe("aportado");
    expect(f.tieneColumna).toBe(false);
  });

  it("haversine razonable", () => {
    expect(Math.round(distanciaM({ lat: 41, lng: 1 }, { lat: 41.001, lng: 1 }))).toBe(111);
  });
});

describe("revisarDecisiones: no se pisa nada sin decidirlo", () => {
  const datos = { matricula: "1111AAA", nombreConductor: "Pedro", observaciones: "x" };
  const filas = comparar(["matricula", "nombreConductor", "observaciones"], conocidos, datos);

  it("una discrepancia sin decidir bloquea la incorporación", () => {
    const r = revisarDecisiones(filas, conocidos, [{ campo: "observaciones", accion: "aceptar" }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect((r as any).errores.map((e: any) => e.motivo)).toContain("discrepancia_sin_decidir");
  });

  it("si el expediente ha cambiado desde que se abrió la revisión → conflicto", () => {
    const r = revisarDecisiones(filas, { ...conocidos, matricula: "9999ZZZ" }, [
      { campo: "matricula", accion: "aceptar", actualVisto: "6088FRG" },
      { campo: "nombreConductor", accion: "descartar" },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect((r as any).conflicto).toBe(true);
  });

  it("decisiones completas y al día pasan", () => {
    const r = revisarDecisiones(filas, conocidos, [
      { campo: "matricula", accion: "corregir", valor: "6088FRG", actualVisto: "6088FRG" },
      { campo: "nombreConductor", accion: "aceptar", actualVisto: "Ana" },
      { campo: "observaciones", accion: "aceptar" },
    ]);
    expect(r.ok).toBe(true);
  });

  it("no se decide sobre campos que no se pidieron", () => {
    const r = revisarDecisiones(filas, conocidos, [{ campo: "ubicacion", accion: "aceptar" }]);
    expect(r.ok).toBe(false);
  });

  it("corregir exige valor", () => {
    const r = revisarDecisiones(filas, conocidos, [
      { campo: "matricula", accion: "corregir", valor: " ", actualVisto: "6088FRG" },
      { campo: "nombreConductor", accion: "descartar" },
    ]);
    expect(r.ok).toBe(false);
  });
});
