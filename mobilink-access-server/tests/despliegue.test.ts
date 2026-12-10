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

/** Un «node» falso que contesta lo que contestaría un Node concreto (sólo para el lanzador). */
function nodeFalso(carpeta: string, modo: string, version: string): string {
  const f = path.join(carpeta, `node-${modo}`);
  fs.writeFileSync(f, `#!/bin/sh\nif [ "$1" = "-p" ]; then echo ${modo}; exit 0; fi\nif [ "$1" = "-v" ]; then echo ${version}; exit 0; fi\necho "Error [ERR_NO_TYPESCRIPT]: Node.js is not compiled with TypeScript support" >&2\nexit 9\n`, { mode: 0o755 });
  return f;
}

describe("Node que ejecuta la pasarela (el de Ubuntu 26.04 no trae TypeScript)", () => {
  const lanzador = new URL("mobilink-node", dir).pathname;
  const ejecutar = (node: string, ...args: string[]) => {
    try {
      return { codigo: 0, salida: execFileSync("sh", [lanzador, ...args], { encoding: "utf8", env: { ...process.env, NODE: node }, stdio: ["ignore", "pipe", "pipe"] }) };
    } catch (e) {
      const x = e as { status: number; stderr: string };
      return { codigo: x.status, salida: x.stderr };
    }
  };

  it("un Node compilado sin TypeScript (el paquete de Ubuntu) se rechaza con un mensaje claro, sin intentar arrancar", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "node-falso-"));
    try {
      const r = ejecutar(nodeFalso(tmp, "sin", "v22.22.1"), "src/arrancar.ts");
      expect(r.codigo).toBe(78);
      expect(r.salida).toMatch(/v22\.22\.1\) no ejecuta TypeScript/);
      expect(r.salida).toMatch(/NODE=\/opt\/nodejs\/actual\/bin\/node/);
      expect(ejecutar(nodeFalso(tmp, "viejo", "v20.11.0"), "--comprobar")).toMatchObject({ codigo: 78 });
      expect(ejecutar(path.join(tmp, "no-existe"), "--comprobar").salida).toMatch(/no hay ningún Node ejecutable/);
      // Uno que dice que sí pero no es capaz de ejecutar un .ts: --comprobar lo pilla.
      const mentiroso = ejecutar(nodeFalso(tmp, "nativo", "v24.0.0"), "--comprobar");
      expect(mentiroso.codigo).toBe(78);
      expect(mentiroso.salida).toMatch(/no ha podido ejecutar un fichero TypeScript de prueba/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("con un Node que sí lo trae, --comprobar ejecuta de verdad un fichero .ts", () => {
    expect(ejecutar(process.execPath, "--comprobar")).toMatchObject({ codigo: 0, salida: expect.stringMatching(/TypeScript: sí/) });
  });

  it("el instalador comprueba el Node ANTES de tocar nada, ya no instala el «nodejs» de Ubuntu y deja NODE= en pasarela.env", () => {
    const s = sinComentarios(leer("instalar.sh"));
    expect(s).not.toMatch(/faltan\+=\(nodejs\)/);
    expect(s.indexOf("--comprobar")).toBeGreaterThan(0);
    expect(s.indexOf("--comprobar")).toBeLessThan(s.indexOf("useradd"));
    expect(s).toMatch(/NODE=%s/);
    expect(leer("actualizar.sh")).toMatch(/\. \/etc\/mobilink-access\/pasarela\.env[^\n]*mobilink-node/);
  });

  it("instalar-node.sh: firma y SHA-256 comprobados, y sólo cambia «actual» después de probar el Node nuevo", () => {
    const s = sinComentarios(leer("instalar-node.sh"));
    expect(s).toMatch(/https:\/\/nodejs\.org\/dist\//);
    expect(s).toMatch(/gpgv --keyring/);
    expect(s).toMatch(/sha256sum -c/);
    expect(s).not.toMatch(/apt-get|--insecure|curl -k|\bPATH=/);
    const comprobar = s.indexOf("--comprobar");
    expect(comprobar).toBeGreaterThan(s.indexOf("sha256sum -c"));
    expect(s.indexOf("ln -sfn")).toBeGreaterThan(comprobar);
  });
});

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
    for (const f of ["instalar.sh", "instalar-node.sh", "actualizar.sh", "cortafuegos.sh", "vigilar.sh", "copia-seguridad.sh", "comprobar-caducidades.sh", "mobilink-access"]) {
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

  it("la copia de seguridad no esconde errores, es sólo de root y se comprueba antes de darla por buena", () => {
    const s = sinComentarios(leer("copia-seguridad.sh"));
    expect(s).not.toMatch(/2>\/dev\/null \|\| true/);
    expect(s).toMatch(/umask 077/);
    expect(s).toMatch(/install -d -m 0700 -o root -g root/);
    expect(s).toMatch(/chmod 0600/);
    expect(s).toMatch(/tar -tzf/); // se lee antes de darla por buena
    expect(s).toMatch(/flock -n/);
  });

  it("actualizar.sh sólo instala el commit pedido (COMMIT), sin cambios locales; con paquete, por su fichero COMMIT", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "actualizar-"));
    const repo = path.join(tmp, "repo");
    const app = path.join(repo, "mobilink-access-server");
    fs.cpSync(new URL("../", import.meta.url).pathname, app, { recursive: true });
    // En la prueba: sin root, sin chown y con /opt en la carpeta temporal.
    const script = path.join(app, "deployment/actualizar.sh");
    fs.writeFileSync(
      script,
      fs.readFileSync(script, "utf8")
        .replace(/^if \[\[ \$EUID -ne 0 \]\].*$/m, "")
        .replace(/^chown -R root:root .*$/m, "")
        .replace(/^BASE=.*$/m, `BASE=${path.join(tmp, "opt")}`)
    );
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=prueba", "-c", "user.email=prueba@example.invalid", "-c", "commit.gpgsign=false", ...a], { cwd: repo, encoding: "utf8" }).trim();
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "prueba");
    const sha = git("rev-parse", "HEAD");
    const actualizar = (cwd: string, env: Record<string, string>) => {
      try {
        execFileSync("bash", [path.join(cwd, "deployment/actualizar.sh"), "--solo-copiar"], { cwd, env: { PATH: process.env.PATH ?? "", ...env }, stdio: "pipe" });
        return 0;
      } catch (e) {
        return (e as { status: number }).status;
      }
    };
    expect(actualizar(app, {})).toBe(2); // sin COMMIT
    expect(actualizar(app, { COMMIT: "deadbeef" })).toBe(1); // otro commit
    expect(actualizar(app, { COMMIT: sha.slice(0, 10) })).toBe(0);
    const versiones = fs.readdirSync(path.join(tmp, "opt/versiones"));
    expect(versiones).toHaveLength(1);
    expect(fs.readFileSync(path.join(tmp, "opt/versiones", versiones[0]!, "COMMIT"), "utf8").trim()).toBe(sha);
    // Con un cambio local sin commitear, no se instala.
    fs.appendFileSync(path.join(app, "README.md"), "\ncambio local\n");
    expect(actualizar(app, { COMMIT: sha })).toBe(1);
    // Paquete sin git (opción B): manda su fichero COMMIT.
    const paquete = path.join(tmp, "paquete");
    fs.cpSync(app, paquete, { recursive: true });
    fs.writeFileSync(path.join(paquete, "COMMIT"), sha);
    expect(actualizar(paquete, { COMMIT: sha })).toBe(0);
    expect(actualizar(paquete, { COMMIT: "abcdef1" })).toBe(1);
    fs.rmSync(path.join(paquete, "COMMIT"));
    expect(actualizar(paquete, { COMMIT: sha })).toBe(1); // sin git ni COMMIT: no se sabe qué es
    fs.rmSync(tmp, { recursive: true, force: true });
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
