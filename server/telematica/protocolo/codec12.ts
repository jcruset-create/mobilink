/**
 * Codec 12: comandos del servidor al equipo y respuestas del equipo.
 *
 * Fuente: https://wiki.teltonika-gps.com/view/Codec#Codec_12 (consultada en
 * diciembre de 2026). El campo de datos, que es lo que cubren la longitud y
 * el CRC, es:
 *
 *   códec 0x0C (1) · cantidad 1 (1) · tipo (1) · tamaño (4) · texto (tamaño) · cantidad 2 (1)
 *
 * El tipo 0x05 es un comando (servidor → equipo) y el 0x06 una respuesta
 * (equipo → servidor). La wiki dice que la cantidad 1 se ignora al leer y que
 * la cantidad 2 no se lee, pero recomienda que coincidan: aquí se aceptan
 * aunque no coincidan, y se anota.
 *
 * ── Qué se le puede mandar al equipo ───────────────────────────────────────
 *
 * SOLO comandos que leen. La lista sale de la tabla oficial de comandos del
 * FMC650 (https://wiki.teltonika-gps.com/view/FMC650_SMS/GPRS_command_list)
 * y deja fuera, a propósito:
 *
 *  - todo lo que cambia algo: `setparam`, `setdigout`, `cpureset`,
 *    `defaultcfg`, `deleterecords`, `flush`, `odoset`, `resetlimits`…;
 *  - las acciones: `getrecord`, `web_connect`, `tacho_connect`;
 *  - TODO lo relacionado con el CAN, el tacógrafo o la K-Line, aunque la
 *    tabla diga que solo lee (`can_info`, `scanfms`, `scanevfms`,
 *    `tachocheck`, `klinecheck`, `lvcan*`). La instrucción de esta fase es no
 *    mandar nada al bus del vehículo, y no hay documentación que diga qué
 *    hace el equipo en el bus al recibir esos comandos.
 *
 * La misma lista está como CHECK en la base (migración 0005) y la comprueba
 * también la API. Tres sitios a propósito: si uno se equivoca, los otros dos
 * paran el comando.
 */

import { crc16Ibm } from "./crc16.ts";
import { CODEC_12, ErrorDeProtocolo } from "./tipos.ts";
import { envolverPaquete } from "./trama.ts";

export const TIPO_COMANDO = 0x05;
export const TIPO_RESPUESTA = 0x06;

/** Comandos sin argumento que se pueden mandar. */
export const COMANDOS_DE_LECTURA = [
  "getver",
  "getinfo",
  "getstatus",
  "getgps",
  "getgnss",
  "getio",
  "getimeiccid",
  "getcfgtime",
  "getlimits",
  "odoget",
] as const;

/**
 * Comandos con un número detrás: `readio <id AVL>` y `getparam <id de parámetro>`.
 * El número va acotado para que no quepa nada más en el texto.
 */
export const COMANDOS_CON_IDENTIFICADOR = ["readio", "getparam"] as const;

/** La misma expresión que el CHECK de `tel_comandos`. */
export const PATRON_COMANDO_PERMITIDO = new RegExp(
  `^(?:${COMANDOS_DE_LECTURA.join("|")}|(?:${COMANDOS_CON_IDENTIFICADOR.join("|")}) [0-9]{1,6})$`,
);

export function comandoPermitido(texto: string): boolean {
  return PATRON_COMANDO_PERMITIDO.test(texto);
}

/** Campo de datos de un comando (sin preámbulo, longitud ni CRC). */
export function codificarDatosComando(texto: string): Buffer {
  if (!comandoPermitido(texto)) {
    throw new Error(`Comando no permitido en esta fase: solo lectura (${COMANDOS_DE_LECTURA.join(", ")}, readio N, getparam N)`);
  }
  const cuerpo = Buffer.from(texto, "ascii");
  const d = Buffer.alloc(1 + 1 + 1 + 4 + cuerpo.length + 1);
  d[0] = CODEC_12;
  d[1] = 1;
  d[2] = TIPO_COMANDO;
  d.writeUInt32BE(cuerpo.length, 3);
  cuerpo.copy(d, 7);
  d[7 + cuerpo.length] = 1;
  return d;
}

/** Paquete completo listo para escribir en el socket. */
export function codificarComando(texto: string): Buffer {
  return envolverPaquete(codificarDatosComando(texto));
}

export type MensajeCodec12 = {
  tipo: "comando" | "respuesta" | "otro";
  /** El byte de tipo tal cual. */
  tipoByte: number;
  /** El texto tal cual llega, sin recortar. Se guarda siempre. */
  texto: string;
  avisos: string[];
};

/**
 * Lee el campo de datos de un paquete Codec 12 (el que ya ha separado el
 * `Tramador`, con el CRC comprobado).
 */
export function decodificarCodec12(datos: Buffer): MensajeCodec12 {
  if (datos.length < 8) throw new ErrorDeProtocolo("truncado", "Codec 12 demasiado corto");
  if (datos[0] !== CODEC_12) throw new ErrorDeProtocolo("codec", `Se esperaba Codec 12 y llega 0x${datos[0].toString(16)}`);
  const cantidad1 = datos[1];
  const tipoByte = datos[2];
  const tamano = datos.readUInt32BE(3);
  if (7 + tamano + 1 > datos.length) throw new ErrorDeProtocolo("truncado", "El texto del Codec 12 no cabe en el paquete");
  if (7 + tamano + 1 < datos.length) throw new ErrorDeProtocolo("sobran_bytes", "Sobran bytes detrás del Codec 12");
  const cantidad2 = datos[7 + tamano];
  const avisos: string[] = [];
  if (cantidad1 !== cantidad2) avisos.push(`cantidades_distintas=${cantidad1}/${cantidad2}`);
  if (cantidad1 !== 1) avisos.push(`cantidad=${cantidad1}`);
  // Latin-1 conserva cada byte como un carácter: no se pierde nada aunque el
  // equipo mande algo que no sea ASCII.
  const texto = datos.subarray(7, 7 + tamano).toString("latin1");
  const tipo = tipoByte === TIPO_RESPUESTA ? "respuesta" : tipoByte === TIPO_COMANDO ? "comando" : "otro";
  if (tipo === "otro") avisos.push(`tipo_desconocido=0x${tipoByte.toString(16)}`);
  return { tipo, tipoByte, texto, avisos };
}

/** Utilidad para las pruebas: el CRC del campo de datos. */
export function crcDeDatos(datos: Buffer): number {
  return crc16Ibm(datos);
}
