/**
 * Protocolo Teltonika: CRC, saludo, troceado y Codec 8 / 8 Extended.
 *
 * Pruebas unitarias, sin red ni base de datos. La referencia son los paquetes
 * publicados por el fabricante (`vectoresOficiales.ts`). Lo que demuestran es
 * que se lee el formato documentado; la validación con un FMC650 real sigue
 * pendiente (docs/telematica/PENDIENTES.md).
 */

import { describe, expect, it } from "vitest";
import { crc16Ibm } from "./crc16.ts";
import { buscarIo, decodificarPaqueteAvl } from "./codec8.ts";
import { codificarDatosAvl, codificarPaqueteAvl, type RegistroParaCodificar } from "./codificar.ts";
import { codificarImei, imeiTieneControlValido, leerImei } from "./imei.ts";
import { codificarAck, envolverPaquete, Tramador, type Trama } from "./trama.ts";
import { CODEC_8, CODEC_8_EXTENDIDO, ErrorDeProtocolo } from "./tipos.ts";
import * as V from "./vectoresOficiales.ts";

const hex = (s: string) => Buffer.from(s, "hex");

function unPaquete(s: string, maximo = 4096): Extract<Trama, { tipo: "paquete" }> {
  const tramas = new Tramador(maximo).alimentar(hex(s));
  expect(tramas).toHaveLength(1);
  const t = tramas[0];
  if (t.tipo !== "paquete") throw new Error("se esperaba un paquete");
  return t;
}

describe("CRC-16/IBM", () => {
  it("da el valor de referencia del algoritmo para «123456789»", () => {
    expect(crc16Ibm(Buffer.from("123456789", "ascii"))).toBe(0xbb3d);
  });

  it("coincide con el CRC publicado en todos los ejemplos oficiales", () => {
    for (const v of [
      V.CODEC8_UN_REGISTRO,
      V.CODEC8_TRES_ELEMENTOS,
      V.CODEC8_DOS_REGISTROS,
      V.CODEC8E_UN_REGISTRO,
      V.CODEC12_RESPUESTA,
      V.CODEC13_DATOS,
    ]) {
      const t = unPaquete(v);
      expect(t.crcCorrecto).toBe(true);
      expect(t.crcCalculado).toBe(t.crcRecibido);
    }
  });

  it("un solo bit cambiado se detecta", () => {
    const b = hex(V.CODEC8_UN_REGISTRO);
    b[20] ^= 0x01;
    const [t] = new Tramador(4096).alimentar(b);
    expect(t.tipo === "paquete" && t.crcCorrecto).toBe(false);
  });
});

describe("saludo con el IMEI", () => {
  it("lee el ejemplo oficial", () => {
    expect(leerImei(hex(V.SALUDO_IMEI))).toEqual({ estado: "completo", imei: "356307042441013", consumidos: 17 });
  });

  it("espera si todavía no ha llegado entero", () => {
    const b = hex(V.SALUDO_IMEI);
    for (let n = 0; n < b.length; n++) expect(leerImei(b.subarray(0, n))).toEqual({ estado: "incompleto" });
  });

  it("no consume lo que viene detrás del IMEI", () => {
    const r = leerImei(Buffer.concat([hex(V.SALUDO_IMEI), hex(V.CODEC8_UN_REGISTRO)]));
    expect(r).toMatchObject({ estado: "completo", consumidos: 17 });
  });

  it("rechaza longitudes que no son las de un IMEI, sin esperar más bytes", () => {
    expect(() => leerImei(hex("FFFF"))).toThrow(ErrorDeProtocolo);
    expect(() => leerImei(hex("0000"))).toThrow(ErrorDeProtocolo);
    expect(() => leerImei(hex("0010" + "31".repeat(16)))).toThrow(ErrorDeProtocolo);
  });

  it("rechaza un IMEI con algo que no sea un dígito", () => {
    expect(() => leerImei(hex("000F" + "33".repeat(14) + "41"))).toThrow(ErrorDeProtocolo);
    expect(() => leerImei(Buffer.concat([hex("000F"), Buffer.from("35630704244101'", "latin1")]))).toThrow(ErrorDeProtocolo);
  });

  it("codifica y vuelve a leer", () => {
    expect(codificarImei("356307042441013").toString("hex").toUpperCase()).toBe(V.SALUDO_IMEI);
    expect(() => codificarImei("123")).toThrow();
  });

  it("comprueba el dígito de control al dar de alta", () => {
    expect(imeiTieneControlValido("356307042441013")).toBe(true);
    expect(imeiTieneControlValido("356307042441014")).toBe(false);
    expect(imeiTieneControlValido("35630704244101")).toBe(false);
  });
});

