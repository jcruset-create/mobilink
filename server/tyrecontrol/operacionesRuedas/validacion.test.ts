/**
 * Fase 2 · Unidad 5 — Lo puro de la validación de oficina: fotos obligatorias,
 * bloqueos, filtros de la bandeja, llave y estado de facturación (D10).
 */
import { describe, expect, it } from "vitest";

import {
  decidirFacturacion, estadoFacturacionAsistencia, estadoFacturacionOp, politicaMasEstricta, POLITICA_POR_DEFECTO,
} from "./facturacionTc.ts";
import { validacionEncendida } from "./routerValidacion.ts";
import { bloqueosDeValidacion, filtroDeOperacion, fotosQueFaltan } from "./validacion.ts";
import type { Estado, EstadoSync } from "./dominio.ts";

const op = (estado: Estado, estadoSync: EstadoSync | null = null, requiereRectificacion = false) => ({ estado, estadoSync, requiereRectificacion });

describe("llave de la validación", () => {
  const todas = { TC_VINCULO_EMPRESA: "1", TC_RUEDAS_OPERACIONES: "1", TC_RUEDAS_EVIDENCIAS: "1", TC_RUEDAS_VALIDACION: "1" };
  it("hacen falta las cuatro; sin cualquiera, apagada", () => {
    expect(validacionEncendida(todas)).toBe(true);
    expect(validacionEncendida({})).toBe(false);
    for (const k of Object.keys(todas)) expect(validacionEncendida({ ...todas, [k]: "0" })).toBe(false);
  });
});

describe("fotos obligatorias por tipo", () => {
  it("reparación: antes y después", () => {
    expect(fotosQueFaltan("REPARACION", [])).toEqual(["tc_antes", "tc_despues"]);
    expect(fotosQueFaltan("REPARACION", ["tc_antes", "tc_despues", "tc_km"])).toEqual([]);
  });
  it("sustitución: antes, DOT, serie y después; desmontaje: antes y profundímetro", () => {
    expect(fotosQueFaltan("SUSTITUCION", ["tc_antes", "tc_despues"])).toEqual(["tc_dot", "tc_serie"]);
    expect(fotosQueFaltan("DESMONTAJE", ["tc_antes"])).toEqual(["tc_profundimetro"]);
  });
  it("la foto del cuadro (km, D8) nunca es obligatoria", () => {
    for (const t of ["REPARACION", "SUSTITUCION", "DESMONTAJE"] as const) expect(fotosQueFaltan(t, [])).not.toContain("tc_km");
  });
});

describe("bloqueos de validación", () => {
  const completa = { tipo: "REPARACION" as const, datos: { tipoReparacion: "pinchazo", resultado: "reparado" }, destinoPorConfirmar: false, aviso: null };
  it("completa, con fotos y sin avisos: nada", () => {
    expect(bloqueosDeValidacion(completa, ["tc_antes", "tc_despues"])).toEqual([]);
  });
  it("destino por confirmar, vehículo cambiado, montaje cambiado, datos y fotos", () => {
    const b = bloqueosDeValidacion({
      tipo: "DESMONTAJE", datos: { motivoDesmontaje: "desgaste" }, destinoPorConfirmar: true, aviso: "vehiculo_cambiado",
    }, ["tc_antes"]);
    expect(b.map((x) => x.codigo)).toEqual(["vehiculo_cambiado", "destino_por_confirmar", "obligatorio", "fotos_obligatorias"]);
    expect(b.find((x) => x.codigo === "fotos_obligatorias")?.faltan).toEqual(["tc_profundimetro"]);
    expect(bloqueosDeValidacion({ ...completa, aviso: "montaje_cambiado" }, ["tc_antes", "tc_despues"])[0].codigo).toBe("montaje_cambiado");
  });
});

describe("filtros de la bandeja", () => {
  it("pendiente, conflicto (validada con la rueda cambiada), validada y rechazada; el resto no está", () => {
    expect(filtroDeOperacion({ estado: "PENDIENTE_VALIDAR", estadoSync: null })).toBe("PENDIENTE_VALIDAR");
    expect(filtroDeOperacion({ estado: "VALIDADA", estadoSync: "CONFLICTO" })).toBe("CONFLICTO");
    expect(filtroDeOperacion({ estado: "VALIDADA", estadoSync: "SIMULADA" })).toBe("VALIDADA");
    expect(filtroDeOperacion({ estado: "RECHAZADA", estadoSync: null })).toBe("RECHAZADA");
    expect(filtroDeOperacion({ estado: "BORRADOR", estadoSync: null })).toBeNull();
    expect(filtroDeOperacion({ estado: "ANULADA", estadoSync: null })).toBeNull();
  });
});

