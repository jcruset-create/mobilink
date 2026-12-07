/**
 * Qué se le dice al panel cuando la llamada a la pasarela falla por la red.
 * «Dispositivo desconectado» (OFFLINE) sólo si es SEGURO que la orden no salió;
 * si la conexión se cortó después de mandarla, «sin confirmar» (TIMEOUT).
 */
import http from "node:http";
import net from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { GatewayAdapter, sinConectar } from "./gateway.ts";
import type { DispositivoAcceso, SalidaAcceso } from "./types.ts";

const SECRETO = "s".repeat(40);
const dispositivo = { gatewayKey: "reus-puerta-01" } as unknown as DispositivoAcceso;
const salida = { gatewayDoorKey: "reus-principal", idempotencyKey: "evento-1", solicitante: { tipo: "admin" } } as unknown as SalidaAcceso;

let cortador: net.Server;
let puertoCortador = 0;
let recibidas = 0;

beforeAll(async () => {
  // Acepta la conexión, lee la petición entera y cuelga sin contestar.
  cortador = net.createServer((s) => {
    s.once("data", () => {
      recibidas++;
      s.destroy();
    });
  });
  await new Promise<void>((ok) => cortador.listen(0, "127.0.0.1", ok));
  puertoCortador = (cortador.address() as net.AddressInfo).port;
});
afterAll(() => cortador.close());
afterEach(() => {
  delete process.env.ACCESS_GATEWAY_URL;
  delete process.env.ACCESS_GATEWAY_SECRET;
  delete process.env.ACCESS_GATEWAY_CF_CLIENT_ID;
  delete process.env.ACCESS_GATEWAY_CF_CLIENT_SECRET;
});

/** Servidor HTTP de usar y tirar que contesta lo que se le diga y apunta lo que recibe. */
async function servidor(contestar: (req: http.IncomingMessage, res: http.ServerResponse) => void) {
  const vistas: http.IncomingHttpHeaders[] = [];
  const s = http.createServer((req, res) => {
    vistas.push(req.headers);
    req.resume();
    req.on("end", () => contestar(req, res));
  });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(s.address() as net.AddressInfo).port}`;
  return { url, vistas, cerrar: () => new Promise<void>((ok) => s.close(() => ok())) };
}

async function puertoCerrado(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const p = (s.address() as net.AddressInfo).port;
  await new Promise<void>((ok) => s.close(() => ok()));
  return p;
}

describe("pasarela · fallos de red", () => {
  it("sinConectar reconoce sólo los errores de antes de mandar nada", () => {
    expect(sinConectar({ cause: { code: "ECONNREFUSED" } })).toBe(true);
    expect(sinConectar({ cause: { cause: { code: "ENOTFOUND" } } })).toBe(true);
    expect(sinConectar({ cause: { code: "UND_ERR_SOCKET" } })).toBe(false);
    expect(sinConectar({ cause: { code: "ECONNRESET" } })).toBe(false);
    expect(sinConectar(new Error("x"))).toBe(false);
    expect(sinConectar(undefined)).toBe(false);
  });

  it("sin nadie escuchando: OFFLINE (la orden no salió)", async () => {
    process.env.ACCESS_GATEWAY_URL = `http://127.0.0.1:${await puertoCerrado()}`;
    process.env.ACCESS_GATEWAY_SECRET = SECRETO;
    const r = await new GatewayAdapter().activateOutput(dispositivo, salida);
    expect(r.ok).toBe(false);
    expect(r.code).toBe("OFFLINE");
  });

  it("conexión cortada después de mandar la orden: TIMEOUT (sin confirmar), nunca OFFLINE", async () => {
    process.env.ACCESS_GATEWAY_URL = `http://127.0.0.1:${puertoCortador}`;
    process.env.ACCESS_GATEWAY_SECRET = SECRETO;
    const antes = recibidas;
    const r = await new GatewayAdapter().activateOutput(dispositivo, salida);
    expect(recibidas).toBe(antes + 1); // la orden llegó al otro lado
    expect(r.ok).toBe(false);
    expect(r.code).toBe("TIMEOUT");
    expect(r.message).toMatch(/no se sabe si la orden llegó/);
  });
});

