import { describe, expect, it } from "vitest";

import { ETIQUETAS, ORDEN_ETIQUETAS, alineacionesDe, etiquetasDe } from "./etiquetasIntervencion";

const srv = (...c: string[]) => c.map((servicio) => ({ servicio }));
const op = (tipo_operacion: string, extra: { is_anulada?: boolean; km_vehiculo?: number } = {}) => ({ tipo_operacion, ...extra });

describe("etiquetas de una intervención", () => {
  it("una intervención lleva todas las que tenga (7774HCH, 26/10/2026)", () => {
    expect(etiquetasDe({ servicios: srv("alineacion_standard", "desmontar_montar_cubierta", "equilibrado", "quitar_poner_rueda", "valvulas") }))
      .toEqual(["neumaticos", "equilibrado", "alineacion"]);
  });

  it("salen de las operaciones de la tablet, no solo de los servicios", () => {
    expect(etiquetasDe({ ops_etiqueta: [op("montaje"), op("alineacion")] })).toEqual(["neumaticos", "alineacion"]);
    expect(etiquetasDe({ ops_etiqueta: [op("reparacion")] })).toEqual(["pinchazo"]);
  });

  it("una operación anulada no cuenta", () => {
    expect(etiquetasDe({ ops_etiqueta: [op("alineacion", { is_anulada: true })] })).toEqual([]);
  });

  it("el tacógrafo, por su servicio o por el tipo de la intervención", () => {
    expect(etiquetasDe({ tipo_principal: "tacografo" })).toEqual(["tacografo"]);
    expect(etiquetasDe({ servicios: srv("revision_tacografo") })).toEqual(["tacografo"]);
  });

  it("sin nada dentro, sin etiquetas", () => {
    expect(etiquetasDe({})).toEqual([]);
    expect(etiquetasDe({ servicios: srv("km_recorridos") })).toEqual([]);
  });
});

describe("las alineaciones de un vehículo (9075KCY)", () => {
  const ivs = [
    { id: "a", fecha: "2026-10-13", numero: "B2_26 / 4941", mecanico_km: 413842, servicios: srv("alineacion_standard") },
    { id: "x", fecha: "2026-11-02", numero: "OP-1", servicios: srv("equilibrado") },
    { id: "b", fecha: "2026-10-22", numero: "B2_26 / 5099", mecanico_km: 414239, servicios: srv("alineacion_standard") },
    { id: "c", fecha: "2026-12-01", numero: "OP-2", ops_etiqueta: [op("alineacion", { km_vehiculo: 415100 }), op("montaje", { km_vehiculo: 415100 })] },
  ];

  it("la más reciente primero, con su tipo, sus km y lo demás que se hizo", () => {
    const a = alineacionesDe(ivs);
    expect(a.map((x) => x.intervencion.id)).toEqual(["c", "b", "a"]);
    expect(a[0]).toMatchObject({ tipo: null, km: 415100, ademas: ["neumaticos"] });
    expect(a[1]).toMatchObject({ tipo: "standard", km: 414239, ademas: [] });
  });

  it("la compleja se reconoce", () => {
    expect(alineacionesDe([{ id: "z", fecha: "2026-12-02", servicios: srv("alineacion_compleja") }])[0].tipo).toBe("compleja");
  });
});

describe("la regla de la base es la misma", () => {
  // tc_intervenciones_por_etiqueta filtra el listado: tiene que mirar los mismos códigos.
  // Con import.meta.glob y no node:fs: bajo src/ el tsconfig es el del navegador (ver supabaseCliente.test.ts).
  const sql = Object.values(import.meta.glob("/supabase/migrations/tyrecontrol_etiquetas_intervencion.sql", {
    query: "?raw", import: "default", eager: true,
  }) as Record<string, string>)[0] ?? "";
  it("encuentra la migración", () => expect(sql).toContain("tc_intervenciones_por_etiqueta"));
  for (const e of ORDEN_ETIQUETAS) {
    it(`«${e}» tiene sus códigos en tc_intervenciones_por_etiqueta`, () => {
      const rama = sql.slice(sql.indexOf(`when '${e}' then`));
      const hasta = rama.indexOf("\n     when ", 10);
      const cuerpo = hasta > 0 ? rama.slice(0, hasta) : rama.slice(0, rama.indexOf("else false"));
      for (const c of [...ETIQUETAS[e].servicios, ...ETIQUETAS[e].operaciones]) expect(cuerpo).toContain(`'${c}'`);
      if (ETIQUETAS[e].tipoPrincipal) expect(cuerpo).toContain(`tipo_principal = '${ETIQUETAS[e].tipoPrincipal}'`);
    });
  }
});
