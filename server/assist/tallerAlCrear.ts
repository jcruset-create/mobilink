/**
 * De qué taller es una asistencia recién creada desde el panel.
 *
 * ── El problema ─────────────────────────────────────────────────────────────
 *
 * `POST /api/roadside-assistances` no escribía nunca `tallerId`. La lista del
 * panel filtra por taller a quien tiene uno fijo (`assist_panel_users`), así
 * que ese usuario creaba una asistencia y dejaba de verla en el mismo momento.
 *
 * ── La regla, y por qué es la única inequívoca ──────────────────────────────
 *
 *   · Usuario con taller fijo y que no es administrador → su taller. Es el
 *     único taller en el que puede trabajar; cualquier otro valor la haría
 *     invisible para quien la acaba de crear.
 *   · Administrador, superadministrador o acceso con el token del panel → nada.
 *     Trabajan con todos los talleres y no hay de dónde saber cuál quieren:
 *     no se adivina.
 *
 * No se usa el técnico ni la furgoneta asignados: un taller puede prestar una
 * furgoneta o un técnico a otro, así que no dicen de quién es la asistencia.
 * No se toca ninguna asistencia ya creada.
 */

export type UsuarioPanel = { esAdmin: boolean; tallerId: number | null } | null;

export function tallerAlCrear(usuario: UsuarioPanel): number | null {
  if (!usuario || usuario.esAdmin) return null;
  return usuario.tallerId != null && Number.isInteger(usuario.tallerId) && usuario.tallerId > 0 ? usuario.tallerId : null;
}
