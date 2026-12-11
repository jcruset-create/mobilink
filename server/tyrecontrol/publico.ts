/**
 * Nada de TyreControl sale por las páginas públicas.
 *
 * El seguimiento (`/api/roadside-tracking/:token`) y el informe
 * (`/api/roadside-report/:token`) los abre cualquiera que tenga el enlace, sin
 * sesión. Hoy montan la asistencia con `normalizeRoadsideAssistanceRow`, que
 * elige los campos uno a uno y no incluye ninguno de TyreControl. Esta función
 * es la segunda barrera: si algún día alguien añade un campo `tc…` al
 * normalizador, o pasa la fila entera, aquí se cae.
 *
 * Quita las claves que empiezan por `tc` seguido de mayúscula (`tcOperacion`,
 * `tcNeumaticoId`, `tcSyncEstado`…) y las que nombran TyreControl, en el
 * primer nivel del objeto y en los objetos anidados.
 */

export function esClaveTyreControl(clave: string): boolean {
  // `tc` + MAYÚSCULA distingue sin ignorar mayúsculas; «tyrecontrol», en cualquier forma.
  return /^tc[A-Z]/.test(clave) || /tyre_?control/i.test(clave);
}

export function sinDatosTyreControl<T>(valor: T): T {
  if (Array.isArray(valor)) return valor.map((v) => sinDatosTyreControl(v)) as unknown as T;
  if (!valor || typeof valor !== "object" || valor instanceof Date) return valor;
  const limpio: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(valor as Record<string, unknown>)) {
    if (esClaveTyreControl(k)) continue;
    limpio[k] = sinDatosTyreControl(v);
  }
  return limpio as T;
}
