/**
 * Lectura por IA de la matrícula en una foto, y lo que se hace con ella en la
 * asistencia.
 *
 * Estaba entero dentro de `server/index.ts`, que no se puede importar en una
 * prueba (arranca el servidor). Aquí vive lo mismo, sin cambiar las peticiones
 * a la IA, para poder probarlo con la IA simulada: en staging no hay clave de
 * OpenAI y esto no se podía comprobar en ningún sitio.
 *
 * Toda la IA pasa por `pedirIA` (core/openaiService.ts), que nunca lanza: si
 * no hay clave o el proveedor falla devuelve `ok: false` sin texto ni datos, y
 * aquí eso acaba en «no se ha leído nada» (null). Una lectura fallida nunca
 * tumba la subida de la foto.
 */
import { pedirIA } from "../core/openaiService.ts";
import { normalizarMatricula } from "../tyrecontrol/matricula.ts";
import { INSTRUCCION_PAIS, paisParaGuardar } from "../matriculaPais.ts";

/**
 * Lo que la IA ha devuelto como matrícula, normalizado, o null si no puede
 * serlo.
 *
 * Antes solo se exigían 5 caracteres, así que una respuesta en prosa —«No se
 * puede leer», «ILEGIBLE», «La matrícula es 1234ABC»— se normalizaba a
 * `NOSEPUEDELEER` y se guardaba como matrícula de la asistencia (o sustituía
 * la del trabajo de OTF). Ninguna matrícula real de la UE pasa de 10
 * caracteres sin separadores ni carece de cifras, así que eso queda fuera.
 */
export function matriculaLeidaValida(valor: unknown): string | null {
  const p = normalizarMatricula(valor);
  if (p === "NONE" || p.length < 5 || p.length > 10 || !/\d/.test(p)) return null;
  return p;
}

/** Matrícula española de remolque: R + 4 cifras + 3 letras (R1234BCD). */
export const FORMATO_REMOLQUE_ES = /^R\d{4}[A-Z]{3}$/;

export async function detectPlateFromImage(
  imageUrl: string,
  options: { preferColor?: "white" | "red" } = {}
): Promise<string | null> {
  const preferColor = options.preferColor ?? "white";
  try {
    const colorInstruction =
      preferColor === "red"
        ? "En España, la matrícula ROJA es la del REMOLQUE. " +
          "Si en la imagen aparecen varias matrículas (blanca y roja), devuelve SOLO la matrícula ROJA (la del remolque). "
        : "En España, la matrícula BLANCA es la del CAMIÓN/vehículo tractor y la matrícula ROJA es la del REMOLQUE. " +
          "Si en la imagen aparecen varias matrículas (blanca y roja), devuelve SOLO la matrícula BLANCA (la del camión), ignorando la roja. ";

    const r = await pedirIA({
      operacion: "assist.detectPlate",
      proposito: "documento",
      prompt:
        "Esta es una foto de la matrícula de un vehículo español. " +
        colorInstruction +
        "Responde EXCLUSIVAMENTE con el texto de la matrícula (sin espacios ni guiones), " +
        "o con la palabra NONE si no se puede leer ninguna matrícula en la imagen.",
      imagenes: [{ url: imageUrl }],
      maxTokens: 2000,
    });

    return matriculaLeidaValida(r.texto.trim());
  } catch (error) {
    console.error("detectPlateFromImage error:", error);
    return null;
  }
}

/**
 * Como detectPlateFromImage, pero diciendo además qué caracteres ha leído con
 * duda (0/O, 8/B, 1/I, 5/S, 2/Z, una letra tapada por barro…). Lo usa el alta
 * de vehículos de la tablet: antes de crear un camión nuevo hay que estar
 * seguros de la matrícula, y una duda se resuelve repitiendo la foto.
 *
 * `dudosos` son posiciones (desde 0) sobre la matrícula ya normalizada.
 */
