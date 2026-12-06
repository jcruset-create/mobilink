/**
 * Equipo virtual: habla el protocolo real de Teltonika contra el receptor.
 *
 * Sirve para las pruebas automáticas y para ejercitar el receptor sin
 * hardware. **No demuestra ninguna compatibilidad física**: demuestra que el
 * receptor cumple el protocolo documentado. Los equipos simulados se dan de
 * alta con `tel_dispositivos.simulado = true`.
 *
 * `EquipoSimulado` es la conexión. `MemoriaDeEquipo` imita lo que importa del
 * comportamiento de un FMC650 con sus registros: los conserva hasta que el
 * servidor confirma exactamente los que envió, y si no, los reenvía.
 */

import net from "node:net";
import tls from "node:tls";
import { codificarImei } from "../protocolo/imei.ts";
import { codificarPaqueteAvl, type RegistroParaCodificar } from "../protocolo/codificar.ts";
import { CODEC_8_EXTENDIDO, type CodecAvl } from "../protocolo/tipos.ts";

export type OpcionesDeEquipo = {
  host: string;
  puerto: number;
  imei: string;
  tls?: boolean;
  /** Cuánto se espera una respuesta antes de darla por perdida. */
  esperaMs?: number;
};

export class EquipoSimulado {
  private socket: net.Socket | null = null;
  private recibido: Buffer = Buffer.alloc(0);
  private esperando: { bytes: number; resolver: (b: Buffer | null) => void; temporizador: NodeJS.Timeout } | null = null;
  private cerrado = false;
  private alCerrar: (() => void)[] = [];

  constructor(readonly opciones: OpcionesDeEquipo) {}

  get conectado(): boolean {
    return this.socket !== null && !this.cerrado;
  }

  /** Bytes que el servidor ha enviado y nadie ha leído todavía. */
  get bytesSinLeer(): number {
    return this.recibido.length;
  }

  /** Abre el socket sin identificarse. */
  abrir(): Promise<void> {
    return new Promise((resolver, rechazar) => {
      const { host, puerto } = this.opciones;
      const s = this.opciones.tls
        ? tls.connect({ host, port: puerto, rejectUnauthorized: false })
        : net.connect({ host, port: puerto });
      this.socket = s;
      this.cerrado = false;
      s.setNoDelay(true);
      s.once(this.opciones.tls ? "secureConnect" : "connect", () => resolver());
      s.once("error", (e) => rechazar(e));
      s.on("error", () => {});
      s.on("data", (b: Buffer) => {
        this.recibido = Buffer.concat([this.recibido, b]);
        this.entregar();
      });
      s.on("close", () => {
        this.cerrado = true;
        this.entregar();
        for (const f of this.alCerrar.splice(0)) f();
      });
    });
  }

  private entregar(): void {
    const e = this.esperando;
    if (!e) return;
    if (this.recibido.length >= e.bytes) {
      clearTimeout(e.temporizador);
      this.esperando = null;
      const b = this.recibido.subarray(0, e.bytes);
      this.recibido = this.recibido.subarray(e.bytes);
      e.resolver(b);
    } else if (this.cerrado) {
      clearTimeout(e.temporizador);
      this.esperando = null;
      e.resolver(null);
    }
  }

  /** Espera `bytes` del servidor. null si se cierra o se agota la espera. */
  leer(bytes: number, esperaMs = this.opciones.esperaMs ?? 5_000): Promise<Buffer | null> {
    return new Promise((resolver) => {
      const temporizador = setTimeout(() => {
        this.esperando = null;
        resolver(null);
      }, esperaMs);
      this.esperando = { bytes, resolver, temporizador };
      this.entregar();
    });
  }

  escribir(datos: Buffer): void {
    this.socket?.write(datos);
  }

  /** Abre, envía el IMEI y devuelve lo que contesta el servidor. */
  async conectar(): Promise<"aceptado" | "rechazado" | "sin_respuesta"> {
    await this.abrir();
    this.escribir(codificarImei(this.opciones.imei));
    const r = await this.leer(1);
    if (!r) return "sin_respuesta";
    return r[0] === 0x01 ? "aceptado" : "rechazado";
  }

