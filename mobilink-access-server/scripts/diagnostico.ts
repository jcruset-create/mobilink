/**
 * Diagnóstico de la pasarela en el VPS. SÓLO LECTURA: nunca abre una puerta
 * ni cambia la lista de teléfonos.
 *
 *   mobilink-access diagnostico config
 *       registro, certificados (huella, cadena, caducidad) y credenciales
 *       (que existen y tienen forma; no se enseñan). Sin red.
 *
 *   mobilink-access diagnostico tls <dispositivo>
 *       saludo TLS verificado con el router (cadena + huella), sin mandar nada.
 *
 *   mobilink-access diagnostico latencia <dispositivo> [veces=10]
 *       consulta el estado de la salida N veces seguidas (login + GET status;
 *       NO la activa) y da mínimo, mediana, p95 y máximo, separando la
 *       primera (saludo TLS + sesión) de las siguientes (conexión reutilizada).
 *
 *   mobilink-access diagnostico telefonos <dispositivo>
 *       cuántos números tiene el grupo y en qué sección está (enmascarados).
 *
 *   mobilink-access diagnostico registro
 *       comprueba la cadena de huellas del registro de operaciones (líneas
 *       borradas, cambiadas o ilegibles). Sin red, no toca el router.
 *
 * Lee la misma configuración que el servicio (pasarela.env y secretos.env,
 * cargados por el lanzador `mobilink-access`). Funciona aunque el servicio
 * esté en SIMULACIÓN: así se comprueba el router real (TLS, latencia, lista)
 * antes de pasar el servicio a modo real. Nada de esto activa la salida.
 */

import dns from "node:dns";
import fs from "node:fs";
import net from "node:net";
import { analizarPem } from "../src/adapters/teltonika/certificado.ts";
import { enmascarar } from "../src/adapters/teltonika/telefonos.ts";
import { verificarCadena } from "../src/audit/auditoria.ts";
import { cerrarConexiones, enRedes } from "../src/adapters/teltonika/transporte.ts";
import { cargarConfig, credencialesDe, type Config } from "../src/config/config.ts";
import { prepararReal } from "../src/devices/dispositivos.ts";
import { comprobarSaludo } from "./fijar-certificado.ts";

export function percentil(valores: number[], p: number): number {
  if (!valores.length) return NaN;
  const o = [...valores].sort((a, b) => a - b);
  const i = Math.min(o.length - 1, Math.max(0, Math.ceil((p / 100) * o.length) - 1));
  return o[i]!;
}

function dispositivo(cfg: Config, clave: string | undefined) {
  const d = cfg.registro.dispositivos.find((x) => x.clave === clave);
  if (!d) {
    console.error(`Dispositivo desconocido. En el registro: ${cfg.registro.dispositivos.map((x) => x.clave).join(", ")}`);
    process.exit(2);
  }
  return d;
}

function config(cfg: Config): boolean {
  let ok = true;
  console.log(`Modo ${cfg.modo.toUpperCase()} · ${cfg.registro.dispositivos.length} dispositivos · ${cfg.registro.puertas.length} puertas`);
  console.log(`Redes permitidas por defecto: ${cfg.redesPermitidas.join(", ") || "(ninguna)"} · conexión libre ${cfg.conexionLibreMs} ms`);
  for (const d of cfg.registro.dispositivos) {
    console.log(`\n· ${d.clave} (${d.nombre}) · ${d.host}:${d.puerto} · etapa ${d.etapa ?? "laboratorio"} · grupo ${d.grupo.config}.${d.grupo.seccion} «${d.grupo.nombre}»`);
    try {
      const datos = analizarPem(fs.readFileSync(d.certificado, "utf8"));
      const huellaOk = datos.huella.replace(/:/g, "") === d.huellaSha256.replace(/[^0-9a-f]/gi, "").toUpperCase();
      console.log(`  certificado: ${d.certificado} · caduca ${datos.caduca} (${datos.diasRestantes} días) · ${datos.autofirmado ? "autofirmado" : datos.incluyeCa ? "con su CA" : "FALTA LA CA"} · huella ${huellaOk ? "coincide" : "NO COINCIDE"}`);
      if (!huellaOk || (!datos.autofirmado && !datos.incluyeCa)) ok = false;
    } catch (e) {
      console.log(`  certificado: NO SE PUEDE LEER ${d.certificado} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})`);
      ok = false;
    }
    try {
      credencialesDe(d.credenciales)();
      console.log(`  credenciales: ${d.credenciales} presente y con forma correcta`);
    } catch (e) {
      console.log(`  credenciales: ${(e as Error).message}`);
      ok = false;
    }
    const redes = d.redesPermitidas?.length ? d.redesPermitidas : cfg.redesPermitidas;
    console.log(`  redes permitidas: ${redes.join(", ") || "NINGUNA (no se comprueba a dónde resuelve el host)"}`);
    if (!redes.length) ok = false;
  }
  console.log(ok ? "\nConfiguración OK." : "\nHay problemas (arriba).");
  return ok;
}

