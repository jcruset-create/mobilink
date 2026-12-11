/**
 * Registro de operaciones de la pasarela: un fichero JSONL por mes en la
 * carpeta de datos (sólo se añade). Cada línea es una operación con su
 * identificador, quién la pidió (según la app), qué se pidió, cada paso y el
 * resultado.
 *
 * Lo que NUNCA entra: contraseñas, tokens, sesiones ni teléfonos completos
 * (sólo las tres últimas cifras). Lo que entra se puede enseñar en una
 * auditoría sin limpiar nada.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type Operacion = {
  id: string;
  requestId: string;
  tipo: "apertura" | "telefonos" | "estado" | "lectura_telefonos";
  modo: "simulacion" | "real";
  puerta?: string;
  dispositivo: string;
  /** Lo que la app dice de quién lo pide (la autorización la decidió la app). */
  solicitante?: { tipo: string; id?: string; centro?: string } | null;
  recibidaEn: string;
  terminadaEn?: string;
  estado: string;
  codigo?: string;
  mensaje?: string;
  detalle?: unknown;
};

/** Nombres de campo que nunca se escriben (en español y en inglés, también en cabeceras). */
const PROHIBIDO = /(contrase|password|passwd|token|session|sesion|secret|authorization|cookie|signature|firma|hmac|api[-_]?key|credencial|private[-_]?key|clave[-_]?privada)/i;
/** Campos de medida que contienen «sesion» pero no son secretos: sólo si el valor es número o sí/no. */
const MEDIDA = /^(sesionMs|sesionNueva|sessionMs|sessionReused)$/;
/** Un teléfono dentro de un texto libre (mensaje del router, etc.): sólo sus 3 últimas cifras. */
const TELEFONO_EN_TEXTO = /(?<![\w-])(?:\+?\d(?:[ .]?\d){7,14}|\+\d{1,3}(?:-\d{2,4}){2,4}|[6789]\d{2}(?:-\d{2,3}){2,3})(?![\w-])/g;

/** Quita cualquier campo con pinta de secreto y tapa teléfonos sueltos en los textos, por si acaso. */
export function sanear(v: unknown, prof = 0): unknown {
  if (prof > 6) return "…";
  if (typeof v === "string") return v.replace(TELEFONO_EN_TEXTO, (m) => `***${m.replace(/\D/g, "").slice(-3)}`);
  if (Array.isArray(v)) return v.map((x) => sanear(x, prof + 1));
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    // Medidas de tiempo y marcas (sesionMs, sesionNueva) no son secretos: se conservan (INC-08).
    for (const [k, x] of Object.entries(v)) o[k] = PROHIBIDO.test(k) && !(MEDIDA.test(k) && (typeof x === "number" || typeof x === "boolean")) ? "***" : sanear(x, prof + 1);
    return o;
  }
  return v;
}

/**
 * Integridad: cada línea lleva la huella de la anterior (`prev`) y la suya
 * (`h`), en cadena dentro de cada fichero mensual. Borrar o cambiar una línea
 * rompe la cadena desde ahí (`verificarCadena`). No es una firma: detecta
 * cambios y cortes, no impide que root reescriba el fichero entero.
 */
export function huellaLinea(prev: string, cuerpo: string): string {
  return createHash("sha256").update(`${prev}\n${cuerpo}`).digest("hex").slice(0, 32);
}

/** Recorre un fichero de operaciones: líneas, cuántas están dañadas y si la cadena está entera. */
export function verificarCadena(fichero: string): { lineas: number; ilegibles: number; rota: number | null; sinCadena: number } {
  const texto = fs.existsSync(fichero) ? fs.readFileSync(fichero, "utf8") : "";
  let prev = "";
  let lineas = 0;
  let ilegibles = 0;
  let rota: number | null = null;
  let sinCadena = 0;
  for (const l of texto.split("\n")) {
    if (!l) continue;
    lineas++;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(l) as Record<string, unknown>;
    } catch {
      ilegibles++;
      if (rota === null) rota = lineas;
      continue;
    }
    const c = o.cadena as { prev?: unknown; h?: unknown } | undefined;
    if (!c) {
      sinCadena++; // líneas de versiones anteriores (1.0.0/1.1.0), sin cadena
      continue;
    }
    const cuerpo = { ...o };
    delete cuerpo.cadena;
    if (rota === null && (c.prev !== prev || c.h !== huellaLinea(prev, JSON.stringify(cuerpo)))) rota = lineas;
    prev = String(c.h ?? "");
  }
  return { lineas, ilegibles, rota, sinCadena };
}

export class Auditoria {
  private recientes = new Map<string, Operacion>();
  private readonly carpeta: string;

  constructor(carpeta: string) {
    this.carpeta = carpeta;
    fs.mkdirSync(carpeta, { recursive: true, mode: 0o750 });
  }

  guardar(op: Operacion): void {
    const limpia = sanear(op) as Operacion;
    this.recientes.set(op.id, limpia);
    if (this.recientes.size > 2_000) this.recientes.delete(this.recientes.keys().next().value!);
    const mes = limpia.recibidaEn.slice(0, 7);
    const fichero = path.join(this.carpeta, `operaciones-${mes}.jsonl`);
    const prev = this.ultimaHuella(fichero);
    const cuerpo = JSON.stringify(limpia);
    const h = huellaLinea(prev, cuerpo);
    this.huellas.set(fichero, h);
    fs.appendFileSync(fichero, `${JSON.stringify({ ...limpia, cadena: { prev, h } })}\n`, { mode: 0o640 });
  }

  private huellas = new Map<string, string>();
  /** La huella de la última línea del fichero (se lee una vez; luego se lleva en memoria). */
  private ultimaHuella(fichero: string): string {
    const hay = this.huellas.get(fichero);
    if (hay !== undefined) return hay;
    let h = "";
    try {
      const lineas = fs.readFileSync(fichero, "utf8").split("\n").filter(Boolean);
      for (let i = lineas.length - 1; i >= 0; i--) {
        try {
          const c = (JSON.parse(lineas[i]!) as { cadena?: { h?: unknown } }).cadena;
          if (typeof c?.h === "string") {
            h = c.h;
            break;
          }
        } catch {
          // Línea dañada al final (corte a mitad): se sigue desde la anterior buena.
        }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    this.huellas.set(fichero, h);
    return h;
  }

  /** Una operación reciente (las antiguas, en los ficheros). */
  buscar(id: string): Operacion | null {
    return this.recientes.get(id) ?? null;
  }

  /** Las últimas operaciones en memoria, de la más nueva a la más antigua. */
  ultimas(filtro: { limite?: number; tipo?: Operacion["tipo"]; dispositivo?: string; puerta?: string } = {}): Operacion[] {
    const limite = Math.min(Math.max(filtro.limite ?? 50, 1), 200);
    const todas = [...this.recientes.values()].reverse();
    return todas
      .filter((o) => (!filtro.tipo || o.tipo === filtro.tipo) && (!filtro.dispositivo || o.dispositivo === filtro.dispositivo) && (!filtro.puerta || o.puerta === filtro.puerta))
      .slice(0, limite);
  }
}
