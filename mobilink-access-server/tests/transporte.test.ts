/**
 * Transporte y descubrimiento, contra el simulador por HTTPS:
 *
 *   1  conexión reutilizada: la segunda petición no repite el saludo TLS y la
 *      apertura informa de sus tiempos; con `libreMs: 0` no se reutiliza
 *   2  redes permitidas: un nombre o una IP fuera de la VPN no recibe nada
 *      (ni la contraseña); un nombre que resuelve dentro sí
 *   3  cadena del certificado: un router con certificado firmado por una CA
 *      no conecta con sólo la hoja (y lo explica); con hoja + CA, sí; nunca
 *      se desactiva la verificación
 *   4  sección «auto»: se encuentra el grupo por su nombre aunque no sea la
 *      sección «1»; los demás grupos no se tocan; cero o varios grupos con ese
 *      nombre = no se toca nada; si cambia de sitio, se vuelve a buscar
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Rut241, type ConfigRut241 } from "../src/adapters/teltonika/rut241.ts";
import { cerrarConexiones, enRedes, peticion, redesValidas } from "../src/adapters/teltonika/transporte.ts";
import { Rut241Simulado } from "../src/simulator/rut241-simulado.ts";
import { certificadoConCa, certificadoDePrueba } from "./certificados.ts";

const CERT = certificadoDePrueba("transporte");
const CRED = { usuario: "mobilink-api", contrasena: "contrasena-de-prueba" };
const base = (sim: Rut241Simulado, extra: Partial<ConfigRut241> = {}): ConfigRut241 => ({
  id: `prueba-${sim.puerto}`,
  nombre: "Simulador",
  host: "127.0.0.1",
  puerto: sim.puerto,
  certificadoPem: CERT.certificado,
  huellaSha256: CERT.huella,
  salida: "dout1",
  grupo: { config: "user_groups", seccion: "1", nombre: "Puerta", campo: "tel" },
  formato: { formato: "es_nacional" },
  listaVacia: "borrar_opcion",
  tiempoMs: 1500,
  credenciales: () => CRED,
  ...extra,
});

let sim: Rut241Simulado;
beforeAll(async () => {
  sim = new Rut241Simulado({ clave: CERT.clave, certificado: CERT.certificado, ...CRED, telefonos: ["600000001"] });
  await sim.arrancar();
});
afterAll(async () => {
  cerrarConexiones();
  await sim.parar();
});
beforeEach(() => {
  cerrarConexiones();
  sim.fallos = {};
  sim.llamadas = [];
  sim.caducarSesiones();
});

describe("transporte · conexión reutilizada", () => {
  it("la segunda petición va por la misma conexión ya verificada", async () => {
    const d = base(sim);
    const a = await peticion(d, "GET", "/api/io/dout1/status", undefined, {}, 1500);
    const b = await peticion(d, "GET", "/api/io/dout1/status", undefined, {}, 1500);
    expect(a.reutilizada).toBe(false);
    expect(b.reutilizada).toBe(true);
  });

  it("la apertura informa de sus tiempos: sesión nueva y orden por la conexión del login", async () => {
    const r = await new Rut241(base(sim)).abrir(1000);
    expect(r.estado).toBe("impulso_confirmado");
    expect(r.tiempos).toMatchObject({ sesionNueva: true, conexionReutilizada: true });
    expect(r.tiempos!.ordenMs).toBeGreaterThanOrEqual(0);
    expect(r.tiempos!.sesionMs).toBeGreaterThanOrEqual(0);
  });

  it("INC-08 · la consulta de estado dice si reutilizó la conexión (para separar TLS de router en `diagnostico latencia`)", async () => {
    const rut = new Rut241(base(sim));
    const a = await rut.estado();
    const b = await rut.estado();
    expect(a.online).toBe(true);
    // La primera hace login (conexión nueva) y la consulta va por esa misma conexión.
    expect(typeof a.conexionReutilizada).toBe("boolean");
    expect(b.conexionReutilizada).toBe(true);
    const sinReutilizar = await new Rut241(base(sim, { libreMs: 0 })).estado();
    expect(sinReutilizar.conexionReutilizada).toBe(false);
  });

  it("con libreMs 0 cada petición abre su conexión", async () => {
    const d = base(sim, { libreMs: 0 });
    await peticion(d, "GET", "/api/io/dout1/status", undefined, {}, 1500);
    const b = await peticion(d, "GET", "/api/io/dout1/status", undefined, {}, 1500);
    expect(b.reutilizada).toBe(false);
  });
});

describe("transporte · redes permitidas", () => {
  it("calcula pertenencia a redes CIDR", () => {
    expect(enRedes("192.168.255.6", ["192.168.255.0/24"])).toBe(true);
    expect(enRedes("192.168.254.6", ["192.168.255.0/24"])).toBe(false);
    expect(enRedes("10.1.2.3", ["0.0.0.0/0"])).toBe(true);
    expect(enRedes("no-es-ip", ["192.168.255.0/24"])).toBe(false);
    expect(redesValidas(["192.168.255.0/24", "127.0.0.0/8"])).toBe(true);
    expect(redesValidas(["192.168.255.0/33"])).toBe(false);
    expect(redesValidas(["router.local/24"])).toBe(false);
  });

  it("una IP fuera de las redes permitidas no recibe nada, ni la contraseña", async () => {
    const r = await new Rut241(base(sim, { redesPermitidas: ["192.168.255.0/24"] })).abrir(1000);
    expect(r).toMatchObject({ estado: "error_comunicacion", codigo: "DESTINO_NO_PERMITIDO" });
    expect(sim.llamadas).toEqual([]);
  });

  it("un NOMBRE que resuelve fuera de las redes permitidas tampoco", async () => {
    const r = await new Rut241(base(sim, { host: "localhost", redesPermitidas: ["192.168.255.0/24"] })).estado();
    expect(r).toMatchObject({ online: false, codigo: "DESTINO_NO_PERMITIDO" });
    expect(sim.llamadas).toEqual([]);
  });

  it("un nombre que resuelve dentro de las redes permitidas funciona (como el del router en /etc/hosts)", async () => {
    const r = await new Rut241(base(sim, { host: "localhost", redesPermitidas: ["127.0.0.0/8"] })).estado();
    expect(r).toMatchObject({ online: true });
    expect([0, 1]).toContain(r.valorSalida);
  });
});

describe("transporte · cadena del certificado", () => {
  const CADENA = certificadoConCa("router-con-ca");
  let conCa: Rut241Simulado;
  beforeAll(async () => {
    conCa = new Rut241Simulado({ clave: CADENA.clave, certificado: CADENA.certificado, ...CRED });
    await conCa.arrancar();
  });
  afterAll(() => conCa.parar());

  it("con sólo la hoja de un certificado firmado por una CA no conecta, y explica que falta la CA", async () => {
    const r = await new Rut241(base(conCa, { certificadoPem: CADENA.certificado, huellaSha256: CADENA.huella })).estado();
    expect(r).toMatchObject({ online: false, codigo: "CERTIFICADO" });
    expect(r.mensaje).toMatch(/falta la CA/);
    expect(conCa.llamadas).toEqual([]);
  });

  it("con hoja + CA en el PEM conecta, y la huella sigue siendo la de la hoja", async () => {
    const r = await new Rut241(base(conCa, { certificadoPem: `${CADENA.certificado}\n${CADENA.ca}`, huellaSha256: CADENA.huella })).estado();
    expect(r).toMatchObject({ online: true });
  });

  it("con hoja + CA pero otra huella, se corta igual", async () => {
    conCa.llamadas = [];
    const r = await new Rut241(base(conCa, { certificadoPem: `${CADENA.certificado}\n${CADENA.ca}`, huellaSha256: CERT.huella })).estado();
    expect(r).toMatchObject({ online: false, codigo: "CERTIFICADO" });
    expect(r.mensaje).toMatch(/huella/);
    expect(conCa.llamadas).toEqual([]);
  });
});

describe("RUT241 · sección del grupo «auto»", () => {
  const OTROS = { cfg01a2b3: { name: "Oficina", tel: ["611000001"] }, "1": { name: "Mantenimiento", tel: ["611000002"] } };
  let otro: Rut241Simulado;
  beforeAll(async () => {
    otro = new Rut241Simulado({ clave: CERT.clave, certificado: CERT.certificado, ...CRED, seccion: "cfg05c4d1", telefonos: ["600000001"], otrosGrupos: OTROS });
    await otro.arrancar();
  });
  afterAll(() => otro.parar());
  beforeEach(() => {
    otro.llamadas = [];
    otro.escriturasAjenas = 0;
    otro.nombreGrupo = "Puerta";
    otro.telefonos = ["600000001"];
    otro.otrosGrupos = structuredClone(OTROS);
  });
  const auto = () => base(otro, { grupo: { config: "user_groups", seccion: "auto", nombre: "Puerta", campo: "tel" } });

  it("encuentra el grupo «Puerta» aunque no esté en la sección «1», y escribe sólo ahí", async () => {
    const rut = new Rut241(auto());
    expect(await rut.telefonos()).toEqual(["600000001"]);
    const r = await rut.aplicarTelefonos({ asegurar: ["611222333"], quitar: [], protegidos: ["600000001"] });
    expect(r).toMatchObject({ ok: true, estado: "completado" });
    expect(otro.telefonos).toEqual(["600000001", "611222333"]);
    expect(otro.escriturasAjenas).toBe(0);
    expect(otro.otrosGrupos).toEqual(OTROS);
    const sets = otro.llamadas.filter((l) => l.operacion === "uci.set").map((l) => (l.cuerpo as { section: string }).section);
    expect(sets).toEqual(["cfg05c4d1"]);
  });

  it("con la sección fija «1» en este router, el nombre no coincide y no se toca nada", async () => {
    const r = await new Rut241(base(otro)).aplicarTelefonos({ asegurar: ["611222333"], quitar: [], protegidos: [] });
    expect(r).toMatchObject({ ok: false, codigo: "GRUPO_NO_COINCIDE" });
    expect(otro.escriturasAjenas).toBe(0);
    expect(otro.otrosGrupos).toEqual(OTROS);
  });

  it("si no hay ningún grupo con ese nombre, no se toca nada", async () => {
    otro.nombreGrupo = "Puerta principal";
    const r = await new Rut241(auto()).aplicarTelefonos({ asegurar: ["611222333"], quitar: [], protegidos: [] });
    expect(r).toMatchObject({ ok: false, estado: "error", codigo: "GRUPO_NO_COINCIDE" });
    expect(otro.llamadas.some((l) => l.operacion === "uci.set" || l.operacion === "uci.delete")).toBe(false);
  });

  it("si hay DOS grupos con ese nombre, no adivina: no se toca nada", async () => {
    otro.otrosGrupos = { ...structuredClone(OTROS), cfg09aaaa: { name: "Puerta", tel: [] } };
    const r = await new Rut241(auto()).aplicarTelefonos({ asegurar: ["611222333"], quitar: [], protegidos: [] });
    expect(r).toMatchObject({ ok: false, codigo: "GRUPO_NO_COINCIDE" });
    expect(r.mensaje).toMatch(/2 grupos/);
    expect(otro.telefonos).toEqual(["600000001"]);
    expect(otro.escriturasAjenas).toBe(0);
  });

  it("si el grupo cambia de nombre entre dos operaciones, se para y la siguiente vuelve a buscar", async () => {
    const rut = new Rut241(auto());
    await rut.telefonos();
    otro.nombreGrupo = "Otra cosa";
    await expect(rut.telefonos()).rejects.toMatchObject({ codigo: "GRUPO_NO_COINCIDE" });
    otro.nombreGrupo = "Puerta";
    expect(await rut.telefonos()).toEqual(["600000001"]);
  });
});
