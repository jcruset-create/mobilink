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
import { sanear, verificarCadena } from "../src/audit/auditoria.ts";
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
        numerosCortos: { cifras: [5] },
        etapa: "produccion",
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
    expect(j).toEqual({ modo: "simulacion", ok: true, version: "1.2.0" });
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

  it("un corto de una longitud que el dispositivo no admite no llega al router, venga como venga", async () => {
    for (const plan of [{ protegidos: ["3077"] }, { quitar: ["307770"] }, { asegurar: ["30777"] }]) {
      const r = await llamar("POST", "/devices/reus-puerta-01/sync", plan);
      expect(r, JSON.stringify(plan)).toMatchObject({ status: 422, body: { codigo: "TELEFONO_NO_VALIDO" } });
    }
    expect(sim.llamadas.filter((l) => l.operacion === "uci.set")).toHaveLength(0);
    expect(sim.telefonos).toEqual(ADMIN);
  });

  it("el corto corporativo del registro del VPS no se quita aunque la app lo pida", async () => {
    const r = await llamar("POST", "/devices/reus-puerta-01/sync", { asegurar: [], quitar: ["20999"], protegidos: [] });
    expect(r.body).toMatchObject({ ok: true, protegidosRespetados: ["20999"], quitados: [] });
    expect(sim.telefonos).toEqual(ADMIN);
  });

  it("una baja quita el número aunque alguien lo apuntara a mano en el router con +34", async () => {
    sim.telefonos = [...ADMIN, "+34633333333"];
    const r = await llamar("POST", "/devices/reus-puerta-01/sync", { asegurar: [], quitar: ["+34633333333"], protegidos: [] });
    expect(r.body).toMatchObject({ ok: true, estado: "completado", quitados: ["+34633333333"] });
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
    expect(r.body).toMatchObject({ dispositivos: [{ clave: "reus-puerta-01", etapa: "produccion" }] });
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
    expect(con((r) => (r.dispositivos[0].telefonosProtegidos = ["<TELEFONO_PROTEGIDO_1>"]))).toThrow(/marcador sin rellenar/);
    expect(con((r) => (r.dispositivos[0].telefonosProtegidos = ["600 000 000", "+34600000001", "12345"]))).not.toThrow();
  });

  it("números cortos corporativos en el registro: sólo con «numerosCortos», de esa longitud, y con un error que dice qué entrada falla", () => {
    const base = JSON.parse(JSON.stringify(registro()));
    const validar = (f: (d: Record<string, unknown>) => void) => {
      const r = JSON.parse(JSON.stringify(base));
      f(r.dispositivos[0]);
      return () => validarRegistro(r);
    };
    // Sin declararlo, el dispositivo no admite ningún corto, y el mensaje no enseña el número entero.
    const sinDeclarar = validar((d) => { delete d.numerosCortos; d.telefonosProtegidos = ["600000001", "12345"]; });
    expect(sinDeclarar).toThrow(/entrada 2 \(\*\*\*345\): el número es un número corto y este dispositivo no admite números cortos/);
    expect(sinDeclarar).not.toThrow(/12345/);
    // Declarado de 5 cifras: el de 5 vale; uno de 4, o un móvil con una cifra de menos, no.
    expect(validar((d) => (d.telefonosProtegidos = ["12345"]))).not.toThrow();
    expect(validar((d) => (d.telefonosProtegidos = ["1234"]))).toThrow(/sólo admite números cortos de 5 cifras/);
    expect(validar((d) => (d.telefonosProtegidos = ["61122233"]))).toThrow(/8 cifras/);
    expect(validar((d) => (d.telefonosProtegidos = ["+34 545 773 317"]))).toThrow(/no es un teléfono español válido/);
    // Escrito como número JSON (sin comillas): se dice exactamente eso.
    expect(validar((d) => (d.telefonosProtegidos = ["600000001", 12345]))).toThrow(/entrada 2 está escrita como número, sin comillas/);
    expect(validar((d) => (d.telefonosProtegidos = ["611-222-333"]))).toThrow(/sólo puede llevar cifras, espacios y un «\+» delante/);
    // La declaración tiene que ser válida, y la forma antigua no se acepta en silencio.
    for (const mala of [{ cifras: [] }, { cifras: [2] }, { cifras: [9] }, { cifras: [5, 5] }, { cifras: ["5"] }, [5], null]) {
      expect(validar((d) => (d.numerosCortos = mala)), JSON.stringify(mala)).toThrow(/numerosCortos tiene que ser/);
    }
    expect(validar((d) => ((d.formato as Record<string, unknown>).permitirCortos = true))).toThrow(/ya no van en «formato»/);
    expect(validar((d) => ((d.formato as Record<string, unknown>).extranjeros = "a_ver"))).toThrow(/extranjeros/);
  });

  it("el registro de Puerta 01 que se entrega es válido salvo sus marcadores, y va en laboratorio", () => {
    const fichero = path.join(import.meta.dirname, "../deployment/puerta-01.dispositivos.json");
    const r = JSON.parse(fs.readFileSync(fichero, "utf8"));
    const d = r.dispositivos[0];
    expect(d).toMatchObject({ clave: "reus-puerta-01", host: "Teltonika209727BE89D0", certificado: "/etc/mobilink/certs/rut241-puerta01.pem", etapa: "laboratorio", grupo: { nombre: "Puerta", seccion: "auto" }, redesPermitidas: ["192.168.255.0/24"], numerosCortos: { cifras: [5] } });
    expect(d.huellaSha256).toBe("ED:F9:18:68:73:48:7B:5D:CF:40:9D:15:E0:C9:9C:0E:80:40:99:AA:BF:44:E4:7A:EC:4C:49:B3:BA:B0:3B:7F");
    expect(r.puertas[0]).toMatchObject({ clave: "reus-principal", dispositivo: "reus-puerta-01", salida: "dout1", impulsoMs: 2000 });
    // Con los marcadores tal cual, NO arranca (no se manda un marcador al router)…
    expect(() => validarRegistro(r)).toThrow(/marcador sin rellenar/);
    // …y sin ningún teléfono real en el repositorio.
    expect(JSON.stringify(d.telefonosProtegidos)).not.toMatch(/\d{6,}/);
    // Rellenados en el VPS, es válido.
    d.telefonosProtegidos = [];
    expect(() => validarRegistro(r)).not.toThrow();
    // Con un móvil y el corto corporativo de 5 cifras (números de prueba), también.
    d.telefonosProtegidos = ["+34 600 000 001", "20999"];
    expect(() => validarRegistro(r)).not.toThrow();
  });
});

