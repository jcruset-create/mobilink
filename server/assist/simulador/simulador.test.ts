import { readFileSync } from "node:fs";
import { join } from "node:path";

import twilio from "twilio";
import { describe, expect, it } from "vitest";

import { firmaTwilio, medioSimulado, simuladorPermitido, validarMensajes } from "./index.ts";

const STAGING = {
  MOBILINK_ENTORNO: "staging",
  ALTA_SIMULADOR: "1",
  TWILIO_AUTH_TOKEN: "token-ficticio",
  PUBLIC_APP_URL: "https://mobilink-staging.onrender.com",
  DATABASE_URL: "postgresql://postgres.roninkyaqspavnggmdfm:x@aws-1-eu-west-1.pooler.supabase.com:6543/postgres",
  SUPABASE_URL: "https://roninkyaqspavnggmdfm.supabase.co",
  VITE_SUPABASE_URL: "https://roninkyaqspavnggmdfm.supabase.co",
};

describe("simulador: nunca en producción", () => {
  it("solo con MOBILINK_ENTORNO=staging y ALTA_SIMULADOR=1", () => {
    expect(simuladorPermitido(STAGING)).toBe(true);
    expect(simuladorPermitido({ ...STAGING, MOBILINK_ENTORNO: undefined })).toBe(false);
    expect(simuladorPermitido({ ...STAGING, MOBILINK_ENTORNO: "production" })).toBe(false);
    expect(simuladorPermitido({ ...STAGING, ALTA_SIMULADOR: undefined })).toBe(false);
    expect(simuladorPermitido({ ...STAGING, ALTA_SIMULADOR: "true" })).toBe(false);
    expect(simuladorPermitido({ ...STAGING, TWILIO_AUTH_TOKEN: "" })).toBe(false);
  });

  it("se niega si cualquier URL es de producción, aunque las variables digan staging", () => {
    expect(simuladorPermitido({ ...STAGING, DATABASE_URL: "postgresql://postgres.qhbtpebfkckzmtdcutvv:x@aws-1-eu-west-1.pooler.supabase.com/postgres" })).toBe(false);
    expect(simuladorPermitido({ ...STAGING, SUPABASE_URL: "https://qhbtpebfkckzmtdcutvv.supabase.co" })).toBe(false);
    expect(simuladorPermitido({ ...STAGING, VITE_SUPABASE_URL: "https://qhbtpebfkckzmtdcutvv.supabase.co" })).toBe(false);
    expect(simuladorPermitido({ ...STAGING, PUBLIC_APP_URL: "https://sea-tarragona.onrender.com" })).toBe(false);
    expect(simuladorPermitido({ ...STAGING, PUBLIC_APP_URL: "https://app.mobilink.es" })).toBe(false);
  });

  it("en index.ts solo se monta detrás de simuladorPermitido()", () => {
    const fuente = readFileSync(join(import.meta.dirname, "../../index.ts"), "utf8");
    const i = fuente.indexOf("createSimuladorRouter({");
    expect(i).toBeGreaterThan(0);
    expect(fuente.slice(Math.max(0, i - 400), i)).toMatch(/if \(simuladorPermitido\(\)\) \{\s*app\.use\($/);
    expect(fuente.match(/createSimuladorRouter\(/g)).toHaveLength(1);
  });
});

describe("simulador: adjuntos solo del almacén de pruebas", () => {
  const firmada = "https://roninkyaqspavnggmdfm.supabase.co/storage/v1/object/sign/roadside/simulador/0123456789abcdef01234567.jpg?token=x";

  it("reconoce un adjunto del simulador en staging", () => {
    expect(medioSimulado(firmada, { ...STAGING, SUPABASE_ROADSIDE_BUCKET: "roadside" })).toBe("simulador/0123456789abcdef01234567.jpg");
  });

  it("en producción (o sin simulador) nunca: el adjunto sigue el camino de Twilio", () => {
    expect(medioSimulado(firmada, { ...STAGING, MOBILINK_ENTORNO: undefined })).toBeNull();
    expect(medioSimulado(firmada, { ...STAGING, ALTA_SIMULADOR: "0" })).toBeNull();
  });

  it("rechaza otros hosts, otras carpetas y rutas con trucos", () => {
    expect(medioSimulado(firmada.replace("roninkyaqspavnggmdfm", "otroproyecto"), STAGING)).toBeNull();
    expect(medioSimulado(firmada.replace("https:", "http:"), STAGING)).toBeNull();
    expect(medioSimulado(firmada.replace("/simulador/", "/roadside-real/"), STAGING)).toBeNull();
    expect(medioSimulado(firmada.replace("simulador/0123456789abcdef01234567.jpg", "simulador/..%2F..%2Fsecreto.jpg"), STAGING)).toBeNull();
    expect(medioSimulado(firmada.replace(".jpg", ".exe"), STAGING)).toBeNull();
    expect(medioSimulado("https://api.twilio.com/2010-04-01/Accounts/AC/Messages/SM/Media/ME", STAGING)).toBeNull();
    expect(medioSimulado("no es una url", STAGING)).toBeNull();
  });
});

describe("simulador: mensajes", () => {
  it("valida tipos, límites y coordenadas", () => {
    expect(validarMensajes([{ tipo: "texto", texto: " hola " }])).toEqual([{ tipo: "texto", texto: "hola", reenviado: false }]);
    expect(validarMensajes([{ tipo: "ubicacion", lat: 41.1, lng: 1.2 }])[0]).toMatchObject({ tipo: "ubicacion", lat: 41.1, lng: 1.2 });
    expect(validarMensajes([{ tipo: "fichero", fichero: "parte-pdf" }])[0]).toMatchObject({ fichero: "parte-pdf" });
    expect(() => validarMensajes([])).toThrow();
    expect(() => validarMensajes(Array.from({ length: 11 }, () => ({ tipo: "texto", texto: "x" })))).toThrow();
    expect(() => validarMensajes([{ tipo: "texto", texto: "" }])).toThrow();
    expect(() => validarMensajes([{ tipo: "ubicacion", lat: 200, lng: 1 }])).toThrow();
    expect(() => validarMensajes([{ tipo: "fichero", fichero: "../../etc/passwd" }])).toThrow();
    expect(() => validarMensajes([{ tipo: "otro" }])).toThrow();
  });

  it("la firma es la que el webhook comprueba con el SDK de Twilio", () => {
    const p = { MessageSid: "SMsim1", From: "whatsapp:+34699000001", Body: "hola", NumMedia: "0" };
    const url = "https://mobilink-staging.onrender.com/api/whatsapp/inbound";
    expect(twilio.validateRequest("token-ficticio", firmaTwilio("token-ficticio", url, p), url, p)).toBe(true);
    expect(twilio.validateRequest("otro-token", firmaTwilio("token-ficticio", url, p), url, p)).toBe(false);
  });

  it("los ficheros de prueba existen y son lo que dicen ser", () => {
    const dir = join(import.meta.dirname, "ficheros");
    expect(readFileSync(join(dir, "foto-tractora.jpg")).subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(readFileSync(join(dir, "foto-remolque.jpg")).subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(readFileSync(join(dir, "parte-prueba.pdf")).subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("Webfleet simulado", async () => {
  const { posicionSimulada, webfleetSimuladoActivo } = await import("./webfleet.ts");

  it("solo con el simulador permitido y WEBFLEET_SIMULADO=1", () => {
    expect(webfleetSimuladoActivo({ ...STAGING, WEBFLEET_SIMULADO: "1" })).toBe(true);
    expect(webfleetSimuladoActivo(STAGING)).toBe(false);
    expect(webfleetSimuladoActivo({ ...STAGING, WEBFLEET_SIMULADO: "1", MOBILINK_ENTORNO: undefined })).toBe(false);
    expect(webfleetSimuladoActivo({ ...STAGING, WEBFLEET_SIMULADO: "1", SUPABASE_URL: "https://qhbtpebfkckzmtdcutvv.supabase.co" })).toBe(false);
  });

  it("en el taller está parada; en camino avanza hacia el punto; en el punto, allí", () => {
    const base = posicionSimulada(0, { lat: null, lng: null, status: null, updatedAtMs: null });
    expect(base.speed).toBe(0);
    const t0 = 1_000_000;
    const mitad = posicionSimulada(0, { lat: 41.2, lng: 1.4, status: "en_camino", updatedAtMs: String(t0) }, t0 + 10 * 60_000);
    expect(mitad.speed).toBeGreaterThan(0);
    expect(mitad.lat).toBeCloseTo((base.lat + 41.2) / 2, 5);
    const llegada = posicionSimulada(0, { lat: 41.2, lng: 1.4, status: "en_camino", updatedAtMs: String(t0) }, t0 + 30 * 60_000);
    expect(llegada).toEqual({ lat: 41.2, lng: 1.4, speed: 0 });
    expect(posicionSimulada(0, { lat: 41.2, lng: 1.4, status: "en_punto", updatedAtMs: null })).toEqual({ lat: 41.2, lng: 1.4, speed: 0 });
  });

  it("index.ts solo lo usa en los dos puntos de Assist, y TyreControl sigue igual", () => {
    const fuente = readFileSync(join(import.meta.dirname, "../../index.ts"), "utf8");
    expect(fuente.match(/webfleetSimuladoActivo\(\)/g)).toHaveLength(2);
    const tc = readFileSync(join(import.meta.dirname, "../../tyrecontrol/webfleetCredenciales.ts"), "utf8");
    expect(tc).not.toMatch(/simulador|SIMULADO/);
  });
});