export async function detectarMatriculaConDudas(
  imageUrl: string
): Promise<{ plate: string | null; dudosos: number[] }> {
  try {
    const r = await pedirIA<{ matricula: string | null; dudosos: number[] }>({
      operacion: "tyrecontrol.detectarMatricula",
      proposito: "documento",
      prompt:
        "Esta es una foto de la matrícula de un vehículo español. " +
        "En España la matrícula BLANCA es la del CAMIÓN/vehículo y la ROJA la del REMOLQUE. " +
        "Si aparecen las dos, devuelve SOLO la BLANCA. " +
        "Devuelve la matrícula sin espacios ni guiones, o null si no se puede leer. " +
        "En `dudosos` pon las posiciones (empezando en 0, sobre la matrícula sin espacios) de los " +
        "caracteres de los que NO estés seguro: confusiones como 0/O, 8/B, 1/I, 5/S, 2/Z, o letras " +
        "tapadas, borrosas o cortadas. Lista vacía si la lees entera con seguridad.",
      imagenes: [{ url: imageUrl }],
      maxTokens: 2000,
      esquema: {
        nombre: "matricula_con_dudas",
        schema: {
          type: "object", additionalProperties: false,
          required: ["matricula", "dudosos"],
          properties: {
            matricula: { type: ["string", "null"] },
            dudosos: { type: "array", items: { type: "integer" } },
          },
        },
      },
    });
    const datos: Partial<{ matricula: unknown; dudosos: unknown }> = r.datos ?? {};
    const plate = matriculaLeidaValida(datos.matricula);
    if (!plate) return { plate: null, dudosos: [] };
    const posiciones: unknown[] = Array.isArray(datos.dudosos) ? datos.dudosos : [];
    const dudosos = [...new Set(
      posiciones.filter((i): i is number => Number.isInteger(i) && (i as number) >= 0 && (i as number) < plate.length)
    )].sort((a, b) => a - b);
    return { plate, dudosos };
  } catch (error) {
    console.error("detectarMatriculaConDudas error:", error);
    return { plate: null, dudosos: [] };
  }
}

/**
 * Como detectPlateFromImage, pero devolviendo también el país de la banda
 * azul. La usa la foto de la matrícula de los trabajos de OTF.
 */
export async function detectarMatriculaYPais(
  imageUrl: string,
  options: { preferColor?: "white" | "red" } = {}
): Promise<{ matricula: string | null; pais: string | null }> {
  try {
    const remolque = options.preferColor === "red";
    const r = await pedirIA<{ matricula: string | null; pais: string | null }>({
      operacion: "assist.detectPlateCountry",
      proposito: "documento",
      prompt:
        "Foto de la matrícula de un vehículo, normalmente español pero puede ser de otro país. " +
        (remolque
          ? "En España la matrícula ROJA es la del REMOLQUE: si aparecen varias, devuelve la ROJA. "
          : "En España la matrícula BLANCA es la del camión y la ROJA la del remolque: si aparecen las dos, devuelve la BLANCA. ") +
        "En «matricula» pon el texto de la matrícula sin espacios ni guiones, o null si no se lee. " +
        INSTRUCCION_PAIS,
      imagenes: [{ url: imageUrl }],
      maxTokens: 2000,
      esquema: {
        nombre: "matricula_pais",
        schema: {
          type: "object", additionalProperties: false,
          required: ["matricula", "pais"],
          properties: { matricula: { type: ["string", "null"] }, pais: { type: ["string", "null"] } },
        },
      },
    });
    return { matricula: matriculaLeidaValida(r.datos?.matricula), pais: r.datos?.pais ?? null };
  } catch (error) {
    console.error("detectarMatriculaYPais error:", error);
    return { matricula: null, pais: null };
  }
}

/**
 * Detecta a la vez la matrícula BLANCA (camión) y la ROJA (remolque) de una
 * sola foto. Devuelve { white, red } normalizadas o null si no se leen.
 */
export async function detectBothPlatesFromImage(
  imageUrl: string
): Promise<{ white: string | null; red: string | null; whiteCountry: string | null }> {
  try {
    const r = await pedirIA<{ blanca: string | null; roja: string | null; pais: string | null }>({
      operacion: "assist.detectBothPlates",
      proposito: "documento",
      prompt:
        // Casi siempre españoles, pero no siempre: el país se lee de la banda azul.
        "Foto de matrículas de vehículos, normalmente españoles. En España la matrícula BLANCA es del CAMIÓN " +
        "y la matrícula ROJA es del REMOLQUE. " +
        "La matrícula del REMOLQUE (roja) tiene el formato: una 'R' seguida de 4 dígitos y 3 letras (ej. R0000BBB, R1234BCD). " +
        "Identifica las matrículas que aparezcan. " +
        "La 'roja' debe empezar por R y seguir el formato R+4 dígitos+3 letras. " +
        "Usa null en el campo si esa matrícula no aparece o no es legible. Sin espacios ni guiones. " +
        "Si el camión no es español, su matrícula va igualmente en «blanca». " +
        INSTRUCCION_PAIS.replace("la placa", "la placa del camión"),
      imagenes: [{ url: imageUrl }],
      maxTokens: 2000,
      esquema: {
        nombre: "matriculas",
        schema: {
          type: "object", additionalProperties: false,
          required: ["blanca", "roja", "pais"],
          properties: {
            blanca: { type: ["string", "null"] },
            roja: { type: ["string", "null"] },
            pais: { type: ["string", "null"] },
          },
        },
      },
    });

    const parsed: Partial<{ blanca: unknown; roja: unknown; pais: string | null }> = r.datos ?? {};
    let white = matriculaLeidaValida(parsed.blanca);
    let red = matriculaLeidaValida(parsed.roja);
    /*
     * Una R + 4 cifras + 3 letras es SIEMPRE un remolque en España. Si la IA la
     * pone en «blanca» (foto solo del remolque, o confunde los colores), antes
     * acababa escrita como matrícula de la tractora. Se pasa a la roja si
     * estaba vacía y nunca se da por la del camión.
     */
    if (white && FORMATO_REMOLQUE_ES.test(white)) {
      red = red ?? white;
      white = null;
    }
    return { white, red, whiteCountry: parsed.pais ?? null };
  } catch (error) {
    console.error("detectBothPlatesFromImage error:", error);
    return { white: null, red: null, whiteCountry: null };
  }
}

