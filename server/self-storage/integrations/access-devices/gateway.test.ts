/**
 * Qué se le dice al panel cuando la llamada a la pasarela falla por la red.
 * «Dispositivo desconectado» (OFFLINE) sólo si es SEGURO que la orden no salió;
 * si la conexión se cortó después de mandarla, «sin confirmar» (TIMEOUT).
 */
import http from "node:http";
import net from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { GatewayAdapter, infoPasarela, olvidarRegistroPasarela, sinConectar } from "./gateway.ts";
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

/** Configura el adaptador contra un servidor de prueba que contesta `status` con `cuerpo` (JSON) o HTML. */
async function conRespuesta(status: number, cuerpo: object | string) {
  const srv = await servidor((_q, r) => {
    r.statusCode = status;
    if (typeof cuerpo === "string") {
      r.setHeader("content-type", "text/html");
      r.end(cuerpo);
    } else {
      r.setHeader("content-type", "application/json");
      r.end(JSON.stringify(cuerpo));
    }
  });
  process.env.ACCESS_GATEWAY_URL = srv.url;
  process.env.ACCESS_GATEWAY_SECRET = SECRETO;
  return srv;
}

describe("INC-02 · fallos clasificados por CAPAS (códigos estructurados, no textos)", () => {
  it("Cloudflare Access: 403 HTML → capa cloudflare_access (probable); redirección → cloudflare_access (confirmada); la orden no salió", async () => {
    let srv = await conRespuesta(403, "<html>Forbidden</html>");
    const r = await new GatewayAdapter().testConnection(dispositivo);
    await srv.cerrar();
    expect(r).toMatchObject({ ok: false, code: "AUTH_FAILED", diagnosis: { capa: "cloudflare_access", certeza: "probable", codigo: "CF_ACCESS_DENEGADO" } });
    srv = await servidor((_q, res) => { res.statusCode = 302; res.setHeader("location", "https://x.cloudflareaccess.com/cdn-cgi/access/login"); res.end(); });
    process.env.ACCESS_GATEWAY_URL = srv.url;
    process.env.ACCESS_GATEWAY_SECRET = SECRETO;
    const a = await new GatewayAdapter().activateOutput(dispositivo, salida);
    await srv.cerrar();
    expect(a).toMatchObject({ ok: false, code: "AUTH_FAILED", delivery: "no_enviada", diagnosis: { capa: "cloudflare_access", certeza: "confirmada" } });
  });

  it("túnel desconectado (530) → cloudflare_tunnel, confirmada", async () => {
    const srv = await conRespuesta(530, "<html>Error 1033</html>");
    const r = await new GatewayAdapter().testConnection(dispositivo);
    await srv.cerrar();
    expect(r).toMatchObject({ ok: false, code: "OFFLINE", diagnosis: { capa: "cloudflare_tunnel", certeza: "confirmada", codigo: "CF_TUNEL_DESCONECTADO" } });
  });

  it("INC-02 · pasarela PARADA con el túnel arriba (502 de cloudflared): «la pasarela no contesta», NUNCA «el router no contesta»", async () => {
    const srv = await conRespuesta(502, "<html>Bad gateway</html>");
    const r = await new GatewayAdapter().testConnection(dispositivo);
    await srv.cerrar();
    expect(r.diagnosis).toEqual({ capa: "pasarela", certeza: "probable", codigo: "PASARELA_NO_CONTESTA" });
    expect(r.message).not.toMatch(/router no contesta/i);
    expect(r.message).toMatch(/pasarela/i);
  });

  it("pasarela sin nadie escuchando (puerto cerrado) → capa pasarela, no enviada", async () => {
    process.env.ACCESS_GATEWAY_URL = `http://127.0.0.1:${await puertoCerrado()}`;
    process.env.ACCESS_GATEWAY_SECRET = SECRETO;
    const a = await new GatewayAdapter().activateOutput(dispositivo, salida);
    expect(a).toMatchObject({ ok: false, code: "OFFLINE", delivery: "no_enviada", diagnosis: { capa: "pasarela", codigo: "SIN_CONEXION_PASARELA" } });
  });

  it("firma rechazada por la pasarela (401 con su JSON) → firma_hmac, confirmada", async () => {
    const srv = await conRespuesta(401, { ok: false, codigo: "FIRMA", mensaje: "Petición sin firma válida." });
    const r = await new GatewayAdapter().testConnection(dispositivo);
    await srv.cerrar();
    expect(r).toMatchObject({ ok: false, code: "AUTH_FAILED", diagnosis: { capa: "firma_hmac", certeza: "confirmada" } });
  });

  it("la PASARELA contesta y dice que el ROUTER no (online:false): ahora sí es el router/VPN; TLS e autenticación RutOS con su capa", async () => {
    const casos: [string, string, string][] = [
      ["SIN_CONEXION", "vpn_rms", "probable"],
      ["HUELLA_DISTINTA", "tls_router", "confirmada"],
      ["CERTIFICADO", "tls_router", "confirmada"],
      ["AUTENTICACION", "auth_rutos", "confirmada"],
      ["DESTINO_NO_PERMITIDO", "resolucion_router", "confirmada"],
      ["HTTP", "api_rutos", "confirmada"],
    ];
    for (const [codigo, capa, certeza] of casos) {
      const srv = await conRespuesta(200, { ok: true, online: false, codigo, mensaje: "x" });
      const r = await new GatewayAdapter().testConnection(dispositivo);
      await srv.cerrar();
      expect({ codigo, d: r.diagnosis }).toEqual({ codigo, d: { capa, certeza, codigo } });
    }
  });

  it("un 404 que NO es de la pasarela no se toma por «no está en su registro»; uno de la pasarela, sí", async () => {
    let srv = await conRespuesta(404, "<html>Not found</html>");
    let r = await new GatewayAdapter().testConnection(dispositivo);
    await srv.cerrar();
    expect(r.code).not.toBe("NOT_CONFIGURED");
    expect(r.diagnosis?.capa).toBe("config_mobilink");
    srv = await conRespuesta(404, { ok: false, codigo: "NO_EXISTE", mensaje: "No hay ningún dispositivo con esa clave." });
    r = await new GatewayAdapter().testConnection(dispositivo);
    await srv.cerrar();
    expect(r).toMatchObject({ code: "NOT_CONFIGURED", diagnosis: { capa: "registro_pasarela", certeza: "confirmada", codigo: "NO_EXISTE" } });
  });

  it("apertura: estado desconocido (sin confirmar) → apertura_incierta; impulso no confirmado por el router → SIN_CONFIRMAR", async () => {
    let srv = await conRespuesta(504, { ok: false, estado: "desconocido", codigo: "SIN_RESPUESTA", modo: "real" });
    let a = await new GatewayAdapter().activateOutput(dispositivo, salida);
    await srv.cerrar();
    expect(a).toMatchObject({ code: "TIMEOUT", delivery: "desconocida", mode: "real" });
    srv = await conRespuesta(504, { ok: false, estado: "desconocido", codigo: "SIN_CONFIRMAR", modo: "real" });
    a = await new GatewayAdapter().activateOutput(dispositivo, salida);
    await srv.cerrar();
    expect(a.diagnosis).toEqual({ capa: "estado_salida", certeza: "confirmada", codigo: "SIN_CONFIRMAR" });
  });
});

