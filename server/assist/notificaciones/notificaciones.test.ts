/**
 * Avisos de WhatsApp de Assist · lógica pura (sin base de datos ni Twilio).
 */

import { describe, expect, it } from "vitest";

import { caducidadMs, listaDePrueba, maximoPorHora, modoNotificaciones, outboxActivo } from "./config.ts";
import { decidirEnvio } from "./decidir.ts";
import { clasificarError } from "./enviador.ts";
import { aplicarCallback, estadoDeTwilio, type EstadoAviso } from "./estados.ts";
import { contentSidDe, enmascarar, RESERVA, telefonoE164, variablesDe } from "./plantillas.ts";

const SID_OK = "HX" + "a".repeat(32);

describe("modo", () => {
  it("sin variable, vacía o con cualquier otra cosa es legado (el comportamiento de siempre)", () => {
    expect(modoNotificaciones({})).toBe("legado");
    expect(modoNotificaciones({ ASSIST_WHATSAPP_MODO: "" })).toBe("legado");
    expect(modoNotificaciones({ ASSIST_WHATSAPP_MODO: "si" })).toBe("legado");
    expect(modoNotificaciones({ ASSIST_WHATSAPP_MODO: "legado" })).toBe("legado");
    expect(outboxActivo({})).toBe(false);
  });
  it("simulado y real solo si se escriben a propósito", () => {
    expect(modoNotificaciones({ ASSIST_WHATSAPP_MODO: " Simulado " })).toBe("simulado");
    expect(modoNotificaciones({ ASSIST_WHATSAPP_MODO: "REAL" })).toBe("real");
    expect(outboxActivo({ ASSIST_WHATSAPP_MODO: "simulado" })).toBe(true);
  });
  it("caducidad y tope con valores por defecto y límites", () => {
    expect(caducidadMs({})).toBe(15 * 60_000);
    expect(caducidadMs({ ASSIST_WHATSAPP_CADUCIDAD_MIN: "0" })).toBe(60_000);
    expect(caducidadMs({ ASSIST_WHATSAPP_CADUCIDAD_MIN: "abc" })).toBe(15 * 60_000);
    expect(maximoPorHora({})).toBe(30);
    expect(maximoPorHora({ ASSIST_WHATSAPP_MAX_HORA: "0" })).toBe(0);
  });
});

describe("lista de teléfonos de prueba", () => {
  it("vacía = nadie; «todos» solo si se escribe", () => {
    const vacia = listaDePrueba({}, telefonoE164);
    expect("telefonos" in vacia && vacia.telefonos.size).toBe(0);
    expect(listaDePrueba({ ASSIST_WHATSAPP_TELEFONOS_PRUEBA: "todos" }, telefonoE164)).toEqual({ todos: true });
  });
  it("normaliza los números", () => {
    const l = listaDePrueba({ ASSIST_WHATSAPP_TELEFONOS_PRUEBA: "600 111 222, +34 600111333,basura" }, telefonoE164);
    expect("telefonos" in l && [...l.telefonos].sort()).toEqual(["+34600111222", "+34600111333"]);
  });
});

