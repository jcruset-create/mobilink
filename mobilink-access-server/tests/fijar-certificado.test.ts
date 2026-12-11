/**
 * Diagnóstico del certificado del router: nunca conecta sin verificar.
 *
 *   · huella y tipo de un PEM (autofirmado, con su CA, o sin ella)
 *   · saludo TLS verificado contra el simulador: con el PEM bueno pasa; con
 *     otro, o con la hoja de un certificado firmado por una CA ausente, falla
 *     y lo explica; nunca llega ninguna petición al «router»
 */

import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analizarPem, comprobarSaludo } from "../scripts/fijar-certificado.ts";
import { Rut241Simulado } from "../src/simulator/rut241-simulado.ts";
import { certificadoConCa, certificadoDePrueba } from "./certificados.ts";

const CERT = certificadoDePrueba("fijar-certificado");
const OTRO = certificadoDePrueba("fijar-otro");
const CADENA = certificadoConCa("fijar-cadena");
let sim: Rut241Simulado;
let conCa: Rut241Simulado;

beforeAll(async () => {
  sim = new Rut241Simulado({ clave: CERT.clave, certificado: CERT.certificado, usuario: "u", contrasena: "c" });
  conCa = new Rut241Simulado({ clave: CADENA.clave, certificado: CADENA.certificado, usuario: "u", contrasena: "c" });
  await sim.arrancar();
  await conCa.arrancar();
});
afterAll(async () => {
  await sim.parar();
  await conCa.parar();
});

describe("certificado del router · análisis del PEM", () => {
  it("autofirmado: huella y «basta él solo»", () => {
    const d = analizarPem(CERT.certificado);
    expect(d).toMatchObject({ certificados: 1, huella: CERT.huella, autofirmado: true });
    expect(d.diasRestantes).toBeGreaterThanOrEqual(0);
  });

  it("firmado por una CA: sin ella avisa; con ella en el fichero, bien", () => {
    expect(analizarPem(CADENA.certificado)).toMatchObject({ autofirmado: false, incluyeCa: false, huella: CADENA.huella });
    expect(analizarPem(`${CADENA.certificado}\n${CADENA.ca}`)).toMatchObject({ certificados: 2, autofirmado: false, incluyeCa: true, huella: CADENA.huella });
  });

  it("un fichero sin certificados es un error claro", () => {
    expect(() => analizarPem("nada")).toThrow(/ningún certificado/);
  });

  it("el script no usa ninguna forma de desactivar la verificación", () => {
    const fuente = fs.readFileSync(new URL("../scripts/fijar-certificado.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(fuente).not.toMatch(/rejectUnauthorized:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|curl -k/);
  });
});

describe("certificado del router · saludo TLS verificado", () => {
  it("con el PEM y la huella buenos: OK, con protocolo y tiempo, y sin ninguna petición", async () => {
    const r = await comprobarSaludo("127.0.0.1", sim.puerto, CERT.certificado, CERT.huella);
    expect(r).toMatchObject({ ok: true });
    if (r.ok) expect(r.protocolo).toMatch(/TLSv1\.[23]/);
    expect(sim.llamadas).toEqual([]);
  });

  it("con otro certificado: falla", async () => {
    const r = await comprobarSaludo("127.0.0.1", sim.puerto, OTRO.certificado, OTRO.huella);
    expect(r.ok).toBe(false);
  });

  it("con el PEM bueno pero otra huella: falla por la huella", async () => {
    const r = await comprobarSaludo("127.0.0.1", sim.puerto, CERT.certificado, OTRO.huella);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.mensaje).toMatch(/huella/);
  });

  it("hoja firmada por una CA ausente: falla y dice que falta la CA; con la CA, OK", async () => {
    const sin = await comprobarSaludo("127.0.0.1", conCa.puerto, CADENA.certificado, CADENA.huella);
    expect(sin).toMatchObject({ ok: false });
    if (!sin.ok) expect(sin.mensaje).toMatch(/falta la CA/);
    const con = await comprobarSaludo("127.0.0.1", conCa.puerto, `${CADENA.certificado}\n${CADENA.ca}`, CADENA.huella);
    expect(con.ok).toBe(true);
    expect(conCa.llamadas).toEqual([]);
  });

  it("sin router al otro lado: error claro, sin colgarse", async () => {
    const r = await comprobarSaludo("127.0.0.1", 1, CERT.certificado, CERT.huella, 1000);
    expect(r.ok).toBe(false);
  });
});