  /** Envía un paquete ya construido y devuelve el ACK (null si no llega). */
  async enviarPaquete(paquete: Buffer, esperaMs?: number): Promise<number | null> {
    this.escribir(paquete);
    const r = await this.leer(4, esperaMs);
    return r ? r.readUInt32BE(0) : null;
  }

  enviarRegistros(registros: RegistroParaCodificar[], codec: CodecAvl = CODEC_8_EXTENDIDO): Promise<number | null> {
    return this.enviarPaquete(codificarPaqueteAvl(codec, registros));
  }

  /** Se resuelve cuando el servidor (o este lado) cierra la conexión. */
  esperarCierre(esperaMs = 5_000): Promise<boolean> {
    if (this.cerrado) return Promise.resolve(true);
    return new Promise((resolver) => {
      const t = setTimeout(() => resolver(false), esperaMs);
      this.alCerrar.push(() => {
        clearTimeout(t);
        resolver(true);
      });
    });
  }

  cerrar(): void {
    this.socket?.destroy();
    this.cerrado = true;
  }
}

/**
 * Los registros que un equipo guarda hasta que el servidor los confirma.
 * Regla del protocolo: si el número confirmado no coincide con el enviado,
 * el equipo los vuelve a enviar.
 */
export class MemoriaDeEquipo {
  private pendientes: RegistroParaCodificar[] = [];
  enviados = 0;
  reenvios = 0;

  constructor(
    private readonly porPaquete = 10,
    private readonly codec: CodecAvl = CODEC_8_EXTENDIDO,
  ) {}

  get porEnviar(): number {
    return this.pendientes.length;
  }

  anotar(...registros: RegistroParaCodificar[]): void {
    this.pendientes.push(...registros);
  }

  /**
   * Intenta vaciar la memoria por la conexión dada. Se detiene, sin perder
   * nada, en cuanto un paquete no se confirma. Devuelve cuántos registros han
   * quedado confirmados en esta pasada.
   */
  async vaciar(equipo: EquipoSimulado, esperaAckMs?: number): Promise<number> {
    let confirmados = 0;
    while (this.pendientes.length) {
      const lote = this.pendientes.slice(0, this.porPaquete);
      const ack = await equipo.enviarPaquete(codificarPaqueteAvl(this.codec, lote), esperaAckMs);
      this.enviados += lote.length;
      if (ack !== lote.length) {
        this.reenvios += lote.length;
        break;
      }
      this.pendientes.splice(0, lote.length);
      confirmados += lote.length;
    }
    return confirmados;
  }
}

/**
 * Registros verosímiles de un vehículo en marcha: avanza en línea recta,
 * con ignición, tensión de 24 V y odómetro creciente. Los identificadores AVL
 * usados son de los «Permanent I/O elements» documentados para el FMC650.
 */
export function generarRecorrido(opciones: {
  desdeMs: number;
  registros: number;
  cadaMs?: number;
  latitud?: number;
  longitud?: number;
  velocidad?: number;
  odometroInicialM?: number;
}): RegistroParaCodificar[] {
  const cadaMs = opciones.cadaMs ?? 30_000;
  const velocidad = opciones.velocidad ?? 60;
  const metrosPorPaso = (velocidad / 3.6) * (cadaMs / 1000);
  const salida: RegistroParaCodificar[] = [];
  for (let i = 0; i < opciones.registros; i++) {
    const recorridos = Math.round(metrosPorPaso * i);
    salida.push({
      momentoMs: opciones.desdeMs + i * cadaMs,
      prioridad: 0,
      latitud: (opciones.latitud ?? 41.1189) + (recorridos / 111_320) * 0.7,
      longitud: (opciones.longitud ?? 1.2445) + (recorridos / 83_000) * 0.7,
      altitud: 70,
      rumbo: 45,
      satelites: 12,
      velocidad,
      eventoIoId: 0,
      io: {
        "1": { "239": 1, "240": 1, "21": 4, "200": 0 },
        "2": { "66": 27_600 + (i % 5) * 20, "67": 8_300, "68": 0, "24": velocidad },
        "4": { "216": (opciones.odometroInicialM ?? 0) + recorridos, "199": recorridos },
      },
    });
  }
  return salida;
}
