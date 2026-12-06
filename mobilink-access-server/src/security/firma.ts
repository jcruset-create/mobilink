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
 * y un request-id ya visto (repetición). Se comparan en tiempo constante.
 * Varios secretos válidos a la vez = rotación sin cortar el servicio.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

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

export type ResultadoFirma = { ok: true; requestId: string } | { ok: false; motivo: "SIN_FIRMA" | "FIRMA_NO_VALIDA" | "RELOJ" | "REPETIDA" };

export class VerificadorFirma {
  private vistos = new Map<string, number>();
  private readonly secretos: string[];
  private readonly margenMs: number;

  constructor(secretos: string[], margenMs: number) {
    this.secretos = secretos;
    this.margenMs = margenMs;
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
    this.limpiar(ahora);
    if (this.vistos.has(id)) return { ok: false, motivo: "REPETIDA" };
    this.vistos.set(id, ahora);
    return { ok: true, requestId: id };
  }

  private limpiar(ahora: number) {
    if (this.vistos.size < 5_000) {
      for (const [id, en] of this.vistos) if (ahora - en > 2 * this.margenMs) this.vistos.delete(id);
      return;
    }
    // Con mucho volumen, se queda con la mitad más reciente.
    const orden = [...this.vistos.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2_500);
    this.vistos = new Map(orden);
  }
}