/* ── La foto de la matrícula de una asistencia ─────────────────────────── */

export type LecturaFotoAsistencia = {
  detectedPlate: string | null;
  detectedRemolquePlate: string | null;
  detectedCountry: string | null;
};

/** Lo que se lee según el tipo de foto (`kind`) que sube el operario. */
export async function leerMatriculasDeFoto(kind: string, url: string): Promise<LecturaFotoAsistencia> {
  if (kind === "matricula_camion") {
    // Detecta blanca (camión) y roja (remolque) a la vez, y el país del camión
    const both = await detectBothPlatesFromImage(url);
    return { detectedPlate: both.white, detectedRemolquePlate: both.red, detectedCountry: both.whiteCountry };
  }
  if (kind === "matricula_remolque") {
    return { detectedPlate: await detectPlateFromImage(url, { preferColor: "red" }), detectedRemolquePlate: null, detectedCountry: null };
  }
  return { detectedPlate: null, detectedRemolquePlate: null, detectedCountry: null };
}

type Consulta = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };

export type ResultadoMatriculaFoto = {
  plateAction: "none" | "assigned" | "match" | "mismatch";
  currentPlate: string | null;
  paisLeido: string | null;
};

/**
 * Aplica a la asistencia la matrícula leída de la foto del camión.
 *
 * - Sin matrícula → se escribe la leída (`assigned`). El disparador de la base
 *   apunta entonces la asistencia para recalcular el vínculo de TyreControl.
 * - Con la misma → `match`.
 * - Con otra (puesta a mano) → NO se pisa: se marca `plateMismatch`.
 *
 * Solo la foto de tipo `matricula_camion` escribe; la del remolque se queda en
 * el registro del fichero y no toca `plateRemolque`.
 */
export async function aplicarMatriculaDeFoto(
  c: Consulta,
  id: number,
  kind: string,
  lectura: Pick<LecturaFotoAsistencia, "detectedPlate" | "detectedCountry">,
): Promise<ResultadoMatriculaFoto> {
  const { detectedPlate, detectedCountry } = lectura;
  let plateAction: ResultadoMatriculaFoto["plateAction"] = "none";
  let currentPlateAfter: string | null = null;

  if (kind === "matricula_camion" && detectedPlate) {
    const assistanceResult = await c.query(
      `SELECT plate FROM roadside_assistances WHERE id = $1 LIMIT 1`,
      [id]
    );
    const currentPlate = normalizarMatricula(assistanceResult.rows[0]?.plate);

    if (!currentPlate) {
      await c.query(
        `UPDATE roadside_assistances SET plate = $2 WHERE id = $1`,
        [id, detectedPlate]
      );
      plateAction = "assigned";
      currentPlateAfter = detectedPlate;
    } else if (currentPlate === detectedPlate) {
      plateAction = "match";
      currentPlateAfter = currentPlate;
    } else {
      await c.query(
        `UPDATE roadside_assistances SET "plateMismatch" = true WHERE id = $1`,
        [id]
      );
      plateAction = "mismatch";
      currentPlateAfter = currentPlate;
    }
  }

  /*
   * El país de la matrícula, leído de la banda azul. Solo si la matrícula
   * leída es la de la asistencia (no la de otro vehículo de la foto) y la
   * oficina no había puesto ya uno: lo puesto a mano no se pisa.
   */
  let paisLeido: string | null = null;
  if (kind === "matricula_camion" && currentPlateAfter) {
    paisLeido = paisParaGuardar(detectedCountry, detectedPlate, currentPlateAfter, normalizarMatricula);
    if (paisLeido) {
      await c.query(
        `UPDATE roadside_assistances SET "paisMatricula" = $2 WHERE id = $1 AND "paisMatricula" IS NULL`,
        [id, paisLeido]
      ).catch((e: { message?: string }) => console.error("país de la matrícula:", e?.message));
    }
  }

  return { plateAction, currentPlate: currentPlateAfter, paisLeido };
}
