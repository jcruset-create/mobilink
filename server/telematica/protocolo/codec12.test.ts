import { describe, expect, it } from "vitest";
import {
  codificarComando,
  comandoPermitido,
  decodificarCodec12,
} from "./codec12.ts";
import { Tramador } from "./trama.ts";
import * as V from "./vectoresOficiales.ts";

const hex = (s: string) => Buffer.from(s, "hex");

function unPaquete(s: string) {
  const [t] = new Tramador(4096).alimentar(hex(s));
  if (t.tipo !== "paquete") throw new Error("no es un paquete");
  return t;
}

describe("Codec 12 con los ejemplos de la wiki", () => {
  it("el CRC publicado de los cuatro ejemplos cuadra", () => {
    for (const v of [V.CODEC12_COMANDO_GETIO, V.CODEC12_COMANDO_GETINFO, V.CODEC12_RESPUESTA, V.CODEC12_RESPUESTA_GETINFO]) {
      expect(unPaquete(v).crcCorrecto).toBe(true);
    }
  });

  it("codifica getio y getinfo byte a byte igual que la wiki", () => {
    expect(codificarComando("getio").toString("hex").toUpperCase()).toBe(V.CODEC12_COMANDO_GETIO);
    expect(codificarComando("getinfo").toString("hex").toUpperCase()).toBe(V.CODEC12_COMANDO_GETINFO);
  });

  it("lee la respuesta a getio", () => {
    const m = decodificarCodec12(unPaquete(V.CODEC12_RESPUESTA).datos);
    expect(m).toEqual({
      tipo: "respuesta",
      tipoByte: 6,
      texto: "DI1:1 DI2:0 DI3:0 AIN1:0 AIN2:16924 DO1:0 DO2:1",
      avisos: [],
    });
  });

  it("lee la respuesta a getinfo", () => {
    const m = decodificarCodec12(unPaquete(V.CODEC12_RESPUESTA_GETINFO).datos);
    expect(m.tipo).toBe("respuesta");
    expect(m.texto.startsWith("INI:2019/7/22 7:22 RTC:2019/7/22 7:53 RST:2")).toBe(true);
    expect(m.texto.endsWith("SF:1 MD:0")).toBe(true);
  });

  it("lee un comando como comando", () => {
    expect(decodificarCodec12(unPaquete(V.CODEC12_COMANDO_GETINFO).datos)).toMatchObject({ tipo: "comando", texto: "getinfo" });
  });

  it("rechaza un texto que no cabe o que deja bytes sueltos", () => {
    const d = Buffer.from(unPaquete(V.CODEC12_COMANDO_GETIO).datos);
    const largo = Buffer.from(d);
    largo.writeUInt32BE(50, 3);
    expect(() => decodificarCodec12(largo)).toThrow(/no cabe/);
    expect(() => decodificarCodec12(Buffer.concat([d, Buffer.from([0])]))).toThrow(/Sobran/);
    expect(() => decodificarCodec12(Buffer.from([0x0c, 1, 6]))).toThrow(/corto/);
  });

  it("anota cantidades que no coinciden sin rechazar el paquete", () => {
    const d = Buffer.from(unPaquete(V.CODEC12_RESPUESTA).datos);
    d[d.length - 1] = 2;
    expect(decodificarCodec12(d).avisos).toContain("cantidades_distintas=1/2");
  });
});

describe("lista blanca de comandos", () => {
  it("deja pasar solo comandos de lectura", () => {
    for (const c of ["getver", "getinfo", "getstatus", "getgps", "getio", "readio 66", "getparam 2004", "odoget"]) {
      expect(comandoPermitido(c), c).toBe(true);
    }
  });

  it("no deja pasar nada que cambie el equipo ni nada del CAN", () => {
    for (const c of [
      "setparam 2004:x", "setdigout 1??? 0 0 0 0", "cpureset", "defaultcfg", "deleterecords", "flush 1,2,3,4,5,6,0",
      "odoset:0", "resetlimits", "getrecord", "web_connect", "tacho_connect",
      "can_info", "scanfms", "scanevfms", "tachocheck", "klinecheck", "lvcangetinfo", "lvcanclear 2",
      "getver;cpureset", "getver ", " getver", "GETVER", "readio", "readio 1234567", "readio 1;setparam 1:1", "getparam 2004\n",
    ]) {
      expect(comandoPermitido(c), JSON.stringify(c)).toBe(false);
    }
    expect(() => codificarComando("cpureset")).toThrow(/no permitido/);
  });
});
