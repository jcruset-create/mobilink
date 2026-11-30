import { describe, expect, it } from "vitest";
import { avisosDelTrabajo, debeReavisar, estadoDeAviso, tieneAppTaller, type AvisoTrabajo } from "./avisoTrabajo";

const M = 60_000;
const aviso = (extra: Partial<AvisoTrabajo> = {}): AvisoTrabajo => ({
  jobId: 1, techName: "José", avisadoAtMs: 0, vistoAtMs: null, reenvios: 0, ultimoAvisoAtMs: 0, ...extra,
});
const h = () => "16:43";

describe("estadoDeAviso", () => {
  it("visto, en espera y en rojo a partir de 10 min", () => {
    expect(estadoDeAviso(aviso({ vistoAtMs: 5 }), 0, h)).toEqual({ texto: "📱 José visto 16:43", tono: "visto" });
    expect(estadoDeAviso(aviso(), 30_000, h)).toEqual({ texto: "⏳ José sin ver · ahora", tono: "espera" });
    expect(estadoDeAviso(aviso(), 2 * M, h).texto).toBe("⏳ José sin ver · hace 2 min");
    expect(estadoDeAviso(aviso(), 12 * M, h)).toEqual({ texto: "⚠ José sin ver · hace 12 min", tono: "tarde" });
  });
});

describe("debeReavisar", () => {
  const activo = { status: "activo", assignedNames: ["José"] };
  it("cada 2 min, hasta 5 veces, solo si sigue en el trabajo activo", () => {
    expect(debeReavisar(aviso(), 1 * M, activo)).toBe(false);
    expect(debeReavisar(aviso(), 2 * M, activo)).toBe(true);
    expect(debeReavisar(aviso({ reenvios: 5 }), 20 * M, activo)).toBe(false);
    expect(debeReavisar(aviso({ vistoAtMs: 1 }), 20 * M, activo)).toBe(false);
    expect(debeReavisar(aviso(), 20 * M, { status: "cerrado", assignedNames: ["José"] })).toBe(false);
    expect(debeReavisar(aviso(), 20 * M, { status: "activo", assignedNames: ["Iván"] })).toBe(false);
    expect(debeReavisar(aviso(), 20 * M, null)).toBe(false);
  });
});

it("avisosDelTrabajo: en el orden de los técnicos", () => {
  const l = [aviso({ techName: "Iván" }), aviso({ techName: "José" }), aviso({ jobId: 2, techName: "José" })];
  expect(avisosDelTrabajo(l, 1, ["José", "Iván", "David"]).map((a) => a.techName)).toEqual(["José", "Iván"]);
});

describe("sin app", () => {
  it("quién tiene la app: token o abierta en 30 días", () => {
    const hoy = 100 * 24 * 60 * M;
    expect(tieneAppTaller("abc", null, hoy)).toBe(true);
    expect(tieneAppTaller(null, hoy - 5 * 24 * 60 * M, hoy)).toBe(true);
    expect(tieneAppTaller("", hoy - 40 * 24 * 60 * M, hoy)).toBe(false);
    expect(tieneAppTaller(null, null, hoy)).toBe(false);
  });
  it("sin app: gris, nunca rojo, y no se le repite el aviso", () => {
    expect(estadoDeAviso(aviso({ tieneApp: false }), 30 * M, h)).toEqual({ texto: "📵 José sin app", tono: "sinapp" });
    expect(debeReavisar(aviso({ tieneApp: false }), 20 * M, { status: "activo", assignedNames: ["José"] })).toBe(false);
  });
});
