/**
 * Lo que el despliegue NO puede hacer en el VPS que ya funciona (revisión
 * estática de los ficheros de deployment/ y del código):
 *
 *   · no instalar, reconfigurar ni reiniciar OpenVPN; el servicio espera a
 *     la VPN existente (openvpn-client@mobilink)
 *   · no «apt upgrade», no reiniciar el cortafuegos; abrir puertos sólo con --aplicar
 *   · el servicio corre sin privilegios y con el sistema en sólo lectura
 *   · nada desactiva la verificación TLS en ningún sitio
 *   · las credenciales en secretos.env se leen igual con el lanzador (bash)
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { credencialesDe } from "../src/config/config.ts";
import { percentil } from "../scripts/diagnostico.ts";

const dir = new URL("../deployment/", import.meta.url);
const leer = (f: string) => fs.readFileSync(new URL(f, dir), "utf8");
const sinComentarios = (s: string) => s.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

function todos(carpeta: string): string[] {
  return fs.readdirSync(carpeta, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? todos(path.join(carpeta, e.name)) : [path.join(carpeta, e.name)]));
}

describe("despliegue en el VPS existente", () => {
  it("el instalador no toca OpenVPN ni actualiza todo el sistema ni el cortafuegos", () => {
    const s = sinComentarios(leer("instalar.sh"));
    expect(s).not.toMatch(/apt-get\s+(-\S+\s+)*(dist-|full-)?upgrade\b/);
    expect(s).not.toMatch(/install[^\n]*\bopenvpn\b/);
    expect(s).not.toMatch(/systemctl (restart|stop|start|enable|disable)[^\n]*openvpn/);
    expect(s).not.toMatch(/\bufw\b/);
    expect(s).toMatch(/--no-upgrade/);
  });

  it("el servicio espera a la VPN que ya existe, sin privilegios y en sólo lectura", () => {
    const s = leer("mobilink-access-server.service");
    expect(s).toMatch(/After=.*openvpn-client@mobilink\.service/);
    expect(s).not.toMatch(/mobilink-rms/);
    expect(s).toMatch(/^User=mobilink-access$/m);
    expect(s).toMatch(/^ProtectSystem=strict$/m);
    expect(s).toMatch(/^NoNewPrivileges=true$/m);
    expect(s).toMatch(/^CapabilityBoundingSet=$/m);
    expect(s).toMatch(/ExecStart=\/opt\/mobilink-access-server\/actual\/deployment\/mobilink-node src\/arrancar\.ts/);
  });

  it("el cortafuegos no se reinicia y sólo se cambia con --aplicar", () => {
    const s = sinComentarios(leer("cortafuegos.sh"));
    expect(s).not.toMatch(/ufw --force reset|ufw reset|ufw (--force )?disable/);
    expect(s).toMatch(/--aplicar/);
    const plan = execFileSync("bash", [new URL("cortafuegos.sh", dir).pathname], { encoding: "utf8" });
    expect(plan).toMatch(/no se ha cambiado nada/);
  });

  it("los scripts de shell tienen sintaxis válida", () => {
    for (const f of ["instalar.sh", "actualizar.sh", "cortafuegos.sh", "vigilar.sh", "copia-seguridad.sh", "comprobar-caducidades.sh", "mobilink-access"]) {
      execFileSync("bash", ["-n", new URL(f, dir).pathname]);
    }
    execFileSync("sh", ["-n", new URL("mobilink-node", dir).pathname]);
  });

  it("nada en el código ni en el despliegue desactiva la verificación TLS", () => {
    const raiz = new URL("../", import.meta.url).pathname;
    const ficheros = ["src", "scripts", "deployment"].flatMap((c) => todos(path.join(raiz, c)));
    for (const f of ficheros) {
      const s = fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(s, f).not.toMatch(/rejectUnauthorized:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|curl\s+(-[a-zA-Z]*k|--insecure)|verify\s*=\s*False/);
    }
  });

  it("las credenciales entre comillas simples en secretos.env llegan intactas con el lanzador (bash)", () => {
    const f = path.join(os.tmpdir(), `secretos-${process.pid}.env`);
    fs.writeFileSync(f, `RUT_PRUEBA='{"usuario":"mobilink-api","contrasena":"a b\\"c$d"}'\n`);
    const valor = execFileSync("bash", ["-c", `set -a; . "${f}"; set +a; printf %s "$RUT_PRUEBA"`], { encoding: "utf8" });
    fs.rmSync(f);
    expect(credencialesDe("RUT_PRUEBA", { RUT_PRUEBA: valor })()).toEqual({ usuario: "mobilink-api", contrasena: 'a b"c$d' });
  });

  it("percentiles de la medición de latencia", () => {
    expect(percentil([400, 420, 380, 900, 410], 50)).toBe(410);
    expect(percentil([400, 420, 380, 900, 410], 95)).toBe(900);
    expect(Number.isNaN(percentil([], 50))).toBe(true);
  });
});