/**
 * Seguridad que tiene que aguantar un reinicio de la pasarela y peticiones a
 * la vez. Cada prueba levanta pasarelas nuevas sobre la MISMA carpeta de
 * datos, como hace systemd al reiniciar el servicio.
 */
describe("pasarela · reinicios, simultáneas y laboratorio", () => {
  const otraPasarela = async (carpeta: string, etapa: "laboratorio" | "produccion" = "produccion", modo: "simulacion" | "real" = "simulacion") => {
    const reg = registro();
    reg.dispositivos[0]!.etapa = etapa;
    const cfg: Config = { modo, host: "127.0.0.1", puerto: 0, secretos: [SECRETO], carpetaDatos: carpeta, registro: reg, margenFirmaMs: 60_000, redesPermitidas: [], conexionLibreMs: 4_000 };
    const d = reg.dispositivos[0]!;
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
    const p = crearPasarela(cfg, new Map([[d.clave, rut]]));
    await new Promise<void>((ok) => p.servidor.listen(0, "127.0.0.1", () => ok()));
    const url = `http://127.0.0.1:${(p.servidor.address() as AddressInfo).port}`;
    const parar = () => new Promise<void>((ok) => p.servidor.close(() => ok()));
    return { url, parar };
  };
  const pedir = async (url: string, ruta: string, cuerpo: unknown, cab: Record<string, string>) => {
    const r = await fetch(`${url}${ruta}`, { method: "POST", headers: { ...cab, "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const firmadas = (ruta: string, cuerpo: unknown, idem: string, requestId = randomUUID()) => ({
    ...cabecerasFirmadas(SECRETO, "POST", ruta, JSON.stringify(cuerpo), requestId),
    "Idempotency-Key": idem,
  });

  it("una petición capturada no se puede repetir tras reiniciar la pasarela, y la misma clave no abre dos veces", async () => {
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), "pasarela-reinicio-"));
    const ruta = "/doors/reus-principal/open";
    const cuerpo = abrirCuerpo();
    const idem = randomUUID();
    const cab = firmadas(ruta, cuerpo, idem);
    const a = await otraPasarela(carpeta);
    expect((await pedir(a.url, ruta, cuerpo, cab)).body).toMatchObject({ ok: true, estado: "impulso_confirmado" });
    await a.parar();
    const b = await otraPasarela(carpeta);
    // La misma petición (mismas cabeceras): repetición, aunque la memoria sea nueva.
    expect((await pedir(b.url, ruta, cuerpo, cab)).body).toMatchObject({ codigo: "REPETIDA" });
    // Firmada de nuevo con la misma Idempotency-Key: el resultado guardado, sin otra orden.
    const otra = await pedir(b.url, ruta, cuerpo, firmadas(ruta, cuerpo, idem));
    expect(otra.body).toMatchObject({ ok: true, repetida: true });
    expect(sim.aperturas).toBe(1);
    await b.parar();
    fs.rmSync(carpeta, { recursive: true, force: true });
  });

  it("una apertura que estaba a medias cuando se paró la pasarela queda «desconocida» y no se repite", async () => {
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), "pasarela-medias-"));
    const idem = randomUUID();
    fs.writeFileSync(path.join(carpeta, "idempotencia.jsonl"), `${JSON.stringify({ k: `POST /doors/reus-principal/open ${idem}`, e: "en_curso", en: Date.now() - 2_000 })}\n`);
    const p = await otraPasarela(carpeta);
    const ruta = "/doors/reus-principal/open";
    const cuerpo = abrirCuerpo();
    const r = await pedir(p.url, ruta, cuerpo, firmadas(ruta, cuerpo, idem));
    expect(r.status).toBe(504);
    expect(r.body).toMatchObject({ ok: false, estado: "desconocido", codigo: "INTERRUMPIDA" });
    expect(sim.aperturas).toBe(0);
    await p.parar();
    fs.rmSync(carpeta, { recursive: true, force: true });
  });

  it("dos peticiones a la vez con el mismo request-id o la misma clave: una sola orden al router", async () => {
    pasarela.limite.reiniciar();
    const ruta = "/doors/reus-principal/open";
    const cuerpo = abrirCuerpo();
    const mismaFirma = firmadas(ruta, cuerpo, randomUUID());
    const r1 = await Promise.all([pedir(base, ruta, cuerpo, mismaFirma), pedir(base, ruta, cuerpo, mismaFirma)]);
    expect(r1.map((r) => r.status).sort()).toEqual([200, 401]);
    pasarela.limite.reiniciar();
    const idem = randomUUID();
    const r2 = await Promise.all([pedir(base, ruta, cuerpo, firmadas(ruta, cuerpo, idem)), pedir(base, ruta, cuerpo, firmadas(ruta, cuerpo, idem))]);
    expect(r2.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(sim.aperturas).toBe(2);
    pasarela.limite.reiniciar();
  });

  it("en «laboratorio» la pasarela sólo deja abrir al personal, diga lo que diga la app", async () => {
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), "pasarela-lab-"));
    const p = await otraPasarela(carpeta, "laboratorio");
    const ruta = "/doors/reus-principal/open";
    for (const tipo of ["app", "temporary_link", "customer", "desconocido"]) {
      const cuerpo = abrirCuerpo({ solicitante: { tipo, id: "x" } });
      const r = await pedir(p.url, ruta, cuerpo, firmadas(ruta, cuerpo, randomUUID()));
      expect(r.status).toBe(423);
      expect(r.body).toMatchObject({ ok: false, codigo: "EN_LABORATORIO" });
    }
    const sinSolicitante = { caducaEn: Date.now() + 10_000 };
    expect((await pedir(p.url, ruta, sinSolicitante, firmadas(ruta, sinSolicitante, randomUUID()))).status).toBe(423);
    expect(sim.aperturas).toBe(0);
    const personal = abrirCuerpo({ solicitante: { tipo: "admin", id: "evento-1" } });
    expect((await pedir(p.url, ruta, personal, firmadas(ruta, personal, randomUUID()))).body).toMatchObject({ ok: true, estado: "impulso_confirmado" });
    expect(sim.aperturas).toBe(1);
    await p.parar();
    fs.rmSync(carpeta, { recursive: true, force: true });
  });

  it("INC-07 · una orden SIMULADA nunca se reutiliza como REAL: tras reiniciar en real, la misma clave devuelve el resultado simulado, sin otra orden", async () => {
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), "pasarela-modo-"));
    const ruta = "/doors/reus-principal/open";
    const idem = randomUUID();
    const a = await otraPasarela(carpeta, "produccion", "simulacion");
    const c1 = abrirCuerpo();
    expect((await pedir(a.url, ruta, c1, firmadas(ruta, c1, idem))).body).toMatchObject({ ok: true, modo: "simulacion" });
    await a.parar();
    const b = await otraPasarela(carpeta, "produccion", "real");
    const c2 = abrirCuerpo();
    const r = await pedir(b.url, ruta, c2, firmadas(ruta, c2, idem));
    // El modo ORIGINAL (histórico), marcado como repetida; el router no recibe nada nuevo.
    expect(r.body).toMatchObject({ ok: true, repetida: true, modo: "simulacion" });
    expect(sim.aperturas).toBe(1);
    // Una clave nueva en la pasarela real sí dice «real».
    const c3 = abrirCuerpo();
    expect((await pedir(b.url, ruta, c3, firmadas(ruta, c3, randomUUID()))).body).toMatchObject({ modo: "real" });
    await b.parar();
    fs.rmSync(carpeta, { recursive: true, force: true });
  });

  it("INC-07 · una orden interrumpida conserva el modo con el que EMPEZÓ, aunque la pasarela vuelva en otro modo", async () => {
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), "pasarela-medias-modo-"));
    const idem = randomUUID();
    fs.writeFileSync(path.join(carpeta, "idempotencia.jsonl"), `${JSON.stringify({ k: `POST /doors/reus-principal/open ${idem}`, e: "en_curso", en: Date.now() - 2_000, m: { modo: "simulacion" } })}\n`);
    const p = await otraPasarela(carpeta, "produccion", "real");
    const ruta = "/doors/reus-principal/open";
    const cuerpo = abrirCuerpo();
    const r = await pedir(p.url, ruta, cuerpo, firmadas(ruta, cuerpo, idem));
    expect(r.status).toBe(504);
    expect(r.body).toMatchObject({ estado: "desconocido", codigo: "INTERRUMPIDA", modo: "simulacion" });
    expect(sim.aperturas).toBe(0);
    await p.parar();
    fs.rmSync(carpeta, { recursive: true, force: true });
  });

  it("Actualización desde la 1.0.0 · su fichero de idempotencia se lee tal cual: lo HECHO se repite con su modo y lo que quedó a medias da INTERRUMPIDA con modo null (nunca el de ahora)", async () => {
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), "pasarela-desde-100-"));
    const ruta = "/doors/reus-principal/open";
    const hecha = randomUUID();
    const aMedias = randomUUID();
    // Líneas exactamente como las escribe la 1.0.0: sin «m» (sin modo guardado al empezar).
    const lineas = [
      { k: `POST ${ruta} ${hecha}`, e: "en_curso", en: Date.now() - 5_000 },
      { k: `POST ${ruta} ${hecha}`, e: "hecho", en: Date.now() - 4_000, r: { status: 200, cuerpo: { modo: "simulacion", ok: true, operacion: "op-100", estado: "impulso_confirmado", aperturaFisica: "sin_sensor" } } },
      { k: `POST ${ruta} ${aMedias}`, e: "en_curso", en: Date.now() - 2_000 },
    ];
    fs.writeFileSync(path.join(carpeta, "idempotencia.jsonl"), lineas.map((l) => `${JSON.stringify(l)}\n`).join(""));
    const p = await otraPasarela(carpeta, "produccion", "real");
    const c1 = abrirCuerpo();
    expect((await pedir(p.url, ruta, c1, firmadas(ruta, c1, hecha))).body).toMatchObject({ repetida: true, modo: "simulacion", operacion: "op-100" });
    const c2 = abrirCuerpo();
    const r = await pedir(p.url, ruta, c2, firmadas(ruta, c2, aMedias));
    expect(r.status).toBe(504);
    expect(r.body).toMatchObject({ codigo: "INTERRUMPIDA", modo: null });
    expect(sim.aperturas).toBe(0);
    await p.parar();
    fs.rmSync(carpeta, { recursive: true, force: true });
  });

  it("INC-07 · la misma Idempotency-Key para OTRA orden se rechaza (422) y no se ejecuta", async () => {
    pasarela.limite.reiniciar();
    const idem = randomUUID();
    expect((await llamar("POST", "/doors/reus-principal/open", abrirCuerpo(), { idem })).body).toMatchObject({ ok: true });
    const otra = await llamar("POST", "/devices/reus-puerta-01/sync", { asegurar: ["+34655555555"] }, { idem });
    expect(otra.status).toBe(422);
    expect(otra.body).toMatchObject({ codigo: "CLAVE_REUTILIZADA" });
    expect(sim.telefonos).not.toContain("655555555");
    pasarela.limite.reiniciar();
  });

  it("INC-12 · idempotencia.jsonl con líneas dañadas: se ignoran, se conservan las buenas y la orden hecha no se repite", async () => {
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), "pasarela-danada-"));
    const ruta = "/doors/reus-principal/open";
    const idem = randomUUID();
    const a = await otraPasarela(carpeta);
    const c1 = abrirCuerpo();
    expect((await pedir(a.url, ruta, c1, firmadas(ruta, c1, idem))).body).toMatchObject({ ok: true });
    await a.parar();
    // Un corte de luz a mitad de escribir: basura y una línea cortada al final.
    fs.appendFileSync(path.join(carpeta, "idempotencia.jsonl"), 'no es json\n{"k":"POST /doors/reus-principal/open x","e":"hec');
    const b = await otraPasarela(carpeta);
    const c2 = abrirCuerpo();
    expect((await pedir(b.url, ruta, c2, firmadas(ruta, c2, idem))).body).toMatchObject({ ok: true, repetida: true });
    expect(sim.aperturas).toBe(1);
    await b.parar();
    fs.rmSync(carpeta, { recursive: true, force: true });
  });

  it("INC-12 · el registro de operaciones va encadenado: borrar o cambiar una línea se detecta", async () => {
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), "pasarela-cadena-"));
    const ruta = "/doors/reus-principal/open";
    const a = await otraPasarela(carpeta);
    for (let i = 0; i < 3; i++) {
      const c = abrirCuerpo();
      await pedir(a.url, ruta, c, firmadas(ruta, c, randomUUID()));
    }
    await a.parar();
    const f = fs.readdirSync(carpeta).find((x) => x.startsWith("operaciones-"))!;
    const fichero = path.join(carpeta, f);
    const bien = verificarCadena(fichero);
    expect(bien).toMatchObject({ lineas: 3, ilegibles: 0, rota: null });
    const lineas = fs.readFileSync(fichero, "utf8").split("\n").filter(Boolean);
    fs.writeFileSync(fichero, `${[lineas[0], lineas[2]].join("\n")}\n`);
    expect(verificarCadena(fichero).rota).toBe(2);
    fs.writeFileSync(fichero, `${[lineas[0], lineas[1]!.replace("apertura", "aperturA"), lineas[2]].join("\n")}\n`);
    expect(verificarCadena(fichero).rota).toBe(2);
    fs.rmSync(carpeta, { recursive: true, force: true });
  });

  it("INC-12 · sanear tapa secretos por el NOMBRE del campo (también cabeceras) y teléfonos dentro de los textos", () => {
    const x = sanear({
      authorization: "Bearer abc",
      "cf-access-client-secret": "s3cr3t",
      cookie: "a=b",
      "x-mobilink-signature": "v1=deadbeef",
      apiKey: "k",
      mensaje: "El router rechazó +34 611 222 333 y 600000001",
      otro: "baja de +34-611-222-555 el 2026-12-08",
      tiempos: { sesionMs: 812, sesionNueva: true, conexionReutilizada: true, sesion: "abc" },
      operacion: "eaf10a51-c028-485e-a1a2-0bf6b5f5561c",
      recibidaEn: "2026-12-08T10:00:00.000Z",
    }) as Record<string, unknown>;
    expect(x.authorization).toBe("***");
    expect(x["cf-access-client-secret"]).toBe("***");
    expect(x.cookie).toBe("***");
    expect(x["x-mobilink-signature"]).toBe("***");
    expect(x.apiKey).toBe("***");
    expect(x.mensaje).not.toMatch(/611 ?222|600000/);
    expect(x.otro).toBe("baja de ***555 el 2026-12-08");
    // Las medidas de tiempo se conservan (INC-08); un campo «sesion» con texto, no.
    expect(x.tiempos).toEqual({ sesionMs: 812, sesionNueva: true, conexionReutilizada: true, sesion: "***" });
    expect(x.mensaje).toContain("***333");
    expect(x.operacion).toBe("eaf10a51-c028-485e-a1a2-0bf6b5f5561c");
    expect(x.recibidaEn).toBe("2026-12-08T10:00:00.000Z");
  });

  it("los ficheros de seguridad de la carpeta de datos no guardan secretos ni teléfonos", async () => {
    await llamar("POST", "/devices/reus-puerta-01/sync", { asegurar: ["+34655555555"] });
    const textos = fs.readdirSync(datos).filter((f) => f.endsWith(".jsonl")).map((f) => fs.readFileSync(path.join(datos, f), "utf8")).join("\n");
    expect(textos).not.toContain(SECRETO);
    expect(textos).not.toContain("c-de-prueba");
    expect(textos).not.toContain("655555555");
    expect(fs.readdirSync(datos)).toEqual(expect.arrayContaining(["firmas-vistas.jsonl", "idempotencia.jsonl"]));
  });
});
