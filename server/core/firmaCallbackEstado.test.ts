/**
 * Firma de Twilio en los callbacks de estado de WhatsApp.
 *
 * Las firmas se calculan con la librería oficial (`twilio.getExpectedTwilioSignature`),
 * igual que las calcula Twilio. No se envía ningún mensaje.
 */

import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";

import express from "express";
import twilio from "twilio";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { firmaTwilioEnEstado, modoFirmaEstado, veredictoFirma } from "./firmaCallbackEstado.ts";

const TOKEN = "token-de-prueba-no-real";
const RUTA = "/api/whatsapp/status";
const CUERPO = { MessageSid: "SM123", MessageStatus: "delivered" };

const firmar = (url: string, cuerpo: Record<string, string> = CUERPO, token = TOKEN) =>
  twilio.getExpectedTwilioSignature(token, url, cuerpo);

const entornoPrevio = { ...process.env };
afterEach(() => {
  process.env.TWILIO_AUTH_TOKEN = TOKEN;
  delete process.env.TWILIO_FIRMA_ESTADO;
  process.env.PUBLIC_APP_URL = entornoPrevio.PUBLIC_APP_URL ?? "";
});

describe("veredictoFirma", () => {
  beforeAll(() => { process.env.TWILIO_AUTH_TOKEN = TOKEN; });

  const base = { host: "mobilink-solutions.com", reenviado: undefined, ruta: RUTA, cuerpo: CUERPO };

  it("acepta la firma de Twilio sobre el host que llegó (dominio propio detrás de Render)", () => {
    const v = veredictoFirma({ ...base, firma: firmar(`https://mobilink-solutions.com${RUTA}`), modo: "exigir" });
    expect(v.valida).toBe(true);
    expect(v.procesar).toBe(true);
  });

  it("acepta el .onrender.com heredado aunque el host sea otro", () => {
    const v = veredictoFirma({ ...base, firma: firmar(`https://sea-tarragona.onrender.com${RUTA}`), modo: "exigir" });
    expect(v.valida).toBe(true);
  });

  it("acepta la URL de PUBLIC_APP_URL", () => {
    process.env.PUBLIC_APP_URL = "https://app.ejemplo.test";
    const v = veredictoFirma({ ...base, firma: firmar(`https://app.ejemplo.test${RUTA}`), modo: "exigir" });
    expect(v.valida).toBe(true);
  });

  it("acepta x-forwarded-host (proxy) por delante de host", () => {
    const v = veredictoFirma({ ...base, host: "interno:10000", reenviado: "mobilink-solutions.com", firma: firmar(`https://mobilink-solutions.com${RUTA}`), modo: "exigir" });
    expect(v.valida).toBe(true);
  });

  it("rechaza en modo exigir: sin firma, firma inventada, cuerpo alterado, otro token", () => {
    const url = `https://mobilink-solutions.com${RUTA}`;
    for (const [motivo, firma, cuerpo] of [
      ["sin firma", undefined, CUERPO],
      ["inventada", "AAAAAAAAAAAAAAAAAAAAAAAAAAA=", CUERPO],
      ["cuerpo alterado", firmar(url), { ...CUERPO, MessageStatus: "read" }],
      ["otro token", firmar(url, CUERPO, "otro-token"), CUERPO],
    ] as const) {
      const v = veredictoFirma({ ...base, firma: firma as string | undefined, cuerpo, modo: "exigir" });
      expect(v.valida, motivo).toBe(false);
      expect(v.procesar, motivo).toBe(false);
    }
  });

  it("sin TWILIO_AUTH_TOKEN no hay firma válida posible", () => {
    process.env.TWILIO_AUTH_TOKEN = "";
    const v = veredictoFirma({ ...base, firma: firmar(`https://mobilink-solutions.com${RUTA}`), modo: "exigir" });
    expect(v.valida).toBe(false);
  });

  it("en modo registrar se procesa igual (comportamiento de hoy) aunque la firma no valga", () => {
    const v = veredictoFirma({ ...base, firma: undefined, modo: "registrar" });
    expect(v.valida).toBe(false);
    expect(v.procesar).toBe(true);
  });

  it("el modo por defecto es registrar; solo «exigir» lo cambia", () => {
    delete process.env.TWILIO_FIRMA_ESTADO;
    expect(modoFirmaEstado()).toBe("registrar");
    process.env.TWILIO_FIRMA_ESTADO = "EXIGIR";
    expect(modoFirmaEstado()).toBe("exigir");
    process.env.TWILIO_FIRMA_ESTADO = "otra cosa";
    expect(modoFirmaEstado()).toBe("registrar");
  });
});

