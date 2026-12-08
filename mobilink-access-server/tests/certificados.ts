/**
 * Certificados autofirmados SÓLO para las pruebas, generados al vuelo con
 * openssl (como el del RUT241: CN «Teltonika», sin la IP, CA:FALSE). No se
 * guarda ninguna clave privada en el repositorio.
 */

import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type ParCertificado = { clave: string; certificado: string; huella: string };

const cache = new Map<string, ParCertificado>();

export function certificadoDePrueba(nombre: string): ParCertificado {
  const hit = cache.get(nombre);
  if (hit) return hit;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mobilink-cert-"));
  const clave = path.join(dir, "k.pem");
  const cert = path.join(dir, "c.pem");
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", clave, "-out", cert, "-days", "2", "-subj", `/CN=Teltonika/O=${nombre}`, "-addext", "basicConstraints=critical,CA:FALSE"],
    { stdio: "ignore" }
  );
  const par = { clave: fs.readFileSync(clave, "utf8"), certificado: fs.readFileSync(cert, "utf8"), huella: new X509Certificate(fs.readFileSync(cert)).fingerprint256 };
  fs.rmSync(dir, { recursive: true, force: true });
  cache.set(nombre, par);
  return par;
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export type CadenaCertificado = ParCertificado & { ca: string };

/**
 * Un certificado de router FIRMADO por una CA (no autofirmado), para probar
 * que con sólo la hoja no se conecta (Node no acepta cadena parcial) y con
 * hoja + CA sí.
 */
export function certificadoConCa(nombre: string): CadenaCertificado {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mobilink-ca-"));
  const f = (n: string) => path.join(dir, n);
  const o = { stdio: "ignore" as const };
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", f("ca.key"), "-out", f("ca.pem"), "-days", "2", "-subj", `/CN=CA ${nombre}`, "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign"], o);
  execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", f("k.pem"), "-out", f("c.csr"), "-subj", `/CN=Teltonika/O=${nombre}`], o);
  fs.writeFileSync(f("ext.cnf"), "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n");
  execFileSync("openssl", ["x509", "-req", "-in", f("c.csr"), "-CA", f("ca.pem"), "-CAkey", f("ca.key"), "-CAcreateserial", "-out", f("c.pem"), "-days", "2", "-extfile", f("ext.cnf")], o);
  const certificado = fs.readFileSync(f("c.pem"), "utf8");
  const par = { clave: fs.readFileSync(f("k.pem"), "utf8"), certificado, huella: new X509Certificate(certificado).fingerprint256, ca: fs.readFileSync(f("ca.pem"), "utf8") };
  fs.rmSync(dir, { recursive: true, force: true });
  return par;
}
