import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leerCertificado } from "../scripts/fijar-certificado.ts";
import { Rut241Simulado } from "../src/simulator/rut241-simulado.ts";
import { certificadoDePrueba } from "./certificados.ts";

const CERT = certificadoDePrueba("fijar-certificado");
let sim: Rut241Simulado;

beforeAll(async () => {
  sim = new Rut241Simulado({ clave: CERT.clave, certificado: CERT.certificado, usuario: "u", contrasena: "c" });
  await sim.arrancar();
});
afterAll(() => sim.parar());

describe("fijar el certificado del router", () => {
  it("lee el certificado y su huella sin mandar ninguna petición", async () => {
    const c = await leerCertificado("127.0.0.1", sim.puerto);
    expect(c.huella).toBe(CERT.huella);
    expect(c.pem).toContain("BEGIN CERTIFICATE");
    expect(c.sujeto).toContain("CN=Teltonika");
    // Ni login ni nada: el router no recibe ninguna llamada.
    expect(sim.llamadas).toEqual([]);
  });

  it("sin router al otro lado, error claro", async () => {
    await expect(leerCertificado("127.0.0.1", 1, 1000)).rejects.toThrow();
  });
});
