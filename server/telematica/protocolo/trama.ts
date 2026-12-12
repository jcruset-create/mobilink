/**
 * Troceado del flujo TCP en paquetes.
 *
 * TCP entrega bytes, no paquetes: uno puede llegar partido en varios trozos y
 * varios pueden llegar pegados. El `Tramador` acumula lo recibido y devuelve
 * los paquetes completos, con su CRC ya calculado.
 *
 *   preámbulo (4 bytes a cero) · longitud (4) · datos (longitud) · CRC (4)
 *
 * Tolera el byte suelto 0xFF que el equipo puede enviar para mantener viva la
 * conexión cuando no tiene registros.
 *
 * Límites, porque al otro lado puede haber cualquiera:
 *  - la longitud anunciada no puede pasar de `maximoDatos`;
 *  - el búfer nunca guarda más de un paquete máximo a medio llegar.
 * Si algo no cuadra se lanza `ErrorDeProtocolo`: en un flujo sin marcas de
 * resincronización no hay forma fiable de recuperarse, y lo correcto es cerrar.
 */

import { crc16Ibm } from "./crc16.ts";
import { ErrorDeProtocolo } from "./tipos.ts";

const CABECERA = 8;
const COLA = 4;

/** Tamaño mínimo del campo de datos: códec, N1 y N2. */
const MINIMO_DATOS = 3;

export type Trama =
  | { tipo: "latido" }
  | {
      tipo: "paquete";
      /** Campo de datos: del byte del códec al segundo recuento. */
      datos: Buffer;
      codec: number;
      crcRecibido: number;
      crcCalculado: number;
      crcCorrecto: boolean;
      /** El paquete entero tal y como llegó, para guardarlo. */
      bruto: Buffer;
    };

export class Tramador {
  private pendiente: Buffer = Buffer.alloc(0);

  constructor(private readonly maximoDatos: number) {
    if (!(maximoDatos >= MINIMO_DATOS)) throw new Error("maximoDatos demasiado pequeño");
  }

  /** Bytes recibidos que todavía no forman un paquete completo. */
  get bytesPendientes(): number {
    return this.pendiente.length;
  }

  /** Añade un trozo y devuelve las tramas completas que ya se pueden procesar. */
  alimentar(trozo: Buffer): Trama[] {
    this.pendiente = this.pendiente.length ? Buffer.concat([this.pendiente, trozo]) : trozo;
    const tramas: Trama[] = [];

    for (;;) {
      const b = this.pendiente;
      if (b.length === 0) break;

      if (b[0] === 0xff) {
        tramas.push({ tipo: "latido" });
        this.pendiente = b.subarray(1);
        continue;
      }

      // El preámbulo se comprueba byte a byte según llega: no hace falta
      // esperar a tener la cabecera entera para saber que esto no es Teltonika.
      for (let i = 0; i < Math.min(4, b.length); i++) {
        if (b[i] !== 0) throw new ErrorDeProtocolo("preambulo", "El paquete no empieza por cuatro bytes a cero");
      }
      if (b.length < CABECERA) break;

      const longitud = b.readUInt32BE(4);
      if (longitud < MINIMO_DATOS || longitud > this.maximoDatos) {
        throw new ErrorDeProtocolo("longitud", `Longitud de datos fuera de límites: ${longitud}`);
      }
      const total = CABECERA + longitud + COLA;
      if (b.length < total) break;

      // Copia propia: el búfer del socket se reutiliza y esto se guarda.
      const bruto = Buffer.from(b.subarray(0, total));
      const datos = bruto.subarray(CABECERA, CABECERA + longitud);
      const crcRecibido = bruto.readUInt32BE(CABECERA + longitud);
      const crcCalculado = crc16Ibm(datos);
      tramas.push({
        tipo: "paquete",
        datos,
        codec: datos[0],
        crcRecibido,
        crcCalculado,
        crcCorrecto: crcRecibido === crcCalculado,
        bruto,
      });
      this.pendiente = b.subarray(total);
    }

    // Lo que queda a medias se copia para soltar el trozo original del socket.
    if (this.pendiente.length) this.pendiente = Buffer.from(this.pendiente);
    return tramas;
  }
}

/** Confirmación del servidor: número de registros aceptados, en 4 bytes. */
export function codificarAck(registros: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(registros >>> 0, 0);
  return b;
}

/** Envuelve un campo de datos con preámbulo, longitud y CRC. */
export function envolverPaquete(datos: Buffer): Buffer {
  const b = Buffer.alloc(CABECERA + datos.length + COLA);
  b.writeUInt32BE(datos.length, 4);
  datos.copy(b, CABECERA);
  b.writeUInt32BE(crc16Ibm(datos), CABECERA + datos.length);
  return b;
}
