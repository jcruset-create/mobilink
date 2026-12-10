/**
 * Certificado de un router: huella para el registro y comprobación del
 * saludo TLS VERIFICADO. Nunca conecta sin verificar.
 *
 *   # 1. Huella y datos de un PEM que ya tienes (descargado del router por la
 *   #    VPN, p. ej. /etc/mobilink/certs/rut241-puerta01.pem):
 *   mobilink-access fijar-certificado huella /etc/mobilink/certs/rut241-puerta01.pem
 *
 *   # 2. Comprobar que la pasarela (Node) se fía de él contra el router real:
 *   mobilink-access fijar-certificado comprobar <host> 443 /etc/mobilink/certs/rut241-puerta01.pem [huella]
 *
 * `comprobar` abre una conexión TLS con el PEM como única CA de confianza
 * (`rejectUnauthorized: true`) y la huella fijada, mide el saludo y la cierra
 * SIN mandar ninguna petición HTTP ni ninguna credencial. Si Node no puede
 * verificar la cadena (certificado firmado por una CA que no está en el PEM),
 * lo dice y explica cómo arreglarlo: añadir la CA al PEM. curl puede aceptar
 * sólo la hoja («partial chain»); Node no, y no se le obliga.
 *
 * Cómo obtener el certificado la primera vez, sin desactivar nada: desde la
 * web del router (System → Administration → Certificates) por la VPN, o con
 * `openssl s_client -connect <host>:443 -showcerts </dev/null`, y comparar la
 * huella con la que enseña el router antes de darla por buena.
 */

import fs from "node:fs";
import tls from "node:tls";
import { explicarCertificado, normalizarHuella } from "../src/adapters/teltonika/transporte.ts";
import { analizarPem, type DatosPem } from "../src/adapters/teltonika/certificado.ts";

export { analizarPem };

export type ResultadoSaludo = { ok: true; protocolo: string | null; cifrado: string; saludoMs: number } | { ok: false; codigo: string; mensaje: string };

/** Saludo TLS verificado (cadena + huella). No manda ningún byte de aplicación. */
export function comprobarSaludo(host: string, puerto: number, pem: string, huella: string, tiempoMs = 8_000): Promise<ResultadoSaludo> {
  const esperada = normalizarHuella(huella);
  return new Promise((ok) => {
    const t0 = Date.now();
    const s = tls.connect({
      host,
      port: puerto,
      ca: pem,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      checkServerIdentity: (_h, cert) =>
        normalizarHuella(cert.fingerprint256 ?? "") !== esperada ? Object.assign(new Error("La huella del certificado del router no coincide con la fijada"), { code: "HUELLA_DISTINTA" }) : undefined,
    });
    s.setTimeout(tiempoMs, () => s.destroy(Object.assign(new Error(`Sin respuesta de ${host}:${puerto} en ${tiempoMs} ms (¿VPN conectada?).`), { code: "SIN_RESPUESTA" })));
    s.once("secureConnect", () => {
      const r: ResultadoSaludo = { ok: true, protocolo: s.getProtocol(), cifrado: s.getCipher().name, saludoMs: Date.now() - t0 };
      s.end();
      ok(r);
    });
    s.once("error", (e: NodeJS.ErrnoException) => {
      const tlsErr = /CERT|HUELLA|UNABLE_TO|SELF_SIGNED|DEPTH_ZERO/.test(`${e.code ?? ""}`) || /certificate|huella/i.test(e.message);
      ok({ ok: false, codigo: e.code ?? "ERROR", mensaje: tlsErr ? explicarCertificado(e) : e.message });
    });
  });
}

function imprimirPem(fichero: string): DatosPem {
  const d = analizarPem(fs.readFileSync(fichero, "utf8"));
  console.log(`Certificado ${fichero}`);
  console.log(`  Sujeto:        ${d.sujeto}`);
  console.log(`  Emisor:        ${d.emisor}`);
  console.log(`  Válido:        ${d.desde} → ${d.caduca} (${d.diasRestantes} días)`);
  console.log(`  SHA-256:       ${d.huella}`);
  console.log(`  En el fichero: ${d.certificados} certificado(s); ${d.autofirmado ? "autofirmado (basta él solo)" : d.incluyeCa ? "firmado por una CA que también está en el fichero" : "FIRMADO POR UNA CA QUE NO ESTÁ EN EL FICHERO"}`);
  if (!d.autofirmado && !d.incluyeCa) {
    console.log("");
    console.log("  Node no podrá verificar la cadena con sólo este certificado. Añade al final del");
    console.log("  fichero el certificado de la CA del router (System → Administration → Certificates,");
    console.log("  o el último de «openssl s_client -showcerts»), comprobando su huella.");
  }
  if (d.diasRestantes < 30) console.log(`  AVISO: caduca en ${d.diasRestantes} días.`);
  return d;
}

async function main() {
  const [accion, ...args] = process.argv.slice(2);
  if (accion === "huella" && args[0]) {
    const d = imprimirPem(args[0]);
    console.log("");
    console.log(`En el registro: "certificado": "${args[0]}", "huellaSha256": "${d.huella}"`);
    return;
  }
  if (accion === "comprobar" && args[0] && args[1] && args[2]) {
    const [host, puerto, fichero, huellaDada] = args;
    const d = imprimirPem(fichero);
    const huella = huellaDada ?? d.huella;
    console.log("");
    console.log(`Saludo TLS verificado con ${host}:${puerto} (sin mandar ninguna petición)…`);
    const r = await comprobarSaludo(host, Number(puerto), fs.readFileSync(fichero, "utf8"), huella);
    if (r.ok) {
      console.log(`  OK · ${r.protocolo} · ${r.cifrado} · saludo en ${r.saludoMs} ms`);
      return;
    }
    console.log(`  FALLA (${r.codigo}): ${r.mensaje}`);
    process.exitCode = 1;
    return;
  }
  console.error("Uso:\n  fijar-certificado.ts huella <fichero.pem>\n  fijar-certificado.ts comprobar <host> <puerto> <fichero.pem> [huella]");
  process.exitCode = 2;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`Error: ${(e as Error).message}`);
    process.exit(1);
  });
}
