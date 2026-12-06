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

  it("las credenciales del router se leen al usarlas y con forma comprobada", () => {
    expect(() => credencialesDe("RUT_X", {})()).toThrow(/Falta la variable RUT_X/);
    expect(() => credencialesDe("RUT_X", { RUT_X: "admin:1234" })()).toThrow(/JSON/);
    expect(credencialesDe("RUT_X", { RUT_X: '{"usuario":"svc","contrasena":"x"}' })()).toEqual({ usuario: "svc", contrasena: "x" });
  });
});
