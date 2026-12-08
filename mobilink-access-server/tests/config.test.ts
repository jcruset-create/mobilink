import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cargarConfig, credencialesDe } from "../src/config/config.ts";

const registro = path.join(os.tmpdir(), `registro-${process.pid}.json`);
fs.writeFileSync(registro, fs.readFileSync(new URL("../deployment/dispositivos.ejemplo.json", import.meta.url)));
const BUENO = "4f1c9a7e2b3d8c6f0a5e9d1b7c3a2f8e6d4b0c9a1e7f3d5b2c8a6e0f4d1b9c7a";
const env = (extra: Record<string, string | undefined>) => ({ PASARELA_MODO: "simulacion", PASARELA_SECRETOS: BUENO, DISPOSITIVOS_FICHERO: registro, ...extra }) as NodeJS.ProcessEnv;

describe("configuración de la pasarela", () => {
  it("el registro de ejemplo del repositorio es válido", () => {
    expect(cargarConfig(env({})).registro.puertas[0]).toMatchObject({ clave: "reus-principal", impulsoMs: 2000 });
  });

  it("no arranca sin modo, sin secreto, con el secreto de ejemplo o uno trivial", () => {
    expect(() => cargarConfig(env({ PASARELA_MODO: undefined }))).toThrow(/PASARELA_MODO/);
    expect(() => cargarConfig(env({ PASARELA_SECRETOS: "" }))).toThrow(/32/);
    expect(() => cargarConfig(env({ PASARELA_SECRETOS: "corto" }))).toThrow(/32/);
    const ejemplo = /PASARELA_SECRETOS=(.*)/.exec(fs.readFileSync(new URL("../.env.example", import.meta.url), "utf8"))![1]!;
    expect(() => cargarConfig(env({ PASARELA_SECRETOS: ejemplo }))).toThrow(/ejemplo/);
    expect(() => cargarConfig(env({ PASARELA_SECRETOS: "a".repeat(64) }))).toThrow(/trivial/);
  });

  it("en modo real exige las redes de la VPN; valida la reutilización de conexiones", () => {
    const sinRedes = JSON.parse(fs.readFileSync(registro, "utf8"));
    delete sinRedes.dispositivos[0].redesPermitidas;
    const f = path.join(os.tmpdir(), `registro-sin-redes-${process.pid}.json`);
    fs.writeFileSync(f, JSON.stringify(sinRedes));
    expect(() => cargarConfig(env({ PASARELA_MODO: "real", DISPOSITIVOS_FICHERO: f }))).toThrow(/PASARELA_REDES_PERMITIDAS/);
    expect(cargarConfig(env({ PASARELA_MODO: "real", DISPOSITIVOS_FICHERO: f, PASARELA_REDES_PERMITIDAS: "192.168.255.0/24" })).redesPermitidas).toEqual(["192.168.255.0/24"]);
    expect(() => cargarConfig(env({ PASARELA_REDES_PERMITIDAS: "todas" }))).toThrow(/CIDR/);
    expect(cargarConfig(env({})).conexionLibreMs).toBe(4000);
    expect(cargarConfig(env({ PASARELA_CONEXION_LIBRE_MS: "0" })).conexionLibreMs).toBe(0);
    expect(() => cargarConfig(env({ PASARELA_CONEXION_LIBRE_MS: "-5" }))).toThrow(/CONEXION_LIBRE/);
    fs.rmSync(f);
  });

  it("las credenciales del router se leen al usarlas y con forma comprobada", () => {
    expect(() => credencialesDe("RUT_X", {})()).toThrow(/Falta la variable RUT_X/);
    expect(() => credencialesDe("RUT_X", { RUT_X: "admin:1234" })()).toThrow(/JSON/);
    expect(credencialesDe("RUT_X", { RUT_X: '{"usuario":"svc","contrasena":"x"}' })()).toEqual({ usuario: "svc", contrasena: "x" });
  });
});
