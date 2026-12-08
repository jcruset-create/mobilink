/**
 * Identificador de UNA pulsación de «Abrir». Se genera al pulsar y se reutiliza
 * en los reintentos de esa misma pulsación (p. ej. si se cortó la red): el
 * servidor lo guarda con la apertura y, si le llega otra vez, devuelve el
 * resultado de la primera sin mandar una segunda orden al equipo.
 */
export function nuevoIdPeticion(): string {
  const c: Crypto = globalThis.crypto;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  // Fuera de HTTPS no hay randomUUID: UUID v4 con getRandomValues.
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  let h = "";
  for (let i = 0; i < b.length; i++) h += b[i].toString(16).padStart(2, "0");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
