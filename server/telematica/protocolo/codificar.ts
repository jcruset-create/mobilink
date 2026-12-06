/**
 * Codificador de Codec 8 y Codec 8 Extended.
 *
 * Lo usan el simulador y las pruebas: construye paquetes como los que envía
 * un equipo real. El receptor no lo necesita. Es la operación inversa de
 * `codec8.ts`, y una prueba comprueba que lo que uno escribe lo lee el otro.
 */

import { envolverPaquete } from "./trama.ts";
import { CODEC_8, CODEC_8_EXTENDIDO, type CodecAvl, type ElementosIo, type ValorIo } from "./tipos.ts";

export type RegistroParaCodificar = {
  momentoMs: number;
  prioridad?: number;
  longitud?: number;
  latitud?: number;
  altitud?: number;
  rumbo?: number;
  satelites?: number;
  velocidad?: number;
  eventoIoId?: number;
  io?: Partial<ElementosIo>;
};

function ordenados<T>(grupo: Record<string, T> | undefined): [number, T][] {
  return Object.entries(grupo ?? {})
    .map(([id, v]) => [Number(id), v] as [number, T])
    .sort((a, b) => a[0] - b[0]);
}

function codificarRegistro(r: RegistroParaCodificar, extendido: boolean): Buffer {
  const partes: Buffer[] = [];
  const cab = Buffer.alloc(24);
  cab.writeBigUInt64BE(BigInt(r.momentoMs), 0);
  cab.writeUInt8(r.prioridad ?? 0, 8);
  cab.writeInt32BE(Math.round((r.longitud ?? 0) * 1e7), 9);
  cab.writeInt32BE(Math.round((r.latitud ?? 0) * 1e7), 13);
  cab.writeInt16BE(r.altitud ?? 0, 17);
  cab.writeUInt16BE(r.rumbo ?? 0, 19);
  cab.writeUInt8(r.satelites ?? 0, 21);
  cab.writeUInt16BE(r.velocidad ?? 0, 22);
  partes.push(cab);

  const contador = (n: number): Buffer => {
    const b = Buffer.alloc(extendido ? 2 : 1);
    if (extendido) b.writeUInt16BE(n, 0);
    else {
      if (n > 0xff) throw new Error(`El valor ${n} no cabe en Codec 8; hace falta Codec 8 Extended`);
      b.writeUInt8(n, 0);
    }
    return b;
  };

  const g1 = ordenados(r.io?.["1"]);
  const g2 = ordenados(r.io?.["2"]);
  const g4 = ordenados(r.io?.["4"]);
  const g8 = ordenados<ValorIo>(r.io?.["8"]);
  const gx = ordenados(r.io?.x);
  if (gx.length && !extendido) throw new Error("Los elementos de longitud variable solo existen en Codec 8 Extended");

  partes.push(contador(r.eventoIoId ?? 0), contador(g1.length + g2.length + g4.length + g8.length + gx.length));

  partes.push(contador(g1.length));
  for (const [id, v] of g1) partes.push(contador(id), Buffer.from([v & 0xff]));
  partes.push(contador(g2.length));
  for (const [id, v] of g2) {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(v, 0);
    partes.push(contador(id), b);
  }
  partes.push(contador(g4.length));
  for (const [id, v] of g4) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(v, 0);
    partes.push(contador(id), b);
  }
  partes.push(contador(g8.length));
  for (const [id, v] of g8) {
    const b = Buffer.alloc(8);
    b.writeBigUInt64BE(BigInt(v), 0);
    partes.push(contador(id), b);
  }
  if (extendido) {
    partes.push(contador(gx.length));
    for (const [id, hex] of gx) {
      const valor = Buffer.from(hex, "hex");
      partes.push(contador(id), contador(valor.length), valor);
    }
  }
  return Buffer.concat(partes);
}

/** Campo de datos (sin preámbulo ni CRC) con los registros indicados. */
export function codificarDatosAvl(codec: CodecAvl, registros: RegistroParaCodificar[]): Buffer {
  if (codec !== CODEC_8 && codec !== CODEC_8_EXTENDIDO) throw new Error("Códec no admitido");
  if (registros.length < 1 || registros.length > 255) throw new Error("Un paquete lleva entre 1 y 255 registros");
  const extendido = codec === CODEC_8_EXTENDIDO;
  return Buffer.concat([
    Buffer.from([codec, registros.length]),
    ...registros.map((r) => codificarRegistro(r, extendido)),
    Buffer.from([registros.length]),
  ]);
}

/** Paquete completo, listo para escribirlo en el socket. */
export function codificarPaqueteAvl(codec: CodecAvl, registros: RegistroParaCodificar[]): Buffer {
  return envolverPaquete(codificarDatosAvl(codec, registros));
}
