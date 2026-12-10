/**
 * Nada de TyreControl en las páginas públicas (Fase 0 · PR-0c).
 *
 * Dos capas: el filtro en sí, y que las dos rutas públicas lo usen. La segunda
 * es una comprobación del código fuente porque esas rutas viven dentro de
 * `server/index.ts` y no se pueden montar sueltas.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { esClaveTyreControl, sinDatosTyreControl } from "./publico.ts";

describe("sinDatosTyreControl", () => {
  it("quita las columnas tc* de la asistencia y deja lo demás", () => {
    const fila = {
      id: 1, plate: "1234ABC", status: "finalizada", customerName: "Transportes",
      tcOperacion: "reparacion_neumatico", tcNeumaticoId: "neu-1", tcPosicionCodigo: "E2_IZQ_EXT",
      tcSyncEstado: "SINCRONIZADA", tcOperacionTcId: "op-1", tcIncidenciaId: "inc-1", tcDotEntrante: "2423",
    };
    expect(sinDatosTyreControl(fila)).toEqual({
      id: 1, plate: "1234ABC", status: "finalizada", customerName: "Transportes",
    });
  });

  it("también en objetos anidados y listas", () => {
    expect(sinDatosTyreControl({ a: { tcSyncMotivo: "x", b: 2 }, l: [{ tyreControl: {}, c: 3 }] }))
      .toEqual({ a: { b: 2 }, l: [{ c: 3 }] });
  });

  it("no confunde claves normales que empiezan por «tc» en minúscula", () => {
    expect(esClaveTyreControl("tcp")).toBe(false);
    expect(esClaveTyreControl("tcOperacion")).toBe(true);
    expect(esClaveTyreControl("tyre_control")).toBe(true);
  });

  it("deja pasar valores que no son objetos", () => {
    expect(sinDatosTyreControl(null)).toBeNull();
    expect(sinDatosTyreControl("texto")).toBe("texto");
  });
});

describe("Las rutas públicas aplican el filtro", () => {
  const fuente = readFileSync(new URL("../index.ts", import.meta.url), "utf8");

  function cuerpoDe(ruta: string): string {
    const i = fuente.indexOf(`app.get("${ruta}"`);
    expect(i, `no se encuentra la ruta ${ruta}`).toBeGreaterThan(-1);
    return fuente.slice(i, fuente.indexOf("\napp.", i + 10));
  }

  it.each(["/api/roadside-tracking/:token", "/api/roadside-report/:token"])("%s", (ruta) => {
    const cuerpo = cuerpoDe(ruta);
    expect(cuerpo).toContain("sinDatosTyreControl(normalizeRoadsideAssistanceRow(");
    // Y la asistencia no se manda nunca como fila cruda de la base.
    expect(cuerpo).not.toMatch(/assistance:\s*assistanceResult\.rows\[0\]/);
  });
});