describe("pasarela · Cloudflare Access (opcional)", () => {
  it("con token de servicio manda sus cabeceras, además de la firma", async () => {
    const srv = await servidor((_q, r) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ ok: true, estado: "impulso_confirmado" })); });
    process.env.ACCESS_GATEWAY_URL = srv.url;
    process.env.ACCESS_GATEWAY_SECRET = SECRETO;
    process.env.ACCESS_GATEWAY_CF_CLIENT_ID = "id-de-prueba.access";
    process.env.ACCESS_GATEWAY_CF_CLIENT_SECRET = "secreto-de-prueba";
    const r = await new GatewayAdapter().activateOutput(dispositivo, salida);
    await srv.cerrar();
    expect(r.ok).toBe(true);
    expect(srv.vistas[0]["cf-access-client-id"]).toBe("id-de-prueba.access");
    expect(srv.vistas[0]["cf-access-client-secret"]).toBe("secreto-de-prueba");
    expect(srv.vistas[0]["x-mobilink-signature"]).toMatch(/^v1=[0-9a-f]{64}$/);
  });

  it("sin token de servicio no manda cabeceras de Cloudflare; con sólo una de las dos, no se configura", async () => {
    const srv = await servidor((_q, r) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ ok: true, estado: "impulso_confirmado" })); });
    process.env.ACCESS_GATEWAY_URL = srv.url;
    process.env.ACCESS_GATEWAY_SECRET = SECRETO;
    await new GatewayAdapter().activateOutput(dispositivo, salida);
    expect(srv.vistas[0]["cf-access-client-id"]).toBeUndefined();
    process.env.ACCESS_GATEWAY_CF_CLIENT_ID = "solo-el-id";
    const r = await new GatewayAdapter().activateOutput(dispositivo, salida);
    await srv.cerrar();
    expect(r).toMatchObject({ ok: false, code: "NOT_CONFIGURED" });
    expect(srv.vistas).toHaveLength(1);
  });

  it("Cloudflare Access rechaza (302 al login): no se sigue la redirección y es AUTH_FAILED", async () => {
    let otroSitio = 0;
    const login = await servidor((_q, r) => { otroSitio++; r.end("<html>login</html>"); });
    const srv = await servidor((_q, r) => { r.statusCode = 302; r.setHeader("location", `${login.url}/cdn-cgi/access/login`); r.end(); });
    process.env.ACCESS_GATEWAY_URL = srv.url;
    process.env.ACCESS_GATEWAY_SECRET = SECRETO;
    const r = await new GatewayAdapter().activateOutput(dispositivo, salida);
    await srv.cerrar();
    await login.cerrar();
    expect(otroSitio).toBe(0); // ni la firma ni el token salen hacia otro sitio
    expect(r).toMatchObject({ ok: false, code: "AUTH_FAILED" });
  });

  it("un 403 de Cloudflare (HTML) es AUTH_FAILED, no «orden fallida»", async () => {
    const srv = await servidor((_q, r) => { r.statusCode = 403; r.setHeader("content-type", "text/html"); r.end("<html>Forbidden</html>"); });
    process.env.ACCESS_GATEWAY_URL = srv.url;
    process.env.ACCESS_GATEWAY_SECRET = SECRETO;
    const r = await new GatewayAdapter().activateOutput(dispositivo, salida);
    await srv.cerrar();
    expect(r).toMatchObject({ ok: false, code: "AUTH_FAILED" });
  });

  it("un proxy que contesta en lugar de la pasarela: 530 (túnel caído) es OFFLINE; 502/504 son «sin confirmar», nunca «la salida falla»", async () => {
    const casos: [number, string][] = [[530, "OFFLINE"], [522, "OFFLINE"], [502, "TIMEOUT"], [504, "TIMEOUT"], [524, "TIMEOUT"]];
    for (const [codigo, esperado] of casos) {
      const srv = await servidor((_q, r) => { r.statusCode = codigo; r.setHeader("content-type", "text/html"); r.end("<html>error</html>"); });
      process.env.ACCESS_GATEWAY_URL = srv.url;
      process.env.ACCESS_GATEWAY_SECRET = SECRETO;
      const r = await new GatewayAdapter().activateOutput(dispositivo, salida);
      await srv.cerrar();
      expect({ codigo, code: r.code, ok: r.ok }).toEqual({ codigo, code: esperado, ok: false });
    }
  });

  it("las respuestas de la propia pasarela se siguen interpretando igual", async () => {
    const casos: [number, object, string | undefined][] = [
      [200, { ok: true, estado: "impulso_confirmado" }, undefined],
      [504, { ok: false, estado: "desconocido" }, "TIMEOUT"],
      [503, { ok: false, estado: "error_comunicacion" }, "OFFLINE"],
      [423, { ok: false, estado: "rechazada", codigo: "EN_LABORATORIO" }, "OUTPUT_FAILED"],
    ];
    for (const [codigo, cuerpo, esperado] of casos) {
      const srv = await servidor((_q, r) => { r.statusCode = codigo; r.setHeader("content-type", "application/json"); r.end(JSON.stringify(cuerpo)); });
      process.env.ACCESS_GATEWAY_URL = srv.url;
      process.env.ACCESS_GATEWAY_SECRET = SECRETO;
      const r = await new GatewayAdapter().activateOutput(dispositivo, salida);
      await srv.cerrar();
      expect(r.code).toBe(esperado);
    }
  });
});
