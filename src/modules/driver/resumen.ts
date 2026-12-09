/**
 * Mobilink Driver · el aviso en la lista de asistencias de Assist.
 *
 * El servidor dice, por asistencia, si el conductor ha respondido (y no se ha
 * incorporado todavía) o si se le espera. Aquí solo lo que la lista necesita.
 */
export type EstadoConductor = { id: number; estado: "respondida" | "esperando"; atMs: number | null };
export type ResumenConductor = Map<number, EstadoConductor>;

export function resumenDe(lista: unknown): ResumenConductor {
  const m: ResumenConductor = new Map();
  if (!Array.isArray(lista)) return m;
  for (const x of lista as EstadoConductor[]) {
    if (x && Number.isInteger(x.id) && (x.estado === "respondida" || x.estado === "esperando")) m.set(x.id, x);
  }
  return m;
}

/** Cuántas de estas asistencias tienen datos del conductor por revisar. */
export function porRevisar(ids: readonly number[], r: ResumenConductor): number {
  return ids.filter((id) => r.get(id)?.estado === "respondida").length;
}
