/**
 * Punto de arranque de la pasarela:  node --experimental-strip-types src/arrancar.ts
 *
 * MODO REAL: cada dispositivo del registro es un RUT241 al otro lado de la
 * VPN. Antes de escuchar se comprueba que su certificado y sus credenciales
 * existen (sin leer ni enseñar la contraseña): mejor no arrancar que fallar
 * en la primera apertura.
 *
 * MODO SIMULACIÓN: por cada dispositivo se levanta un RUT241 SIMULADO en
 * 127.0.0.1, con su propio certificado (generado al arrancar) y credenciales
 * aleatorias en memoria. El adaptador real habla con él por HTTPS. Nada sale
 * hacia un equipo físico, y todas las respuestas llevan «modo: simulacion».
 */

import { execFileSync } from "node:child_process";
import { randomBytes, X509Certificate } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Rut241 } from "./adapters/teltonika/rut241.ts";
import { cerrarConexiones } from "./adapters/teltonika/transporte.ts";
import { cargarConfig, configAdaptador, credencialesDe, ErrorConfig, type Config } from "./config/config.ts";
import { crearPasarela, VERSION } from "./servidor.ts";
import { Rut241Simulado } from "./simulator/rut241-simulado.ts";

async function dispositivosReales(cfg: Config): Promise<Map<string, Rut241>> {
  const mapa = new Map<string, Rut241>();
  for (const d of cfg.registro.dispositivos) {
    if (!fs.existsSync(d.certificado)) throw new ErrorConfig(`Dispositivo «${d.clave}»: no existe el certificado ${d.certificado}. Fíjalo con scripts/fijar-certificado.ts.`);
    const pem = fs.readFileSync(d.certificado, "utf8");
    const huella = new X509Certificate(pem).fingerprint256;
    if (huella.replace(/:/g, "").toUpperCase() !== d.huellaSha256.replace(/[^0-9a-f]/gi, "").toUpperCase()) {
      throw new ErrorConfig(`Dispositivo «${d.clave}»: la huella del registro no es la del certificado guardado.`);
    }
    credencialesDe(d.credenciales)(); // sólo comprueba que existen y tienen forma
    const redes = d.redesPermitidas?.length ? d.redesPermitidas : cfg.redesPermitidas;
    mapa.set(d.clave, new Rut241({ ...configAdaptador(d, { certificadoPem: pem, redesPermitidas: redes, libreMs: cfg.conexionLibreMs }), salida: "dout1" }));
  }
  return mapa;
}

async function dispositivosSimulados(cfg: Config): Promise<{ mapa: Map<string, Rut241>; simuladores: Rut241Simulado[] }> {
  const dir = path.join(cfg.carpetaDatos, "simulador");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const clave = path.join(dir, "clave.pem");
  const cert = path.join(dir, "certificado.pem");
  if (!fs.existsSync(cert)) {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", clave, "-out", cert, "-days", "3650", "-subj", "/CN=Teltonika/O=Simulador Mobilink", "-addext", "basicConstraints=critical,CA:FALSE"], { stdio: "ignore" });
    fs.chmodSync(clave, 0o600);
  }
  const pem = fs.readFileSync(cert, "utf8");
  const huella = new X509Certificate(pem).fingerprint256;
  const mapa = new Map<string, Rut241>();
  const simuladores: Rut241Simulado[] = [];
  for (const d of cfg.registro.dispositivos) {
    const usuario = "simulador";
    const contrasena = randomBytes(18).toString("base64url");
    // Lista inicial: los protegidos del registro, como en el router real.
    const sim = new Rut241Simulado({ clave: fs.readFileSync(clave, "utf8"), certificado: pem, usuario, contrasena, telefonos: d.telefonosProtegidos, nombreGrupo: d.grupo.nombre });
    await sim.arrancar();
    simuladores.push(sim);
    mapa.set(
      d.clave,
      new Rut241({
        id: d.clave,
        nombre: `${d.nombre} (SIMULACIÓN)`,
        host: "127.0.0.1",
        puerto: sim.puerto,
        certificadoPem: pem,
        huellaSha256: huella,
        salida: "dout1",
        grupo: d.grupo,
        formato: d.formato,
        listaVacia: d.listaVacia,
        credenciales: () => ({ usuario, contrasena }),
      })
    );
  }
  return { mapa, simuladores };
}

async function main() {
  const cfg = cargarConfig();
  const { mapa, simuladores } = cfg.modo === "real" ? { mapa: await dispositivosReales(cfg), simuladores: [] } : await dispositivosSimulados(cfg);
  const { servidor } = crearPasarela(cfg, mapa);
  servidor.listen(cfg.puerto, cfg.host, () => {
    console.log(`[pasarela] Mobilink Access Server ${VERSION} · modo ${cfg.modo.toUpperCase()} · ${mapa.size} dispositivos · ${cfg.registro.puertas.length} puertas · escuchando en ${cfg.host}:${cfg.puerto}`);
  });
  const parar = () => {
    console.log("[pasarela] parando…");
    cerrarConexiones();
    servidor.close(() => Promise.all(simuladores.map((s) => s.parar())).then(() => process.exit(0)));
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on("SIGTERM", parar);
  process.on("SIGINT", parar);
}

main().catch((e) => {
  // Sólo el mensaje: nunca el entorno ni la configuración completa.
  console.error(`[pasarela] no arranca: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
