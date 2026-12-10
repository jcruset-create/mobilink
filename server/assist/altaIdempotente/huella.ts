/**
 * Alta idempotente · huella del cuerpo.
 *
 * Con la misma clave y la misma huella, la petición es un reintento y se
 * devuelve la asistencia ya creada. Con la misma clave y otra huella, alguien
 * ha cambiado los datos después de un envío cuyo resultado no supo: se
 * responde 409 con la asistencia que sí se creó, para que la corrija editando
 * en vez de crear una segunda.
 *
 * El orden de los campos y los espacios sobrantes no cuentan.
 */

import { createHash } from "node:crypto";

function normalizar(v: unknown): unknown {
  if (typeof v === "string") return v.replace(/\s+/g, " ").trim();
  if (Array.isArray(v)) return v.map(normalizar);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const x = normalizar((v as Record<string, unknown>)[k]);
      // Un campo vacío y uno ausente son lo mismo para el alta.
      if (x === undefined || x === null || x === "") continue;
      out[k] = x;
    }
    return out;
  }
  return v;
}

export function huellaDelAlta(cuerpo: unknown): string {
  return createHash("sha256").update(JSON.stringify(normalizar(cuerpo ?? {}))).digest("hex");
}
