/**
 * Receptor TCP de extremo a extremo: equipo simulado → socket real →
 * receptor → PostgreSQL real.
 *
 * Lo que queda probado aquí está probado CON SIMULADOR. Ninguna de estas
 * pruebas sustituye a la validación con un FMC650 físico.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { codificarPaqueteAvl } from "../protocolo/codificar.ts";
import { codificarImei } from "../protocolo/imei.ts";
import { codificarComando } from "../protocolo/codec12.ts";
import { envolverPaquete as envolver } from "../protocolo/trama.ts";
import { CODEC_8, CODEC_8_EXTENDIDO } from "../protocolo/tipos.ts";
import * as V from "../protocolo/vectoresOficiales.ts";
import { EquipoSimulado, generarRecorrido, MemoriaDeEquipo } from "../simulador/dispositivo.ts";
import { altaDeEquipo, configuracionDePruebas, crearPoolAdministrador, esperar, imeiDePrueba, prepararBase, RUN } from "../pruebasBd.ts";
import { AlmacenPostgres, type Almacen } from "./almacen.ts";
import type { Configuracion } from "./config.ts";
import { Metricas } from "./metricas.ts";
import { registroMudo } from "./registro.ts";
import { crearReceptor } from "./servidor.ts";

const hex = (s: string) => Buffer.from(s, "hex");

let admin: pg.Pool;
let almacen: AlmacenPostgres;
let metricas: Metricas;
let puerto: number;
const aCerrar: (() => Promise<void> | void)[] = [];

async function arrancar(cambios: Record<string, string> = {}, envoltorio?: (a: Almacen) => Almacen) {
  const config: Configuracion = configuracionDePruebas(cambios);
  const m = new Metricas();
  const r = crearReceptor({ config, almacen: envoltorio ? envoltorio(almacen) : almacen, registro: registroMudo, metricas: m });
  const { puerto: p } = await r.escuchar();
  aCerrar.push(() => r.cerrar());
  return { receptor: r, puerto: p, metricas: m };
}

function equipo(imei: string, p = puerto): EquipoSimulado {
  const e = new EquipoSimulado({ host: "127.0.0.1", puerto: p, imei, esperaMs: 3_000 });
  aCerrar.push(() => e.cerrar());
  return e;
}

async function registrosDe(dispositivoId: string) {
  const { rows } = await admin.query(
    "select momento, huella, prioridad, latitud, longitud, velocidad, satelites, evento_io_id, io, avisos, paquete_id from tel_registros where dispositivo_id = $1 order by momento, huella",
    [dispositivoId],
  );
  return rows;
}

beforeAll(async () => {
  if (!RUN) return;
  admin = crearPoolAdministrador();
  await prepararBase(admin);
  almacen = new AlmacenPostgres(configuracionDePruebas());
  await almacen.preparar();
  ({ puerto, metricas } = await arrancar());
}, 60_000);

afterAll(async () => {
  if (!RUN) return;
  // Primero los equipos y después los receptores: así ninguno espera a nadie.
  for (const f of aCerrar.reverse()) await f();
  await almacen.terminar();
  await admin.end();
}, 30_000);

describe.skipIf(!RUN)("receptor: recibir, guardar y confirmar", () => {
  it("acepta un equipo autorizado y guarda el paquete de ejemplo de Codec 8", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei);
    expect(await e.conectar()).toBe("aceptado");
    expect(await e.enviarPaquete(hex(V.CODEC8_UN_REGISTRO))).toBe(1);

    const filas = await registrosDe(id);
    expect(filas).toHaveLength(1);
    expect(filas[0].momento.toISOString()).toBe("2019-06-10T10:04:46.000Z");
    expect(filas[0].io).toEqual({ "1": { "1": 1, "21": 3 }, "2": { "66": 24079 }, "4": { "241": 24602 }, "8": { "78": 0 }, x: {} });
    expect(filas[0]).toMatchObject({ prioridad: 1, evento_io_id: 1, avisos: null });

    const paquetes = await admin.query("select id, codec, resultado, registros, registros_nuevos, ack_registros, bruto, estado_proceso from tel_paquetes where dispositivo_id = $1", [id]);
    expect(paquetes.rows).toHaveLength(1);
    expect(paquetes.rows[0]).toMatchObject({ codec: 8, resultado: "aceptado", registros: 1, registros_nuevos: 1, ack_registros: 1, estado_proceso: "pendiente" });
    expect(paquetes.rows[0].bruto.toString("hex").toUpperCase()).toBe(V.CODEC8_UN_REGISTRO);
    expect(filas[0].paquete_id).toBe(paquetes.rows[0].id);

    const estado = await admin.query("select * from tel_estado_actual where dispositivo_id = $1", [id]);
    expect(estado.rows[0]).toMatchObject({ paquetes_total: "1", registros_total: "1", posicion_momento: null });
    expect(estado.rows[0].ultimo_momento.toISOString()).toBe("2019-06-10T10:04:46.000Z");

    const conexion = await admin.query("select resultado, imei_recibido, cerrada_en, host(ip_remota) as ip from tel_conexiones where dispositivo_id = $1", [id]);
    expect(conexion.rows[0]).toMatchObject({ resultado: "aceptada", imei_recibido: imei, cerrada_en: null, ip: "127.0.0.1" });
  });

  it("guarda el paquete de ejemplo de Codec 8 Extended", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei);
    await e.conectar();
    expect(await e.enviarPaquete(hex(V.CODEC8E_UN_REGISTRO))).toBe(1);
    const filas = await registrosDe(id);
    expect(filas[0].io).toEqual({ "1": { "1": 1 }, "2": { "17": 29 }, "4": { "16": 22949000 }, "8": { "11": 893700218, "14": 500686954 }, x: {} });
    const { rows } = await admin.query("select codec from tel_paquetes where dispositivo_id = $1", [id]);
    expect(rows[0].codec).toBe(0x8e);
  });

  it("recompone un saludo y un paquete que llegan byte a byte", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei);
    await e.abrir();
    for (const b of codificarImei(imei)) {
      e.escribir(Buffer.from([b]));
      await new Promise((r) => setImmediate(r));
    }
    expect((await e.leer(1))?.[0]).toBe(1);
    for (const b of hex(V.CODEC8_DOS_REGISTROS)) e.escribir(Buffer.from([b]));
    expect((await e.leer(4))?.readUInt32BE(0)).toBe(2);
    expect(await registrosDe(id)).toHaveLength(2);
  });

  it("procesa en orden varios paquetes enviados de golpe, pegados al saludo", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const recorrido = generarRecorrido({ desdeMs: Date.UTC(2026, 10, 3, 7), registros: 30 });
    const e = equipo(imei);
    await e.abrir();
    e.escribir(
      Buffer.concat([
        codificarImei(imei),
        codificarPaqueteAvl(CODEC_8_EXTENDIDO, recorrido.slice(0, 10)),
        Buffer.from([0xff]),
        codificarPaqueteAvl(CODEC_8, recorrido.slice(10, 25)),
        codificarPaqueteAvl(CODEC_8_EXTENDIDO, recorrido.slice(25)),
      ]),
    );
    const respuesta = await e.leer(1 + 4 * 3);
    expect(respuesta?.toString("hex")).toBe("01" + "0000000a" + "0000000f" + "00000005");
    expect(await registrosDe(id)).toHaveLength(30);
  });

  it("el estado actual guarda la última posición con satélites y los últimos valores", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei);
    await e.conectar();
    const recorrido = generarRecorrido({ desdeMs: Date.UTC(2026, 10, 3, 8), registros: 5, odometroInicialM: 1_000_000 });
    await e.enviarRegistros(recorrido);
    const { rows } = await admin.query("select * from tel_estado_actual where dispositivo_id = $1", [id]);
    expect(rows[0].ultimo_momento.getTime()).toBe(recorrido[4].momentoMs);
    expect(rows[0].posicion_momento.getTime()).toBe(recorrido[4].momentoMs);
    expect(rows[0].latitud).toBeCloseTo(recorrido[4].latitud!, 6);
    expect(rows[0].io["4"]["216"]).toBe(1_000_000 + 2000);
    expect(rows[0]).toMatchObject({ satelites: 12, velocidad: 60, registros_total: "5" });
  });
});

describe.skipIf(!RUN)("receptor: el ACK sale después del COMMIT", () => {
  it("no contesta nada al equipo mientras la transacción no ha terminado", async () => {
    let soltar!: () => void;
    const retenido = new Promise<void>((r) => (soltar = r));
    let guardado = false;
    const { puerto: p } = await arrancar({}, (real) => {
      const lento: Almacen = Object.create(real);
      lento.guardarPaqueteAvl = async (paquete) => {
        const r = await real.guardarPaqueteAvl(paquete);
        guardado = true;
        await retenido;
        return r;
      };
      return lento;
    });
    const imei = imeiDePrueba();
    await altaDeEquipo(admin, imei);
    const e = equipo(imei, p);
    await e.conectar();
    e.escribir(hex(V.CODEC8_UN_REGISTRO));
    await esperar(() => guardado);
    await new Promise((r) => setTimeout(r, 150));
    expect(e.bytesSinLeer).toBe(0);
    soltar();
    expect((await e.leer(4))?.readUInt32BE(0)).toBe(1);
  });

  it("si la base falla no hay ACK, se corta, y al reconectar el equipo no pierde nada", async () => {
    let fallar = true;
    const { puerto: p, metricas: m } = await arrancar({}, (real) => {
      const fragil: Almacen = Object.create(real);
      fragil.guardarPaqueteAvl = async (paquete) => {
        if (fallar) throw new Error("la base no contesta");
        return real.guardarPaqueteAvl(paquete);
      };
      return fragil;
    });
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const memoria = new MemoriaDeEquipo(10);
    memoria.anotar(...generarRecorrido({ desdeMs: Date.UTC(2026, 10, 4, 6), registros: 25 }));

    const primero = equipo(imei, p);
    await primero.conectar();
    expect(await memoria.vaciar(primero, 500)).toBe(0);
    expect(await primero.esperarCierre()).toBe(true);
    expect(memoria.porEnviar).toBe(25);
    expect(await registrosDe(id)).toHaveLength(0);
    expect(m.valor("tel_paquetes_total", { resultado: "sin_guardar" })).toBe(1);

    fallar = false;
    const segundo = equipo(imei, p);
    await segundo.conectar();
    expect(await memoria.vaciar(segundo)).toBe(25);
    expect(memoria.porEnviar).toBe(0);
    expect(await registrosDe(id)).toHaveLength(25);
  });

  it("si el ACK se pierde por el camino, el reenvío se confirma y no duplica", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const recorrido = generarRecorrido({ desdeMs: Date.UTC(2026, 10, 4, 9), registros: 8 });
    const paquete = codificarPaqueteAvl(CODEC_8_EXTENDIDO, recorrido);

    // El equipo envía y se cae antes de leer la confirmación.
    const primero = equipo(imei);
    await primero.conectar();
    primero.escribir(paquete);
    await esperar(async () => (await registrosDe(id)).length === 8);
    primero.cerrar();

    const segundo = equipo(imei);
    await segundo.conectar();
    expect(await segundo.enviarPaquete(paquete)).toBe(8);
    expect(await registrosDe(id)).toHaveLength(8);

    const { rows } = await admin.query("select registros, registros_nuevos from tel_paquetes where dispositivo_id = $1 order by recibido_en", [id]);
    expect(rows).toEqual([
      { registros: 8, registros_nuevos: 8 },
      { registros: 8, registros_nuevos: 0 },
    ]);
    const estado = await admin.query("select paquetes_total, registros_total from tel_estado_actual where dispositivo_id = $1", [id]);
    expect(estado.rows[0]).toEqual({ paquetes_total: "2", registros_total: "8" });
  });

  it("un paquete que repite parte de otro solo añade lo nuevo, y confirma todo", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const r = generarRecorrido({ desdeMs: Date.UTC(2026, 10, 4, 12), registros: 6 });
    const e = equipo(imei);
    await e.conectar();
    expect(await e.enviarRegistros(r.slice(0, 4))).toBe(4);
    expect(await e.enviarRegistros(r.slice(2, 6))).toBe(4);
    // El mismo registro dos veces dentro de un paquete tampoco duplica.
    expect(await e.enviarRegistros([r[5], r[5]])).toBe(2);
    expect(await registrosDe(id)).toHaveLength(6);
  });

  it("dos registros distintos con la misma hora se guardan los dos", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei);
    await e.conectar();
    const ms = Date.UTC(2026, 10, 4, 13);
    expect(await e.enviarRegistros([
      { momentoMs: ms, eventoIoId: 0, io: { "1": { "239": 1 } } },
      { momentoMs: ms, eventoIoId: 239, io: { "1": { "239": 0 } } },
    ])).toBe(2);
    expect(await registrosDe(id)).toHaveLength(2);
  });
});

describe.skipIf(!RUN)("receptor: registros fuera de orden y horas imposibles", () => {
  it("un registro antiguo que llega tarde se guarda pero no pisa el estado actual", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei);
    await e.conectar();
    const nuevo = generarRecorrido({ desdeMs: Date.UTC(2026, 10, 5, 10), registros: 1, odometroInicialM: 5000 });
    const viejo = generarRecorrido({ desdeMs: Date.UTC(2026, 10, 1, 10), registros: 3, odometroInicialM: 100 });
    await e.enviarRegistros(nuevo);
    await e.enviarRegistros(viejo);
    expect(await registrosDe(id)).toHaveLength(4);
    const { rows } = await admin.query("select ultimo_momento, posicion_momento, io, registros_total from tel_estado_actual where dispositivo_id = $1", [id]);
    expect(rows[0].ultimo_momento.getTime()).toBe(nuevo[0].momentoMs);
    expect(rows[0].posicion_momento.getTime()).toBe(nuevo[0].momentoMs);
    expect(rows[0].io["4"]["216"]).toBe(5000);
    expect(rows[0].registros_total).toBe("4");
  });

  it("un registro fechado en el futuro no congela el estado actual", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei);
    await e.conectar();
    const ahora = Date.now() - 60_000;
    await e.enviarRegistros([{ momentoMs: Date.UTC(2090, 0, 1), satelites: 9, latitud: 1, longitud: 1 }]);
    await e.enviarRegistros([{ momentoMs: ahora, satelites: 9, latitud: 41, longitud: 1 }]);
    expect(await registrosDe(id)).toHaveLength(2);
    const { rows } = await admin.query("select ultimo_momento, latitud from tel_estado_actual where dispositivo_id = $1", [id]);
    expect(rows[0].ultimo_momento.getTime()).toBe(ahora);
    expect(rows[0].latitud).toBe(41);
  });

  it("una hora que no cabe en la base se guarda en 1970 con aviso, se confirma y no se duplica", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei);
    await e.conectar();
    const imposible = { momentoMs: 9_000_000_000_000_000, io: { "1": { "239": 1 } } };
    expect(await e.enviarRegistros([imposible])).toBe(1);
    expect(await e.enviarRegistros([imposible])).toBe(1);
    const filas = await registrosDe(id);
    expect(filas).toHaveLength(1);
    expect(filas[0].momento.getTime()).toBe(0);
    expect(filas[0].avisos).toEqual(["hora_fuera_de_rango=9000000000000000"]);
  });

  it("un mes sin partición no pierde el registro, y al crear la partición se mueve a ella", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei);
    await e.conectar();
    // Cada ejecución usa un mes distinto de un futuro lejano, para no chocar
    // con particiones que dejó una ejecución anterior.
    const { rows: libre } = await admin.query(`
      select to_char(m, 'YYYY-MM-01') as mes, extract(epoch from m at time zone 'UTC')::bigint * 1000 as ms
        from generate_series('2040-01-01'::timestamp, '2060-12-01', interval '1 month') m
       where to_regclass('public.tel_registros_a' || to_char(m, 'YYYY') || 'm' || to_char(m, 'MM')) is null
       order by random() limit 1`);
    const mes: string = libre[0].mes;
    const registros = generarRecorrido({ desdeMs: Number(libre[0].ms) + 86_400_000, registros: 4 });
    expect(await e.enviarRegistros(registros)).toBe(4);

    const donde = async () =>
      (await admin.query("select tableoid::regclass::text as tabla, count(*)::int as n from tel_registros where dispositivo_id = $1 group by 1", [id])).rows;
    expect(await donde()).toEqual([{ tabla: "tel_registros_resto", n: 4 }]);

    const creada = await admin.query("select tel_crear_particion_mensual('tel_registros', $1::date) as ok", [mes]);
    expect(creada.rows[0].ok).toBe(true);
    const tabla = `tel_registros_a${mes.slice(0, 4)}m${mes.slice(5, 7)}`;
    expect(await donde()).toEqual([{ tabla, n: 4 }]);

    // Ya movidos, un reenvío sigue sin duplicar y la partición nueva está blindada.
    expect(await e.enviarRegistros(registros)).toBe(4);
    expect(await donde()).toEqual([{ tabla, n: 4 }]);
    const rls = await admin.query("select relrowsecurity from pg_class where relname = $1", [tabla]);
    expect(rls.rows[0].relrowsecurity).toBe(true);
    expect((await admin.query("select tel_crear_particion_mensual('tel_registros', $1::date) as ok", [mes])).rows[0].ok).toBe(false);
  });
});

describe.skipIf(!RUN)("receptor: quién puede entrar", () => {
  it("rechaza con 00 un IMEI que no está dado de alta y deja constancia", async () => {
    const imei = imeiDePrueba();
    const e = equipo(imei);
    expect(await e.conectar()).toBe("rechazado");
    expect(await e.esperarCierre()).toBe(true);
    await esperar(async () => (await admin.query("select 1 from tel_conexiones where imei_recibido = $1", [imei])).rowCount === 1);
    const { rows } = await admin.query("select resultado, dispositivo_id, cerrada_en is not null as cerrada from tel_conexiones where imei_recibido = $1", [imei]);
    expect(rows[0]).toEqual({ resultado: "imei_no_autorizado", dispositivo_id: null, cerrada: true });
  });

  it.each(["alta", "bloqueado", "baja"])("rechaza un equipo en estado «%s»", async (estado) => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei, estado);
    const e = equipo(imei);
    expect(await e.conectar()).toBe("rechazado");
    e.escribir(hex(V.CODEC8_UN_REGISTRO));
    await e.esperarCierre();
    expect(await registrosDe(id)).toHaveLength(0);
  });

  it("al autorizar el equipo, la siguiente conexión entra", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei, "alta");
    expect(await equipo(imei).conectar()).toBe("rechazado");
    await admin.query("update tel_dispositivos set estado = 'autorizado' where id = $1", [id]);
    expect(await equipo(imei).conectar()).toBe("aceptado");
  });

  it("una segunda conexión con el mismo IMEI sustituye a la primera", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const primero = equipo(imei);
    await primero.conectar();
    const segundo = equipo(imei);
    expect(await segundo.conectar()).toBe("aceptado");
    expect(await primero.esperarCierre()).toBe(true);
    expect(await segundo.enviarPaquete(hex(V.CODEC8_UN_REGISTRO))).toBe(1);
    await esperar(async () => (await admin.query("select 1 from tel_conexiones where dispositivo_id = $1 and motivo_cierre = 'sustituida'", [id])).rowCount === 1);
  });

  it("corta sin contestar a quien no habla el protocolo", async () => {
    for (const basura of [Buffer.from("GET / HTTP/1.1\r\nHost: x\r\n\r\n"), hex("FFFF"), hex("000F" + "41".repeat(15)), hex("0000")]) {
      const e = equipo("000000000000000");
      await e.abrir();
      e.escribir(basura);
      expect(await e.esperarCierre()).toBe(true);
      expect(e.bytesSinLeer).toBe(0);
    }
  });

  it("corta a quien conecta y no se identifica a tiempo", async () => {
    const { puerto: p, metricas: m } = await arrancar({ TEL_ESPERA_SALUDO_MS: "150" });
    const e = equipo("000000000000000", p);
    await e.abrir();
    e.escribir(hex("000F3030"));
    expect(await e.esperarCierre(2_000)).toBe(true);
    expect(m.valor("tel_conexiones_total", { motivo: "sin_saludo" })).toBe(1);
  });

  it("corta una conexión identificada que se queda muda", async () => {
    const { puerto: p } = await arrancar({ TEL_ESPERA_INACTIVIDAD_MS: "200" });
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei, p);
    await e.conectar();
    expect(await e.esperarCierre(2_000)).toBe(true);
    await esperar(async () => (await admin.query("select 1 from tel_conexiones where dispositivo_id = $1 and motivo_cierre = 'inactividad'", [id])).rowCount === 1);
  });

  it("aplica el límite de conexiones por IP", async () => {
    const { puerto: p, metricas: m } = await arrancar({ TEL_MAX_CONEXIONES_POR_IP: "2" });
    const a = equipo("000000000000000", p);
    const b = equipo("000000000000000", p);
    const c = equipo("000000000000000", p);
    await a.abrir();
    await b.abrir();
    await c.abrir();
    expect(await c.esperarCierre(2_000)).toBe(true);
    expect(m.valor("tel_conexiones_total", { motivo: "limite_por_ip" })).toBe(1);
    expect(a.conectado && b.conectado).toBe(true);
  });

  it("con proxy delante, usa la IP que trae la cabecera PROXY", async () => {
    const { puerto: p } = await arrancar({ TEL_PROTOCOLO_PROXY: "1" });
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei, p);
    await e.abrir();
    e.escribir(Buffer.concat([Buffer.from("PROXY TCP4 203.0.113.7 10.0.0.1 51234 5027\r\n", "latin1"), codificarImei(imei)]));
    expect((await e.leer(1))?.[0]).toBe(1);
    const { rows } = await admin.query("select host(ip_remota) as ip, puerto_remoto from tel_conexiones where dispositivo_id = $1", [id]);
    expect(rows[0]).toEqual({ ip: "203.0.113.7", puerto_remoto: 51234 });
    // Sin cabecera, con el proxy activado, no se acepta.
    const directo = equipo(imei, p);
    await directo.abrir();
    directo.escribir(codificarImei(imei));
    expect(await directo.esperarCierre()).toBe(true);
  });

  it("con TLS propio, recibe y confirma cifrado, y no habla en claro", async () => {
    // Certificado autofirmado de usar y tirar. El FMC650 real comprobará el
    // servidor con su root.pem; eso solo se puede validar con el equipo.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tel-tls-"));
    try {
      execFileSync("openssl", [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
        "-keyout", path.join(dir, "clave.pem"), "-out", path.join(dir, "cert.pem"),
      ], { stdio: "ignore" });
      const { puerto: p } = await arrancar({
        TEL_TLS_CERTIFICADO: fs.readFileSync(path.join(dir, "cert.pem"), "utf8"),
        TEL_TLS_CLAVE: fs.readFileSync(path.join(dir, "clave.pem"), "utf8"),
      });
      const imei = imeiDePrueba();
      const id = await altaDeEquipo(admin, imei);
      const cifrado = new EquipoSimulado({ host: "127.0.0.1", puerto: p, imei, esperaMs: 3_000, tls: true });
      aCerrar.push(() => cifrado.cerrar());
      expect(await cifrado.conectar()).toBe("aceptado");
      expect(await cifrado.enviarPaquete(hex(V.CODEC8E_UN_REGISTRO))).toBe(1);
      expect(await registrosDe(id)).toHaveLength(1);

      // Un equipo sin TLS contra el puerto cifrado no llega a saludar.
      const claro = equipo(imei, p);
      await claro.abrir();
      claro.escribir(codificarImei(imei));
      expect(await claro.esperarCierre(5_000)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!RUN)("receptor: paquetes que no cuadran", () => {
  it("con el CRC mal contesta 0, no guarda registros, conserva una muestra y al tercero corta", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei);
    await e.conectar();
    const roto = hex(V.CODEC8_UN_REGISTRO);
    roto[30] ^= 0xff;
    expect(await e.enviarPaquete(roto)).toBe(0);
    // Uno bueno entre medias pone el contador a cero.
    expect(await e.enviarPaquete(hex(V.CODEC8_UN_REGISTRO))).toBe(1);
    expect(await e.enviarPaquete(roto)).toBe(0);
    expect(await e.enviarPaquete(roto)).toBe(0);
    expect(await e.enviarPaquete(roto)).toBe(0);
    expect(await e.esperarCierre()).toBe(true);
    expect(await registrosDe(id)).toHaveLength(1);
    await esperar(async () => (await admin.query("select 1 from tel_paquetes where dispositivo_id = $1 and resultado = 'crc_invalido'", [id])).rowCount === 4);
    const { rows } = await admin.query("select distinct estado_proceso, ack_registros from tel_paquetes where dispositivo_id = $1 and resultado = 'crc_invalido'", [id]);
    expect(rows).toEqual([{ estado_proceso: "no_aplica", ack_registros: 0 }]);
  });

  it("una longitud anunciada mayor que el límite corta sin reservar memoria", async () => {
    const imei = imeiDePrueba();
    await altaDeEquipo(admin, imei);
    const e = equipo(imei);
    await e.conectar();
    e.escribir(hex("00000000" + "7FFFFFFF"));
    expect(await e.esperarCierre()).toBe(true);
    expect(metricas.valor("tel_conexiones_total", { motivo: "protocolo_longitud" })).toBeGreaterThanOrEqual(1);
  });

  it("CRC correcto y contenido ilegible: no confirma, guarda el paquete y corta", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei);
    await e.conectar();
    // Codec 8 que anuncia dos registros y trae uno.
    const datos = Buffer.from(hex(V.CODEC8_UN_REGISTRO).subarray(8, 8 + 54));
    datos[1] = 2;
    const { envolverPaquete } = await import("../protocolo/trama.ts");
    expect(await e.enviarPaquete(envolverPaquete(datos), 500)).toBeNull();
    expect(await e.esperarCierre()).toBe(true);
    expect(await registrosDe(id)).toHaveLength(0);
    await esperar(async () => (await admin.query("select 1 from tel_paquetes where dispositivo_id = $1 and resultado = 'malformado'", [id])).rowCount === 1);
  });

  it("un paquete de Codec 12 se guarda sin interpretar, no se confirma y la conexión sigue", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei);
    await e.conectar();
    expect(await e.enviarPaquete(hex(V.CODEC12_RESPUESTA), 300)).toBeNull();
    expect(await e.enviarPaquete(hex(V.CODEC13_DATOS), 300)).toBeNull();
    expect(await e.enviarPaquete(hex(V.CODEC8_UN_REGISTRO))).toBe(1);
    const { rows } = await admin.query("select codec, resultado, estado_proceso, ack_registros from tel_paquetes where dispositivo_id = $1 order by codec", [id]);
    expect(rows).toEqual([
      { codec: 8, resultado: "aceptado", estado_proceso: "pendiente", ack_registros: 1 },
      { codec: 12, resultado: "otro_codec", estado_proceso: "no_aplica", ack_registros: null },
      { codec: 13, resultado: "otro_codec", estado_proceso: "no_aplica", ack_registros: null },
    ]);
  });
});

/** Respuesta Codec 12 (tipo 0x06) como la mandaría el equipo. */
function respuestaCodec12(texto: string): Buffer {
  const t = Buffer.from(texto, "latin1");
  const d = Buffer.alloc(8 + t.length);
  d[0] = 0x0c;
  d[1] = 1;
  d[2] = 0x06;
  d.writeUInt32BE(t.length, 3);
  t.copy(d, 7);
  d[7 + t.length] = 1;
  return envolver(d);
}

