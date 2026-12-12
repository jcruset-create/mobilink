import { describe, expect, it, vi } from "vitest";

import { cuerpoDelPdf, esIOS, esPdf, mensajeDeError, paginaVisorPdf, VIDA_DIRECCION_MS, type Peticion } from "./pdfConSesion.ts";

/** Una respuesta de `fetch` de mentira, con lo justo que se le mira. */
function respuesta(
  estado: number,
  opciones: { json?: unknown; blob?: unknown } = {}
): Response {
  return {
    ok: estado >= 200 && estado < 300,
    status: estado,
    json: async () => {
      if (opciones.json === undefined) throw new Error("no es JSON");
      return opciones.json;
    },
    blob: async () => opciones.blob,
  } as unknown as Response;
}

describe("qué se le dice a quien pulsa cuando no sale el informe", () => {
  /*
   * El mensaje importa más de lo que parece. La avería que motivó esto se vio
   * como «{"error":"No autorizado"}» en una pestaña en blanco, y con eso no hay
   * forma de saber si falta un permiso, si el informe no existe o si el panel
   * está roto. Si el servidor se ha molestado en explicarse, se le hace caso.
   */
  it("manda el mensaje del servidor cuando lo hay", () => {
    expect(mensajeDeError(404, { error: "Asistencia no encontrada" })).toBe(
      "Asistencia no encontrada"
    );
  });

  it("sin mensaje, un 401 o un 403 se explican como lo que son", () => {
    expect(mensajeDeError(401, null)).toBe("No tienes permiso para ver este informe.");
    expect(mensajeDeError(403, {})).toBe("No tienes permiso para ver este informe.");
  });

  it("y cualquier otro al menos lleva el código, para poder preguntar", () => {
    expect(mensajeDeError(500, null)).toBe("No se pudo abrir el informe (error 500).");
  });

  it("un «error» vacío o que no es texto no cuenta como mensaje", () => {
    expect(mensajeDeError(500, { error: "   " })).toBe(
      "No se pudo abrir el informe (error 500)."
    );
    expect(mensajeDeError(500, { error: 42 })).toBe(
      "No se pudo abrir el informe (error 500)."
    );
  });
});

describe("la descarga del PDF", () => {
  it("devuelve el fichero cuando el servidor contesta bien", async () => {
    const pdf = { tipo: "pdf" };
    const peticion = vi.fn(async () => respuesta(200, { blob: pdf })) as unknown as Peticion;
    await expect(cuerpoDelPdf(peticion, "/api/informe.pdf")).resolves.toBe(pdf);
  });

  it("la petición va por el fetch que se le da, que es el que lleva la sesión", async () => {
    /*
     * Éste es el fondo del arreglo. Antes se abría la URL con el token pegado
     * en la cadena de consulta, y una navegación del navegador no puede llevar
     * cabeceras; con el login del hub ese token ya no existe y el enlace salía
     * vacío. Pasando por `fetch`, la sesión viaja donde tiene que viajar.
     */
    const peticion = vi.fn(async () => respuesta(200, { blob: {} }));
    await cuerpoDelPdf(peticion as unknown as Peticion, "/api/informe.pdf");
    expect(peticion).toHaveBeenCalledWith("/api/informe.pdf", { method: "GET" });
  });

  it("no se cuela ninguna credencial en la URL", async () => {
    const vistas: string[] = [];
    const peticion: Peticion = async (url) => {
      vistas.push(url);
      return respuesta(200, { blob: {} });
    };
    await cuerpoDelPdf(peticion, "/api/informe.pdf");
    expect(vistas[0]).not.toContain("token=");
  });

  it("un 401 se convierte en un error que se puede enseñar", async () => {
    const peticion = vi.fn(async () =>
      respuesta(401, { json: { error: "No autorizado" } })
    ) as unknown as Peticion;
    await expect(cuerpoDelPdf(peticion, "/api/informe.pdf")).rejects.toThrow(
      "No autorizado"
    );
  });

  it("y si la respuesta de error ni siquiera es JSON, tampoco revienta", async () => {
    // Pasa cuando contesta el proxy o cae el servidor: devuelve HTML.
    const peticion = vi.fn(async () => respuesta(502)) as unknown as Peticion;
    await expect(cuerpoDelPdf(peticion, "/api/informe.pdf")).rejects.toThrow(
      "No se pudo abrir el informe (error 502)."
    );
  });
});

describe("lo que llega tiene que ser un PDF", () => {
  const bytes = (txt: string) => new TextEncoder().encode(txt);

  it("reconoce la cabecera de un PDF", () => {
    expect(esPdf(bytes("%PDF-1.3"))).toBe(true);
    expect(esPdf(bytes("<!doctype html>"))).toBe(false);
    expect(esPdf(bytes("%PD"))).toBe(false);
  });

  it("si el servidor devuelve otra cosa con un 200, se dice en vez de abrir un visor roto", async () => {
    const html = new Blob(["<!doctype html><html></html>"], { type: "text/html" });
    const peticion = vi.fn(async () => respuesta(200, { blob: html })) as unknown as Peticion;
    await expect(cuerpoDelPdf(peticion, "/api/informe.pdf")).rejects.toThrow("no ha devuelto un PDF");
  });

  it("un PDF sin tipo sale con el tipo puesto, para que el visor lo reconozca", async () => {
    const pdf = new Blob(["%PDF-1.3\n..."]);
    const peticion = vi.fn(async () => respuesta(200, { blob: pdf })) as unknown as Peticion;
    const r = await cuerpoDelPdf(peticion, "/api/informe.pdf");
    expect(r.type).toBe("application/pdf");
  });

  it("la dirección del PDF vive bastante más que un minuto", () => {
    expect(VIDA_DIRECCION_MS).toBeGreaterThanOrEqual(10 * 60_000);
  });
});

describe("paginaVisorPdf", () => {
  it("mete el PDF en un iframe con su título, escapado", () => {
    const html = paginaVisorPdf("blob:https://x/abc", "Informe <1> & \"2\"");
    expect(html).toContain('<iframe src="blob:https://x/abc"');
    expect(html).toContain("<title>Informe &lt;1&gt; &amp; &quot;2&quot;</title>");
    expect(html).not.toContain("<1>");
  });
});

describe("esIOS: en el iPhone el PDF no va dentro del <iframe> (solo se veía la primera página)", () => {
  it("reconoce iPhone y iPad, también el iPad que se presenta como Mac", () => {
    expect(esIOS({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1" })).toBe(true);
    expect(esIOS({ userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)" })).toBe(true);
    expect(esIOS({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", platform: "MacIntel", maxTouchPoints: 5 })).toBe(true);
  });
  it("en ordenador y Android sigue el <iframe> de siempre", () => {
    expect(esIOS({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", platform: "MacIntel", maxTouchPoints: 0 })).toBe(false);
    expect(esIOS({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0", platform: "Win32" })).toBe(false);
    expect(esIOS({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0 Mobile", platform: "Linux armv8l", maxTouchPoints: 5 })).toBe(false);
  });
});

