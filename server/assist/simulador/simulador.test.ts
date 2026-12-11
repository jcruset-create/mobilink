import { readFileSync } from "node:fs";
import { join } from "node:path";

import sharp from "sharp";
import twilio from "twilio";
import { describe, expect, it } from "vitest";

import { esHeic, firmaTwilio, MAX_FICHERO_PROPIO, medioSimulado, simuladorPermitido, sinMetadatos, tipoDeContenido, validarMensajes } from "./index.ts";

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

describe("simulador: foto o PDF propios del iPhone", () => {
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  const pdf = Buffer.from("%PDF-1.7\n%prueba");
  const b64 = (b: Buffer, tipo = "image/jpeg") => `data:${tipo};base64,${b.toString("base64")}`;

  it("acepta JPEG, PNG y PDF por su contenido, no por el nombre ni el tipo que diga el navegador", () => {
    expect(validarMensajes([{ tipo: "propio", datos: b64(jpg) }])[0]).toMatchObject({ tipo: "propio", contentType: "image/jpeg", ext: "jpg" });
    expect(validarMensajes([{ tipo: "propio", datos: b64(png, "application/pdf") }])[0]).toMatchObject({ contentType: "image/png", ext: "png" });
    expect(validarMensajes([{ tipo: "propio", datos: pdf.toString("base64"), texto: "parte" }])[0]).toMatchObject({ contentType: "application/pdf", ext: "pdf", texto: "parte" });
  });

  it("rechaza lo que no es foto ni PDF, lo vacío y lo que pasa del máximo", () => {
    expect(() => validarMensajes([{ tipo: "propio", datos: b64(Buffer.from("GIF89a....")) }])).toThrow(/JPEG o PNG/);
    expect(() => validarMensajes([{ tipo: "propio", datos: b64(Buffer.from("MZ\x90\x00 ejecutable")) }])).toThrow(/JPEG o PNG/);
    expect(() => validarMensajes([{ tipo: "propio", datos: "" }])).toThrow(/vacío/);
    const grande = Buffer.concat([jpg, Buffer.alloc(MAX_FICHERO_PROPIO)]);
    expect(() => validarMensajes([{ tipo: "propio", datos: grande.toString("base64") }])).toThrow(/7 MB/);
    expect(tipoDeContenido(Buffer.alloc(0))).toBeNull();
  });

  it("en base64 cabe en el límite global de 10 MB del JSON del servidor", () => {
    expect(Math.ceil(MAX_FICHERO_PROPIO / 3) * 4 + 1000).toBeLessThan(10 * 1024 * 1024);
  });

  it("los PNG subidos se leen del almacén de pruebas como los JPEG y los PDF", () => {
    const u = "https://roninkyaqspavnggmdfm.supabase.co/storage/v1/object/sign/roadside/simulador/0123456789abcdef01234567.png?token=x";
    const env = { MOBILINK_ENTORNO: "staging", ALTA_SIMULADOR: "1", TWILIO_AUTH_TOKEN: "t", PUBLIC_APP_URL: "https://mobilink-staging.onrender.com", SUPABASE_URL: "https://roninkyaqspavnggmdfm.supabase.co" };
    expect(medioSimulado(u, env)).toBe("simulador/0123456789abcdef01234567.png");
    expect(medioSimulado(u.replace(".png", ".gif"), env)).toBeNull();
  });
});

describe("simulador: HEIC, metadatos y mensajes claros", () => {
  const caja = (marca: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftyp" + marca, "latin1"), Buffer.alloc(16)]);

  it("reconoce HEIC/HEIF del iPhone y lo rechaza con un mensaje que dice cómo enviarla", () => {
    for (const m of ["heic", "heix", "mif1", "hevc", "avif"]) expect(esHeic(caja(m)), m).toBe(true);
    expect(esHeic(caja("isom"))).toBe(false); // un MP4 no es una foto HEIC
    expect(esHeic(Buffer.from([0xff, 0xd8, 0xff]))).toBe(false);
    expect(() => validarMensajes([{ tipo: "propio", datos: caja("heic").toString("base64") }])).toThrow(/HEIC.*Fototeca.*Más compatible/s);
  });

  it("mensajes distintos para vacío, demasiado grande y tipo no admitido", () => {
    expect(() => validarMensajes([{ tipo: "propio", datos: "" }])).toThrow("El fichero está vacío.");
    const grande = Buffer.alloc(MAX_FICHERO_PROPIO + 10, 1).toString("base64");
    expect(() => validarMensajes([{ tipo: "propio", datos: grande }])).toThrow(/pasa de 7 MB\. Elige una foto más pequeña/);
    expect(() => validarMensajes([{ tipo: "propio", datos: Buffer.from("GIF89a....").toString("base64") }])).toThrow(/no se admite: solo fotos JPEG o PNG, o documentos PDF/);
  });

  it("quita la ubicación GPS y el resto del EXIF de las fotos, y respeta la orientación", async () => {
    const original = await sharp({ create: { width: 40, height: 20, channels: 3, background: "#808080" } })
      .jpeg()
      .withExif({ IFD0: { Make: "Apple", Model: "iPhone 13" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "40/1 25/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "3/1 42/1 0/1" } })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const antes = await sharp(original).metadata();
    expect(antes.orientation).toBe(6);
    expect(antes.exif).toBeDefined();
    expect(antes.exif!.toString("latin1")).toContain("iPhone 13");
    // Etiqueta 0x8825 (puntero al bloque GPS), en cualquier orden de bytes.
    const tieneGps = (b: Buffer) => b.includes(Buffer.from([0x88, 0x25])) || b.includes(Buffer.from([0x25, 0x88]));
    expect(tieneGps(antes.exif!)).toBe(true);

    const limpia = await sinMetadatos(original, "jpg");
    const despues = await sharp(limpia).metadata();
    expect(despues.exif).toBeUndefined();
    expect(despues.xmp).toBeUndefined();
    expect(despues.iptc).toBeUndefined();
    expect(limpia.toString("latin1")).not.toContain("iPhone 13");
    expect(limpia.includes(Buffer.from("Exif\0\0", "latin1"))).toBe(false);
    // Orientación 6 = girada 90°: se aplica antes de quitar el EXIF.
    expect([despues.width, despues.height]).toEqual([20, 40]);
    expect(tipoDeContenido(limpia)?.ext).toBe("jpg");
  });

  it("los PNG también salen sin metadatos y los PDF no se tocan", async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: "#ff0000" } }).png().withExif({ IFD0: { Model: "iPhone 13" } }).toBuffer();
    const limpio = await sinMetadatos(png, "png");
    expect((await sharp(limpio).metadata()).exif).toBeUndefined();
    expect(tipoDeContenido(limpio)?.ext).toBe("png");
    const pdf = Buffer.from("%PDF-1.7\n%prueba");
    expect(await sinMetadatos(pdf, "pdf")).toBe(pdf);
  });

  it("una foto dañada da un mensaje claro, no un error interno", async () => {
    await expect(sinMetadatos(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), "jpg")).rejects.toThrow(/dañada/);
  });
});