async function pedirComando(dispositivoId: string, comando: string): Promise<string> {
  const { rows } = await admin.query(
    "insert into tel_comandos (dispositivo_id, comando, solicitado_por) values ($1, $2, 'prueba automática') returning id",
    [dispositivoId, comando],
  );
  return rows[0].id;
}

async function comando(id: string) {
  const { rows } = await admin.query("select estado, respuesta, ultimo_error, conexion_id, enviado_en from tel_comandos where id = $1", [id]);
  return rows[0];
}

describe.skipIf(!RUN)("receptor: comandos de solo lectura (Codec 12)", () => {
  const conComandos = { TEL_COMANDOS: "1", TEL_COMANDOS_INTERVALO_MS: "100", TEL_COMANDOS_ESPERA_MS: "1500" };

  it("sin TEL_COMANDOS=1 no manda nada aunque haya comandos pendientes", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const c = await pedirComando(id, "getver");
    const e = equipo(imei);
    await e.conectar();
    expect(await e.enviarPaquete(hex(V.CODEC8_UN_REGISTRO))).toBe(1);
    expect(await e.leer(1, 500)).toBeNull();
    expect((await comando(c)).estado).toBe("pendiente");
  });

  it("manda el comando tras el primer ACK y guarda la respuesta del equipo", async () => {
    const { puerto: p } = await arrancar(conComandos);
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const c = await pedirComando(id, "getver");
    const e = equipo(imei, p);
    await e.conectar();
    // Antes de mandar datos AVL no se le manda nada.
    expect(await e.leer(1, 400)).toBeNull();
    expect(await e.enviarPaquete(hex(V.CODEC8_UN_REGISTRO))).toBe(1);
    const esperado = codificarComando("getver");
    expect(await e.leer(esperado.length)).toEqual(esperado);
    expect((await comando(c)).estado).toBe("enviado");

    e.escribir(respuestaCodec12("Code Ver:03.00.15 Rev:13 Device IMEI:" + imei));
    await esperar(async () => (await comando(c)).estado === "respondido");
    expect((await comando(c)).respuesta).toBe("Code Ver:03.00.15 Rev:13 Device IMEI:" + imei);
    // La respuesta queda además en bruto, sin ACK.
    const { rows } = await admin.query("select resultado, ack_registros from tel_paquetes where dispositivo_id = $1 and codec = 12", [id]);
    expect(rows).toEqual([{ resultado: "otro_codec", ack_registros: null }]);
  });

  it("de uno en uno y en orden; sin respuesta queda 'sin_respuesta' y no se reenvía", async () => {
    const { puerto: p } = await arrancar(conComandos);
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const c1 = await pedirComando(id, "getinfo");
    const c2 = await pedirComando(id, "readio 66");
    const e = equipo(imei, p);
    await e.conectar();
    expect(await e.enviarPaquete(hex(V.CODEC8_UN_REGISTRO))).toBe(1);
    const primero = codificarComando("getinfo");
    expect(await e.leer(primero.length)).toEqual(primero);
    // Mientras el primero espera respuesta, el segundo no sale.
    expect(await e.leer(1, 600)).toBeNull();
    await esperar(async () => (await comando(c1)).estado === "sin_respuesta", 4_000);
    expect((await comando(c1)).ultimo_error).toBe("sin_respuesta");
    const segundo = codificarComando("readio 66");
    expect(await e.leer(segundo.length)).toEqual(segundo);
    e.cerrar();
    await esperar(async () => (await comando(c2)).estado === "sin_respuesta");
    expect((await comando(c2)).ultimo_error).toMatch(/^conexion_cerrada/);
  });

  it("los comandos caducados no se mandan", async () => {
    const { puerto: p } = await arrancar(conComandos);
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const c = await pedirComando(id, "getver");
    await admin.query("update tel_comandos set caduca_en = now() - interval '1 second' where id = $1", [c]);
    const e = equipo(imei, p);
    await e.conectar();
    expect(await e.enviarPaquete(hex(V.CODEC8_UN_REGISTRO))).toBe(1);
    expect(await e.leer(1, 500)).toBeNull();
    expect((await comando(c)).estado).toBe("caducado");
  });

  it("la base no admite comandos que cambien el equipo o toquen el CAN", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    for (const malo of ["setparam 2004:x", "cpureset", "setdigout 1??? 0 0 0 0", "can_info", "scanfms", "getver;cpureset", "readio 1234567"]) {
      await expect(pedirComando(id, malo), malo).rejects.toThrow(/tel_comandos_lectura_chk/);
    }
  });
});

