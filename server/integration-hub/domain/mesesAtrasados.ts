/**
 * Meses atrasados sin cerrar: qué se vuelve a pedir cada noche, a gotas.
 *
 * ── Por qué ────────────────────────────────────────────────────────────────
 *
 * La pasada de cada noche solo mira el mes en curso, el anterior y el
 * histórico de la config (`mesesHistorico`), que en Empresa Plana es 1. Un mes
 * más viejo que se quedaba en error —el fallo de Movertis «Cannot read
 * properties of undefined», o los 17 de octubre de 2026 que se reabrieron por
 * tener km imposibles— no se volvía a pedir nunca: solo con el relleno a mano.
 *
 * Subir el histórico no es la solución: cada noche pediría otra vez trece
 * meses de flota entera para recuperar unos pocos. Se piden, en cambio, unos
 * pocos vehículos-mes cada noche, del intento más viejo al más nuevo. El que
 * vuelve a fallar se apunta con la hora del fallo y pasa al final de la cola,
 * así que nadie se queda atascado delante de los demás.
 */

import type { Mes } from "./meses.ts";

/** Vehículos-mes que se reintentan por noche y cliente. */
export const ATRASADOS_POR_NOCHE = 30;
/** Cuántos meses hacia atrás se buscan atrasados. */
export const MESES_ATRAS_ATRASADOS = 12;

export interface FilaAtrasada {
  system: string;
  accountKey: string;
  mobilinkId: string;
  year: number;
  month: number;
  /** Último intento (o la última vez que se tocó la fila). */
  updatedAtMs: number;
}

export interface GrupoAtrasado {
  connectorKey: string;
  accountKey: string;
  mes: Mes;
  mobilinkIds: string[];
}

const indice = (m: Mes) => m.year * 12 + (m.month - 1);
const deIndice = (i: number): Mes => ({ year: Math.floor(i / 12), month: (i % 12) + 1 });

/**
 * El rango de meses que buscar: desde `MESES_ATRAS_ATRASADOS` antes del mes en
 * curso hasta el anterior al mes anterior (este y el en curso ya los pide la
 * pasada normal). `hasta` es exclusivo.
 */
export function rangoAtrasados(actual: Mes, mesesAtras = MESES_ATRAS_ATRASADOS): { desde: Mes; hasta: Mes } {
  const i = indice(actual);
  return { desde: deIndice(i - mesesAtras), hasta: deIndice(i - 1) };
}

/**
 * Los que tocan esta noche: los `max` con el intento más viejo, agrupados por
 * cuenta y mes (cada grupo es una pasada del mes con solo esos vehículos).
 */
export function elegirAtrasados(filas: FilaAtrasada[], max = ATRASADOS_POR_NOCHE): GrupoAtrasado[] {
  const elegidas = [...filas]
    .sort((a, b) => a.updatedAtMs - b.updatedAtMs || a.year - b.year || a.month - b.month || a.mobilinkId.localeCompare(b.mobilinkId))
    .slice(0, Math.max(0, max));
  const grupos = new Map<string, GrupoAtrasado>();
  for (const f of elegidas) {
    const clave = `${f.system}|${f.accountKey}|${f.year}|${f.month}`;
    let g = grupos.get(clave);
    if (!g) {
      g = { connectorKey: f.system, accountKey: f.accountKey, mes: { year: f.year, month: f.month }, mobilinkIds: [] };
      grupos.set(clave, g);
    }
    if (!g.mobilinkIds.includes(f.mobilinkId)) g.mobilinkIds.push(f.mobilinkId);
  }
  // Del mes más viejo al más nuevo: el orden en que se piden.
  return [...grupos.values()].sort((a, b) => indice(a.mes) - indice(b.mes) || a.connectorKey.localeCompare(b.connectorKey));
}
