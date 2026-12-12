/**
 * Piezas del receptor que se prueban sin red ni base de datos:
 * configuración, límites, cabecera PROXY, métricas, registro y huella.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decodificarPaqueteAvl } from "../protocolo/codec8.ts";
import { codificarDatosAvl } from "../protocolo/codificar.ts";
import { CODEC_8, CODEC_8_EXTENDIDO, ErrorDeProtocolo } from "../protocolo/tipos.ts";
import { generarRecorrido } from "../simulador/dispositivo.ts";
import { aColumnas, huellaDeRegistro } from "./almacen.ts";
import { ErrorDeConfiguracion, leerConfiguracion, resumenSinSecretos } from "./config.ts";
import { CacheConCaducidad, ConexionesPorIp, VentanaPorMinuto } from "./limites.ts";
import { Metricas } from "./metricas.ts";
import { leerCabeceraProxy } from "./proxy.ts";
import { crearRegistro, describirError } from "./registro.ts";

const BASE = { TEL_DATABASE_URL: "postgresql://tel_receptor_x:secreto@db.ejemplo.invalid:5432/postgres" };

describe("configuración del receptor", () => {
  it("exige su propia URL de base de datos y no recurre a DATABASE_URL", () => {
    expect(() => leerConfiguracion({ DATABASE_URL: "postgresql://postgres:x@h/db" })).toThrow(/TEL_DATABASE_URL/);
  });

  it("tiene valores por defecto razonables y no publica la salud", () => {
    const c = leerConfiguracion(BASE);
    expect(c).toMatchObject({ entorno: "desarrollo", puerto: 5027, puertoSalud: null, hostSalud: "127.0.0.1", tls: null, protocoloProxy: false });
    expect(c.sslBaseDeDatos).toBe("sin_verificar");
    expect(c.maximoDatosPaquete).toBeGreaterThanOrEqual(1280);
  });

  it("no cifra contra una base local y sí contra cualquier otra", () => {
    expect(leerConfiguracion({ TEL_DATABASE_URL: "postgresql://u:p@localhost:5432/x" }).sslBaseDeDatos).toBe("desactivado");
    expect(() => leerConfiguracion({ ...BASE, TEL_ENTORNO: "produccion", TEL_BD_SSL: "desactivado" })).toThrow(/cifrada/);
    expect(() => leerConfiguracion({ ...BASE, TEL_BD_SSL: "verificar" })).toThrow(/TEL_BD_CA/);
  });

  it("lee la CA de un fichero, y solo si es un PEM", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tel-ca-"));
    const buena = path.join(dir, "ca.pem");
    const mala = path.join(dir, "otra.txt");
    fs.writeFileSync(buena, "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n");
    fs.writeFileSync(mala, "no es un certificado");
    try {
      const c = leerConfiguracion({ ...BASE, TEL_BD_SSL: "verificar", TEL_BD_CA_FICHERO: buena });
      expect(c.caBaseDeDatos).toMatch(/^-----BEGIN CERTIFICATE-----/);
      expect(() => leerConfiguracion({ ...BASE, TEL_BD_CA_FICHERO: mala })).toThrow(/PEM/);
      expect(() => leerConfiguracion({ ...BASE, TEL_BD_CA_FICHERO: path.join(dir, "no-existe") })).toThrow(/No se puede leer/);
      expect(() => leerConfiguracion({ ...BASE, TEL_BD_CA: "x", TEL_BD_CA_FICHERO: buena })).toThrow(/una u otra/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("los comandos Codec 12 vienen apagados", () => {
    expect(leerConfiguracion(BASE).comandosActivos).toBe(false);
    expect(leerConfiguracion({ ...BASE, TEL_COMANDOS: "1" }).comandosActivos).toBe(true);
  });

  it("en staging y producción no admite el atajo del rol administrador", () => {
    expect(leerConfiguracion({ ...BASE, TEL_PERMITIR_ROL_ADMINISTRADOR: "1" }).permitirRolAdministrador).toBe(true);
    for (const TEL_ENTORNO of ["staging", "produccion"]) {
      expect(() => leerConfiguracion({ ...BASE, TEL_ENTORNO, TEL_PERMITIR_ROL_ADMINISTRADOR: "1" })).toThrow(ErrorDeConfiguracion);
    }
  });

  it("rechaza valores absurdos en vez de arrancar con ellos", () => {
    expect(() => leerConfiguracion({ ...BASE, TEL_PUERTO: "abc" })).toThrow(/TEL_PUERTO/);
    expect(() => leerConfiguracion({ ...BASE, TEL_PUERTO: "70000" })).toThrow(/TEL_PUERTO/);
    expect(() => leerConfiguracion({ ...BASE, TEL_ENTORNO: "prod" })).toThrow(/TEL_ENTORNO/);
    expect(() => leerConfiguracion({ ...BASE, TEL_MAX_DATOS_PAQUETE: "10" })).toThrow(/TEL_MAX_DATOS_PAQUETE/);
    expect(() => leerConfiguracion({ ...BASE, TEL_TLS_CERTIFICADO: "x" })).toThrow(/van juntos/);
    expect(() => leerConfiguracion({ ...BASE, TEL_PROTOCOLO_PROXY: "1", TEL_TLS_CERTIFICADO: "c", TEL_TLS_CLAVE: "k" })).toThrow(/no se pueden combinar/);
  });

  it("el resumen de arranque no contiene la URL, la contraseña ni las claves", () => {
    const c = leerConfiguracion({ ...BASE, TEL_TLS_CERTIFICADO: "CERTIFICADO", TEL_TLS_CLAVE: "CLAVE-PRIVADA" });
    const texto = JSON.stringify(resumenSinSecretos(c));
    for (const secreto of ["secreto", "db.ejemplo.invalid", "CLAVE-PRIVADA", "CERTIFICADO", "postgresql"]) {
      expect(texto).not.toContain(secreto);
    }
  });
});

describe("límites", () => {
  it("ventana por minuto: corta al pasar del máximo y se reinicia al minuto siguiente", () => {
    let ahora = 60_000 * 1000;
    const v = new VentanaPorMinuto(2, () => ahora);
    expect([v.permitir("a"), v.permitir("a"), v.permitir("a"), v.permitir("b")]).toEqual([true, true, false, true]);
    ahora += 60_000;
    expect(v.permitir("a")).toBe(true);
  });

  it("conexiones por IP: cuenta entradas y salidas", () => {
    const c = new ConexionesPorIp(2);
    expect([c.entrar("1.1.1.1"), c.entrar("1.1.1.1"), c.entrar("1.1.1.1"), c.entrar("2.2.2.2")]).toEqual([true, true, false, true]);
    c.salir("1.1.1.1");
    expect(c.entrar("1.1.1.1")).toBe(true);
  });

  it("caché: recuerda también los «no existe», caduca y no crece sin límite", () => {
    let ahora = 0;
    const cache = new CacheConCaducidad<string | null>(1000, 3, () => ahora);
    cache.guardar("a", null);
    expect(cache.leer("a")).toEqual({ valor: null });
    ahora = 1000;
    expect(cache.leer("a")).toBeNull();
    for (const k of ["b", "c", "d", "e"]) cache.guardar(k, k);
    expect(cache.leer("e")).toEqual({ valor: "e" });
    expect(cache.leer("b")).toBeNull();
    const sin = new CacheConCaducidad<string>(0);
    sin.guardar("a", "x");
    expect(sin.leer("a")).toBeNull();
  });
});

describe("cabecera PROXY", () => {
  it("versión 1 con IPv4 e IPv6", () => {
    const t = Buffer.from("PROXY TCP4 203.0.113.7 10.0.0.1 51234 5027\r\nresto", "latin1");
    expect(leerCabeceraProxy(t)).toEqual({ estado: "completo", ip: "203.0.113.7", puerto: 51234, consumidos: t.length - 5 });
    expect(leerCabeceraProxy(Buffer.from("PROXY TCP6 2001:db8::1 ::1 4000 5027\r\n", "latin1"))).toMatchObject({ ip: "2001:db8::1", puerto: 4000 });
    expect(leerCabeceraProxy(Buffer.from("PROXY UNKNOWN\r\n", "latin1"))).toMatchObject({ ip: null, consumidos: 15 });
  });

  it("espera si está incompleta y rechaza lo que no es una cabecera", () => {
    expect(leerCabeceraProxy(Buffer.from("PROXY TCP4 203.0", "latin1"))).toEqual({ estado: "incompleto" });
    expect(leerCabeceraProxy(Buffer.alloc(0))).toEqual({ estado: "incompleto" });
    expect(() => leerCabeceraProxy(Buffer.from("000F333536", "hex"))).toThrow(ErrorDeProtocolo);
    expect(() => leerCabeceraProxy(Buffer.from("PROXY TCP4 no-es-ip 10.0.0.1 1 2\r\n", "latin1"))).toThrow(ErrorDeProtocolo);
    expect(() => leerCabeceraProxy(Buffer.from("P".repeat(200), "latin1"))).toThrow(ErrorDeProtocolo);
  });

  it("versión 2 binaria", () => {
    const firma = Buffer.from("0d0a0d0a000d0a515549540a", "hex");
    const v4 = Buffer.concat([firma, Buffer.from("2111000c", "hex"), Buffer.from([203, 0, 113, 9, 10, 0, 0, 1]), Buffer.from("c82213a3", "hex"), Buffer.from("ff")]);
    expect(leerCabeceraProxy(v4)).toEqual({ estado: "completo", ip: "203.0.113.9", puerto: 0xc822, consumidos: 28 });
    expect(leerCabeceraProxy(v4.subarray(0, 20))).toEqual({ estado: "incompleto" });
    const local = Buffer.concat([firma, Buffer.from("20000000", "hex")]);
    expect(leerCabeceraProxy(local)).toEqual({ estado: "completo", ip: null, puerto: null, consumidos: 16 });
    expect(() => leerCabeceraProxy(Buffer.concat([firma, Buffer.from("3111000c", "hex")]))).toThrow(ErrorDeProtocolo);
  });
});

describe("métricas y registro", () => {
  it("las métricas salen en formato de texto de Prometheus", () => {
    const m = new Metricas();
    m.describir("tel_paquetes_total", "Paquetes");
    m.sumar("tel_paquetes_total", { resultado: "aceptado" }, 3);
    m.sumar("tel_paquetes_total", { resultado: 'ra"ro\n' });
    m.medidor("tel_conexiones_abiertas", () => 7);
    const texto = m.enTexto();
    expect(texto).toContain("# HELP tel_paquetes_total Paquetes\n# TYPE tel_paquetes_total counter\n");
    expect(texto).toContain('tel_paquetes_total{resultado="aceptado"} 3\n');
    expect(texto).toContain('tel_paquetes_total{resultado="ra_ro_"} 1\n');
    expect(texto).toContain("# TYPE tel_conexiones_abiertas gauge\ntel_conexiones_abiertas 7\n");
    expect(m.valor("tel_paquetes_total", { resultado: "aceptado" })).toBe(3);
  });

  it("el registro escribe JSON por línea y respeta el nivel", () => {
    const lineas: string[] = [];
    const r = crearRegistro("aviso", (l) => lineas.push(l));
    r.info("no sale");
    r.aviso("sí sale", { imei: "000000000000001" });
    expect(lineas).toHaveLength(1);
    expect(JSON.parse(lineas[0])).toMatchObject({ nivel: "aviso", msg: "sí sale", imei: "000000000000001" });
  });

  it("de un error se queda con el código y el mensaje, acotado", () => {
    const e = Object.assign(new Error("x".repeat(1000)), { code: "57P01", password: "no-debe-salir" });
    const d = describirError(e);
    expect(d.codigo).toBe("57P01");
    expect(d.error).toHaveLength(300);
    expect(JSON.stringify(d)).not.toContain("no-debe-salir");
  });
});

describe("huella de deduplicación", () => {
  it("es estable, tiene forma de uuid y cambia con un solo bit", () => {
    const [a, b] = decodificarPaqueteAvl(codificarDatosAvl(CODEC_8_EXTENDIDO, generarRecorrido({ desdeMs: 1_700_000_000_000, registros: 2 }))).registros;
    expect(huellaDeRegistro(a.bruto)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(huellaDeRegistro(a.bruto)).toBe(huellaDeRegistro(Buffer.from(a.bruto)));
    expect(huellaDeRegistro(a.bruto)).not.toBe(huellaDeRegistro(b.bruto));
    const tocado = Buffer.from(a.bruto);
    tocado[tocado.length - 1] ^= 1;
    expect(huellaDeRegistro(tocado)).not.toBe(huellaDeRegistro(a.bruto));
  });

  it("el mismo registro en Codec 8 y en Codec 8 Extended da huellas distintas (limitación conocida)", () => {
    const r = generarRecorrido({ desdeMs: 1_700_000_000_000, registros: 1 });
    const en8 = decodificarPaqueteAvl(codificarDatosAvl(CODEC_8, r)).registros[0];
    const en8e = decodificarPaqueteAvl(codificarDatosAvl(CODEC_8_EXTENDIDO, r)).registros[0];
    expect(en8.io).toEqual(en8e.io);
    expect(huellaDeRegistro(en8.bruto)).not.toBe(huellaDeRegistro(en8e.bruto));
  });

  it("las columnas conservan el orden y marcan las horas imposibles", () => {
    const registros = decodificarPaqueteAvl(
      codificarDatosAvl(CODEC_8, [{ momentoMs: 1_700_000_000_123 }, { momentoMs: 8_000_000_000_000_000 }]),
    ).registros;
    const c = aColumnas(registros);
    expect(c.ms).toEqual(["1700000000123", "0"]);
    expect(c.avisos).toEqual([null, "hora_fuera_de_rango=8000000000000000"]);
    expect(JSON.parse(c.io[0])).toEqual({ "1": {}, "2": {}, "4": {}, "8": {}, x: {} });
  });
});
