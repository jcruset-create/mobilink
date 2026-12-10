import { describe, expect, it } from "vitest";

import {
  accionesDe, enlaceError, motivoDe, presentacion, presentacionLegado, textoEnvioLegado, ultimosPorTipo,
  type AvisoPanel, type EstadoAviso,
} from "./estados";

const aviso = (p: Partial<AvisoPanel>): AvisoPanel => ({
  id: 1, asistenciaId: 7, tipo: "seguimiento", estado: "pendiente", motivo: null, modo: "real",
  telefono: "+34 6•• ••• 222", errorCode: null, contradictorio: false, creadaAtMs: 1, enviadaAtMs: null, estadoAtMs: null, ...p,
});

const TODOS: EstadoAviso[] = [
  "pendiente", "enviando", "aceptada", "enviada", "entregada", "leida",
  "no_entregada", "fallida", "incierta", "omitida", "simulada", "caducada", "descartada",
];

describe("A3 · presentación de los avisos", () => {
  it("verde SOLO para entregado y leído", () => {
    const verdes = TODOS.filter((e) => presentacion({ estado: e }).tono === "verde");
    expect(verdes.sort()).toEqual(["entregada", "leida"]);
  });

  it("ningún estado sin confirmación usa las palabras de llegada", () => {
    for (const e of TODOS.filter((x) => x !== "entregada" && x !== "leida")) {
      expect(presentacion({ estado: e }).texto, e).not.toMatch(/^(entregado|leído|recibido)/i);
    }
  });

  it("los diez estados que se piden tienen su texto", () => {
    expect(presentacion({ estado: "pendiente" }).texto).toBe("Pendiente");
    expect(presentacion({ estado: "simulada" }).texto).toMatch(/^Simulado/);
    expect(presentacion({ estado: "aceptada" }).texto).toBe("Aceptado por Twilio");
    expect(presentacion({ estado: "enviada" }).texto).toBe("Enviado");
    expect(presentacion({ estado: "entregada" }).texto).toBe("Entregado");
    expect(presentacion({ estado: "leida" }).texto).toBe("Leído");
    expect(presentacion({ estado: "no_entregada" }).texto).toBe("No entregado");
    expect(presentacion({ estado: "fallida" }).texto).toBe("Fallido");
    expect(presentacion({ estado: "omitida" }).texto).toBe("No enviado");
    expect(presentacion({ estado: "incierta" }).texto).toBe("Envío incierto");
  });

  it("el motivo: el propio, y el código de Twilio sin interpretar con su enlace oficial", () => {
    expect(motivoDe(aviso({ estado: "omitida", motivo: "sin teléfono válido del conductor" }))).toBe("sin teléfono válido del conductor");
    expect(motivoDe(aviso({ estado: "fallida", errorCode: "63016" }))).toBe("código de Twilio 63016");
    expect(enlaceError("63016")).toBe("https://www.twilio.com/docs/api/errors/63016");
    expect(enlaceError("javascript:alert(1)")).toBeNull();
    expect(motivoDe(aviso({ estado: "incierta" }))).toMatch(/puede haber llegado/);
    expect(motivoDe(aviso({ estado: "entregada", contradictorio: true }))).toMatch(/contradictorios/);
    expect(motivoDe(aviso({ estado: "aceptada", motivo: "decisión de oficina: dar_por_enviada" }))).toBe("decisión de oficina: darlo por enviado");
  });
});

describe("A3 · acciones: nunca un reenvío con riesgo de duplicado", () => {
  it("un envío incierto se resuelve; NUNCA se ofrece reenviar", () => {
    for (const tipo of ["seguimiento", "asignada", "en_camino", "finalizada"] as const) {
      expect(accionesDe(aviso({ tipo, estado: "incierta" }))).toEqual(["resolver"]);
    }
  });

  it("reenviar solo el seguimiento real que consta que NO llegó", () => {
    for (const e of TODOS) {
      const puede = accionesDe(aviso({ estado: e })).includes("reenviar");
      expect(puede, e).toBe(["fallida", "no_entregada", "omitida", "caducada"].includes(e));
    }
    expect(accionesDe(aviso({ tipo: "en_camino", estado: "fallida" }))).toEqual([]);
    expect(accionesDe(aviso({ estado: "fallida", modo: "simulado" }))).toEqual([]);
  });

  it("mientras puede salir o ya llegó, nada", () => {
    for (const e of ["pendiente", "enviando", "aceptada", "enviada", "entregada", "leida"] as const) {
      expect(accionesDe(aviso({ estado: e })), e).toEqual([]);
    }
  });
});

describe("A3 · varios avisos del mismo tipo", () => {
  it("cuenta el último de cada tipo, en el orden del servicio", () => {
    const l = ultimosPorTipo([
      aviso({ id: 5, tipo: "en_camino", estado: "entregada" }),
      aviso({ id: 1, tipo: "seguimiento", estado: "descartada" }),
      aviso({ id: 3, tipo: "seguimiento", estado: "leida" }),
    ]);
    expect(l.map((a) => `${a.tipo}:${a.estado}`)).toEqual(["seguimiento:leida", "en_camino:entregada"]);
  });
});

describe("A3 · sin outbox (modo legado)", () => {
  it("«enviado» de hoy pasa a «Aceptado por Twilio» mientras no haya entrega", () => {
    expect(presentacionLegado(null, null)).toEqual({ texto: "No enviado", tono: "gris" });
    expect(presentacionLegado(1, null)).toEqual({ texto: "Aceptado por Twilio", tono: "azul" });
    expect(presentacionLegado(1, "queued").tono).toBe("azul");
    expect(presentacionLegado(1, "delivered")).toEqual({ texto: "Entregado", tono: "verde" });
    expect(presentacionLegado(1, "undelivered").tono).toBe("rojo");
  });

  it("el diario no dice «enviado» sin respaldo", () => {
    expect(textoEnvioLegado(null, "+34600", "1234ABC")).toMatch(/aceptado por Twilio.*sin confirmar la entrega/);
    expect(textoEnvioLegado({ etiqueta: "En cola", motivo: null }, "+34600", "1234ABC")).toBe("WhatsApp de seguimiento: En cola · 1234ABC.");
  });
});
