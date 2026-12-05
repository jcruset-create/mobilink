import { describe, expect, it } from "vitest";

import { activoEnAssist, activoEnCentral, ajustesCentral, canalesReales, moduloEncendido, urlPublicaDriver } from "./activacion.ts";

describe("activación de Mobilink Driver", () => {
  it("apagado por defecto: sin DRIVER_ACTIVO nada está encendido", () => {
    expect(moduloEncendido({})).toBe(false);
    expect(activoEnAssist(1, { DRIVER_ASSIST_TALLERES: "todos" })).toBe(false);
    expect(activoEnCentral('{"mobilinkDriver":{"activo":true}}', {})).toBe(false);
  });

  it("Assist: por lista de talleres, «sin» para las que no tienen, «todos»", () => {
    const env = { DRIVER_ACTIVO: "1", DRIVER_ASSIST_TALLERES: "2, sin" };
    expect(activoEnAssist(2, env)).toBe(true);
    expect(activoEnAssist(1, env)).toBe(false);
    expect(activoEnAssist(null, env)).toBe(true);
    expect(activoEnAssist(1, { DRIVER_ACTIVO: "1" })).toBe(false);
    expect(activoEnAssist(7, { DRIVER_ACTIVO: "1", DRIVER_ASSIST_TALLERES: "todos" })).toBe(true);
  });

  it("Central: por centro, en settings.mobilinkDriver", () => {
    const env = { DRIVER_ACTIVO: "1" };
    expect(activoEnCentral('{"mobilinkDriver":{"activo":true}}', env)).toBe(true);
    expect(activoEnCentral('{"assistMirror":{"activo":true}}', env)).toBe(false);
    expect(activoEnCentral("no es json", env)).toBe(false);
    expect(activoEnCentral(null, env)).toBe(false);
  });

  it("envío real: hace falta el general y el de cada canal", () => {
    expect(canalesReales({})).toEqual({ whatsapp: false, sms: false });
    expect(canalesReales({ DRIVER_CANAL_SMS: "1" })).toEqual({ whatsapp: false, sms: false });
    expect(canalesReales({ DRIVER_ENVIO_REAL: "1", DRIVER_CANAL_SMS: "1" })).toEqual({ whatsapp: false, sms: true });
  });

  it("una central puede apagar un canal solo para ella", () => {
    const env = { DRIVER_ENVIO_REAL: "1", DRIVER_CANAL_SMS: "1", DRIVER_CANAL_WHATSAPP: "1" };
    expect(canalesReales(env, ajustesCentral('{"mobilinkDriver":{"activo":true,"whatsapp":false}}'))).toEqual({ whatsapp: false, sms: true });
  });
});

describe("DRIVER_URL_PUBLICA (solo entornos de pruebas)", () => {
  it("sin definir: null, y el enlace sigue saliendo como siempre", () => {
    expect(urlPublicaDriver({})).toBeNull();
    expect(urlPublicaDriver({ DRIVER_URL_PUBLICA: "" })).toBeNull();
  });
  it("una URL https vale, sin la barra final", () => {
    expect(urlPublicaDriver({ DRIVER_URL_PUBLICA: "https://mobilink-piloto.onrender.com/" })).toBe("https://mobilink-piloto.onrender.com");
  });
  it("http o basura no valen", () => {
    expect(urlPublicaDriver({ DRIVER_URL_PUBLICA: "http://192.168.1.10:3000" })).toBeNull();
    expect(urlPublicaDriver({ DRIVER_URL_PUBLICA: "javascript:alert(1)" })).toBeNull();
    expect(urlPublicaDriver({ DRIVER_URL_PUBLICA: "https://a b" })).toBeNull();
  });
});
