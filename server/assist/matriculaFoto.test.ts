/**
 * Lectura de la matrícula de una foto con la IA SIMULADA.
 *
 * En staging no hay clave de OpenAI, así que la foto de la matrícula de una
 * asistencia no se podía probar en ningún sitio. Aquí `pedirIA` es un doble:
 * cada prueba dice qué «contesta la IA» y se comprueba qué matrícula sale y
 * qué se escribiría en la asistencia. Sin red y sin clave.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PeticionIA, RespuestaIA } from "../core/openaiService.ts";

const pedirIA = vi.fn<(req: PeticionIA) => Promise<RespuestaIA<unknown>>>();
vi.mock("../core/openaiService.ts", () => ({ pedirIA: (req: PeticionIA) => pedirIA(req) }));

const M = await import("./matriculaFoto.ts");

/** Lo que devolvería `pedirIA` con una respuesta buena. */
function contesta(datos: unknown, texto = datos == null ? "" : JSON.stringify(datos)): RespuestaIA<unknown> {
  return { ok: true, texto, datos: datos ?? undefined, modelo: "simulado", duracionMs: 1 };
}
/** Y con un fallo (sin clave, timeout, 500…): `pedirIA` nunca lanza. */
function falla(error: string): RespuestaIA<unknown> {
  return { ok: false, texto: "", modelo: "simulado", duracionMs: 1, error };
}
const URL_FOTO = "https://almacen.invalid/roadside/1/matricula_camion_1.jpg";

