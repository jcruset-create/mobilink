import { describe, expect, it } from "vitest";
import { destinatarios, estadoDeDestino, nombresDe, nuevosEnTrabajo, validarMensaje } from "./mensajesOperario";

const techs = [
  { name: "José", workshopId: "sea-tarragona" },
  { name: "Iván", workshopId: "sea-tarragona" },
  { name: "Jesús", workshopId: "sea-tarragona", activo: false },
  { name: "Laura", workshopId: "sea-reus" },
  { name: "Sin taller" },
];

describe("validarMensaje", () => {
  it("texto y destinatario obligatorios; limpia espacios", () => {
    expect(validarMensaje("  Pasa   por oficina ", ["José"])).toEqual({ texto: "Pasa por oficina" });
    expect(validarMensaje("", ["José"])).toEqual({ error: "Escribe el mensaje." });
    expect(validarMensaje("Hola", [])).toEqual({ error: "Elige al menos un operario." });
    expect("error" in validarMensaje("x".repeat(501), ["José"])).toBe(true);
  });
});

describe("destinatarios", () => {
  it("los elegidos que existen y están de alta, sin repetir", () => {
    expect(destinatarios(["José", "José", "Jesús", "Nadie"], techs, "sea-tarragona")).toEqual(["José"]);
  });
  it("«todos»: los de alta de ese taller y los sin taller", () => {
    expect(destinatarios(["todos"], techs, "sea-tarragona")).toEqual(["José", "Iván", "Sin taller"]);
    expect(destinatarios("todos", techs, null)).toEqual(["José", "Iván", "Laura", "Sin taller"]);
  });
});

describe("nuevosEnTrabajo", () => {
  it("al autorizar avisa a todos; al añadir un apoyo, solo al nuevo", () => {
    expect(nuevosEnTrabajo({ status: "validacion", assignedNames: ["José"] }, { status: "activo", assignedNames: ["José", "Iván"] })).toEqual(["José", "Iván"]);
    expect(nuevosEnTrabajo(null, { status: "activo", assignedNames: ["José"] })).toEqual(["José"]);
    expect(nuevosEnTrabajo({ status: "activo", assignedNames: ["José"] }, { status: "activo", assignedNames: ["José", "Iván"] })).toEqual(["Iván"]);
  });
  it("sin cambios, cerrado o en cola: nadie", () => {
    expect(nuevosEnTrabajo({ status: "activo", assignedNames: ["José"] }, { status: "activo", assignedNames: ["José"] })).toEqual([]);
    expect(nuevosEnTrabajo({ status: "activo", assignedNames: ["José"] }, { status: "cerrado", assignedNames: ["José"] })).toEqual([]);
    expect(nuevosEnTrabajo(null, { status: "validacion", assignedNames: ["José"] })).toEqual([]);
  });
});

describe("estadoDeDestino y nombresDe", () => {
  it("leído, entregado o sin abrir", () => {
    const h = () => "16:43";
    expect(estadoDeDestino({ techName: "José", entregadoAtMs: 1, leidoAtMs: 2 }, h)).toEqual({ texto: "✓✓ José 16:43", leido: true });
    expect(estadoDeDestino({ techName: "Iván", entregadoAtMs: 1, leidoAtMs: null }, h).texto).toBe("✓ Iván sin leer");
    expect(estadoDeDestino({ techName: "David", entregadoAtMs: null, leidoAtMs: null }, h).texto).toBe("○ David sin abrir la app");
    expect(estadoDeDestino({ techName: "David", entregadoAtMs: null, leidoAtMs: null, tieneApp: false }, h).texto).toBe("📵 David sin app: avísale de palabra");
  });
  it("lee la columna en texto o en array", () => {
    expect(nombresDe('["José","Iván"]')).toEqual(["José", "Iván"]);
    expect(nombresDe(["José"])).toEqual(["José"]);
    expect(nombresDe("basura")).toEqual([]);
  });
});
