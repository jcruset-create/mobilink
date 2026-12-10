/**
 * Captura WhatsApp v2 · quién es quién.
 *
 * La v2 exige SESIÓN PERSONAL: con la contraseña compartida del panel todos
 * serían la misma persona y no habría forma de separar los borradores, las
 * capturas ni los teléfonos de cada uno. Sin sesión personal, 403.
 *
 * El ámbito es el taller del usuario (o «sin_taller»), igual que en A2: la
 * identidad de un borrador es la misma que la de su clave de alta.
 *
 * Supervisor: un usuario con «esAdmin» (administrador del panel o
 * superadministrador). Puede CONSULTAR en solo lectura los borradores y
 * capturas de SU ámbito; cada consulta queda registrada. No puede
 * modificarlos ni quedárselos.
 */

import type { Identidad } from "../altaIdempotente/identidad.ts";

export type UsuarioDelPanel = { userId: string; username?: string | null; tallerId: number | null; esAdmin?: boolean };

export type Operador = Identidad & { nombre: string; esSupervisor: boolean };

export function operadorDe(u: UsuarioDelPanel | null | undefined): Operador | null {
  if (!u?.userId) return null;
  return {
    usuario: `usuario:${u.userId}`,
    ambito: u.tallerId != null ? `taller:${u.tallerId}` : "sin_taller",
    nombre: String(u.username ?? "").slice(0, 80) || "operador",
    esSupervisor: u.esAdmin === true,
  };
}