async function main() {
  const [accion, clave, extra] = process.argv.slice(2);
  const cfg = cargarConfig();
  if (accion === "config") {
    const ok = config(cfg);
    // En simulación no se usan ni el certificado ni las credenciales: avisa, pero no impide arrancar ni actualizar.
    if (!ok && cfg.modo !== "real") console.log("(En SIMULACIÓN esto no impide arrancar; en modo real, sí.)");
    process.exitCode = ok || cfg.modo !== "real" ? 0 : 1;
    return;
  }
  if (accion === "registro") {
    const ficheros = fs.existsSync(cfg.carpetaDatos) ? fs.readdirSync(cfg.carpetaDatos).filter((f) => /^operaciones-\d{4}-\d{2}\.jsonl$/.test(f)).sort() : [];
    let ok = true;
    for (const f of ficheros) {
      const r = verificarCadena(`${cfg.carpetaDatos}/${f}`);
      const bien = r.rota === null && r.ilegibles === 0;
      if (!bien) ok = false;
      console.log(`${bien ? "OK   " : "FALLA"} ${f}: ${r.lineas} líneas${r.sinCadena ? ` (${r.sinCadena} de versiones sin cadena)` : ""}${r.ilegibles ? ` · ${r.ilegibles} ilegibles` : ""}${r.rota !== null ? ` · cadena rota en la línea ${r.rota}` : ""}`);
    }
    if (!ficheros.length) console.log("No hay registros de operaciones todavía.");
    process.exitCode = ok ? 0 : 1;
    return;
  }
  if (cfg.modo !== "real") {
    // El servicio sigue en SIMULACIÓN; estas comprobaciones son de SÓLO LECTURA y
    // hablan con el router real desde esta herramienta, no desde el servicio.
    console.log("Pasarela en SIMULACIÓN: esta comprobación (sólo lectura) habla con el router REAL por la VPN.");
  }
  const d = dispositivo(cfg, clave);
  if (accion === "tls") {
    // Antes del saludo, el destino tiene que estar en la VPN (como en el servicio).
    const redes = d.redesPermitidas?.length ? d.redesPermitidas : cfg.redesPermitidas;
    const ip = net.isIP(d.host) ? d.host : (await dns.promises.lookup(d.host, { family: 4 })).address;
    if (!redes.length || !enRedes(ip, redes)) {
      console.log(`FALLA (DESTINO_NO_PERMITIDO): ${d.host} → ${ip}, fuera de las redes permitidas (${redes.join(", ") || "ninguna"}).`);
      process.exitCode = 1;
      return;
    }
    console.log(`${d.host} → ${ip} (dentro de ${redes.join(", ")})`);
    const r = await comprobarSaludo(d.host, d.puerto, fs.readFileSync(d.certificado, "utf8"), d.huellaSha256);
    console.log(r.ok ? `OK · ${r.protocolo} · ${r.cifrado} · saludo en ${r.saludoMs} ms` : `FALLA (${r.codigo}): ${r.mensaje}`);
    process.exitCode = r.ok ? 0 : 1;
    return;
  }
  const { rut, avisos } = prepararReal(cfg, d);
  for (const a of avisos) console.log(`AVISO: ${a}`);
  if (accion === "latencia") {
    const veces = Math.min(Math.max(Number(extra ?? 10) || 10, 2), 50);
    const tiempos: number[] = [];
    const reutilizadas: number[] = [];
    const nuevas: number[] = [];
    let fallos = 0;
    for (let i = 0; i < veces; i++) {
      const e = await rut.estado();
      if (!e.online || e.codigo) {
        fallos++;
        console.log(`  #${i + 1}: FALLA ${e.codigo ?? ""} ${e.mensaje ?? ""}`);
      } else {
        tiempos.push(e.latenciaMs);
        if (i > 0) (e.conexionReutilizada ? reutilizadas : nuevas).push(e.latenciaMs);
      }
      await new Promise((ok) => setTimeout(ok, 300));
    }
    cerrarConexiones();
    if (!tiempos.length) {
      console.log("Ninguna consulta ha ido bien.");
      process.exitCode = 1;
      return;
    }
    const [primera, ...resto] = tiempos;
    console.log(`Estado de la salida, ${veces} consultas (sin activarla):`);
    console.log(`  primera (saludo TLS + sesión): ${primera} ms`);
    if (resto.length) console.log(`  siguientes: mín ${Math.min(...resto)} · mediana ${percentil(resto, 50)} · p95 ${percentil(resto, 95)} · máx ${Math.max(...resto)} ms`);
    // INC-08: si las «siguientes» no reutilizan la conexión, cada una paga un saludo TLS completo (2 viajes más).
    console.log(`  siguientes con conexión TLS REUTILIZADA: ${reutilizadas.length}${reutilizadas.length ? ` (mediana ${percentil(reutilizadas, 50)} ms)` : ""} · con conexión NUEVA: ${nuevas.length}${nuevas.length ? ` (mediana ${percentil(nuevas, 50)} ms)` : ""}`);
    if (nuevas.length > reutilizadas.length) console.log("  AVISO: la mayoría de consultas abren conexión nueva (el router no la mantiene o PASARELA_CONEXION_LIBRE_MS=0). Ver LATENCIA.md.");
    console.log(`  fallos: ${fallos}`);
    console.log("Una apertura cuesta como una consulta «siguiente» con la sesión abierta, o como la primera si lleva un rato parada.");
    return;
  }
  if (accion === "telefonos") {
    const lista = await rut.telefonos();
    cerrarConexiones();
    console.log(`Grupo «${d.grupo.nombre}»: ${lista.length} números: ${lista.map(enmascarar).join(", ")}`);
    return;
  }
  console.error("Uso: diagnostico.ts config | registro | tls <dispositivo> | latencia <dispositivo> [veces] | telefonos <dispositivo>");
  process.exitCode = 2;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`Error: ${(e as Error).message}`);
    process.exit(1);
  });
}
