/**
 * Llamar a la pasarela con una petición firmada (para probar desde el VPS).
 *
 *   PASARELA_URL=http://127.0.0.1:8787 PASARELA_SECRETO=… \
 *     node --experimental-strip-types scripts/llamar-pasarela.ts GET /devices
 *
 *   … GET  /devices/reus-puerta-01/status
 *   … GET  /devices/reus-puerta-01/phones
 *   … POST /doors/reus-principal/open
 *
 * Con  --idem <clave>  se manda esa Idempotency-Key (para comprobar que la
 * misma orden repetida NO llega dos veces al router: la segunda contesta
 * «repetida: true»). Sin ella, una clave nueva en cada llamada.
 *
 * Abrir una puerta en modo REAL exige añadir  --abrir-de-verdad : un error al
 * teclear no puede activar una cerradura. El secreto se lee del entorno, no de
 * la línea de órdenes (no queda en el historial).
 */

import { randomUUID } from "node:crypto";
import { cabecerasFirmadas } from "../src/security/firma.ts";

const [metodo = "GET", ruta = "/health", ...resto] = process.argv.slice(2);
const deVerdad = resto.includes("--abrir-de-verdad");
const cuerpoTexto = resto.find((a) => a.startsWith("{"));
const url = process.env.PASARELA_URL ?? "http://127.0.0.1:8787";
const secreto = process.env.PASARELA_SECRETO;
if (!secreto) {
  console.error("Falta PASARELA_SECRETO en el entorno.");
  process.exit(2);
}

const salud = (await (await fetch(`${url}/health`)).json()) as { modo?: string };
console.log(`Pasarela en modo ${String(salud.modo).toUpperCase()}`);
const esApertura = /\/open$/.test(ruta);
if (esApertura && salud.modo === "real" && !deVerdad) {
  console.error("Modo REAL: esto activaría la cerradura. Repite con --abrir-de-verdad si es lo que quieres.");
  process.exit(3);
}
const cuerpo = cuerpoTexto ?? (esApertura ? JSON.stringify({ caducaEn: Date.now() + 10_000, solicitante: { tipo: "pasarela", id: "linea-de-ordenes" } }) : "");
const cab: Record<string, string> = { ...cabecerasFirmadas(secreto, metodo, ruta, cuerpo, randomUUID()) };
if (cuerpo) cab["Content-Type"] = "application/json";
const iIdem = resto.indexOf("--idem");
const idem = iIdem >= 0 ? resto[iIdem + 1] : undefined;
if (iIdem >= 0 && !/^[A-Za-z0-9_-]{8,100}$/.test(idem ?? "")) {
  console.error("--idem necesita una clave de 8 a 100 caracteres (letras, cifras, _ y -).");
  process.exit(2);
}
if (metodo !== "GET") cab["Idempotency-Key"] = idem ?? randomUUID();
const r = await fetch(`${url}${ruta}`, { method: metodo, headers: cab, body: cuerpo || undefined });
console.log(`HTTP ${r.status}`);
console.log(JSON.stringify(await r.json(), null, 2));
