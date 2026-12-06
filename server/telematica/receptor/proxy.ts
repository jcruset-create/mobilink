/**
 * Cabecera del protocolo PROXY (versiones 1 y 2).
 *
 * Detrás de un balanceador TCP el receptor ve la IP del balanceador, no la
 * del equipo, y los límites por IP dejarían de servir. Con `TEL_PROTOCOLO_PROXY=1`
 * el balanceador antepone esta cabecera a cada conexión con la IP real.
 *
 * Solo se activa si de verdad hay un proxy delante: quien llega directo
 * podría escribir aquí la IP que quisiera.
 *
 * Especificación: https://www.haproxy.org/download/1.8/doc/proxy-protocol.txt
 */

import { ErrorDeProtocolo } from "../protocolo/tipos.ts";

const FIRMA_V2 = Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a]);
const MAXIMO_V1 = 107;

export type ResultadoProxy =
  | { estado: "incompleto" }
  | { estado: "completo"; ip: string | null; puerto: number | null; consumidos: number };

function fallo(): never {
  throw new ErrorDeProtocolo("preambulo", "Se esperaba la cabecera PROXY y no ha llegado");
}

function ipv6(b: Buffer): string {
  const grupos: string[] = [];
  for (let i = 0; i < 16; i += 2) grupos.push(b.readUInt16BE(i).toString(16));
  return grupos.join(":");
}

export function leerCabeceraProxy(datos: Buffer): ResultadoProxy {
  if (datos.length === 0) return { estado: "incompleto" };

  if (datos[0] === 0x50) {
    // Versión 1, en texto: «PROXY TCP4 origen destino puertoOrigen puertoDestino\r\n».
    const fin = datos.indexOf("\r\n", 0, "latin1");
    if (fin === -1) {
      if (datos.length >= MAXIMO_V1) fallo();
      return { estado: "incompleto" };
    }
    if (fin > MAXIMO_V1) fallo();
    const partes = datos.toString("latin1", 0, fin).split(" ");
    if (partes[0] !== "PROXY") fallo();
    if (partes[1] === "UNKNOWN") return { estado: "completo", ip: null, puerto: null, consumidos: fin + 2 };
    if ((partes[1] !== "TCP4" && partes[1] !== "TCP6") || partes.length !== 6) fallo();
    const puerto = Number(partes[4]);
    if (!Number.isInteger(puerto) || puerto < 0 || puerto > 65535) fallo();
    if (!/^[0-9a-fA-F:.]{2,45}$/.test(partes[2])) fallo();
    return { estado: "completo", ip: partes[2], puerto, consumidos: fin + 2 };
  }

  // Versión 2, binaria.
  const comun = Math.min(datos.length, FIRMA_V2.length);
  if (!datos.subarray(0, comun).equals(FIRMA_V2.subarray(0, comun))) fallo();
  if (datos.length < 16) return { estado: "incompleto" };
  if (datos[12] >> 4 !== 2) fallo();
  const orden = datos[12] & 0x0f;
  const familia = datos[13] >> 4;
  const largo = datos.readUInt16BE(14);
  if (largo > 536) fallo();
  if (datos.length < 16 + largo) return { estado: "incompleto" };
  const consumidos = 16 + largo;
  // Orden 0 = LOCAL: comprobación de salud del propio proxy, sin dirección.
  if (orden === 0) return { estado: "completo", ip: null, puerto: null, consumidos };
  if (orden !== 1) fallo();
  if (familia === 1 && largo >= 12) {
    return { estado: "completo", ip: [...datos.subarray(16, 20)].join("."), puerto: datos.readUInt16BE(24), consumidos };
  }
  if (familia === 2 && largo >= 36) {
    return { estado: "completo", ip: ipv6(datos.subarray(16, 32)), puerto: datos.readUInt16BE(48), consumidos };
  }
  return { estado: "completo", ip: null, puerto: null, consumidos };
}