describe("por HTTP, con express.urlencoded como en index.ts", () => {
  let base = "";
  let procesadas = 0;
  let servidor: ReturnType<express.Express["listen"]>;

  beforeAll(async () => {
    process.env.TWILIO_AUTH_TOKEN = TOKEN;
    const app = express();
    app.post(RUTA, express.urlencoded({ extended: false }), firmaTwilioEnEstado(RUTA, "prueba"), (_req, res) => {
      procesadas++;
      res.status(200).send("OK");
    });
    servidor = app.listen(0);
    await new Promise<void>((ok) => servidor.once("listening", () => ok()));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  });
  afterAll(() => { servidor?.close(); });

  const post = (firma?: string, cuerpo: Record<string, string> = CUERPO) =>
    fetch(`${base}${RUTA}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Forwarded-Host": "mobilink-solutions.com",
        ...(firma ? { "X-Twilio-Signature": firma } : {}),
      },
      body: new URLSearchParams(cuerpo).toString(),
    });

  it("registrar: la llamada sin firma se procesa como siempre", async () => {
    const antes = procesadas;
    expect((await post()).status).toBe(200);
    expect(procesadas).toBe(antes + 1);
  });

  it("exigir: sin firma → 403 y el manejador no se ejecuta", async () => {
    process.env.TWILIO_FIRMA_ESTADO = "exigir";
    const antes = procesadas;
    expect((await post()).status).toBe(403);
    expect((await post("falsa")).status).toBe(403);
    expect(procesadas).toBe(antes);
  });

  it("exigir: la llamada firmada de verdad pasa", async () => {
    process.env.TWILIO_FIRMA_ESTADO = "exigir";
    const antes = procesadas;
    const r = await post(firmar(`https://mobilink-solutions.com${RUTA}`));
    expect(r.status).toBe(200);
    expect(procesadas).toBe(antes + 1);
  });
});

describe("index.ts: los dos callbacks pasan por la comprobación", () => {
  const src = readFileSync(path.resolve(__dirname, "../index.ts"), "utf8");
  for (const ruta of ["/api/whatsapp/status", "/api/administracion/whatsapp-status"]) {
    it(ruta, () => {
      const i = src.indexOf(`"${ruta}",\n  express.urlencoded`);
      expect(i, ruta).toBeGreaterThan(0);
      expect(src.slice(i, i + 400)).toContain(`firmaTwilioEnEstado("${ruta}"`);
    });
  }
});

describe("recuento para verificar en Render", () => {
  it("cuenta válidas e inválidas por ruta, sin datos, y se reinicia", async () => {
    const { anotarVeredicto, resumenYReiniciar } = await import("./firmaCallbackEstado.ts");
    resumenYReiniciar();
    anotarVeredicto("estado de prueba", true);
    anotarVeredicto("estado de prueba", true);
    anotarVeredicto("estado de prueba", false);
    const l = resumenYReiniciar();
    // Una línea de recuento y, como hubo una inválida, una de alerta.
    expect(l).toHaveLength(2);
    expect(l[0]).toContain("2 válidas, 1 inválidas");
    expect(l[1]).toContain("[Twilio][ALERTA]");
    expect(resumenYReiniciar()).toEqual([]);
  });

  it("dice con qué URL casó, qué cabeceras de host llegaron y avisa de las inválidas", async () => {
    const { anotarVeredicto, resumenYReiniciar } = await import("./firmaCallbackEstado.ts");
    resumenYReiniciar();
    const d = { host: "sea-tarragona.onrender.com", reenviado: "app.mobilink.es" };
    anotarVeredicto("estado de prueba", true, { ...d, urlValida: `https://app.mobilink.es${RUTA}?x=1` });
    anotarVeredicto("estado de prueba", true, { ...d, urlValida: `https://app.mobilink.es${RUTA}` });
    anotarVeredicto("estado de prueba", false, { host: "otro.test" });
    const l = resumenYReiniciar();
    expect(l[0]).toContain("URL que casó: https://app.mobilink.es (2)");
    expect(l[0]).not.toContain(RUTA);
    expect(l[0]).toContain("host=sea-tarragona.onrender.com x-forwarded-host=app.mobilink.es (2)");
    expect(l[0]).toContain("host=otro.test x-forwarded-host=- (1)");
    expect(l[1]).toMatch(/^\[Twilio\]\[ALERTA\] estado de prueba: 1 callbacks con firma inválida/);
  });

  it("sin inválidas no hay alerta", async () => {
    const { anotarVeredicto, resumenYReiniciar } = await import("./firmaCallbackEstado.ts");
    resumenYReiniciar();
    anotarVeredicto("estado de prueba", true);
    expect(resumenYReiniciar().some((x) => x.includes("ALERTA"))).toBe(false);
  });

  it("el veredicto dice qué URL candidata casó", () => {
    const base = { host: "mobilink-solutions.com", reenviado: undefined, ruta: RUTA, cuerpo: CUERPO };
    const v = veredictoFirma({ ...base, firma: firmar(`https://sea-tarragona.onrender.com${RUTA}`), modo: "exigir" });
    expect(v.urlValida).toBe(`https://sea-tarragona.onrender.com${RUTA}`);
    expect(veredictoFirma({ ...base, firma: "inventada", modo: "registrar" }).urlValida).toBeNull();
  });
});
