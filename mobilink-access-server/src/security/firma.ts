/**
 * Autenticación app → pasarela: firma HMAC-SHA256 de cada petición, con un
 * secreto compartido que sólo conocen el servidor de Mobilink y el VPS.
 *
 *   X-Mobilink-Timestamp   milisegundos desde 1970
 *   X-Mobilink-Request-Id  identificador único de la petición (uuid)
 *   X-Mobilink-Signature   v1=<hex de HMAC(secreto, base)>
 *
 *   base = timestamp \n MÉTODO \n ruta \n request-id \n sha256(cuerpo)
 *
 * Se rechaza: sin firma, firma que no cuadra, reloj desfasado más del margen
 * y un request-id ya visto (repetición), también tras reiniciar la pasarela
 * (los vistos se guardan en disco). Se comparan en tiempo constante.
 * Varios secretos válidos a la vez = rotación sin cortar el servicio.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import fs from "node:fs";

export const sha256Hex = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

export function baseFirma(ts: string, metodo: string, ruta: string, requestId: string, cuerpo: Buffer | string): string {
  return `${ts}\n${metodo.toUpperCase()}\n${ruta}\n${requestId}\n${sha256Hex(cuerpo)}`;
}

export function firmar(secreto: string, ts: string, metodo: string, ruta: string, requestId: string, cuerpo: Buffer | string): string {
  return `v1=${createHmac("sha256", secreto).update(baseFirma(ts, metodo, ruta, requestId, cuerpo)).digest("hex")}`;
}

/** Cabeceras listas para mandar (las usa la app y las pruebas). */
export function cabecerasFirmadas(secreto: string, metodo: string, ruta: string, cuerpo: string, requestId: string, ahora = Date.now()): Record<string, string> {
  const ts = String(ahora);
  return {
    "X-Mobilink-Timestamp": ts,
    "X-Mobilink-Request-Id": requestId,
    "X-Mobilink-Signature": firmar(secreto, ts, metodo, ruta, requestId, cuerpo),
  };
}

export type ResultadoFirma = { ok: true; requestId: string } | { ok: false; motivo: "SIN_FIRMA" | "FIRMA_NO_VALIDA" | "RELOJ" | "REPETIDA" | "SATURADA" };

/** Tope de identificadores vivos a la vez. Con más, se rechaza (nunca se olvida uno vigente). */
const MAX_VISTOS = 50_000;

/**
 * Los request-id vistos se recuerdan hasta que su marca de tiempo sale del
 * margen (entonces el reloj ya la rechaza). Con `fichero`, también se guardan
 * en disco: tras un reinicio de la pasarela, una petición capturada antes no
 * se puede repetir dentro del margen.
 */
export class VerificadorFirma {
  /** request-id → instante a partir del cual su marca de tiempo ya no vale. */
  private vistos = new Map<string, number>();
  private readonly secretos: string[];
  private readonly margenMs: number;
  private readonly fichero: string | null;
  private lineas = 0;

  constructor(secretos: string[], margenMs: number, opciones: { fichero?: string; ahora?: number } = {}) {
    this.secretos = secretos;
    this.margenMs = margenMs;
    this.fichero = opciones.fichero ?? null;
    if (this.fichero) this.cargar(opciones.ahora ?? Date.now());
  }

  verificar(cab: Record<string, string | string[] | undefined>, metodo: string, ruta: string, cuerpo: Buffer, ahora = Date.now()): ResultadoFirma {
    const uno = (n: string) => {
      const v = cab[n];
      return Array.isArray(v) ? v[0] : v;
    };
    const ts = uno("x-mobilink-timestamp");
    const id = uno("x-mobilink-request-id");
    const firma = uno("x-mobilink-signature");
    if (!ts || !id || !firma) return { ok: false, motivo: "SIN_FIRMA" };
    if (!/^\d{10,16}$/.test(ts) || !/^[A-Za-z0-9-]{8,80}$/.test(id)) return { ok: false, motivo: "FIRMA_NO_VALIDA" };
    if (Math.abs(ahora - Number(ts)) > this.margenMs) return { ok: false, motivo: "RELOJ" };
    const recibida = Buffer.from(firma);
    const valida = this.secretos.some((s) => {
      const esperada = Buffer.from(firmar(s, ts, metodo, ruta, id, cuerpo));
      return esperada.length === recibida.length && timingSafeEqual(esperada, recibida);
    });
    if (!valida) return { ok: false, motivo: "FIRMA_NO_VALIDA" };
    // Comprobar y anotar sin ningún «await» entre medias: dos peticiones con el
    // mismo id a la vez no pueden pasar las dos.
    this.limpiar(ahora);
    if (this.vistos.has(id)) return { ok: false, motivo: "REPETIDA" };
    if (this.vistos.size >= MAX_VISTOS) return { ok: false, motivo: "SATURADA" };
    const expira = Number(ts) + this.margenMs + 1;
    this.vistos.set(id, expira);
    this.anotar(id, expira);
    return { ok: true, requestId: id };
  }

  private limpiar(ahora: number) {
    for (const [id, expira] of this.vistos) if (expira < ahora) this.vistos.delete(id);
  }

  private anotar(id: string, expira: number) {
    if (!this.fichero) return;
    fs.appendFileSync(this.fichero, `${JSON.stringify({ id, expira })}\n`, { mode: 0o640 });
    // De vez en cuando se reescribe sólo con los vigentes.
    if (++this.lineas > 2 * MAX_VISTOS) this.compactar();
  }

  private cargar(ahora: number) {
    let texto = "";
    try {
      texto = fs.readFileSync(this.fichero!, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    for (const linea of texto.split("\n")) {
      if (!linea) continue;
      try {
        const { id, expira } = JSON.parse(linea) as { id?: unknown; expira?: unknown };
        if (typeof id === "string" && typeof expira === "number" && expira >= ahora) this.vistos.set(id, expira);
      } catch {
        // Una línea cortada (corte de luz a mitad de escritura) no impide arrancar.
      }
    }
    this.compactar();
  }

  private compactar() {
    const tmp = `${this.fichero}.tmp`;
    fs.writeFileSync(tmp, [...this.vistos].map(([id, expira]) => `${JSON.stringify({ id, expira })}\n`).join(""), { mode: 0o640 });
    fs.renameSync(tmp, this.fichero!);
    this.lineas = this.vistos.size;
  }
}