beforeEach(() => {
  pedirIA.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("matriculaLeidaValida", () => {
  it.each([
    ["1234BCD", "1234BCD"],
    ["1234 bcd", "1234BCD"],
    ["1234-BCD", "1234BCD"],
    [" m-1234-ab ", "M1234AB"],        // formato provincial antiguo
    ["R-1234-BCD", "R1234BCD"],        // remolque
    ["r 1234 bcd", "R1234BCD"],
    ["AB-123-CD", "AB123CD"],          // Francia
    ["WOB-AB 1234", "WOBAB1234"],      // Alemania, la más larga habitual
  ])("%j → %j", (entrada, salida) => {
    expect(M.matriculaLeidaValida(entrada)).toBe(salida);
  });

  it.each([null, undefined, "", "NONE", "none", "1234", "No se puede leer", "ILEGIBLE", "SIN MATRICULA",
    "La matrícula es 1234BCD"])("%j no es una matrícula", (entrada) => {
    expect(M.matriculaLeidaValida(entrada)).toBeNull();
  });
});

describe("detectBothPlatesFromImage (foto del camión)", () => {
  it("lee la tractora y pide a la IA lo correcto: la foto, esquema estricto, operación", async () => {
    pedirIA.mockResolvedValue(contesta({ blanca: "1234BCD", roja: null, pais: "E" }));
    expect(await M.detectBothPlatesFromImage(URL_FOTO)).toEqual({ white: "1234BCD", red: null, whiteCountry: "E" });
    const req = pedirIA.mock.calls[0][0];
    expect(req.operacion).toBe("assist.detectBothPlates");
    expect(req.imagenes).toEqual([{ url: URL_FOTO }]);
    expect(req.esquema?.nombre).toBe("matriculas");
  });

  it("normaliza espacios, guiones y minúsculas de las dos", async () => {
    pedirIA.mockResolvedValue(contesta({ blanca: " 1234-bcd ", roja: "r-1234 bcd", pais: null }));
    expect(await M.detectBothPlatesFromImage(URL_FOTO)).toEqual({ white: "1234BCD", red: "R1234BCD", whiteCountry: null });
  });

  it("ilegible: nulls, cadena vacía o texto en vez de matrícula → nada", async () => {
    for (const datos of [
      { blanca: null, roja: null, pais: null },
      { blanca: "", roja: "", pais: null },
      { blanca: "NONE", roja: "none", pais: null },
      { blanca: "ILEGIBLE", roja: "NO SE VE", pais: null },
    ]) {
      pedirIA.mockResolvedValueOnce(contesta(datos));
      expect(await M.detectBothPlatesFromImage(URL_FOTO)).toEqual({ white: null, red: null, whiteCountry: null });
    }
  });

  it("respuesta vacía o JSON roto (ok:false, sin datos) → nada", async () => {
    pedirIA.mockResolvedValueOnce(contesta(null, ""));
    expect(await M.detectBothPlatesFromImage(URL_FOTO)).toEqual({ white: null, red: null, whiteCountry: null });
    pedirIA.mockResolvedValueOnce({ ...falla("La respuesta no era JSON válido"), texto: "{roto" });
    expect(await M.detectBothPlatesFromImage(URL_FOTO)).toEqual({ white: null, red: null, whiteCountry: null });
  });

  it("IA no configurada, timeout o error del proveedor → nada y sin lanzar", async () => {
    for (const e of ["OPENAI_API_KEY no configurada", "Request timed out.", "500 Internal Server Error"]) {
      pedirIA.mockResolvedValueOnce(falla(e));
      expect(await M.detectBothPlatesFromImage(URL_FOTO)).toEqual({ white: null, red: null, whiteCountry: null });
    }
    // Y aunque pedirIA lanzara (no debería), la subida no se cae.
    pedirIA.mockRejectedValueOnce(new Error("boom"));
    expect(await M.detectBothPlatesFromImage(URL_FOTO)).toEqual({ white: null, red: null, whiteCountry: null });
  });

  it("una R+4+3 en «blanca» es el remolque: no se da por tractora", async () => {
    pedirIA.mockResolvedValueOnce(contesta({ blanca: "R-1234-BCD", roja: null, pais: "E" }));
    expect(await M.detectBothPlatesFromImage(URL_FOTO)).toMatchObject({ white: null, red: "R1234BCD" });
    // Si la roja ya venía, la blanca repetida se descarta y la roja se queda.
    pedirIA.mockResolvedValueOnce(contesta({ blanca: "R1234BCD", roja: "R9999XYZ", pais: null }));
    expect(await M.detectBothPlatesFromImage(URL_FOTO)).toMatchObject({ white: null, red: "R9999XYZ" });
  });

  it("matrícula de otro país: se lee igual (el código no la valida por país)", async () => {
    pedirIA.mockResolvedValue(contesta({ blanca: "AB-123-CD", roja: null, pais: "F" }));
    expect(await M.detectBothPlatesFromImage(URL_FOTO)).toEqual({ white: "AB123CD", red: null, whiteCountry: "F" });
  });
});

describe("detectPlateFromImage (texto libre: remolque y escáner del operario)", () => {
  it("lee el remolque pidiendo la ROJA", async () => {
    pedirIA.mockResolvedValue(contesta(null, "R-1234-BCD\n"));
    expect(await M.detectPlateFromImage(URL_FOTO, { preferColor: "red" })).toBe("R1234BCD");
    expect(pedirIA.mock.calls[0][0].prompt).toMatch(/devuelve SOLO la matrícula ROJA/);
  });

  it("NONE, vacío o prosa → null (antes la prosa se guardaba como matrícula)", async () => {
    for (const texto of ["NONE", "", "  ", "No se puede leer ninguna matrícula", "Ilegible"]) {
      pedirIA.mockResolvedValueOnce(contesta(null, texto));
      expect(await M.detectPlateFromImage(URL_FOTO)).toBeNull();
    }
  });

  it("fallo de la IA → null", async () => {
    pedirIA.mockResolvedValue(falla("OPENAI_API_KEY no configurada"));
    expect(await M.detectPlateFromImage(URL_FOTO)).toBeNull();
  });
});

describe("detectarMatriculaYPais (OTF) y detectarMatriculaConDudas (tablet TC)", () => {
  it("OTF: matrícula normalizada y país tal cual; prosa → null", async () => {
    pedirIA.mockResolvedValueOnce(contesta({ matricula: "1234 bcd", pais: "E" }));
    expect(await M.detectarMatriculaYPais(URL_FOTO)).toEqual({ matricula: "1234BCD", pais: "E" });
    pedirIA.mockResolvedValueOnce(contesta({ matricula: "NO LEGIBLE", pais: null }));
    expect(await M.detectarMatriculaYPais(URL_FOTO)).toEqual({ matricula: null, pais: null });
    pedirIA.mockResolvedValueOnce(falla("Request timed out."));
    expect(await M.detectarMatriculaYPais(URL_FOTO)).toEqual({ matricula: null, pais: null });
  });

  it("tablet: dudosos dentro de rango, sin repetir y ordenados", async () => {
    pedirIA.mockResolvedValueOnce(contesta({ matricula: "1234-B8D", dudosos: [5, 5, 99, -1, 2.5, 0] }));
    expect(await M.detectarMatriculaConDudas(URL_FOTO)).toEqual({ plate: "1234B8D", dudosos: [0, 5] });
    pedirIA.mockResolvedValueOnce(falla("OPENAI_API_KEY no configurada"));
    expect(await M.detectarMatriculaConDudas(URL_FOTO)).toEqual({ plate: null, dudosos: [] });
  });
});

describe("leerMatriculasDeFoto: qué lectura según el tipo de foto", () => {
  it("matricula_camion → blanca + roja + país", async () => {
    pedirIA.mockResolvedValue(contesta({ blanca: "1234BCD", roja: "R1234BCD", pais: "E" }));
    expect(await M.leerMatriculasDeFoto("matricula_camion", URL_FOTO))
      .toEqual({ detectedPlate: "1234BCD", detectedRemolquePlate: "R1234BCD", detectedCountry: "E" });
  });
  it("matricula_remolque → solo la roja, en detectedPlate", async () => {
    pedirIA.mockResolvedValue(contesta(null, "R1234BCD"));
    expect(await M.leerMatriculasDeFoto("matricula_remolque", URL_FOTO))
      .toEqual({ detectedPlate: "R1234BCD", detectedRemolquePlate: null, detectedCountry: null });
    expect(pedirIA.mock.calls[0][0].operacion).toBe("assist.detectPlate");
  });
  it("cualquier otra foto no llama a la IA", async () => {
    expect(await M.leerMatriculasDeFoto("foto", URL_FOTO))
      .toEqual({ detectedPlate: null, detectedRemolquePlate: null, detectedCountry: null });
    expect(pedirIA).not.toHaveBeenCalled();
  });
});

/* ── Lo que se escribe en la asistencia, con una base de mentira ───────── */

/** Base en memoria: una asistencia y el registro de lo que se ha ejecutado. */
function baseFalsa(fila: { plate: string | null; paisMatricula?: string | null }) {
  const sentencias: Array<{ sql: string; params: unknown[] }> = [];
  const estado = { plate: fila.plate, paisMatricula: fila.paisMatricula ?? null, plateMismatch: false };
  return {
    estado, sentencias,
    async query(sql: string, params: unknown[] = []) {
      sentencias.push({ sql, params });
      if (/^SELECT plate/.test(sql)) return { rows: [{ plate: estado.plate }] };
      if (/SET plate = \$2/.test(sql)) estado.plate = String(params[1]);
      if (/"plateMismatch" = true/.test(sql)) estado.plateMismatch = true;
      if (/"paisMatricula" = \$2/.test(sql) && estado.paisMatricula == null) estado.paisMatricula = String(params[1]);
      return { rows: [] };
    },
  };
}

describe("aplicarMatriculaDeFoto", () => {
  it("asistencia sin matrícula → se escribe la leída (assigned) con su país", async () => {
    const b = baseFalsa({ plate: null });
    const r = await M.aplicarMatriculaDeFoto(b, 7, "matricula_camion", { detectedPlate: "1234BCD", detectedCountry: "E" });
    expect(r).toEqual({ plateAction: "assigned", currentPlate: "1234BCD", paisLeido: "E" });
    expect(b.estado).toMatchObject({ plate: "1234BCD", paisMatricula: "E", plateMismatch: false });
  });

  it("matrícula vacía o solo separadores cuenta como vacía", async () => {
    for (const plate of ["", "  ", "-"]) {
      const b = baseFalsa({ plate });
      expect((await M.aplicarMatriculaDeFoto(b, 7, "matricula_camion", { detectedPlate: "1234BCD", detectedCountry: null })).plateAction).toBe("assigned");
    }
  });

  it("NO pisa la matrícula escrita a mano: la marca como discrepante", async () => {
    const b = baseFalsa({ plate: "9999-ZZZ" });
    const r = await M.aplicarMatriculaDeFoto(b, 7, "matricula_camion", { detectedPlate: "1234BCD", detectedCountry: "F" });
    expect(r).toEqual({ plateAction: "mismatch", currentPlate: "9999ZZZ", paisLeido: null });
    expect(b.estado).toMatchObject({ plate: "9999-ZZZ", plateMismatch: true, paisMatricula: null });
    expect(b.sentencias.some((s) => /SET plate =/.test(s.sql))).toBe(false);
  });

  it("la misma matrícula con otro formato es «match» y no escribe la matrícula", async () => {
    const b = baseFalsa({ plate: "1234 bcd" });
    const r = await M.aplicarMatriculaDeFoto(b, 7, "matricula_camion", { detectedPlate: "1234BCD", detectedCountry: "E" });
    expect(r.plateAction).toBe("match");
    expect(b.estado.plate).toBe("1234 bcd");
  });

  it("país: solo una letra de la UE y nunca encima del puesto a mano", async () => {
    const raro = baseFalsa({ plate: null });
    expect((await M.aplicarMatriculaDeFoto(raro, 7, "matricula_camion", { detectedPlate: "AB123CD", detectedCountry: "Francia" })).paisLeido).toBeNull();
    // Se escribe la matrícula extranjera, pero el país no válido no.
    expect(raro.estado).toMatchObject({ plate: "AB123CD", paisMatricula: null });

    const aMano = baseFalsa({ plate: null, paisMatricula: "P" });
    await M.aplicarMatriculaDeFoto(aMano, 7, "matricula_camion", { detectedPlate: "AB123CD", detectedCountry: "F" });
    expect(aMano.estado.paisMatricula).toBe("P");
  });

  it("sin lectura, o con foto del remolque, no toca la asistencia", async () => {
    const b = baseFalsa({ plate: null });
    expect(await M.aplicarMatriculaDeFoto(b, 7, "matricula_camion", { detectedPlate: null, detectedCountry: "E" }))
      .toEqual({ plateAction: "none", currentPlate: null, paisLeido: null });
    expect(await M.aplicarMatriculaDeFoto(b, 7, "matricula_remolque", { detectedPlate: "R1234BCD", detectedCountry: null }))
      .toEqual({ plateAction: "none", currentPlate: null, paisLeido: null });
    expect(b.sentencias).toHaveLength(0);
  });
});