describe("Codec 8 con los ejemplos oficiales", () => {
  it("un registro con elementos de 1, 2, 4 y 8 bytes", () => {
    const t = unPaquete(V.CODEC8_UN_REGISTRO);
    const p = decodificarPaqueteAvl(t.datos);
    expect(p.codec).toBe(CODEC_8);
    expect(p.registros).toHaveLength(1);
    const r = p.registros[0];
    // 0x0000016B40D8EA30 = 10 de junio de 2019, 10:04:46 UTC, según la wiki.
    expect(new Date(r.momentoMs).toISOString()).toBe("2019-06-10T10:04:46.000Z");
    expect(r).toMatchObject({ prioridad: 1, longitud: 0, latitud: 0, altitud: 0, rumbo: 0, satelites: 0, velocidad: 0, eventoIoId: 1 });
    expect(r.io).toEqual({
      "1": { "21": 3, "1": 1 },
      "2": { "66": 24079 },
      "4": { "241": 24602 },
      "8": { "78": 0 },
      x: {},
    });
    expect(r.avisos).toEqual([]);
  });

  it("un registro con tres elementos", () => {
    const p = decodificarPaqueteAvl(unPaquete(V.CODEC8_TRES_ELEMENTOS).datos);
    expect(new Date(p.registros[0].momentoMs).toISOString()).toBe("2019-06-10T10:05:36.000Z");
    expect(p.registros[0].io).toEqual({ "1": { "21": 3, "1": 1 }, "2": { "66": 24080 }, "4": {}, "8": {}, x: {} });
  });

  it("dos registros en un paquete, cada uno con sus bytes", () => {
    const t = unPaquete(V.CODEC8_DOS_REGISTROS);
    const p = decodificarPaqueteAvl(t.datos);
    expect(p.registros.map((r) => new Date(r.momentoMs).toISOString())).toEqual([
      "2019-06-10T10:01:01.000Z",
      "2019-06-10T10:01:19.000Z",
    ]);
    expect(p.registros.map((r) => r.io["1"])).toEqual([{ "1": 0 }, { "1": 1 }]);
    // Los brutos, pegados, son exactamente lo que hay entre los dos recuentos.
    expect(Buffer.concat(p.registros.map((r) => r.bruto))).toEqual(t.datos.subarray(2, t.datos.length - 1));
  });
});

describe("Codec 8 Extended con el ejemplo oficial", () => {
  it("lee identificadores y recuentos de dos bytes", () => {
    const p = decodificarPaqueteAvl(unPaquete(V.CODEC8E_UN_REGISTRO).datos);
    expect(p.codec).toBe(CODEC_8_EXTENDIDO);
    const r = p.registros[0];
    expect(new Date(r.momentoMs).toISOString()).toBe("2019-06-10T11:36:32.000Z");
    expect(r.eventoIoId).toBe(1);
    expect(r.io).toEqual({
      "1": { "1": 1 },
      "2": { "17": 29 },
      "4": { "16": 22949000 },
      "8": { "11": 893700218, "14": 500686954 },
      x: {},
    });
    expect(buscarIo(r.io, 16)).toEqual({ bytes: 4, valor: 22949000 });
    expect(buscarIo(r.io, 9999)).toBeNull();
  });
});

describe("decodificador ante contenido que no cuadra", () => {
  const datos = () => Buffer.from(unPaquete(V.CODEC8E_UN_REGISTRO).datos);

  it("rechaza un códec que no lleva registros AVL", () => {
    expect(() => decodificarPaqueteAvl(unPaquete(V.CODEC12_RESPUESTA).datos)).toThrow(/Códec 0x0c/);
  });

  it("rechaza recuentos distintos", () => {
    const d = datos();
    d[d.length - 1] = 2;
    expect(() => decodificarPaqueteAvl(d)).toThrow(ErrorDeProtocolo);
  });

  it("rechaza bytes de sobra y bytes de menos", () => {
    const d = datos();
    expect(() => decodificarPaqueteAvl(Buffer.concat([d, Buffer.from([0])]))).toThrow(ErrorDeProtocolo);
    for (let n = 0; n < d.length; n++) {
      expect(() => decodificarPaqueteAvl(d.subarray(0, n)), `cortado en ${n}`).toThrow(ErrorDeProtocolo);
    }
  });

  it("un recuento de elementos desorbitado no lee fuera del paquete", () => {
    const d = datos();
    d.writeUInt16BE(0xffff, 30); // n1 del primer registro
    expect(() => decodificarPaqueteAvl(d)).toThrow(ErrorDeProtocolo);
  });

  it("bytes al azar: o se decodifica o se rechaza con ErrorDeProtocolo, nunca otra cosa", () => {
    let semilla = 20261206;
    const azar = () => {
      semilla = (Math.imul(semilla, 1664525) + 1013904223) >>> 0;
      return semilla;
    };
    for (let i = 0; i < 3000; i++) {
      const b = Buffer.alloc(3 + (azar() % 120));
      for (let j = 0; j < b.length; j++) b[j] = azar() & 0xff;
      b[0] = azar() % 2 ? CODEC_8 : CODEC_8_EXTENDIDO;
      b[1] = azar() % 4;
      try {
        decodificarPaqueteAvl(b);
      } catch (e) {
        expect(e).toBeInstanceOf(ErrorDeProtocolo);
      }
    }
  });

  it("avisa, sin rechazar, si el total de elementos no cuadra con lo leído", () => {
    const d = datos();
    d.writeUInt16BE(7, 28); // total anunciado: 7, reales: 5
    const p = decodificarPaqueteAvl(d);
    expect(p.registros[0].avisos).toEqual(["total_io=7 pero se leyeron 5"]);
  });
});

