/**
 * Km de un mes pedido entero cuando los viajes se quedan cortos.
 *
 * ── Por qué ────────────────────────────────────────────────────────────────
 *
 * En Empresa Plana, 73 vehículos devolvían en muchos meses menos viajes de
 * los que hacían: 5038JXX guardaba de media el 13 % de lo que avanzaba su
 * odómetro (427 km en 38 viajes en noviembre de 2026, con el odómetro
 * avanzando 5.511). El odómetro, en cambio, encadena con los meses de al lado
 * y coincide con la lectura del aparato (5101JXX: 863.263 frente a 863.268).
 * En total faltaban unos 521.000 km en 252 meses.
 *
 * Los viajes pueden perder tramos, nunca inventarlos. Si se quedan claramente
 * por debajo de un odómetro coherente, manda el odómetro. Es la misma regla
 * que ya se aplica al juntar las partes de un mes (`partesDelMes.ts`).
 */

import { MARGEN_SOBRE_ODOMETRO, MAX_KM_DIA } from "./partesDelMes.ts";

/** Por debajo de esto no se cambia nada: es ruido, no viajes perdidos. */
export const DIFERENCIA_MINIMA_KM = 300;
/** Cuánto puede separarse el inicio del mes del final del anterior. */
export const SALTO_MAXIMO_ENTRE_MESES_KM = 500;

export interface DatosMes {
  km: number;
  odometroInicial: number | null | undefined;
  odometroFinal: number | null | undefined;
  /** Días del mes (o de la ventana pedida). */
  dias: number;
  /** El odómetro final guardado del mes anterior, si lo hay. */
  finMesAnterior?: number | null;
}

/**
 * Los km que guardar: los del odómetro si los viajes se quedan más de un 10 %
 * y más de 300 km por debajo de un odómetro coherente (no va hacia atrás, no
 * pasa de 1.000 km por día y, si hay mes anterior, empieza donde él acabó);
 * si no, los de los viajes. `null` si no hay que cambiar nada.
 */
export function kmPorOdometro(d: DatosMes): number | null {
  const { km, odometroInicial: ini, odometroFinal: fin } = d;
  if (ini == null || fin == null || !Number.isFinite(km)) return null;
  const avance = fin - ini;
  if (avance < 0 || avance > MAX_KM_DIA * Math.max(1, d.dias)) return null;
  if (d.finMesAnterior != null && Math.abs(ini - d.finMesAnterior) > SALTO_MAXIMO_ENTRE_MESES_KM) return null;
  if (km * MARGEN_SOBRE_ODOMETRO >= avance || avance - km <= DIFERENCIA_MINIMA_KM) return null;
  return avance;
}