describe("D10 · estado de facturación derivado", () => {
  it("por operación: los seis estados, sin validar y las que no cuentan", () => {
    expect(estadoFacturacionOp(op("VALIDADA", "SIMULADA"))).toBe("validada");
    expect(estadoFacturacionOp(op("VALIDADA", null))).toBe("validada");
    expect(estadoFacturacionOp(op("VALIDADA", "PENDIENTE"))).toBe("pendiente");
    expect(estadoFacturacionOp(op("VALIDADA", "ENVIADA"))).toBe("enviada");
    expect(estadoFacturacionOp(op("VALIDADA", "CONFIRMADA"))).toBe("confirmada");
    expect(estadoFacturacionOp(op("VALIDADA", "ERROR"))).toBe("error");
    expect(estadoFacturacionOp(op("VALIDADA", "CONFLICTO"))).toBe("conflicto");
    expect(estadoFacturacionOp(op("VALIDADA", "ENVIADA", true))).toBe("conflicto");
    expect(estadoFacturacionOp(op("BORRADOR"))).toBe("sin_validar");
    expect(estadoFacturacionOp(op("PENDIENTE_VALIDAR"))).toBe("sin_validar");
    expect(estadoFacturacionOp(op("RECHAZADA"))).toBeNull();
    expect(estadoFacturacionOp(op("ANULADA"))).toBeNull();
  });

  it("la asistencia lleva el más atrasado de sus operaciones", () => {
    expect(estadoFacturacionAsistencia([]).estado).toBeNull();
    expect(estadoFacturacionAsistencia([op("ANULADA")])).toEqual({ estado: null, porEstado: {}, total: 0 });
    expect(estadoFacturacionAsistencia([op("VALIDADA", "CONFIRMADA"), op("VALIDADA", "ENVIADA")]).estado).toBe("enviada");
    expect(estadoFacturacionAsistencia([op("VALIDADA", "CONFIRMADA"), op("PENDIENTE_VALIDAR")]).estado).toBe("sin_validar");
    expect(estadoFacturacionAsistencia([op("VALIDADA", "ERROR"), op("VALIDADA", "CONFLICTO")])).toMatchObject({
      estado: "conflicto", porEstado: { error: 1, conflicto: 1 }, total: 2,
    });
  });

  it("política por defecto: tras la validación, sin depender de TC", () => {
    expect(POLITICA_POR_DEFECTO).toBe("tras_validacion");
    const d = (ops: ReturnType<typeof op>[]) => decidirFacturacion("tras_validacion", ops);
    expect(d([])).toEqual({ facturable: true, motivo: "sin_operaciones_tc" });
    expect(d([op("RECHAZADA"), op("ANULADA")]).facturable).toBe(true);
    expect(d([op("VALIDADA", "SIMULADA")])).toEqual({ facturable: true, motivo: "validada" });
    // Lo que pase en TC después no frena la factura…
    for (const s of ["PENDIENTE", "ENVIADA", "ERROR", "CONFIRMADA"] as const) expect(d([op("VALIDADA", s)]).facturable).toBe(true);
    // …pero una sin validar o en conflicto sí.
    expect(d([op("VALIDADA", "SIMULADA"), op("PENDIENTE_VALIDAR")])).toEqual({ facturable: false, motivo: "operaciones_sin_validar" });
    expect(d([op("VALIDADA", "CONFLICTO")])).toEqual({ facturable: false, motivo: "conflicto_tc" });
    expect(d([op("VALIDADA", "ENVIADA", true)])).toEqual({ facturable: false, motivo: "conflicto_tc" });
  });

  it("requiere_confirmada: todas confirmadas; enviada no basta", () => {
    const d = (ops: ReturnType<typeof op>[]) => decidirFacturacion("requiere_confirmada", ops);
    expect(d([])).toEqual({ facturable: true, motivo: "sin_operaciones_tc" });
    expect(d([op("VALIDADA", "CONFIRMADA"), op("ANULADA")])).toEqual({ facturable: true, motivo: "confirmada" });
    for (const s of ["SIMULADA", "PENDIENTE", "ENVIADA", "ERROR"] as const) {
      expect(d([op("VALIDADA", "CONFIRMADA"), op("VALIDADA", s)])).toEqual({ facturable: false, motivo: "falta_confirmacion_tc" });
    }
    expect(d([op("BORRADOR")]).motivo).toBe("operaciones_sin_validar");
  });

  it("con dos empresas manda la más exigente", () => {
    expect(politicaMasEstricta([])).toBe("tras_validacion");
    expect(politicaMasEstricta(["tras_validacion", "tras_validacion"])).toBe("tras_validacion");
    expect(politicaMasEstricta(["tras_validacion", "requiere_confirmada"])).toBe("requiere_confirmada");
  });
});
