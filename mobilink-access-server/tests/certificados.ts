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