describe("troceado del flujo TCP", () => {
  it("recompone un paquete que llega byte a byte", () => {
    const t = new Tramador(4096);
    const b = hex(V.CODEC8_DOS_REGISTROS);
    const tramas: Trama[] = [];
    for (const byte of b) tramas.push(...t.alimentar(Buffer.from([byte])));
    expect(tramas).toHaveLength(1);
    expect(tramas[0].tipo === "paquete" && tramas[0].bruto.equals(b)).toBe(true);
    expect(t.bytesPendientes).toBe(0);
  });

  it("separa varios paquetes pegados y deja a medias el que no ha terminado", () => {
    const t = new Tramador(4096);
    const a = hex(V.CODEC8_UN_REGISTRO);
    const b = hex(V.CODEC8E_UN_REGISTRO);
    const c = hex(V.CODEC8_TRES_ELEMENTOS);
    const tramas = t.alimentar(Buffer.concat([a, b, c.subarray(0, 10)]));
    expect(tramas.map((x) => x.tipo === "paquete" && x.codec)).toEqual([CODEC_8, CODEC_8_EXTENDIDO]);
    expect(t.bytesPendientes).toBe(10);
    const resto = t.alimentar(c.subarray(10));
    expect(resto).toHaveLength(1);
    expect(resto[0].tipo === "paquete" && resto[0].bruto.equals(c)).toBe(true);
  });

  it("tolera el byte 0xFF que mantiene viva la conexión, también entre paquetes", () => {
    const t = new Tramador(4096);
    const a = hex(V.CODEC8_UN_REGISTRO);
    const tramas = t.alimentar(Buffer.concat([Buffer.from([0xff]), a, Buffer.from([0xff, 0xff]), a]));
    expect(tramas.map((x) => x.tipo)).toEqual(["latido", "paquete", "latido", "latido", "paquete"]);
  });

  it("corta en cuanto el preámbulo no es cero, sin esperar a la cabecera completa", () => {
    expect(() => new Tramador(4096).alimentar(hex("0000AB"))).toThrow(/preámbulo|cuatro bytes/);
    expect(() => new Tramador(4096).alimentar(Buffer.from("GET / HTTP/1.1\r\n", "ascii"))).toThrow(ErrorDeProtocolo);
  });

  it("rechaza una longitud mayor que el límite antes de reservar memoria", () => {
    const t = new Tramador(1024);
    expect(() => t.alimentar(hex("00000000" + "00000401"))).toThrow(/Longitud/);
    expect(() => new Tramador(1024).alimentar(hex("00000000" + "FFFFFFFF"))).toThrow(/Longitud/);
    expect(() => new Tramador(1024).alimentar(hex("00000000" + "00000002"))).toThrow(/Longitud/);
  });

  it("no acumula más que un paquete máximo a medias", () => {
    const t = new Tramador(1024);
    t.alimentar(hex("00000000" + "00000400"));
    for (let i = 0; i < 20; i++) t.alimentar(Buffer.alloc(50, 1));
    expect(t.bytesPendientes).toBeLessThanOrEqual(8 + 1024 + 4);
  });

  it("la copia guardada no cambia aunque el socket reutilice su búfer", () => {
    const b = hex(V.CODEC8_UN_REGISTRO);
    const [t] = new Tramador(4096).alimentar(b);
    b.fill(0xee);
    expect(t.tipo === "paquete" && t.bruto.toString("hex").toUpperCase()).toBe(V.CODEC8_UN_REGISTRO);
  });

  it("la confirmación son 4 bytes con el número de registros", () => {
    expect(codificarAck(2).toString("hex")).toBe("00000002");
    expect(codificarAck(0).toString("hex")).toBe("00000000");
  });
});

