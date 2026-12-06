/**
 * Decodificador de Codec 8 y Codec 8 Extended.
 *
 * Recibe el CAMPO DE DATOS de un paquete (desde el byte del códec hasta el
 * segundo «número de registros») y devuelve sus registros. No sabe nada de
 * sockets ni de CRC: eso es cosa de `trama.ts`.
 *
 * Estructura, según
 * https://wiki.teltonika-gps.com/view/Teltonika_Data_Sending_Protocols :
 *
 *   códec (1) · N1 (1) · registros · N2 (1)
 *
 *   registro = hora (8, ms UTC) · prioridad (1) · GPS (15) · elementos
 *   GPS      = longitud (4) · latitud (4) · altitud (2) · rumbo (2)
 *              · satélites (1) · velocidad (2)
 *
 *   Codec 8:  evento (1) · total (1) · [n (1) · (id (1) · valor)…] para 1, 2, 4 y 8 bytes
 *   Codec 8E: evento (2) · total (2) · [n (2) · (id (2) · valor)…] para 1, 2, 4 y 8 bytes
 *             · nX (2) · (id (2) · longitud (2) · valor)…
 *
 * Todo en big-endian. Un identificador desconocido NO es un error: se guarda
 * su valor en bruto y ya lo interpretará el catálogo.
 */

import {
  CODEC_8,
  CODEC_8_EXTENDIDO,
  ErrorDeProtocolo,
  type CodecAvl,
  type ElementosIo,
  type PaqueteAvl,
  type RegistroAvl,
  type ValorIo,
} from "./tipos.ts";

const MAXIMO_SEGURO = BigInt(Number.MAX_SAFE_INTEGER);

export function esCodecAvl(codec: number): codec is CodecAvl {
  return codec === CODEC_8 || codec === CODEC_8_EXTENDIDO;
}

/** Lector con comprobación de límites: nunca lee fuera del paquete. */
class Lector {
  pos = 0;
  constructor(readonly b: Buffer) {}

  private exigir(n: number): void {
    if (this.pos + n > this.b.length) {
      throw new ErrorDeProtocolo("truncado", "El paquete termina antes de lo que anuncia");
    }
  }
  u8(): number {
    this.exigir(1);
    return this.b[this.pos++];
  }
  u16(): number {
    this.exigir(2);
    const v = this.b.readUInt16BE(this.pos);
    this.pos += 2;
    return v;
  }
  i16(): number {
    this.exigir(2);
    const v = this.b.readInt16BE(this.pos);
    this.pos += 2;
    return v;
  }
  u32(): number {
    this.exigir(4);
    const v = this.b.readUInt32BE(this.pos);
    this.pos += 4;
    return v;
  }
  i32(): number {
    this.exigir(4);
    const v = this.b.readInt32BE(this.pos);
    this.pos += 4;
    return v;
  }
  u64(): bigint {
    this.exigir(8);
    const v = this.b.readBigUInt64BE(this.pos);
    this.pos += 8;
    return v;
  }
  bytes(n: number): Buffer {
    this.exigir(n);
    const v = this.b.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }
}

function aValorIo(v: bigint): ValorIo {
  return v <= MAXIMO_SEGURO ? Number(v) : v.toString(10);
}

function leerRegistro(l: Lector, extendido: boolean): RegistroAvl {
  const inicio = l.pos;
  const momento = l.u64();
  const prioridad = l.u8();
  const longitud = l.i32() / 1e7;
  const latitud = l.i32() / 1e7;
  const altitud = l.i16();
  const rumbo = l.u16();
  const satelites = l.u8();
  const velocidad = l.u16();

  const contador = extendido ? () => l.u16() : () => l.u8();
  const eventoIoId = contador();
  const total = contador();

  const io: ElementosIo = { "1": {}, "2": {}, "4": {}, "8": {}, x: {} };
  const n1 = contador();
  for (let i = 0; i < n1; i++) io["1"][contador()] = l.u8();
  const n2 = contador();
  for (let i = 0; i < n2; i++) io["2"][contador()] = l.u16();
  const n4 = contador();
  for (let i = 0; i < n4; i++) io["4"][contador()] = l.u32();
  const n8 = contador();
  for (let i = 0; i < n8; i++) io["8"][contador()] = aValorIo(l.u64());
  let leidos = n1 + n2 + n4 + n8;

  if (extendido) {
    const nx = l.u16();
    for (let i = 0; i < nx; i++) {
      const id = l.u16();
      const largo = l.u16();
      io.x[id] = l.bytes(largo).toString("hex");
    }
    leidos += nx;
  }

  const avisos: string[] = [];
  if (leidos !== total) avisos.push(`total_io=${total} pero se leyeron ${leidos}`);
  // La hora viaja en 8 bytes; cualquier valor real cabe de sobra en un entero seguro.
  if (momento > MAXIMO_SEGURO) throw new ErrorDeProtocolo("truncado", "Hora del registro fuera de rango");

  return {
    momentoMs: Number(momento),
    prioridad,
    longitud,
    latitud,
    altitud,
    rumbo,
    satelites,
    velocidad,
    eventoIoId,
    io,
    bruto: l.b.subarray(inicio, l.pos),
    avisos,
  };
}

/**
 * Decodifica el campo de datos de un paquete AVL. Lanza `ErrorDeProtocolo` si
 * el contenido no cuadra byte a byte: registros de menos, bytes de sobra o los
 * dos recuentos distintos. Un paquete que pasa por aquí se ha leído entero.
 */
export function decodificarPaqueteAvl(datos: Buffer): PaqueteAvl {
  const l = new Lector(datos);
  const codec = l.u8();
  if (!esCodecAvl(codec)) {
    throw new ErrorDeProtocolo("codec", `Códec 0x${codec.toString(16).padStart(2, "0")} sin registros AVL`);
  }
  const anunciados = l.u8();
  const registros: RegistroAvl[] = [];
  for (let i = 0; i < anunciados; i++) registros.push(leerRegistro(l, codec === CODEC_8_EXTENDIDO));
  const repetido = l.u8();
  if (repetido !== anunciados) {
    throw new ErrorDeProtocolo("recuento", `Los dos recuentos no coinciden: ${anunciados} y ${repetido}`);
  }
  if (l.pos !== datos.length) {
    throw new ErrorDeProtocolo("sobran_bytes", `Sobran ${datos.length - l.pos} bytes tras el último registro`);
  }
  return { codec, registros };
}

/**
 * Busca un elemento por identificador en cualquiera de los grupos. Devuelve
 * también su tamaño, que hace falta para interpretar el signo.
 */
export function buscarIo(io: ElementosIo, id: number): { bytes: 1 | 2 | 4 | 8 | "x"; valor: ValorIo } | null {
  const clave = String(id);
  if (clave in io["1"]) return { bytes: 1, valor: io["1"][clave] };
  if (clave in io["2"]) return { bytes: 2, valor: io["2"][clave] };
  if (clave in io["4"]) return { bytes: 4, valor: io["4"][clave] };
  if (clave in io["8"]) return { bytes: 8, valor: io["8"][clave] };
  if (clave in io.x) return { bytes: "x", valor: io.x[clave] };
  return null;
}
