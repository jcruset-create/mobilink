/**
 * Las matrículas de los trabajos de cada OTF, para buscar por matrícula en la
 * lista de órdenes (`GET /api/otf`).
 *
 * La lista no lleva los trabajos —sería mucho peso para 200 órdenes—, así que
 * se añade solo esto: por OTF, las matrículas distintas (tractora y remolque),
 * en mayúsculas y en el orden en que se añadieron los trabajos.
 */

/** Una sola consulta para todas las OTF de la lista. `$1` = ids. */
export const SQL_MATRICULAS_OTF = `
  SELECT "otfId", plate, "plateRemolque"
    FROM otf_trabajos
   WHERE "otfId" = ANY($1)
   ORDER BY "otfId", id`;

export type FilaMatricula = { otfId: number | string; plate: string | null; plateRemolque: string | null };

export function matriculasPorOtf(filas: FilaMatricula[]): Map<number, string[]> {
  const porOtf = new Map<number, string[]>();
  for (const f of filas) {
    const id = Number(f.otfId);
    const lista = porOtf.get(id) ?? [];
    for (const m of [f.plate, f.plateRemolque]) {
      const limpia = String(m ?? "").trim().toUpperCase();
      if (limpia && !lista.includes(limpia)) lista.push(limpia);
    }
    porOtf.set(id, lista);
  }
  return porOtf;
}
