/**
 * Captura WhatsApp v2 · de un webhook de Twilio a una fila de
 * `whatsapp_capture_messages` (lógica pura).
 *
 * Diferencia con la v1: el TEXTO ORIGINAL SE CONSERVA SIEMPRE. Si un texto
 * trae coordenadas, se añaden; el texto no se borra.
 */

/**
 * Coordenadas escritas en un texto: «40.4168, -3.7038» o un enlace de mapas
 * con «@lat,lng», «q=lat,lng» o «ll=lat,lng». Lector mínimo a propósito: el
 * completo (grados-minutos-segundos, enlaces cortos) es el de C1
 * (`src/modules/ubicacionPegada.ts`), que aún no está en `main`; cuando entre,
 * esto pasa a usarlo. Las coordenadas leídas aquí solo sirven de respaldo para
 * aceptar las que proponga la IA; el texto original se guarda igual.
 */
export function coordenadasEnTexto(texto: string): { lat: number; lng: number } | null {
  const patrones = [
    /[@=](-?\d{1,2}\.\d{3,}),\s*(-?\d{1,3}\.\d{3,})/,
    /(?:^|[\s(:])(-?\d{1,2}\.\d{3,})\s*[,;]\s*(-?\d{1,3}\.\d{3,})(?=$|[\s)])/m,
  ];
  for (const re of patrones) {
    const m = texto.match(re);
    if (!m) continue;
    const lat = Number(m[1]), lng = Number(m[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)) return { lat, lng };
  }
  return null;
}

export type Payload = Record<string, unknown>;

export function tipoDeMensaje(body: Payload): "text" | "location" | "contact" | "image" | "video" | "audio" | "document" {
  const numMedia = Number(body.NumMedia ?? 0);
  if (body.Latitude) return "location";
  if (String(body.Body ?? "").startsWith("BEGIN:VCARD")) return "contact";
  if (numMedia > 0) {
    const ct = String(body.MediaContentType0 ?? "");
    if (ct.startsWith("image/")) return "image";
    if (ct.startsWith("video/")) return "video";
    if (ct.startsWith("audio/")) return "audio";
    if (ct.includes("vcard")) return "contact";
    return "document";
  }
  return "text";
}

export function leerVCard(texto: string): { nombre: string | null; telefono: string | null } {
  const fn = texto.match(/^FN[^:]*:(.+)$/m);
  const tel = texto.match(/^TEL[^:]*:([+\d\s\-()]+)$/m);
  return { nombre: fn ? fn[1].trim().slice(0, 120) : null, telefono: tel ? tel[1].replace(/\s+/g, "").trim().slice(0, 25) : null };
}

export type FilaMensaje = {
  message_type: string;
  text_content: string | null;
  media_url: string | null;
  latitude: number | null;
  longitude: number | null;
  address: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  transcript_status: string;
};

export function filaDeMensaje(p: Payload): FilaMensaje {
  const tipo = tipoDeMensaje(p);
  const cuerpo = p.Body != null ? String(p.Body).slice(0, 8000) : null;
  let lat = p.Latitude != null && p.Latitude !== "" ? Number(p.Latitude) : null;
  let lng = p.Longitude != null && p.Longitude !== "" ? Number(p.Longitude) : null;
  if (!Number.isFinite(lat as number) || !Number.isFinite(lng as number)) { lat = null; lng = null; }
  if (tipo === "text" && cuerpo && lat == null) {
    const u = coordenadasEnTexto(cuerpo);
    if (u) { lat = u.lat; lng = u.lng; }
  }
  const vcard = tipo === "contact" && cuerpo?.startsWith("BEGIN:VCARD") ? leerVCard(cuerpo) : { nombre: null, telefono: null };
  return {
    message_type: tipo,
    text_content: tipo === "location" ? (cuerpo || null) : cuerpo,
    media_url: p.MediaUrl0 ? String(p.MediaUrl0) : null,
    latitude: lat,
    longitude: lng,
    address: p.Address ? String(p.Address).slice(0, 300) : p.Label ? String(p.Label).slice(0, 300) : null,
    contact_name: vcard.nombre,
    contact_phone: vcard.telefono,
    transcript_status: tipo === "audio" ? "pending" : "none",
  };
}

/** ¿Lo marcó WhatsApp como reenviado? (Twilio manda `Forwarded=true`.) */
export function esReenviado(p: Payload): boolean {
  return String(p.Forwarded ?? "").toLowerCase() === "true" || String(p.FrequentlyForwarded ?? "").toLowerCase() === "true";
}
