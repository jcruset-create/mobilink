/**
 * Apuntar una pasada del CheckPoint en `tc_checkpoint_ejecuciones`, con las
 * LISTAS de matrículas y no solo sus recuentos.
 *
 * ── Para qué las listas ─────────────────────────────────────────────────────
 *
 * El registro decía «194 sin medir» cada día y no decía cuáles. El 3/12/2026
 * hizo falta saberlo —los 28 vehículos de matrícula serie N de Plana no
 * habían tenido nunca una medición del arco, y no había forma de saber si el
 * arco los tenía dados de alta sin medir o si no los tenía— y la respuesta
 * se tiraba en cada importación.
 *
 * ── Por qué se apunta en dos intentos ───────────────────────────────────────
 *
 * Las columnas de las listas llegan con una migración
 * (`tyrecontrol_checkpoint_registro_matriculas.sql`) que se pega a mano, así
 * que puede pasar un tiempo con el código desplegado y la base sin ellas.
 * PostgREST rechaza la fila ENTERA por una columna que no conoce, y perder la
 * fila es mucho peor que perder las listas: sin fila el correo no consta como
 * procesado, y se volvería a importar en cada vuelta del buzón.
 *
 * Así que: con listas; y si la base dice que esas columnas no existen, sin
 * ellas. Cualquier OTRO error no se reintenta: no es de columnas, y repetir
 * la misma fila no lo arreglaría.
 */

export interface ErrorDeBase { code?: string | null; message: string }
export type Insertar = (fila: Record<string, unknown>) => Promise<{ error: ErrorDeBase | null }>;

/**
 * ¿El error es «esa columna no existe»? PGRST204 lo da PostgREST cuando la
 * columna no está en su caché del esquema; 42703 es el de PostgreSQL.
 */
export function faltaLaColumna(error: ErrorDeBase | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "PGRST204" || error.code === "42703") return true;
  return /could not find the '.+' column|column .+ does not exist/i.test(error.message ?? "");
}

export interface ResultadoRegistro {
  /** La fila quedó apuntada. */
  apuntada: boolean;
  /** …con las listas, o sin ellas porque falta la migración. */
  conListas: boolean;
  error: string | null;
}

export async function registrarEjecucion(
  insertar: Insertar,
  fila: Record<string, unknown>,
  listas: Record<string, unknown>,
): Promise<ResultadoRegistro> {
  const primero = await insertar({ ...fila, ...listas });
  if (!primero.error) return { apuntada: true, conListas: true, error: null };
  if (!faltaLaColumna(primero.error)) {
    return { apuntada: false, conListas: false, error: primero.error.message };
  }
  const segundo = await insertar(fila);
  return {
    apuntada: !segundo.error,
    conListas: false,
    error: segundo.error ? segundo.error.message : null,
  };
}