describe.skipIf(!RUN)("receptor: carga y apagado", () => {
  it("40 equipos a la vez, 200 registros cada uno: ni uno perdido ni duplicado", async () => {
    const { puerto: p } = await arrancar();
    const equipos = await Promise.all(
      Array.from({ length: 40 }, async (_, i) => {
        const imei = imeiDePrueba();
        return { imei, id: await altaDeEquipo(admin, imei), i };
      }),
    );
    await Promise.all(
      equipos.map(async ({ imei, i }) => {
        const memoria = new MemoriaDeEquipo(25, i % 2 ? CODEC_8 : CODEC_8_EXTENDIDO);
        memoria.anotar(...generarRecorrido({ desdeMs: Date.UTC(2026, 10, 10) + i * 1000, registros: 200, odometroInicialM: i * 1000 }));
        const e = equipo(imei, p);
        expect(await e.conectar()).toBe("aceptado");
        expect(await memoria.vaciar(e)).toBe(200);
        e.cerrar();
      }),
    );
    const { rows } = await admin.query(
      "select dispositivo_id, count(*)::int as n from tel_registros where dispositivo_id = any($1::uuid[]) group by 1",
      [equipos.map((x) => x.id)],
    );
    expect(rows).toHaveLength(40);
    expect(rows.every((r) => r.n === 200)).toBe(true);
    const estados = await admin.query("select registros_total, paquetes_total from tel_estado_actual where dispositivo_id = any($1::uuid[])", [equipos.map((x) => x.id)]);
    expect(estados.rows.every((r) => r.registros_total === "200" && r.paquetes_total === "8")).toBe(true);
  }, 60_000);

  it("al apagar, cierra las conexiones y deja anotado el motivo", async () => {
    const { receptor: r, puerto: p } = await arrancar();
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    const e = equipo(imei, p);
    await e.conectar();
    await e.enviarPaquete(hex(V.CODEC8_DOS_REGISTROS));
    await r.cerrar();
    expect(await e.esperarCierre()).toBe(true);
    const { rows } = await admin.query("select motivo_cierre, paquetes, registros, registros_nuevos, bytes_recibidos from tel_conexiones where dispositivo_id = $1", [id]);
    expect(rows[0]).toEqual({ motivo_cierre: "apagado", paquetes: 1, registros: 2, registros_nuevos: 2, bytes_recibidos: String(17 + 79) });
    // Y ya no acepta conexiones nuevas.
    await expect(equipo(imei, p).abrir()).rejects.toThrow();
  });

  it("al arrancar, marca como cerradas las conexiones que dejó una ejecución anterior", async () => {
    const imei = imeiDePrueba();
    const id = await altaDeEquipo(admin, imei);
    await admin.query("insert into tel_conexiones (id, dispositivo_id, instancia, resultado) values (gen_random_uuid(), $1, 'instancia-caida', 'aceptada')", [id]);
    const otro = new AlmacenPostgres(configuracionDePruebas({ TEL_INSTANCIA: "instancia-caida" }));
    try {
      expect(await otro.cerrarHuerfanas("instancia-caida")).toBe(1);
    } finally {
      await otro.terminar();
    }
    const { rows } = await admin.query("select motivo_cierre from tel_conexiones where dispositivo_id = $1", [id]);
    expect(rows[0].motivo_cierre).toBe("reinicio_del_receptor");
  });
});
