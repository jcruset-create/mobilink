/**
 * Identificación del equipo al abrir la conexión.
 *
 * El equipo envía 2 bytes con la longitud y a continuación el IMEI en ASCII.
 * El servidor contesta con un byte: 01 si lo acepta, 00 si lo rechaza.
 *
 * Fuente: https://wiki.teltonika-gps.com/view/Teltonika_Data_Sending_Protocols
 *
 * El IMEI IDENTIFICA, no autentica: cualquiera que lo conozca puede enviarlo.
 * La autorización real está en la lista de equipos dados de alta y en las
 * demás capas (docs/telematica/SEGURIDAD.md).
 */

import { ErrorDeProtocolo } from "./tipos.ts";

export const RESPUESTA_IMEI_ACEPTADO = Buffer.from([0x01]);
export const RESPUESTA_IMEI_RECHAZADO = Buffer.from([0x00]);

/** Un IMEI son 15 dígitos. Se acota para no reservar memoria a petición del otro lado. */
export const LONGITUD_IMEI = 15;

export type ResultadoImei =
  | { estado: "incompleto" }
  | { estado: "completo"; imei: string; consumidos: number };

/**
 * Intenta leer el saludo del principio de `datos`. Devuelve «incompleto» si
 * todavía no han llegado todos los bytes y lanza si lo recibido no puede ser
 * un IMEI, para cortar la conexión cuanto antes.
 */
export function leerImei(datos: Buffer): ResultadoImei {
  if (datos.length < 2) return { estado: "incompleto" };
  const longitud = datos.readUInt16BE(0);
  if (longitud !== LONGITUD_IMEI) {
    throw new ErrorDeProtocolo("imei", `Longitud de IMEI inesperada: ${longitud}`);
  }
  if (datos.length < 2 + longitud) return { estado: "incompleto" };
  for (let i = 2; i < 2 + longitud; i++) {
    const c = datos[i];
    if (c < 0x30 || c > 0x39) throw new ErrorDeProtocolo("imei", "El IMEI contiene algo que no es un dígito");
  }
  return { estado: "completo", imei: datos.toString("latin1", 2, 2 + longitud), consumidos: 2 + longitud };
}

export function codificarImei(imei: string): Buffer {
  if (!/^\d{15}$/.test(imei)) throw new Error("El IMEI debe tener 15 dígitos");
  const b = Buffer.alloc(2 + imei.length);
  b.writeUInt16BE(imei.length, 0);
  b.write(imei, 2, "latin1");
  return b;
}

/**
 * Dígito de control de Luhn. Sirve para detectar un IMEI mal tecleado al dar
 * de alta un equipo; el receptor no lo usa, porque quien manda es la lista de
 * equipos autorizados.
 */
export function imeiTieneControlValido(imei: string): boolean {
  if (!/^\d{15}$/.test(imei)) return false;
  let suma = 0;
  for (let i = 0; i < 15; i++) {
    let d = imei.charCodeAt(i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    suma += d;
  }
  return suma % 10 === 0;
}