describe("teléfonos y plantillas", () => {
  it("E.164: 9 dígitos son de España; prefijo internacional se respeta; basura vacía", () => {
    expect(telefonoE164("600 11 22 33")).toBe("+34600112233");
    expect(telefonoE164("whatsapp:+34600112233")).toBe("+34600112233");
    expect(telefonoE164("0033 6 12 34 56 78")).toBe("+33612345678");
    expect(telefonoE164("+351 912 345 678")).toBe("+351912345678");
    expect(telefonoE164("123")).toBe("");
    expect(telefonoE164("")).toBe("");
    expect(telefonoE164(null)).toBe("");
  });
  it("enmascara sin enseñar el número", () => {
    expect(enmascarar("+34600112233")).toBe("+346••••••33");
    expect(enmascarar(null)).toBe("***");
  });
  it("Content SID: solo con formato HX + 32 hexadecimales", () => {
    expect(contentSidDe("seguimiento", { TWILIO_ROADSIDE_CONTENT_SID: SID_OK })).toBe(SID_OK);
    expect(contentSidDe("seguimiento", { TWILIO_ROADSIDE_CONTENT_SID: "HXmal" })).toBeNull();
    expect(contentSidDe("asignada", {})).toBeNull();
  });
  it("en camino NO usa la plantilla de seguimiento como reserva", () => {
    expect(contentSidDe("en_camino", { TWILIO_ROADSIDE_CONTENT_SID: SID_OK })).toBeNull();
  });
  it("mismo contrato de variables que el camino antiguo, con reservas y sin vacíos", () => {
    const a = { customerName: "  Transportes   Ejemplo ", plate: "1234ABC", assignedTechName: "" };
    expect(variablesDe("seguimiento", a, { seguimiento: "https://x/seguimiento/t" })).toEqual({
      "1": "Transportes Ejemplo", "2": "1234ABC", "3": "https://x/seguimiento/t", "4": RESERVA.tecnico,
    });
    expect(variablesDe("asignada", { ...a, assignedTechName: "Joan" }, {})).toEqual({ "1": "Transportes Ejemplo", "2": "1234ABC", "3": "Joan" });
    expect(variablesDe("en_camino", a, { seguimiento: "u" })).toEqual({ "1": "Transportes Ejemplo", "2": "1234ABC", "3": "u", "4": RESERVA.tecnico });
    expect(variablesDe("finalizada", {}, { informe: "https://x/informe/r" })).toEqual({ "1": RESERVA.nombre, "2": RESERVA.vehiculo, "3": "https://x/informe/r" });
  });
  it("sin el enlace que necesita, no hay variables (el aviso se omite, no sale cojo)", () => {
    expect(variablesDe("seguimiento", {}, {})).toBeNull();
    expect(variablesDe("en_camino", {}, { informe: "x" })).toBeNull();
    expect(variablesDe("finalizada", {}, { seguimiento: "x" })).toBeNull();
  });
});

describe("decidir si sale", () => {
  const base = {
    telefonoAutorizado: "+34600112233", telefonoActual: "+34600112233", asistenciaExiste: true,
    contentSid: SID_OK, tieneVariables: true,
    lista: { todos: false as const, telefonos: new Set(["+34600112233"]) },
  };
  it("sale si todo cuadra", () => {
    expect(decidirEnvio(base)).toEqual({ enviar: true, contentSid: SID_OK });
  });
  it("lista vacía: no sale nada", () => {
    const d = decidirEnvio({ ...base, lista: { todos: false, telefonos: new Set() } });
    expect(d).toEqual({ enviar: false, motivo: "modo real sin teléfonos de prueba autorizados" });
  });
  it("fuera de la lista de prueba: no sale", () => {
    expect(decidirEnvio({ ...base, telefonoAutorizado: "+34699999999", telefonoActual: "+34699999999" }).enviar).toBe(false);
  });
  it("«todos» abre la lista", () => {
    expect(decidirEnvio({ ...base, lista: { todos: true } }).enviar).toBe(true);
  });
  it("si el teléfono de la asistencia ha cambiado, no va a ninguno de los dos", () => {
    const d = decidirEnvio({ ...base, telefonoActual: "+34611111111" });
    expect(d.enviar).toBe(false);
    expect("motivo" in d && d.motivo).toMatch(/ha cambiado/);
  });
  it("sin plantilla, sin teléfono, sin enlace o sin asistencia: no sale", () => {
    expect(decidirEnvio({ ...base, contentSid: null }).enviar).toBe(false);
    expect(decidirEnvio({ ...base, telefonoAutorizado: null }).enviar).toBe(false);
    expect(decidirEnvio({ ...base, tieneVariables: false }).enviar).toBe(false);
    expect(decidirEnvio({ ...base, asistenciaExiste: false }).enviar).toBe(false);
  });
});

