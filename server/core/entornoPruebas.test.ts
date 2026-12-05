/**
 * Mobilink Staging: en pruebas no sale nada real (core/entornoPruebas.ts).
 *
 * Cada prueba comprueba una VÍA de salida con el cliente de verdad cuando lo
 * hay (Twilio, nodemailer), sin red: si el bloqueo fallara, la petición
 * intentaría salir y la prueba lo vería porque esperaría el error de staging.
 */

import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import type { AddressInfo } from "node:net";

import { describe, expect, it, vi } from "vitest";

const ENV = {
  MOBILINK_ENTORNO: "staging",
  DATABASE_URL: "postgresql://postgres.stagingref:x@aws-0-eu-west-1.pooler.supabase.com:6543/postgres",
  SUPABASE_URL: "https://stagingref.supabase.co",
  STAGING_HOSTS_PERMITIDOS: "simulador.pruebas.test, sea-tarragona.onrender.com",
};

const errorDe = (e: unknown) => (e as { code?: string }).code;

function esperarError(emisor: { once: (ev: "error", f: (e: Error) => void) => unknown }): Promise<Error> {
  return new Promise((ok) => emisor.once("error", ok));
}

describe("sin MOBILINK_ENTORNO (producción)", () => {
  it("no toca nada al importarse", async () => {
    const requestAntes = https.request;
    const connectAntes = net.connect;
    const m = await import("./entornoPruebas.ts");
    expect(m.entornoPruebasActivo()).toBe(false);
    expect(https.request).toBe(requestAntes);
    expect(net.connect).toBe(connectAntes);
  });

  it("si la base no está marcada, sigue sin activarse", async () => {
    const m = await import("./entornoPruebas.ts");
    await m.comprobarMarcaDePruebas(async () => ({ rows: [{ m: "" }] }));
    expect(m.entornoPruebasActivo()).toBe(false);
  });
});

describe("con MOBILINK_ENTORNO=staging", () => {
  it("se niega a arrancar contra la base o el Supabase de producción", async () => {
    vi.resetModules();
    const m = await import("./entornoPruebas.ts");
    const salir = vi.fn(() => { throw new Error("salida"); }) as unknown as (c: number) => never;
    expect(() => m.activarEntornoPruebas({ ...ENV, DATABASE_URL: `postgresql://postgres.${m.REF_PRODUCCION}:x@host/postgres` }, salir)).toThrow("salida");
    expect(salir).toHaveBeenCalledWith(1);
    expect(() => m.activarEntornoPruebas({ ...ENV, SUPABASE_URL: `https://${m.REF_PRODUCCION}.supabase.co` }, salir)).toThrow("salida");
    expect(m.entornoPruebasActivo()).toBe(false);
  });

  it("solo deja salir hacia la base, el Supabase de pruebas, local y la lista; nunca a producción", async () => {
    vi.resetModules();
    const m = await import("./entornoPruebas.ts");
    m.activarEntornoPruebas(ENV);
    expect(m.hostPermitido("aws-0-eu-west-1.pooler.supabase.com")).toBe(true);
    expect(m.hostPermitido("stagingref.supabase.co")).toBe(true);
    expect(m.hostPermitido("127.0.0.1")).toBe(true);
    expect(m.hostPermitido("simulador.pruebas.test")).toBe(true);
    // Producción, ni aunque alguien la ponga en la lista.
    expect(m.hostPermitido("sea-tarragona.onrender.com")).toBe(false);
    expect(m.hostPermitido(`${m.REF_PRODUCCION}.supabase.co`)).toBe(false);
    expect(m.hostPermitido("api.twilio.com")).toBe(false);
  });

  it("fetch a un servicio externo: rechazado", async () => {
    await expect(fetch("https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json")).rejects.toMatchObject({ code: "STAGING_BLOQUEADO" });
    await expect(fetch(new URL("https://graph.facebook.com/v19.0/me/messages"))).rejects.toMatchObject({ code: "STAGING_BLOQUEADO" });
  });

  it("https.request / https.get / http.request: error asíncrono, sin tumbar el proceso", async () => {
    const r1 = https.request("https://fcm.googleapis.com/fcm/send", { method: "POST" });
    r1.end();
    expect(errorDe(await esperarError(r1))).toBe("STAGING_BLOQUEADO");
    const r2 = https.get({ hostname: "api.webfleet.com", path: "/extern" });
    expect(errorDe(await esperarError(r2))).toBe("STAGING_BLOQUEADO");
    const r3 = http.request({ host: "partner.ejemplo.com", port: 80, path: "/webhook" });
    r3.end();
    expect(errorDe(await esperarError(r3))).toBe("STAGING_BLOQUEADO");
  });

  it("net y tls (SMTP, sockets directos): error asíncrono", async () => {
    const s1 = net.connect({ host: "smtp.gmail.com", port: 587 });
    expect(errorDe(await esperarError(s1))).toBe("STAGING_BLOQUEADO");
    const s2 = net.createConnection(25, "mail.ejemplo.com");
    expect(errorDe(await esperarError(s2))).toBe("STAGING_BLOQUEADO");
    const s3 = tls.connect({ host: "smtp.office365.com", port: 465 });
    expect(errorDe(await esperarError(s3))).toBe("STAGING_BLOQUEADO");
  });

  it("el cliente de Twilio no puede mandar un WhatsApp", async () => {
    const twilio = (await import("twilio")).default;
    const cliente = twilio("AC00000000000000000000000000000000", "token-falso");
    await expect(
      cliente.messages.create({ from: "whatsapp:+14155238886", to: "whatsapp:+34600000000", body: "prueba" }),
    ).rejects.toThrow(/STAGING|bloqueada/);
  });

  it("nodemailer no puede mandar un correo", async () => {
    const nodemailer = (await import("nodemailer")).default;
    // nodemailer resuelve el nombre por DNS y conecta a la IP: una IP que no
    // está en la lista se corta igual. Aquí, una IP de documentación (sin DNS).
    const t = nodemailer.createTransport({ host: "203.0.113.5", port: 587, auth: { user: "a@b.c", pass: "x" } });
    await expect(t.sendMail({ from: "a@b.c", to: "c@d.e", subject: "x", text: "x" })).rejects.toThrow(/STAGING|bloqueada/);
  });

  it("lo permitido sigue funcionando (un servidor local)", async () => {
    const srv = http.createServer((_q, r) => r.end("ok"));
    await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", () => ok()));
    const puerto = (srv.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${puerto}/`);
    expect(await res.text()).toBe("ok");
    srv.close();
  });

  it("deja constancia de lo bloqueado", async () => {
    const m = await import("./entornoPruebas.ts");
    const hosts = m.bloqueosRegistrados().map((b) => b.host);
    expect(hosts).toEqual(expect.arrayContaining(["api.twilio.com", "smtp.gmail.com", "fcm.googleapis.com"]));
  });
});

describe("red de seguridad: la marca de la base", () => {
  it("si la base está marcada como de pruebas, se activa aunque falte la variable", async () => {
    vi.resetModules();
    const m = await import("./entornoPruebas.ts");
    expect(m.entornoPruebasActivo()).toBe(false);
    await m.comprobarMarcaDePruebas(async () => ({ rows: [{ m: "pruebas" }] }));
    expect(m.entornoPruebasActivo()).toBe(true);
  });
});
