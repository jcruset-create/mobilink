/**
 * Reglas de alcance de la resolución de vehículos (Fase 0 · PR-0c).
 *
 *  · Cliente mapeado → solo su empresa, pregunte quien pregunte.
 *  · Sin mapeo → coincidencia en toda la base SOLO para personal interno y
 *    procesos del sistema, y nunca con TC_RESOLUCION_ESTRICTA=true.
 *  · Usuario con taller fijo → nunca coincidencia.
 *  · Sin alcance → nada.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let mapeo: { tcEmpresaId: string; activo: boolean } | null = null;
let llamadas: string[] = [];

vi.mock("./empresas.ts", () => ({
  empresaDeCliente: async () => mapeo,
}));
vi.mock("./vehiculos.ts", () => ({
  resolverVehiculo: async () => {
    llamadas.push("toda-la-base");
    return { estado: "FOUND", vehiculo: { tcVehicleId: "v-otra", empresaId: "emp-otra" }, origenEmpresa: "unica" };
  },
  resolverVehiculoDeCliente: async () => {
    llamadas.push("por-mapeo");
    return { estado: "FOUND", vehiculo: { tcVehicleId: "v-suya", empresaId: "emp-suya" }, origenEmpresa: "mapping" };
  },
}));
vi.mock("../db.ts", () => ({ default: { query: async () => ({ rows: [] }) } }));

const c = await import("./contextoVehiculo.ts");

const INTERNO = { tipo: "interno" } as const;
const SISTEMA = { tipo: "sistema" } as const;
const TALLER = { tipo: "taller", tallerId: 7 } as const;
const NINGUNO = { tipo: "ninguno" } as const;

beforeEach(() => { mapeo = null; llamadas = []; });
afterEach(() => { delete process.env.TC_RESOLUCION_ESTRICTA; });

describe("alcanceDePanel (detrás de requireSupervisorRole)", () => {
  it("solo el taller fijo restringe; admin, supervisor sin taller y vía antigua siguen como hoy", () => {
    expect(c.alcanceDePanel({ esAdmin: true, tallerId: 3 })).toEqual({ tipo: "interno" });
    expect(c.alcanceDePanel({ esAdmin: false, tallerId: 3 })).toEqual({ tipo: "taller", tallerId: 3 });
    // Supervisor con sesión pero sin fila en assist_panel_users (hoy, todos menos los superadmin).
    expect(c.alcanceDePanel({ esAdmin: false, tallerId: null })).toEqual({ tipo: "interno" });
    // Vía antigua del panel (x-admin-token, sin sesión de Supabase): getAssistPanelUser da null.
    expect(c.alcanceDePanel(null)).toEqual({ tipo: "interno" });
  });
});

describe("Cliente mapeado: solo su empresa", () => {
  it.each([INTERNO, SISTEMA, TALLER])("alcance %o → por mapeo, nunca toda la base", async (alcance) => {
    mapeo = { tcEmpresaId: "emp-suya", activo: true };
    const r = await c.resolverEnContexto({ plate: "1234ABC", clienteId: 5, alcance });
    expect(r).toMatchObject({ estado: "FOUND", origenEmpresa: "mapping" });
    expect(llamadas).toEqual(["por-mapeo"]);
  });

  it("también con la llave estricta", async () => {
    process.env.TC_RESOLUCION_ESTRICTA = "true";
    mapeo = { tcEmpresaId: "emp-suya", activo: true };
    expect(await c.resolverEnContexto({ plate: "1234ABC", clienteId: 5, alcance: TALLER }))
      .toMatchObject({ estado: "FOUND" });
  });
});

describe("Cliente SIN mapeo", () => {
  it("personal interno y sistema: coincidencia, como hasta ahora (llave apagada)", async () => {
    for (const alcance of [INTERNO, SISTEMA]) {
      llamadas = [];
      const r = await c.resolverEnContexto({ plate: "1234ABC", clienteId: 5, alcance });
      expect(r).toMatchObject({ estado: "FOUND", origenEmpresa: "unica" });
      expect(llamadas).toEqual(["toda-la-base"]);
    }
  });

  it("usuario con taller fijo: NUNCA busca en otras empresas", async () => {
    const r = await c.resolverEnContexto({ plate: "1234ABC", clienteId: 5, alcance: TALLER });
    expect(r).toEqual({ estado: "SIN_MAPEO", motivo: c.MOTIVO_SIN_MAPEO });
    expect(llamadas).toEqual([]);
  });

  it("con TC_RESOLUCION_ESTRICTA=true no hay coincidencia para nadie", async () => {
    process.env.TC_RESOLUCION_ESTRICTA = "true";
    for (const alcance of [INTERNO, SISTEMA, TALLER]) {
      expect(await c.resolverEnContexto({ plate: "1234ABC", clienteId: 5, alcance }))
        .toMatchObject({ estado: "SIN_MAPEO" });
    }
    expect(llamadas).toEqual([]);
  });

  it("un mapeo desactivado cuenta como sin mapeo (y no se salta el alcance)", async () => {
    mapeo = { tcEmpresaId: "emp-suya", activo: false };
    expect(await c.resolverEnContexto({ plate: "1234ABC", clienteId: 5, alcance: TALLER }))
      .toMatchObject({ estado: "SIN_MAPEO" });
    expect(llamadas).toEqual([]);
  });

  it("sin cliente es lo mismo que sin mapeo", async () => {
    expect(await c.resolverEnContexto({ plate: "1234ABC", clienteId: null, alcance: TALLER }))
      .toMatchObject({ estado: "SIN_MAPEO" });
  });
});

describe("Sin alcance", () => {
  it("no consulta nada", async () => {
    mapeo = { tcEmpresaId: "emp-suya", activo: true };
    expect(await c.resolverEnContexto({ plate: "1234ABC", clienteId: 5, alcance: NINGUNO }))
      .toEqual({ estado: "NOT_FOUND" });
    expect(llamadas).toEqual([]);
  });
});

describe("puedeVerAsistencia", () => {
  const ctx = (tallerId: number | null) =>
    ({ assistanceId: 1, plate: "1234ABC", plateRemolque: null, clienteId: 5, tallerId });

  it("interno y sistema ven todas; el taller solo las suyas; ninguno, ninguna", () => {
    expect(c.puedeVerAsistencia(INTERNO, ctx(null))).toBe(true);
    expect(c.puedeVerAsistencia(SISTEMA, ctx(3))).toBe(true);
    expect(c.puedeVerAsistencia(TALLER, ctx(7))).toBe(true);
    expect(c.puedeVerAsistencia(TALLER, ctx(3))).toBe(false);
    expect(c.puedeVerAsistencia(TALLER, ctx(null))).toBe(false);
    expect(c.puedeVerAsistencia(NINGUNO, ctx(7))).toBe(false);
  });
});
