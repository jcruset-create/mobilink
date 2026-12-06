/**
 * Fija el certificado de un router: lo descarga, enseña su huella SHA-256 y lo
 * guarda para que la pasarela lo exija en cada conexión.
 *
 *   node --experimental-strip-types scripts/fijar-certificado.ts 192.168.255.6 443 \
 *        /etc/mobilink-access/certificados/reus-puerta-01.pem
 *
 * Qué hace y qué NO hace:
 *   · abre una conexión TLS SOLO para leer el certificado y la cierra: no
 *     manda ninguna petición HTTP ni ninguna credencial;
 *   · enseña la huella para COMPARARLA A MANO con la que muestra el router en
 *     su web (por la VPN) antes de darla por buena. Si no coincide, alguien
 *     está en medio: no se usa;
 *   · guarda el PEM con permisos 0644 (es público) y escribe la huella que
 *     hay que poner en «huellaSha256» del registro.
 *
 * Es la única vez que se conecta sin verificar, y por eso no envía nada.
 */

import fs from "node:fs";
import path from "node:path";
import tls from "node:tls";
import { X509Certificate } from "node:crypto";

export function leerCertificado(host: string, puerto: number, tiempoMs = 8_000): Promise<{ pem: string; huella: string; sujeto: string; caduca: string }> {
  return new Promise((ok, mal) => {
    // Sin verificar SOLO aquí, para LEER el certificado; la conexión se cierra sin mandar datos.
    const s = tls.connect({ host, port: puerto, rejectUnauthorized: false, servername: undefined }, () => {
      const der = s.getPeerCertificate(true)?.raw;
      s.destroy();
      if (!der) return mal(new Error("El router no ha enseñado ningún certificado."));
      const x = new X509Certificate(der);
      ok({ pem: x.toString(), huella: x.fingerprint256, sujeto: x.subject.replace(/\n/g, ", "), caduca: x.validTo });
    });
    s.setTimeout(tiempoMs, () => s.destroy(new Error(`Sin respuesta de ${host}:${puerto} en ${tiempoMs} ms (¿VPN conectada?).`)));
    s.on("error", mal);
  });
}

async function main() {
  const [host, puertoTexto, destino] = process.argv.slice(2);
  if (!host || !puertoTexto || !destino) {
    console.error("Uso: fijar-certificado.ts <ip-vpn> <puerto> <fichero.pem>");
    process.exit(2);
  }
  const c = await leerCertificado(host, Number(puertoTexto));
  console.log(`Router ${host}:${puertoTexto}`);
  console.log(`  Sujeto:   ${c.sujeto}`);
  console.log(`  Caduca:   ${c.caduca}`);
  console.log(`  SHA-256:  ${c.huella}`);
  console.log("");
  console.log("Compara esta huella con la del certificado en la web del router ANTES de usarla.");
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, c.pem, { mode: 0o644 });
  console.log(`Guardado en ${destino}. En el registro: "certificado": "${destino}", "huellaSha256": "${c.huella}"`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`No se pudo leer el certificado: ${(e as Error).message}`);
    process.exit(1);
  });
}
