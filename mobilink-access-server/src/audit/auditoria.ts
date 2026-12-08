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

const PROHIBIDO = /(contrasena|password|token|session|secreto|authorization)/i;

/** Quita cualquier campo con pinta de secreto, por si acaso. */
export function sanear(v: unknown, prof = 0): unknown {
  if (prof > 6) return "…";
  if (Array.isArray(v)) return v.map((x) => sanear(x, prof + 1));
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = PROHIBIDO.test(k) ? "***" : sanear(x, prof + 1);
    return o;
  }
  return v;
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
    fs.appendFileSync(path.join(this.carpeta, `operaciones-${mes}.jsonl`), `${JSON.stringify(limpia)}\n`, { mode: 0o640 });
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
