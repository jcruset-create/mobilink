import { describe, expect, it } from "vitest";

import { antiguedad, chipEstado, filasDatos, mensajeRespuesta, textoBloqueo } from "./validacionLogica";

describe("validación de ruedas · mensajes", () => {
  it("409 de conflicto: dice que NO se ha validado y qué hacer", () => {
    const m = mensajeRespuesta(409, { error: "conflicto_tc", motivo: "montaje_cambiado" }, "validar");
    expect(m.tono).toBe("conflicto");
    expect(m.titulo).toMatch(/No se ha validado/);
    expect(m.detalle).toMatch(/recomprobarla/);
    expect(mensajeRespuesta(409, { error: "vehiculo_cambiado" }, "validar").titulo).toMatch(/vehículo vinculado ha cambiado/);
    expect(mensajeRespuesta(409, { error: "version_obsoleta" }, "validar").detalle).toMatch(/No se ha aplicado nada/);
  });
  it("éxito, bloqueos, permisos y TC caído", () => {
    expect(mensajeRespuesta(200, {}, "validar")).toMatchObject({ tono: "ok", titulo: "Operación validada" });
    expect(mensajeRespuesta(200, {}, "validar").detalle).toMatch(/no se envía nada/);
    const b = mensajeRespuesta(422, { error: "no_validable", errores: [{ campo: "fotos", codigo: "fotos_obligatorias", faltan: ["tc_despues"] }] }, "validar");
    expect(b.detalle).toBe("Faltan fotos obligatorias: Después.");
    expect(mensajeRespuesta(403, { error: "sin_permiso_validar" }, "rechazar").titulo).toMatch(/permiso de validador/);
    expect(mensajeRespuesta(503, { error: "tc_no_disponible" }, "validar").titulo).toMatch(/no responde/);
  });
  it("chips: nunca «sincronizada» en simulacro", () => {
    expect(chipEstado({ estado: "VALIDADA", estadoSync: "SIMULADA", aviso: null }).texto).toBe("Validada · no enviada");
    expect(chipEstado({ estado: "VALIDADA", estadoSync: "CONFLICTO", aviso: null }).texto).toMatch(/Conflicto/);
    expect(chipEstado({ estado: "BORRADOR", estadoSync: null, aviso: "montaje_cambiado" }).texto).toBe("Devuelta a revisión");
  });
  it("textos sueltos", () => {
    expect(textoBloqueo({ campo: "datos.destinoRetirado", codigo: "destino_por_confirmar" })).toMatch(/destino/);
    expect(antiguedad(Date.now() - 5 * 60_000)).toBe("hace 5 min");
    expect(antiguedad(null)).toBe("—");
    expect(filasDatos("REPARACION", { tipoReparacion: "pinchazo", resultado: "reparado" })).toEqual([["Reparación", "pinchazo"], ["Resultado", "reparado"]]);
  });
});
