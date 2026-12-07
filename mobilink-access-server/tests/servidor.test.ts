/**
 * La pasarela por HTTP, contra el simulador del RUT241.
 *
 *   1  firma: sin firma, con otra clave, reloj desfasado o repetida = 401;
 *      /health sin firma y sin datos de dispositivos
 *   2  apertura: impulso del registro (la app no lo elige); caducada = no se
 *      envía; misma Idempotency-Key = el router recibe UNA orden; seguidas = 429
 *   3  teléfonos: la app manda E.164 y el router recibe el formato nacional;
 *      los protegidos del registro del VPS no se quitan aunque la app lo pida
 *   4  nada de IPs ni rutas internas en las respuestas; registro sin secretos
 *   5  modo SIMULACIÓN visible en todas las respuestas
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Rut241 } from "../src/adapters/teltonika/rut241.ts";
import { validarRegistro, type Config } from "../src/config/config.ts";
import { cabecerasFirmadas } from "../src/security/firma.ts";
import { crearPasarela, type Pasarela } from "../src/servidor.ts";
import { Rut241Simulado } from "../src/simulator/rut241-simulado.ts";
import { certificadoDePrueba } from "./certificados.ts";

const SECRETO = "4f1c9a7e2b3d8c6f0a5e9d1b7c3a2f8e6d4b0c9a";
const CERT = certificadoDePrueba("pasarela-prueba");
const ADMIN = ["600000001", "600000002", "20999", "900000003"];
let sim: Rut241Simulado;
let pasarela: Pasarela;
let base = "";
let datos = "";

const registro = () =>
  validarRegistro({
    dispositivos: [
      {
        clave: "reus-puerta-01",
        nombre: "Mobilink - Puerta 01",
        fabricante: "Teltonika",
        modelo: "RUT241",
        host: "192.168.255.6",
        puerto: 443,
        certificado: "/no/se/usa/en/la/prueba.pem",
        huellaSha256: CERT.huella,
        credenciales: "RUT_REUS_PUERTA_01",
        grupo: { config: "user_groups", seccion: "1", nombre: "Puerta", campo: "tel" },
        formato: { formato: "es_nacional", extranjeros: "rechazar" },
        listaVacia: "borrar_opcion",
        telefonosProtegidos: ADMIN,
      },
    ],
    puertas: [{ clave: "reus-principal", nombre: "Puerta principal", dispositivo: "reus-puerta-01", salida: "dout1", impulsoMs: 2000 }],
  });

async function llamar(metodo: string, ruta: string, cuerpo?: unknown, o: { secreto?: string; idem?: string | null; ahora?: number; requestId?: string } = {}) {
  const texto = cuerpo === undefined ? "" : JSON.stringify(cuerpo);
  const cab: Record<string, string> = { ...cabecerasFirmadas(o.secreto ?? SECRETO, metodo, ruta, texto, o.requestId ?? randomUUID(), o.ahora ?? Date.now()) };
  if (texto) cab["Content-Type"] = "application/json";
  if (o.idem !== null) cab["Idempotency-Key"] = o.idem ?? randomUUID();
  const r = await fetch(`${base}${ruta}`, { method: metodo, headers: cab, body: texto || undefined });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> & { modo: string } };
}
const abrirCuerpo = (extra: object = {}) => ({ caducaEn: Date.now() + 10_000, solicitante: { tipo: "customer", id: "cliente-1", centro: "reus" }, ...extra });

beforeAll(async () => {
  sim = new Rut241Simulado({ clave: CERT.clave, certificado: CERT.certificado, usuario: "u", contrasena: "c-de-prueba", telefonos: ADMIN });
  await sim.arrancar();
  datos = fs.mkdtempSync(path.join(os.tmpdir(), "pasarela-"));
  const cfg: Config = { modo: "simulacion", host: "127.0.0.1", puerto: 0, secretos: [SECRETO, "t".repeat(40)], carpetaDatos: datos, registro: registro(), margenFirmaMs: 60_000, redesPermitidas: [], conexionLibreMs: 4_000 };
  const d = cfg.registro.dispositivos[0]!;
  const rut = new Rut241({
    id: d.clave,
    nombre: d.nombre,
    host: "127.0.0.1",
    puerto: sim.puerto,
    certificadoPem: CERT.certificado,
    huellaSha256: CERT.huella,
    salida: "dout1",
    grupo: d.grupo,
    formato: d.formato,
    listaVacia: d.listaVacia,
    credenciales: () => ({ usuario: "u", contrasena: "c-de-prueba" }),
  });
  pasarela = crearPasarela(cfg, new Map([[d.clave, rut]]));
  await new Promise<void>((ok) => pasarela.servidor.listen(0, "127.0.0.1", () => ok()));
  base = `http://127.0.0.1:${(pasarela.servidor.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((ok) => pasarela.servidor.close(() => ok()));
  await sim.parar();
  fs.rmSync(datos, { recursive: true, force: true });
});
beforeEach(() => {
  sim.fallos = {};
  sim.llamadas = [];
  sim.telefonos = [...ADMIN];
  sim.aperturas = 0;
});

describe("pasarela · firma", () => {
  it("/health contesta sin firma y sin datos de dispositivos", async () => {
    const r = await fetch(`${base}/health`);
    const j = (await r.json()) as Record<string, unknown>;
    expect(r.status).toBe(200);
    expect(j).toEqual({ modo: "simulacion", ok: true, version: "1.0.0" });
  });

  it("sin firma, con otra clave, con el reloj desfasado o repetida: 401", async () => {
    expect((await fetch(`${base}/devices`)).status).toBe(401);
    expect((await llamar("GET", "/devices", undefined, { secreto: "x".repeat(40) })).status).toBe(401);
    expect((await llamar("GET", "/devices", undefined, { ahora: Date.now() - 5 * 60_000 })).body.codigo).toBe("RELOJ");
    const id = randomUUID();
    expect((await llamar("GET", "/devices", undefined, { requestId: id })).status).toBe(200);
    expect((await llamar("GET", "/devices", undefined, { requestId: id })).body.codigo).toBe("REPETIDA");
  });

  it("vale cualquiera de los secretos configurados (rotación sin cortar)", async () => {
    expect((await llamar("GET", "/devices", undefined, { secreto: "t".repeat(40) })).status).toBe(200);
  });

  it("un cuerpo alterado después de firmar no pasa", async () => {
    const texto = JSON.stringify(abrirCuerpo());
    const cab = cabecerasFirmadas(SECRETO, "POST", "/doors/reus-principal/open", texto, randomUUID());
    const r = await fetch(`${base}/doors/reus-principal/open`, { method: "POST", headers: { ...cab, "Content-Type": "application/json", "Idempotency-Key": randomUUID() }, body: texto.replace("cliente-1", "cliente-2") });
    expect(r.status).toBe(401);
    expect(sim.aperturas).toBe(0);
  });
});

describe("pasarela · apertura", () => {
  it("abre con el impulso del registro, en modo SIMULACIÓN, y deja la operación consultable", async () => {
    const r = await llamar("POST", "/doors/reus-principal/open", abrirCuerpo({ impulsoMs: 30_000 }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ modo: "simulacion", ok: true, estado: "impulso_confirmado", impulsoMs: 2000 });
    // La app no elige la duración: se usa la del registro.
    const orden = sim.llamadas.find((l) => l.operacion === "rest.change_state")!;
    expect(orden.cuerpo).toEqual({ data: { value: "1", time: "2000" } });
    const op = await llamar("GET", `/operations/${r.body.operacion}`);
    expect(op.body.operacion).toMatchObject({ tipo: "apertura", puerta: "reus-principal", estado: "impulso_confirmado", solicitante: { tipo: "customer", id: "cliente-1", centro: "reus" } });
  });

  it("la misma Idempotency-Key no llega dos veces al router: devuelve el mismo resultado", async () => {
    await new Promise((ok) => setTimeout(ok, 3100)); // pasa el impulso de la prueba anterior
    const idem = randomUUID();
    const [a, b] = await Promise.all([llamar("POST", "/doors/reus-principal/open", abrirCuerpo(), { idem }), llamar("POST", "/doors/reus-principal/open", abrirCuerpo(), { idem })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const c = await llamar("POST", "/doors/reus-principal/open", abrirCuerpo(), { idem });
    expect(c.body).toMatchObject({ repetida: true, estado: "impulso_confirmado" });
    expect(sim.aperturas).toBe(1);
  });

  it("sin Idempotency-Key no se ejecuta", async () => {
    expect((await llamar("POST", "/doors/reus-principal/open", abrirCuerpo(), { idem: null })).body.codigo).toBe("SIN_IDEMPOTENCIA");
  });

  it("una orden caducada se descarta sin enviarla; sin caducidad, tampoco se envía", async () => {
    await new Promise((ok) => setTimeout(ok, 3100)); // pasa el impulso de la prueba anterior
    const r = await llamar("POST", "/doors/reus-principal/open", abrirCuerpo({ caducaEn: Date.now() - 1 }));
    expect(r).toMatchObject({ status: 410, body: { estado: "caducada" } });
    expect((await llamar("POST", "/doors/reus-principal/open", { solicitante: null })).body.codigo).toBe("SIN_CADUCIDAD");
    expect(sim.aperturas).toBe(0);
  });

  it("dos aperturas seguidas de la misma puerta durante el impulso: la segunda espera (429)", async () => {
    await new Promise((ok) => setTimeout(ok, 3100));
    expect((await llamar("POST", "/doors/reus-principal/open", abrirCuerpo())).status).toBe(200);
    const r = await llamar("POST", "/doors/reus-principal/open", abrirCuerpo());
    expect(r).toMatchObject({ status: 429, body: { codigo: "DEMASIADO_SEGUIDO" } });
    expect(sim.aperturas).toBe(1);
  });

  it("router sin respuesta: 504 «desconocido» y una sola orden", async () => {
    await new Promise((ok) => setTimeout(ok, 3100));
    sim.fallos.aperturaSinRespuesta = true;
    const r = await llamar("POST", "/doors/reus-principal/open", abrirCuerpo());
    expect(r).toMatchObject({ status: 504, body: { ok: false, estado: "desconocido" } });
    expect(sim.llamadas.filter((l) => l.operacion === "rest.change_state")).toHaveLength(1);
  }, 20_000);

  it("una puerta que no está en el registro: 404", async () => {
    expect((await llamar("POST", "/doors/otra-puerta/open", abrirCuerpo())).status).toBe(404);
  });
});

describe("pasarela · teléfonos", () => {
  it("la app manda +34…, el router recibe el número sin prefijo; los protegidos siguen", async () => {
    const r = await llamar("POST", "/devices/reus-puerta-01/sync", { asegurar: ["+34 611 111 111"], quitar: [], protegidos: [] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, estado: "completado", anadidos: ["611111111"] });
    expect(sim.telefonos).toEqual([...ADMIN, "611111111"]);
  });

  it("los protegidos del registro del VPS no se quitan aunque la app lo pida", async () => {
    const r = await llamar("POST", "/devices/reus-puerta-01/sync", { asegurar: [], quitar: ["+34600000001"], protegidos: [] });
    expect(r.body).toMatchObject({ ok: true, protegidosRespetados: ["600000001"] });
    expect(sim.telefonos).toEqual(ADMIN);
  });

  it("un número corto (centralita) vale como protegido o para quitar, nunca para asegurar", async () => {
    const corto = await llamar("POST", "/devices/reus-puerta-01/sync", { asegurar: [], quitar: [], protegidos: ["30777"] });
    expect(corto.body).toMatchObject({ ok: true, anadidos: ["30777"] });
    expect(sim.telefonos).toContain("30777");
    const fuera = await llamar("POST", "/devices/reus-puerta-01/sync", { asegurar: [], quitar: ["30777"], protegidos: [] });
    expect(fuera.body).toMatchObject({ ok: true, quitados: ["30777"] });
    expect(sim.telefonos).toEqual(ADMIN);
    const mal = await llamar("POST", "/devices/reus-puerta-01/sync", { asegurar: ["30777"], quitar: [], protegidos: [] });
    expect(mal).toMatchObject({ status: 422, body: { codigo: "TELEFONO_NO_VALIDO" } });
    expect(sim.telefonos).toEqual(ADMIN);
  });

  it("alta y baja sueltas; un teléfono extranjero o no válido no llega al router", async () => {
    expect((await llamar("POST", "/devices/reus-puerta-01/phones", { telefonos: ["+34622222222"] })).body.ok).toBe(true);
    expect(sim.telefonos).toContain("622222222");
    expect((await llamar("DELETE", "/devices/reus-puerta-01/phones/%2B34622222222")).body.ok).toBe(true);
    expect(sim.telefonos).not.toContain("622222222");
    const mal = await llamar("POST", "/devices/reus-puerta-01/phones", { telefonos: ["+33612345678"] });
    expect(mal).toMatchObject({ status: 422, body: { codigo: "TELEFONO_NO_VALIDO" } });
    expect(sim.llamadas.filter((l) => l.operacion === "uci.set")).toHaveLength(2);
  });

  it("leer la lista y el estado del router", async () => {
    expect((await llamar("GET", "/devices/reus-puerta-01/phones")).body.telefonos).toEqual(ADMIN);
    expect((await llamar("GET", "/devices/reus-puerta-01/status")).body).toMatchObject({ ok: true, online: true, valorSalida: 0 });
  });

  it("router caído: el estado lo dice, sin inventar nada", async () => {
    sim.fallos.sinConexion = true;
    expect((await llamar("GET", "/devices/reus-puerta-01/status")).body).toMatchObject({ online: false, valorSalida: null });
    const r = await llamar("POST", "/devices/reus-puerta-01/sync", { asegurar: ["+34633333333"] });
    expect(r).toMatchObject({ status: 502, body: { ok: false, estado: "error" } });
  });
});

describe("pasarela · lo que no sale", () => {
  it("/devices no enseña IPs, certificados ni nombres de variables de credenciales", async () => {
    const r = await llamar("GET", "/devices");
    const texto = JSON.stringify(r.body);
    expect(texto).not.toContain("192.168.255.6");
    expect(texto).not.toContain("RUT_REUS_PUERTA_01");
    expect(texto).not.toContain(".pem");
    expect(r.body).toMatchObject({ puertas: [{ clave: "reus-principal", impulsoMs: 2000 }] });
  });

  it("el registro de operaciones no lleva contraseñas, tokens ni teléfonos completos", async () => {
    await llamar("POST", "/devices/reus-puerta-01/sync", { asegurar: ["+34644444444"] });
    const ficheros = fs.readdirSync(datos).filter((f) => f.endsWith(".jsonl"));
    const todo = ficheros.map((f) => fs.readFileSync(path.join(datos, f), "utf8")).join("");
    expect(todo.length).toBeGreaterThan(0);
    expect(todo).not.toContain("c-de-prueba");
    expect(todo).not.toMatch(/Bearer|ubus_rpc_session|token/i);
    expect(todo).not.toContain("644444444");
    expect(todo).toContain("***444");
  });
});

describe("pasarela · rutas /api, estado de puerta y operaciones", () => {
  it("las rutas existen también con /api (firmando la ruta tal cual se pide)", async () => {
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    const r = await llamar("GET", "/api/devices");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ dispositivos: [{ clave: "reus-puerta-01", etapa: "laboratorio" }] });
    const a = await llamar("POST", "/api/doors/reus-principal/open", abrirCuerpo());
    expect(a.body).toMatchObject({ ok: true, estado: "impulso_confirmado", aperturaFisica: "sin_sensor" });
    expect(sim.aperturas).toBe(1);
  });

  it("una firma hecha para /doors/… no vale para /api/doors/… (ni al revés)", async () => {
    const texto = JSON.stringify(abrirCuerpo());
    const cab = cabecerasFirmadas(SECRETO, "POST", "/doors/reus-principal/open", texto, randomUUID());
    const r = await fetch(`${base}/api/doors/reus-principal/open`, { method: "POST", headers: { ...cab, "Content-Type": "application/json", "Idempotency-Key": randomUUID() }, body: texto });
    expect(r.status).toBe(401);
    expect(sim.aperturas).toBe(0);
  });

  it("estado de una puerta: conexión y salida, pero «desconocido» para la puerta (no hay sensor)", async () => {
    const r = await llamar("GET", "/doors/reus-principal/status");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, puerta: "reus-principal", online: true, salida: "dout1", estadoPuerta: "desconocido", motivoEstadoPuerta: "sin_sensor" });
    expect(typeof r.body.salidaActiva).toBe("boolean");
    expect((await llamar("GET", "/doors/no-existe/status")).status).toBe(404);
  });

  it("la apertura trae sus tiempos (para medir la latencia real)", async () => {
    await new Promise((ok) => setTimeout(ok, 3100)); // pasa el impulso (+1 s) de la prueba anterior
    const r = await llamar("POST", "/doors/reus-principal/open", abrirCuerpo());
    expect(r.body).toMatchObject({ ok: true, tiempos: { conexionReutilizada: expect.any(Boolean) } });
    expect(r.body.enPasarelaMs).toEqual(expect.any(Number));
  });

  it("lista de operaciones recientes, filtrable, sin datos sensibles", async () => {
    await llamar("POST", "/devices/reus-puerta-01/sync", { asegurar: ["+34655555555"] });
    const r = await llamar("GET", "/operations?tipo=apertura&limite=5");
    const ops = r.body.operaciones as { tipo: string }[];
    expect(ops.length).toBeGreaterThan(0);
    expect(ops.length).toBeLessThanOrEqual(5);
    expect(ops.every((o) => o.tipo === "apertura")).toBe(true);
    const todas = await llamar("GET", "/operations?limite=200");
    expect(JSON.stringify(todas.body)).not.toContain("655555555");
    expect((await llamar("GET", "/operations?tipo=borrar-todo")).status).toBe(400);
    // La consulta también va firmada: cambiarla invalida la firma.
    const cab = cabecerasFirmadas(SECRETO, "GET", "/operations?limite=1", "", randomUUID());
    expect((await fetch(`${base}/operations?limite=200`, { headers: cab })).status).toBe(401);
  });
});

describe("pasarela · registro de dispositivos", () => {
  it("no arranca con un registro peligroso o incompleto", () => {
    const bueno = JSON.parse(JSON.stringify(registro()));
    const con = (f: (r: typeof bueno) => void) => {
      const r = JSON.parse(JSON.stringify(bueno));
      f(r);
      return () => validarRegistro(r);
    };
    expect(con((r) => (r.dispositivos[0].credenciales = "contraseña-en-claro"))).toThrow(/NOMBRE de una variable/);
    expect(con((r) => (r.dispositivos[0].huellaSha256 = ""))).toThrow(/huella/);
    expect(con((r) => (r.puertas[0].impulsoMs = 60_000))).toThrow(/impulso/);
    expect(con((r) => (r.puertas[0].salida = "din1"))).toThrow(/doutN/);
    expect(con((r) => (r.puertas[0].dispositivo = "no-existe"))).toThrow(/no está en el registro/);
    expect(con((r) => (r.dispositivos[0].grupo.seccion = "1; rm -rf /"))).toThrow(/seccion/);
    expect(con((r) => (r.dispositivos[0].redesPermitidas = ["0.0.0.0/99"]))).toThrow(/redesPermitidas/);
    expect(con((r) => (r.dispositivos[0].etapa = "pruebas"))).toThrow(/etapa/);
    expect(con((r) => (r.dispositivos[0].grupo.seccion = "auto"))).not.toThrow();
  });
});