describe("INC-01 · el modo es el de la RESPUESTA de la operación", () => {
  it("la apertura devuelve el modo que dice la pasarela al ejecutarla, con su operación y tiempos", async () => {
    for (const modo of ["simulacion", "real"] as const) {
      const srv = await conRespuesta(200, { ok: true, estado: "impulso_confirmado", modo, operacion: "op-1", enPasarelaMs: 2854, latenciaMs: 2700, tiempos: { conexionReutilizada: true } });
      const a = await new GatewayAdapter().activateOutput(dispositivo, salida);
      await srv.cerrar();
      expect(a).toMatchObject({ ok: true, mode: modo, delivery: "enviada", operationId: "op-1", gatewayMs: 2854, routerMs: 2700, sessionReused: true });
      expect(a.requestId).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it("si la pasarela no dice el modo, queda null (nunca se supone)", async () => {
    const srv = await conRespuesta(200, { ok: true, estado: "impulso_confirmado" });
    const a = await new GatewayAdapter().activateOutput(dispositivo, salida);
    await srv.cerrar();
    expect(a.mode).toBeNull();
  });
});

describe("INC-03 · el registro de la pasarela: un fallo de comunicación NUNCA es una lista vacía", () => {
  it("consultado → presente/ausente fiable; inalcanzable → último registro bueno marcado ANTIGUO; recuperación → fresco otra vez", async () => {
    olvidarRegistroPasarela();
    let srv = await conRespuesta(200, { ok: true, modo: "simulacion", dispositivos: [{ clave: "reus-puerta-01", nombre: "P1", modelo: "RUT241", protegidos: 3, etapa: "laboratorio" }], puertas: [] });
    let i = await infoPasarela();
    await srv.cerrar();
    expect(i).toMatchObject({ registry: "consultado", stale: false, reachable: true, mode: "simulacion" });
    expect(i.devices.map((d) => [d.key, d.stage])).toEqual([["reus-puerta-01", "laboratorio"]]);

    // Pasarela parada detrás del túnel: 502 de Cloudflare.
    srv = await conRespuesta(502, "<html>Bad gateway</html>");
    i = await infoPasarela();
    await srv.cerrar();
    expect(i).toMatchObject({ registry: "inalcanzable", reachable: false, stale: true });
    expect(i.devices.map((d) => d.key)).toEqual(["reus-puerta-01"]); // el último conocido, no []
    expect(i.diagnosis?.capa).toBe("pasarela");

    // Token de Cloudflare malo.
    srv = await conRespuesta(403, "<html>Forbidden</html>");
    i = await infoPasarela();
    await srv.cerrar();
    expect(i).toMatchObject({ registry: "error_autenticacion", stale: true });

    // Error de la propia pasarela.
    srv = await conRespuesta(500, { ok: false, codigo: "ERROR", mensaje: "Error interno de la pasarela." });
    i = await infoPasarela();
    await srv.cerrar();
    expect(i).toMatchObject({ registry: "error_servidor", reachable: true, stale: true });

    // Vuelve: registro fresco y el dispositivo AUSENTE se puede afirmar.
    srv = await conRespuesta(200, { ok: true, modo: "real", dispositivos: [], puertas: [] });
    i = await infoPasarela();
    await srv.cerrar();
    expect(i).toMatchObject({ registry: "consultado", stale: false, mode: "real", devices: [] });
  });

  it("sin registro bueno previo, un fallo no inventa nada: lista vacía PERO marcada como no consultada", async () => {
    olvidarRegistroPasarela();
    process.env.ACCESS_GATEWAY_URL = `http://127.0.0.1:${await puertoCerrado()}`;
    process.env.ACCESS_GATEWAY_SECRET = SECRETO;
    const i = await infoPasarela();
    expect(i).toMatchObject({ registry: "inalcanzable", stale: false, reachable: false, lastGoodAt: null });
  });
});
