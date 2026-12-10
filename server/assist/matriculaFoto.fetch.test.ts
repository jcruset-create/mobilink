/**
 * La lectura de matrícula con el `pedirIA` DE VERDAD y la red simulada.
 *
 * La otra prueba sustituye `pedirIA`; ésta deja la capa de IA entera (cliente
 * de OpenAI, reintentos, esquema estricto) y solo cambia `fetch`. Comprueba
 * que lo que sale por la red es lo que se espera y que sin clave no sale nada.
 * Nunca llega a OpenAI: la clave es ficticia y `fetch` no sale del proceso.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CLAVE = process.env.OPENAI_API_KEY;
const URL_FOTO = "https://almacen.invalid/roadside/1/matricula_camion_1.jpg";

/** Una respuesta de la Responses API con este texto. */
function respuestaResponses(texto: string): Response {
  return new Response(JSON.stringify({
    id: "resp_simulada", object: "response", status: "completed", model: "simulado",
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: texto, annotations: [] }] }],
    usage: { input_tokens: 1, output_tokens: 1 },
  }), { status: 200, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  vi.resetModules();   // cliente de OpenAI nuevo, que coge el fetch simulado
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  if (CLAVE === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = CLAVE;
});

describe("lectura de matrícula con la red simulada", () => {
  it("IA no configurada: no sale ninguna petición y no se lee nada", async () => {
    delete process.env.OPENAI_API_KEY;
    const red = vi.fn();
    vi.stubGlobal("fetch", red);
    const M = await import("./matriculaFoto.ts");
    expect(await M.detectBothPlatesFromImage(URL_FOTO)).toEqual({ white: null, red: null, whiteCountry: null });
    expect(await M.detectPlateFromImage(URL_FOTO, { preferColor: "red" })).toBeNull();
    expect(red).not.toHaveBeenCalled();
  });

  it("con IA: pide /responses con la foto y el esquema, y normaliza lo que vuelve", async () => {
    process.env.OPENAI_API_KEY = "sk-ficticia-de-pruebas";
    const red = vi.fn<(url: string | URL | Request, init?: RequestInit) => Promise<Response>>(async () =>
      respuestaResponses(JSON.stringify({ blanca: "1234 bcd", roja: "R-1234-BCD", pais: "E" })));
    vi.stubGlobal("fetch", red);
    const M = await import("./matriculaFoto.ts");

    expect(await M.detectBothPlatesFromImage(URL_FOTO)).toEqual({ white: "1234BCD", red: "R1234BCD", whiteCountry: "E" });

    expect(red).toHaveBeenCalledTimes(1);
    const [url, init] = red.mock.calls[0];
    expect(String(url)).toMatch(/\/responses$/);
    const cuerpo = JSON.parse(String(init?.body));
    expect(cuerpo.text.format).toMatchObject({ type: "json_schema", name: "matriculas", strict: true });
    expect(cuerpo.input[0].content).toContainEqual({ type: "input_image", image_url: URL_FOTO, detail: "high" });
  });

  it("error de petición (400): un solo intento y nada leído", async () => {
    process.env.OPENAI_API_KEY = "sk-ficticia-de-pruebas";
    const red = vi.fn(async () => new Response(JSON.stringify({ error: { message: "mala petición" } }),
      { status: 400, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", red);
    const M = await import("./matriculaFoto.ts");
    expect(await M.detectBothPlatesFromImage(URL_FOTO)).toEqual({ white: null, red: null, whiteCountry: null });
    expect(red).toHaveBeenCalledTimes(1);
  });

  it("respuesta que no es JSON con esquema → nada leído", async () => {
    process.env.OPENAI_API_KEY = "sk-ficticia-de-pruebas";
    vi.stubGlobal("fetch", vi.fn(async () => respuestaResponses("no puedo leer la matrícula")));
    const M = await import("./matriculaFoto.ts");
    expect(await M.detectBothPlatesFromImage(URL_FOTO)).toEqual({ white: null, red: null, whiteCountry: null });
  });
});
