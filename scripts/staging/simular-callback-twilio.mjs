#!/usr/bin/env node
/**
 * Simula en STAGING los callbacks de estado de Twilio, firmados y sin firmar,
 * para probar el PR #870 sin Twilio y sin mandar ningún mensaje.
 *
 *   STAGING_TWILIO_TOKEN=<el TWILIO_AUTH_TOKEN DE PRUEBAS del servicio de staging> \
 *   node scripts/staging/simular-callback-twilio.mjs https://mobilink-staging.onrender.com
 *
 * El token es el de PRUEBAS del servicio de staging, nunca el de producción
 * (el script se niega si la URL es de producción). Manda cinco callbacks a cada
 * una de las dos rutas e imprime qué contestó el servidor:
 *
 *   firmado bien                       → 200 en los dos modos
 *   sin firma / firma inventada /
 *   cuerpo cambiado / otro token       → 200 en «registrar» (se procesa y se anota),
 *                                        403 en «exigir» (se rechaza)
 *
 * El SID es inventado (`SMstaging…`): no coincide con ningún mensaje.
 */

import twilio from "twilio";

const base = String(process.argv[2] ?? "").replace(/\/+$/, "");
const token = process.env.STAGING_TWILIO_TOKEN ?? "";
if (!(/^https:\/\//.test(base) || /^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(base)) || !token) {
  console.error("Uso: STAGING_TWILIO_TOKEN=… node scripts/staging/simular-callback-twilio.mjs https://<staging>");
  process.exit(2);
}
if (/sea-tarragona\.onrender\.com|mobilink-solutions\.com|app\.mobilink\.es/.test(base)) {
  console.error("⛔ Eso es producción. Este script solo se usa contra staging.");
  process.exit(1);
}

const RUTAS = ["/api/whatsapp/status", "/api/administracion/whatsapp-status"];
const sid = `SMstaging${Date.now().toString(36)}`;
const cuerpo = { MessageSid: sid, MessageStatus: "delivered", AccountSid: "ACstaging" };

async function mandar(ruta, firma, datos) {
  const r = await fetch(`${base}${ruta}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...(firma ? { "X-Twilio-Signature": firma } : {}) },
    body: new URLSearchParams(datos).toString(),
  });
  return r.status;
}

for (const ruta of RUTAS) {
  const url = `${base}${ruta}`;
  const casos = [
    ["firmado bien", twilio.getExpectedTwilioSignature(token, url, cuerpo), cuerpo],
    ["sin firma", null, cuerpo],
    ["firma inventada", "AAAAAAAAAAAAAAAAAAAAAAAAAAA=", cuerpo],
    ["cuerpo cambiado", twilio.getExpectedTwilioSignature(token, url, cuerpo), { ...cuerpo, MessageStatus: "read" }],
    ["otro token", twilio.getExpectedTwilioSignature(`${token}-otro`, url, cuerpo), cuerpo],
  ];
  for (const [nombre, firma, datos] of casos) {
    console.log(`${ruta.padEnd(38)} ${nombre.padEnd(16)} → HTTP ${await mandar(ruta, firma, datos)}`);
  }
}
console.log(`\nEn los logs de Render: «[Twilio] … firma ausente o inválida» por cada inválida, con SID …${sid.slice(-6)}.`);
