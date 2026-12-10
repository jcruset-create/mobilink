/**
 * Alta idempotente · a quién pertenece una clave.
 *
 * La clave va SIEMPRE ligada a quien la usa: la misma clave enviada por otra
 * persona es otra clave, y nunca devuelve la asistencia de la primera.
 *
 *   · Sesión unificada (Supabase): `usuario:<userId>`, con su taller como
 *     ámbito si lo tiene.
 *   · Contraseña compartida del panel (`x-admin-token`, modo antiguo):
 *     `credencial:<sha-256 de la contraseña>`. Quien comparte contraseña
 *     comparte identidad, que es lo que ya hace hoy el panel con ella. Las
 *     claves son aleatorias (UUID), así que no se adivinan.
 *   · Sin ninguna de las dos: sin identidad. El alta sigue como siempre, sin
 *     idempotencia; no se puede ligar la clave a nadie.
 */

import { createHash } from "node:crypto";

export type Identidad = { usuario: string; ambito: string };

export async function identidadDelAlta(
  cabeceras: { adminToken: unknown },
  usuarioDelPanel: () => Promise<{ userId: string; tallerId: number | null } | null>,
): Promise<Identidad | null> {
  const u = await usuarioDelPanel().catch(() => null);
  if (u?.userId) {
    return { usuario: `usuario:${u.userId}`, ambito: u.tallerId != null ? `taller:${u.tallerId}` : "sin_taller" };
  }
  let token = String(cabeceras.adminToken ?? "");
  try { token = decodeURIComponent(token); } catch { /* tal cual */ }
  if (token) {
    return { usuario: `credencial:${createHash("sha256").update(token).digest("hex").slice(0, 32)}`, ambito: "panel" };
  }
  return null;
}