describe("codificador (simulador) ⇄ decodificador", () => {
  const registro: RegistroParaCodificar = {
    momentoMs: Date.UTC(2026, 11, 6, 8, 30, 15, 250),
    prioridad: 1,
    longitud: 1.1087654,
    latitud: 41.1543219,
    altitud: -12,
    rumbo: 359,
    satelites: 14,
    velocidad: 87,
    eventoIoId: 239,
    io: {
      "1": { "239": 1, "240": 1, "21": 4 },
      "2": { "66": 27650, "67": 8400 },
      "4": { "216": 4294967295, "199": 12345 },
      "8": { "11": "18446744073709551615", "14": 9007199254740991 },
    },
  };

  it("reproduce byte a byte los ejemplos oficiales", () => {
    const p = decodificarPaqueteAvl(unPaquete(V.CODEC8E_UN_REGISTRO).datos);
    const otraVez = codificarPaqueteAvl(CODEC_8_EXTENDIDO, p.registros);
    expect(otraVez.toString("hex").toUpperCase()).toBe(V.CODEC8E_UN_REGISTRO);
  });

  it("Codec 8: lo que se escribe es lo que se lee", () => {
    const p = decodificarPaqueteAvl(codificarDatosAvl(CODEC_8, [registro, { momentoMs: 1 }]));
    const r = p.registros[0];
    expect(r.momentoMs).toBe(registro.momentoMs);
    expect(r.longitud).toBeCloseTo(1.1087654, 7);
    expect(r.latitud).toBeCloseTo(41.1543219, 7);
    expect(r).toMatchObject({ altitud: -12, rumbo: 359, satelites: 14, velocidad: 87, eventoIoId: 239, prioridad: 1 });
    expect(r.io).toEqual({ ...registro.io, x: {} });
    expect(p.registros[1].io).toEqual({ "1": {}, "2": {}, "4": {}, "8": {}, x: {} });
  });

  it("coordenadas negativas (oeste y sur) conservan el signo", () => {
    const p = decodificarPaqueteAvl(codificarDatosAvl(CODEC_8, [{ momentoMs: 5, longitud: -3.7037902, latitud: -33.8688197 }]));
    expect(p.registros[0].longitud).toBeCloseTo(-3.7037902, 7);
    expect(p.registros[0].latitud).toBeCloseTo(-33.8688197, 7);
  });

  it("Codec 8 Extended: identificadores por encima de 255 y elementos de longitud variable", () => {
    const io = { "2": { "10189": 850 }, "4": { "13651": 7 }, x: { "385": "0102aabbccdd", "10828": "" } };
    const p = decodificarPaqueteAvl(codificarDatosAvl(CODEC_8_EXTENDIDO, [{ momentoMs: 7, io }]));
    expect(p.registros[0].io).toEqual({ "1": {}, "8": {}, ...io });
    expect(buscarIo(p.registros[0].io, 385)).toEqual({ bytes: "x", valor: "0102aabbccdd" });
  });

  it("Codec 8 no admite lo que no cabe en un byte", () => {
    expect(() => codificarDatosAvl(CODEC_8, [{ momentoMs: 1, io: { "2": { "10189": 1 } } }])).toThrow(/Extended/);
    expect(() => codificarDatosAvl(CODEC_8, [{ momentoMs: 1, io: { x: { "1": "00" } } }])).toThrow(/Extended/);
  });

  it("un paquete lleno, con 255 registros, se lee entero", () => {
    const registros = Array.from({ length: 255 }, (_, i) => ({ momentoMs: 1_700_000_000_000 + i * 1000, io: { "1": { "239": i % 2 } } }));
    const b = codificarPaqueteAvl(CODEC_8, registros);
    const [t] = new Tramador(64 * 1024).alimentar(b);
    if (t.tipo !== "paquete") throw new Error("se esperaba un paquete");
    expect(t.crcCorrecto).toBe(true);
    expect(decodificarPaqueteAvl(t.datos).registros).toHaveLength(255);
    expect(() => codificarDatosAvl(CODEC_8, [...registros, { momentoMs: 1 }])).toThrow();
  });

  it("envolver añade preámbulo, longitud y un CRC que el troceador da por bueno", () => {
    const datos = codificarDatosAvl(CODEC_8, [{ momentoMs: 1 }]);
    const b = envolverPaquete(datos);
    expect(b.readUInt32BE(0)).toBe(0);
    expect(b.readUInt32BE(4)).toBe(datos.length);
    const [t] = new Tramador(4096).alimentar(b);
    expect(t.tipo === "paquete" && t.crcCorrecto).toBe(true);
  });
});
