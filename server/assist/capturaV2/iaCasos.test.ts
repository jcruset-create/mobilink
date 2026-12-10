/**
 * La IA de la captura v2 con el cliente REAL de OpenAI contra un servidor
 * local que hace de proveedor: sin clave, respuesta buena, error, conexión
 * cortada y sin respuesta. Nada sale a internet. Lo que se comprueba es lo
 * que ve el análisis (`extraer` con strict): o datos, o un error con motivo.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Modo = "bien" | "error500" | "corta" | "cuelga";
let modo: Modo = "bien";
let peticiones = 0;
let ultimaPeticion = "";
const colgadas: http.ServerResponse[] = [];

const servidor = http.createServer((req, res) => {
  let cuerpo = "";
  req.on("data", (c) => (cuerpo += c));
  req.on("end", () => {
    peticiones++;
    ultimaPeticion = cuerpo;
    if (modo === "corta") { req.socket.destroy(); return; }
    if (modo === "cuelga") { colgadas.push(res); return; }
    if (modo === "error500") {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "fallo simulado del proveedor", type: "server_error" } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "resp_prueba", object: "response", status: "completed", model: "modelo-prueba",
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: '{"campos":{"plate":{"valor":"0000PRB","evidencia":["M1"]}}}', annotations: [] }] }],
      usage: { input_tokens: 1, output_tokens: 1 },
    }));
  });
});

beforeAll(async () => {
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", () => r()));
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  for (const r of colgadas) r.destroy();
  servidor.closeAllConnections();
  await new Promise((r) => servidor.close(r));
  delete process.env.OPENAI_BASE_URL;
  delete process.env.OPENAI_API_KEY;
});
beforeEach(() => {
  vi.resetModules(); // cliente de OpenAI nuevo en cada caso
  peticiones = 0;
  process.env.OPENAI_API_KEY = "sk-ficticia-de-pruebas";
});

async function extraer() {
  const { dependenciasReales } = await import("./dependencias.ts");
  return dependenciasReales.extraer({ system: "Extrae", text: "M1: matrícula 0000PRB (datos ficticios)", images: [] });
}

describe("IA de la captura v2 con el cliente real", () => {
  it("IA apagada (sin clave): error con motivo y ninguna petición", async () => {
    delete process.env.OPENAI_API_KEY;
    await expect(extraer()).rejects.toThrow(/OPENAI_API_KEY no está configurada/);
    expect(peticiones).toBe(0);
  });

  it("IA encendida: devuelve lo extraído, y solo manda el texto ficticio", async () => {
    modo = "bien";
    await expect(extraer()).resolves.toMatchObject({ campos: { plate: { valor: "0000PRB" } } });
    expect(peticiones).toBe(1);
    expect(ultimaPeticion).toContain("0000PRB");
  });

  it("error del proveedor (500): error con motivo, tras pocos intentos acotados", async () => {
    modo = "error500";
    await expect(extraer()).rejects.toThrow(/500|fallo simulado/);
    expect(peticiones).toBeGreaterThan(0);
    expect(peticiones).toBeLessThanOrEqual(18);
  }, 90_000);

  it("conexión cortada sin respuesta: error, no se queda colgado", async () => {
    modo = "corta";
    await expect(extraer()).rejects.toThrow();
    expect(peticiones).toBeGreaterThan(0);
  }, 90_000);

  it("el proveedor no responde: se corta por tiempo y da error", async () => {
    modo = "cuelga";
    const { pedirIA } = await import("../../core/openaiService.ts");
    const r = await pedirIA({ operacion: "prueba.cuelga", proposito: "asistente", prompt: "hola", timeoutMs: 300 });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/time|tiempo|abort/i);
  }, 90_000);
});
