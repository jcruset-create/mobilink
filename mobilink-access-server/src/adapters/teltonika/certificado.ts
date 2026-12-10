/**
 * Lectura de un PEM de router (sin red): huella de la hoja, si es autofirmado
 * y si el fichero trae la CA que lo firma. Lo usan el arranque (para avisar
 * antes de fallar) y scripts/fijar-certificado.ts.
 */

import { X509Certificate } from "node:crypto";

export type DatosPem = {
  certificados: number;
  huella: string;
  sujeto: string;
  emisor: string;
  desde: string;
  caduca: string;
  autofirmado: boolean;
  /** ¿Está en el PEM la CA que firma la hoja? (sólo tiene sentido si no es autofirmado) */
  incluyeCa: boolean;
  diasRestantes: number;
};

export function trozosPem(pem: string): string[] {
  return pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
}

export function analizarPem(pem: string, ahora = Date.now()): DatosPem {
  const trozos = trozosPem(pem);
  if (!trozos.length) throw new Error("El fichero no contiene ningún certificado PEM.");
  const hoja = new X509Certificate(trozos[0]!);
  const resto = trozos.slice(1).map((t) => new X509Certificate(t));
  const autofirmado = hoja.checkIssued(hoja) && hoja.verify(hoja.publicKey);
  const incluyeCa = resto.some((ca) => hoja.checkIssued(ca) && hoja.verify(ca.publicKey));
  return {
    certificados: trozos.length,
    huella: hoja.fingerprint256,
    sujeto: hoja.subject.replace(/\n/g, ", "),
    emisor: hoja.issuer.replace(/\n/g, ", "),
    desde: hoja.validFrom,
    caduca: hoja.validTo,
    autofirmado,
    incluyeCa,
    diasRestantes: Math.floor((new Date(hoja.validTo).getTime() - ahora) / 86_400_000),
  };
}

