#!/usr/bin/env node
/**
 * Alta móvil y WhatsApp · simulador de WhatsApp ENTRANTE para local y staging.
 *
 * Manda al webhook `/api/whatsapp/inbound` lo mismo que mandaría Twilio,
 * firmado con un token FICTICIO (el mismo `TWILIO_AUTH_TOKEN` ficticio que
 * tenga el servidor de pruebas). No llama a Twilio ni envía nada a nadie.
 *
 *   node scripts/alta-movil/simular-whatsapp.mjs --url http://localhost:4100 \
 *        --token token-ficticio --desde +34611000001 <tipo> [datos]
 *
 * Tipos:
 *   texto "Pinchazo en la A-2, matrícula 1234ABC"
 *   reenviado "texto que viene de otro"     (Forwarded=true)
 *   ubicacion 40.5123 -3.4012 "A-2 km 30"   (ubicación nativa de WhatsApp)
 *   foto [url]                              (adjunto image/jpeg)
 *   documento [url]                         (adjunto application/pdf)
 *   verificar 123456                        («MOBILINK VERIFICAR 123456»)
 *
 * Se niega a mandar a producción (app.mobilink.es, sea-tarragona.onrender.com).
 */
import { createHmac, randomBytes } from "node:crypto";

const args = process.argv.slice(2);
const opt = (n, def) => {
  const i = args.indexOf(`--${n}`);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const base = String(opt("url", "http://localhost:4100")).replace(/\/+$/, "");
const firmarComo = String(opt("firmar-como", base)).replace(/\/+$/, "");
const token = opt("token", process.env.TWILIO_AUTH_TOKEN_FICTICIO ?? "");
const desde = opt("desde", "+34611000001");
const [tipo, ...datos] = args;

const PRODUCCION = /(^|\.)mobilink\.es$|sea-tarragona\.onrender\.com$/i;
if (PRODUCCION.test(new URL(base).hostname) || PRODUCCION.test(new URL(firmarComo).hostname)) {
  console.error("No: este simulador no manda nada a producción.");
  process.exit(1);
}
if (!token) {
  console.error("Falta --token (el TWILIO_AUTH_TOKEN ficticio del servidor de pruebas).");
  process.exit(1);
}

const sid = () => `SM${randomBytes(16).toString("hex")}`;
const p = { MessageSid: sid(), AccountSid: "ACficticio00000000000000000000000", From: `whatsapp:${desde}`, To: "whatsapp:+34600000000", NumMedia: "0" };
switch (tipo) {
  case "texto": p.Body = datos.join(" "); break;
  case "reenviado": p.Body = datos.join(" "); p.Forwarded = "true"; break;
  case "ubicacion": p.Latitude = datos[0]; p.Longitude = datos[1]; if (datos[2]) p.Address = datos[2]; break;
  case "foto": p.NumMedia = "1"; p.MediaContentType0 = "image/jpeg"; p.MediaUrl0 = datos[0] ?? `https://api.twilio.com/2010-04-01/Accounts/ACficticio/Messages/${p.MessageSid}/Media/ME1`; break;
  case "documento": p.NumMedia = "1"; p.MediaContentType0 = "application/pdf"; p.MediaUrl0 = datos[0] ?? `https://api.twilio.com/2010-04-01/Accounts/ACficticio/Messages/${p.MessageSid}/Media/ME1`; break;
  case "verificar": p.Body = `MOBILINK VERIFICAR ${datos[0] ?? ""}`.trim(); break;
  default:
    console.error("Tipo desconocido. Usa: texto | reenviado | ubicacion | foto | documento | verificar");
    process.exit(1);
}

// Firma de Twilio: HMAC-SHA1 de la URL + cada parámetro (ordenados) nombre+valor, en base64.
const url = `${firmarComo}/api/whatsapp/inbound`;
const firma = createHmac("sha1", token)
  .update(url + Object.keys(p).sort().map((k) => k + p[k]).join(""))
  .digest("base64");

const r = await fetch(`${base}/api/whatsapp/inbound`, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": firma },
  body: new URLSearchParams(p).toString(),
});
console.log(`${tipo} ${p.MessageSid} → HTTP ${r.status}`);
if (!r.ok) process.exit(1);