describe("clasificar el fallo de Twilio", () => {
  it("4xx: rechazado, con su código", () => {
    expect(clasificarError({ status: 400, code: 63016, message: "x" })).toMatchObject({ tipo: "rechazado", errorCode: "63016" });
  });
  it("429 y errores de antes de conectar: reintentables", () => {
    expect(clasificarError({ status: 429 }).tipo).toBe("reintentable");
    expect(clasificarError({ code: "ENOTFOUND" }).tipo).toBe("reintentable");
    expect(clasificarError({ code: "ECONNREFUSED" }).tipo).toBe("reintentable");
  });
  it("5xx, tiempo agotado, corte a mitad o desconocido: inciertos (puede haber salido)", () => {
    expect(clasificarError({ status: 500 }).tipo).toBe("incierto");
    expect(clasificarError({ status: 503 }).tipo).toBe("incierto");
    expect(clasificarError({ code: "ETIMEDOUT" }).tipo).toBe("incierto");
    expect(clasificarError({ code: "ECONNRESET" }).tipo).toBe("incierto");
    expect(clasificarError(new Error("raro")).tipo).toBe("incierto");
  });
  it("bloqueo del entorno de pruebas (#877): bloqueado", () => {
    expect(clasificarError({ code: "STAGING_BLOQUEADO", message: "x" }).tipo).toBe("bloqueado");
  });
});

describe("máquina de estados de los callbacks", () => {
  const ap = (a: EstadoAviso, e: string) => aplicarCallback(a, estadoDeTwilio(e)!);

  it("traduce los estados de Twilio que usamos", () => {
    expect(estadoDeTwilio("queued")).toBe("aceptada");
    expect(estadoDeTwilio("sent")).toBe("enviada");
    expect(estadoDeTwilio("delivered")).toBe("entregada");
    expect(estadoDeTwilio("read")).toBe("leida");
    expect(estadoDeTwilio("undelivered")).toBe("no_entregada");
    expect(estadoDeTwilio("failed")).toBe("fallida");
    expect(estadoDeTwilio("received")).toBeNull();
  });
  it("avanza por el camino bueno", () => {
    expect(ap("aceptada", "sent")).toMatchObject({ aplicar: true, estado: "enviada" });
    expect(ap("enviada", "delivered")).toMatchObject({ aplicar: true, estado: "entregada" });
    expect(ap("entregada", "read")).toMatchObject({ aplicar: true, estado: "leida" });
  });
  it("repetidos y tardíos no cambian nada", () => {
    expect(ap("entregada", "delivered")).toMatchObject({ aplicar: false, contradictorio: false });
    expect(ap("leida", "delivered")).toMatchObject({ aplicar: false, contradictorio: false });
    expect(ap("entregada", "sent")).toMatchObject({ aplicar: false });
  });
  it("un fallo cierra lo que solo estaba aceptado o enviado", () => {
    expect(ap("enviada", "undelivered")).toMatchObject({ aplicar: true, estado: "no_entregada", contradictorio: false });
    expect(ap("aceptada", "failed")).toMatchObject({ aplicar: true, estado: "fallida" });
  });
  it("un «sent» tardío no resucita un fallo", () => {
    expect(ap("fallida", "sent")).toMatchObject({ aplicar: false, contradictorio: false });
  });
  it("un fallo NO pisa un entregado o leído: se marca contradictorio", () => {
    expect(ap("entregada", "failed")).toMatchObject({ aplicar: false, contradictorio: true });
    expect(ap("leida", "undelivered")).toMatchObject({ aplicar: false, contradictorio: true });
  });
  it("un entregado o leído después de un fallo sí manda, y queda marcado", () => {
    expect(ap("no_entregada", "delivered")).toMatchObject({ aplicar: true, estado: "entregada", contradictorio: true });
    expect(ap("fallida", "read")).toMatchObject({ aplicar: true, estado: "leida", contradictorio: true });
  });
  it("un callback concilia un envío incierto o atascado, sea bueno o malo", () => {
    expect(ap("incierta", "delivered")).toMatchObject({ aplicar: true, estado: "entregada", contradictorio: false });
    expect(ap("incierta", "failed")).toMatchObject({ aplicar: true, estado: "fallida" });
    expect(ap("enviando", "queued")).toMatchObject({ aplicar: true, estado: "aceptada" });
  });
  it("un callback de un aviso descartado a mano se aplica, pero marcado", () => {
    expect(ap("descartada", "delivered")).toMatchObject({ aplicar: true, contradictorio: true });
  });
  it("un callback de algo que nunca llegó a Twilio es sospechoso y no se aplica", () => {
    expect(ap("simulada", "delivered")).toMatchObject({ aplicar: false, contradictorio: true });
    expect(ap("pendiente", "sent")).toMatchObject({ aplicar: false, contradictorio: true });
    expect(ap("omitida", "sent")).toMatchObject({ aplicar: false, contradictorio: true });
  });
});
