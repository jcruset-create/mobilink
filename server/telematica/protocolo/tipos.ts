/**
 * Tipos del protocolo Teltonika (Codec 8 y Codec 8 Extended).
 *
 * Aquí no hay nada de negocio: ni vehículos, ni empresas, ni unidades. Un
 * registro AVL se describe tal y como viaja; interpretarlo (qué es el
 * identificador 66, con qué multiplicador) es cosa del catálogo.
 */

export const CODEC_8 = 0x08;
export const CODEC_8_EXTENDIDO = 0x8e;

/** Códecs que no llevan registros AVL y que el receptor guarda sin interpretar. */
export const CODEC_12 = 0x0c;
export const CODEC_13 = 0x0d;
export const CODEC_14 = 0x0e;
export const CODEC_15 = 0x0f;

export type CodecAvl = typeof CODEC_8 | typeof CODEC_8_EXTENDIDO;

/**
 * Valor de un elemento de 1, 2, 4 u 8 bytes, SIN signo y sin multiplicador.
 * Los de 8 bytes que no caben en un entero seguro de JavaScript van como
 * cadena decimal, para no perder precisión al pasar por JSON.
 */
export type ValorIo = number | string;

/**
 * Elementos de entrada/salida de un registro, agrupados por su tamaño en el
 * cable. El tamaño se conserva a propósito: hace falta para saber si un valor
 * es negativo (complemento a dos) y para reinterpretar el histórico cuando se
 * corrija el catálogo. Los de longitud variable (solo Codec 8 Extended) van
 * en hexadecimal.
 */
export type ElementosIo = {
  "1": Record<string, number>;
  "2": Record<string, number>;
  "4": Record<string, number>;
  "8": Record<string, ValorIo>;
  x: Record<string, string>;
};

export type RegistroAvl = {
  /** Hora del registro según el equipo, en milisegundos desde 1970 (UTC). */
  momentoMs: number;
  prioridad: number;
  /** Grados decimales. El equipo envía enteros con signo multiplicados por 10^7. */
  longitud: number;
  latitud: number;
  /** Metros sobre el nivel del mar. */
  altitud: number;
  /** Grados desde el norte. */
  rumbo: number;
  satelites: number;
  /** km/h según el GNSS. 0 también cuando la posición no es válida. */
  velocidad: number;
  /** Identificador del elemento que provocó el registro; 0 si fue periódico. */
  eventoIoId: number;
  io: ElementosIo;
  /** Bytes del registro tal y como llegaron. De aquí sale la huella de deduplicación. */
  bruto: Buffer;
  /** Rarezas tolerables (p. ej. el total de elementos no cuadra con la suma). */
  avisos: string[];
};

export type PaqueteAvl = {
  codec: CodecAvl;
  registros: RegistroAvl[];
};

/** El contenido no respeta el formato. El mensaje nunca incluye datos del paquete. */
export class ErrorDeProtocolo extends Error {
  constructor(
    readonly codigo:
      | "preambulo"
      | "longitud"
      | "codec"
      | "truncado"
      | "sobran_bytes"
      | "recuento"
      | "imei",
    mensaje: string,
  ) {
    super(mensaje);
    this.name = "ErrorDeProtocolo";
  }
}
