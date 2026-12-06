/**
 * Adaptador RUT241 contra el simulador, por HTTPS con el certificado fijado.
 *
 *   1  certificado: el fijado pasa; otro (o una huella distinta) se corta
 *      sin mandar nada, ni la contraseña
 *   2  apertura: una sola orden con «time» en milisegundos; la salida vuelve
 *      sola a 0; sin respuesta = «desconocido» y sin reintento; token
 *      caducado = reintento seguro; router apagado = error de comunicación
 *   3  teléfonos: alta y baja tocando sólo lo afectado, protegidos intactos,
 *      desconocidos conservados, grupo equivocado = no se toca nada,
 *      commit que falla = se descarta, recarga que falla = parcial
 *   4  sesiones ubus caducadas se renuevan solas, una vez
 *   5  cerrojo: dos cambios a la vez no se pisan
 *   6  lista vacía según el firmware
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Rut241, type ConfigRut241 } from "../src/adapters/teltonika/rut241.ts";
import { Rut241Simulado } from "../src/simulator/rut241-simulado.ts";
import { certificadoDePrueba } from "./certificados.ts";

const CERT = certificadoDePrueba("router-prueba");
const OTRO = certificadoDePrueba("otro-equipo");
// Números de prueba: los reales del equipo no van en el código.
const ADMIN = ["600000001", "600000002", "20999", "900000003"];

let sim: Rut241Simulado;
const cfg = (extra: Partial<ConfigRut241> = {}): ConfigRut241 => ({
  id: "puerta-01",
  nombre: "Mobilink - Puerta 01 (simulador)",
  host: "127.0.0.1",
  puerto: sim.puerto,
  certificadoPem: CERT.certificado,
  huellaSha256: CERT.huella,
  salida: "dout1",
  grupo: { config: "user_groups", seccion: "1", nombre: "Puerta", campo: "tel" },
  formato: { formato: "es_nacional" },
  listaVacia: "borrar_opcion",
  tiempoMs: 1500,
  credenciales: () => ({ usuario: "mobilink-api", contrasena: "contrasena-de-prueba" }),
  ...extra,
});
const ops = (prefijo: string) => sim.llamadas.filter((l) => l.operacion.startsWith(prefijo)).map((l) => l.operacion);

beforeAll(async () => {
  sim = new Rut241Simulado({ clave: CERT.clave, certificado: CERT.certificado, usuario: "mobilink-api", contrasena: "contrasena-de-prueba", telefonos: ADMIN });
  await sim.arrancar();
});
afterAll(() => sim.parar());
beforeEach(() => {
  sim.fallos = {};
  sim.llamadas = [];
  sim.telefonos = [...ADMIN];
  sim.nombreGrupo = "Puerta";
  sim.salida = 0;
  sim.aperturas = 0;
  sim.caducarSesiones();
});
afterEach(() => sim.caducarSesiones());

describe("RUT241 · certificado fijado", () => {
  it("con el certificado y la huella del router, conecta", async () => {
    expect((await new Rut241(cfg()).estado()).online).toBe(true);
  });

  it("si el certificado no es el fijado, se corta antes de mandar nada (ni la contraseña)", async () => {
    const r = await new Rut241(cfg({ certificadoPem: OTRO.certificado, huellaSha256: OTRO.huella })).abrir(2000);
    expect(r).toMatchObject({ estado: "error_comunicacion", codigo: "CERTIFICADO" });
    expect(sim.llamadas).toEqual([]);
  });

  it("si la huella no coincide aunque la cadena valga, también se corta", async () => {
    const r = await new Rut241(cfg({ huellaSha256: OTRO.huella })).estado();
    expect(r).toMatchObject({ online: false, codigo: "CERTIFICADO" });
    expect(sim.llamadas).toEqual([]);
  });

  it("sin huella configurada no se conecta", async () => {
    expect((await new Rut241(cfg({ huellaSha256: "" })).estado()).codigo).toBe("CERTIFICADO");
  });
});

describe("RUT241 · apertura", () => {
  it("una sola orden, con el impulso de 2000 ms en el router, que vuelve solo a reposo", async () => {
    const r = await new Rut241(cfg()).abrir(2000);
    expect(r).toMatchObject({ estado: "impulso_confirmado", valorSalida: 1 });
    expect(ops("rest.change_state")).toHaveLength(1);
    const orden = sim.llamadas.find((l) => l.operacion === "rest.change_state")!;
    expect(orden.cuerpo).toEqual({ data: { value: "1", time: "2000" } });
    expect(sim.salida).toBe(1);
    await new Promise((ok) => setTimeout(ok, 2300));
    // Sin segunda orden: el router la ha devuelto a 0.
    expect(sim.salida).toBe(0);
    expect(ops("rest.change_state")).toHaveLength(1);
    expect((await new Rut241(cfg()).estado()).valorSalida).toBe(0);
  });

  it("si se manda y no contesta: «desconocido», y NO se repite", async () => {
    sim.fallos.aperturaSinRespuesta = true;
    const r = await new Rut241(cfg({ tiempoMs: 800 })).abrir(2000);
    expect(r.estado).toBe("desconocido");
    expect(ops("rest.change_state")).toHaveLength(1);
    // El simulador sí la ejecutó: por eso no se puede reintentar a ciegas.
    expect(sim.aperturas).toBe(1);
  });

  it("token caducado: el router la rechaza sin ejecutarla y se repite UNA vez con sesión nueva", async () => {
    const rut = new Rut241(cfg());
    await rut.estado(); // deja un token en memoria
    sim.caducarSesiones(); // el router se reinicia, por ejemplo
    const r = await rut.abrir(2000);
    expect(r.estado).toBe("impulso_confirmado");
    expect(ops("rest.change_state")).toHaveLength(2); // la primera, rechazada con 401
    expect(sim.aperturas).toBe(1);
  });

  it("router apagado o sin VPN: error de comunicación (seguro que no se abrió)", async () => {
    sim.fallos.sinConexion = true;
    expect(await new Rut241(cfg()).abrir(2000)).toMatchObject({ estado: "error_comunicacion" });
    expect(sim.aperturas).toBe(0);
  });

  it("contraseña rechazada: no se llega a mandar la orden", async () => {
    sim.fallos.loginRechazado = true;
    expect(await new Rut241(cfg()).abrir(2000)).toMatchObject({ estado: "error_comunicacion", codigo: "AUTENTICACION" });
    expect(ops("rest.change_state")).toEqual([]);
  });

  it("el router la rechaza: «rechazada»", async () => {
    sim.fallos.aperturaRechazada = true;
    expect((await new Rut241(cfg()).abrir(2000)).estado).toBe("rechazada");
  });

  it("no acepta impulsos fuera de rango ni salidas que no sean digitales", async () => {
    expect((await new Rut241(cfg()).abrir(60_000)).codigo).toBe("CONFIGURACION");
    expect((await new Rut241(cfg({ salida: "../../system" })).abrir(2000)).codigo).toBe("CONFIGURACION");
    expect(sim.aperturas).toBe(0);
  });
});

describe("RUT241 · teléfonos del grupo «Puerta»", () => {
  it("leer: la lista del grupo, comprobando que es el grupo correcto", async () => {
    expect(await new Rut241(cfg()).telefonos()).toEqual(ADMIN);
  });

  it("alta: se añade sólo el nuevo, se guarda, se aplica y se relee", async () => {
    const r = await new Rut241(cfg()).aplicarTelefonos({ asegurar: ["611111111"], quitar: [], protegidos: ADMIN });
    expect(r).toMatchObject({ ok: true, estado: "completado", antes: ADMIN, despues: [...ADMIN, "611111111"] });
    expect(r.pasos.map((p) => p.paso)).toEqual(["leer", "set", "commit", "reload", "releer"]);
    expect(sim.telefonos).toEqual([...ADMIN, "611111111"]);
    expect(sim.recargas).toBeGreaterThan(0);
  });

  it("baja: se quita sólo ese número; los administrativos protegidos no se tocan aunque se pidan", async () => {
    sim.telefonos = [...ADMIN, "611111111"];
    const r = await new Rut241(cfg()).aplicarTelefonos({ asegurar: [], quitar: ["611111111", "600000001"], protegidos: ADMIN });
    expect(r.ok).toBe(true);
    expect(sim.telefonos).toEqual(ADMIN);
    expect(r.calculo?.protegidosRespetados).toEqual(["600000001"]);
  });

  it("un número del router que Mobilink no conoce se conserva y se informa", async () => {
    sim.telefonos = [...ADMIN, "633333333"];
    const r = await new Rut241(cfg()).aplicarTelefonos({ asegurar: ["611111111"], quitar: [], protegidos: ADMIN });
    expect(sim.telefonos).toContain("633333333");
    expect(r.calculo?.desconocidos).toEqual(["633333333"]);
  });

  it("sin cambios no se escribe nada en el router", async () => {
    const r = await new Rut241(cfg()).aplicarTelefonos({ asegurar: ["600000001"], quitar: ["644444444"], protegidos: ADMIN });
    expect(r.estado).toBe("sin_cambios");
    expect(ops("uci.set")).toEqual([]);
  });

  it("si la sección no es el grupo «Puerta», no se toca nada", async () => {
    sim.nombreGrupo = "Otro grupo";
    const r = await new Rut241(cfg()).aplicarTelefonos({ asegurar: ["611111111"], quitar: [], protegidos: ADMIN });
    expect(r).toMatchObject({ ok: false, estado: "error", codigo: "GRUPO_NO_COINCIDE" });
    expect(ops("uci.set")).toEqual([]);
  });

  it("si el guardado falla, se descarta lo escrito y la lista sigue como estaba", async () => {
    sim.fallos.commitFalla = true;
    const r = await new Rut241(cfg()).aplicarTelefonos({ asegurar: ["611111111"], quitar: [], protegidos: ADMIN });
    expect(r).toMatchObject({ ok: false, estado: "error", codigo: "UCI" });
    expect(r.pasos.map((p) => p.paso)).toEqual(["leer", "set", "commit", "revert"]);
    expect(sim.telefonos).toEqual(ADMIN);
  });

  it("si se guarda pero el router no confirma que lo aplica: «parcial», nunca «completado»", async () => {
    sim.fallos.reloadFalla = true;
    const r = await new Rut241(cfg()).aplicarTelefonos({ asegurar: ["611111111"], quitar: [], protegidos: ADMIN });
    expect(r).toMatchObject({ ok: false, estado: "parcial", codigo: "SIN_APLICAR" });
    expect(r.pasos.filter((p) => p.paso === "reload")).toHaveLength(2);
  });

  it("router sin conexión: error, sin pasos de escritura", async () => {
    sim.fallos.sinConexion = true;
    const r = await new Rut241(cfg()).aplicarTelefonos({ asegurar: ["611111111"], quitar: [], protegidos: [] });
    expect(r).toMatchObject({ ok: false, estado: "error" });
    expect(r.pasos).toEqual([]);
  });

  it("sesión ubus caducada a mitad: se renueva sola, una vez, y termina bien", async () => {
    const rut = new Rut241(cfg());
    await rut.telefonos();
    sim.caducarSesiones();
    const r = await rut.aplicarTelefonos({ asegurar: ["611111111"], quitar: [], protegidos: ADMIN });
    expect(r.ok).toBe(true);
    expect(ops("session.login").length).toBe(2);
  });

  it("dos cambios a la vez sobre el mismo router no se pisan: ambos quedan", async () => {
    const a = new Rut241(cfg());
    const b = new Rut241(cfg());
    const [r1, r2] = await Promise.all([
      a.aplicarTelefonos({ asegurar: ["611111111"], quitar: [], protegidos: ADMIN }),
      b.aplicarTelefonos({ asegurar: ["622222222"], quitar: [], protegidos: ADMIN }),
    ]);
    expect(r1.ok && r2.ok).toBe(true);
    expect(sim.telefonos).toEqual([...ADMIN, "611111111", "622222222"]);
  });

  it("lista vacía: se borra el campo si el firmware no admite «tel: []»", async () => {
    sim.telefonos = ["611111111"];
    sim.fallos.listaVaciaNoAdmitida = true;
    const r = await new Rut241(cfg()).aplicarTelefonos({ asegurar: [], quitar: ["611111111"], protegidos: [] });
    expect(r).toMatchObject({ ok: true, estado: "completado", despues: [] });
    expect(ops("uci.delete")).toEqual(["uci.delete"]);
    expect(sim.telefonos).toBeUndefined();
    // Con el modo «lista vacía» y un firmware que no la admite, falla sin dejarlo a medias.
    sim.telefonos = ["611111111"];
    const r2 = await new Rut241(cfg({ listaVacia: "lista_vacia" })).aplicarTelefonos({ asegurar: [], quitar: ["611111111"], protegidos: [] });
    expect(r2).toMatchObject({ ok: false, estado: "error" });
    expect(sim.telefonos).toEqual(["611111111"]);
  });
});
