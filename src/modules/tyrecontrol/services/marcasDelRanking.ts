/**
 * Las dos marcas de «Kilómetros por vehículo» que no salen del kilometraje.
 *
 *  · La ESTRELLA: el vehículo tiene activo el seguimiento de rendimiento (los
 *    km por mm de sus neumáticos). Se activa en la ficha del vehículo.
 *  · El CHECKPOINT: en cuántas semanas pasó por el arco, y si eso es pasar
 *    «habitualmente».
 *
 * ── Ojo: hay DOS «seguimientos» y este es el de rendimiento ─────────────────
 *
 * `tc_vehiculos.en_seguimiento` es otra cosa: si el vehículo entra en el
 * mantenimiento integral. Lo tiene casi toda la flota, así que una estrella
 * por él saldría en casi todas las filas y no diría nada. La estrella de aquí
 * es `tc_seguimiento_rendimiento`, la misma del botón «★ En seguimiento» de la
 * ficha.
 *
 * ── Qué es pasar «habitualmente» por el arco ────────────────────────────────
 *
 * Se cuenta en cuántas SEMANAS pasó, no cuántas veces, porque
 * «habitualmente» es regularidad y no cantidad: el arco mide casi a diario,
 * y contando pasadas el que pasó veinte veces en tres semanas y desapareció
 * quedaría por delante del que pasa una vez cada semana sin faltar (ver la
 * migración `tyrecontrol_checkpoint_frecuencia.sql`). Las pasadas no se
 * pierden: van en el detalle de la celda.
 *
 * Habitual es haber pasado en AL MENOS LA MITAD de las semanas en que el arco
 * midió a alguien de la empresa, y nunca en menos de dos. La mitad y no
 * «todas» porque un autobús que falta una semana de cada cuatro —taller,
 * otra base, vacaciones del conductor— sigue siendo uno con el que se puede
 * contar. Y dos como mínimo porque con una sola semana de informe no se
 * puede decir de nadie que haga algo «habitualmente».
 *
 * El número va SIEMPRE a la vista en la fila («9 de 12»): la etiqueta de
 * habitual es un atajo para filtrar, no un veredicto que haya que creerse.
 *
 * Todo esto son funciones puras: la pantalla trae los datos y aquí se decide.
 */

/** Cuántas semanas hacia atrás se mira el arco. */
export const SEMANAS_CHECKPOINT = 12;

/** El paso de un vehículo por el arco en la ventana. */
export interface PasoCheckpoint {
  /** En cuántas semanas distintas pasó. */
  semanas: number;
  /** Cuántas revisiones del arco tiene. */
  pasadas: number;
  /** La última, en ISO. */
  ultima: string | null;
  /** En cuántas semanas midió el arco a alguien de la empresa: el denominador. */
  semanasInforme: number;
}

/** En cuántas semanas hay que haber pasado, como poco, para ser habitual. */
export function semanasParaSerHabitual(semanasInforme: number): number {
  return Math.max(2, Math.ceil(semanasInforme / 2));
}

export function esHabitualDelCheckpoint(p: PasoCheckpoint | null | undefined): boolean {
  if (!p || !(p.semanasInforme > 0)) return false;
  return p.semanas >= semanasParaSerHabitual(p.semanasInforme);
}

/** «9 de 12», o null si no ha pasado. */
export function textoCheckpoint(p: PasoCheckpoint | null | undefined): string | null {
  if (!p || !(p.semanas > 0)) return null;
  return `${p.semanas} de ${p.semanasInforme}`;
}

/** La frase larga, para el título de la celda. */
export function detalleCheckpoint(p: PasoCheckpoint | null | undefined): string {
  if (!p || !(p.semanas > 0)) {
    return `No ha pasado por el CheckPoint en las últimas ${SEMANAS_CHECKPOINT} semanas.`;
  }
  const semanas = p.semanas === 1 ? "1 semana" : `${p.semanas} semanas`;
  const de = p.semanasInforme === 1
    ? "la única semana en que el arco midió"
    : `las ${p.semanasInforme} semanas en que el arco midió`;
  const ultima = fechaCorta(p.ultima);
  // Cuántas veces, además de en cuántas semanas: «12 de 12» lo da igual el
  // que pasa a diario que el que pasa los lunes, y aquí se ve la diferencia.
  const pasadas = p.pasadas === 1 ? "1 pasada" : `${p.pasadas} pasadas`;
  return `Pasó por el CheckPoint en ${semanas} de ${de} (últimas ${SEMANAS_CHECKPOINT}): ${pasadas}.`
    + (ultima ? ` Última pasada: ${ultima}.` : "")
    + (esHabitualDelCheckpoint(p) ? " Habitual." : "");
}

function fechaCorta(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric" });
}

/** Las marcas de una empresa. */
export interface Marcas {
  /** Vehículos con el seguimiento de rendimiento activo. */
  seguidos: ReadonlySet<string>;
  /** El paso por el arco de cada vehículo que ha pasado. */
  checkpoint: ReadonlyMap<string, PasoCheckpoint>;
}

export const SIN_MARCAS: Marcas = { seguidos: new Set(), checkpoint: new Map() };

export interface FiltrosDelRanking {
  /** Matrícula o unidad. Vacío = sin buscar. */
  q: string;
  soloSeguimiento: boolean;
  soloCheckpoint: boolean;
}

/** Lo mínimo que hace falta de un vehículo para filtrarlo. */
interface Filtrable {
  vehiculoId: string;
  matricula: string | null;
  numeroUnidad: string | null;
}

/**
 * Los vehículos que pasan los filtros, EN EL MISMO ORDEN en que venían.
 *
 * Los filtros se suman: con los dos puestos salen los que están en
 * seguimiento Y pasan habitualmente por el arco. Es la combinación que
 * interesa: de los que sigo, cuáles tienen medición fresca cada semana.
 */
export function filtrarPorMarcas<T extends Filtrable>(vehiculos: readonly T[], filtros: FiltrosDelRanking, marcas: Marcas): T[] {
  const q = filtros.q.trim().toLowerCase();
  return vehiculos.filter((v) => {
    if (filtros.soloSeguimiento && !marcas.seguidos.has(v.vehiculoId)) return false;
    if (filtros.soloCheckpoint && !esHabitualDelCheckpoint(marcas.checkpoint.get(v.vehiculoId))) return false;
    if (!q) return true;
    return (v.matricula ?? "").toLowerCase().includes(q) || (v.numeroUnidad ?? "").toLowerCase().includes(q);
  });
}

/**
 * Cuántos hay de cada marca ENTRE LOS VEHÍCULOS DE LA PANTALLA.
 *
 * No es «cuántos hay marcados en la base»: un vehículo en seguimiento que se
 * dio de baja no sale en esta lista, y contarlo haría que el botón dijera 6 y
 * al pulsarlo salieran 5.
 */
export function contarMarcas(vehiculos: readonly { vehiculoId: string }[], marcas: Marcas): { seguidos: number; habituales: number } {
  let seguidos = 0;
  let habituales = 0;
  for (const v of vehiculos) {
    if (marcas.seguidos.has(v.vehiculoId)) seguidos++;
    if (esHabitualDelCheckpoint(marcas.checkpoint.get(v.vehiculoId))) habituales++;
  }
  return { seguidos, habituales };
}

/**
 * Cómo se dice lo que hay filtrado, para colgarlo detrás de «vehículos» o de
 * «ningún vehículo». Vacío si no hay filtro de marcas.
 *
 * Con `cuantos` igual a 1 va en singular: «1 habitual del CheckPoint sin
 * ningún kilómetro», no «1 habituales».
 */
export function descripcionDelFiltro(
  f: Pick<FiltrosDelRanking, "soloSeguimiento" | "soloCheckpoint">,
  cuantos = 2,
): string {
  const habitual = cuantos === 1 ? "habitual" : "habituales";
  if (f.soloSeguimiento && f.soloCheckpoint) return `en seguimiento y ${habitual} del CheckPoint`;
  if (f.soloSeguimiento) return "en seguimiento";
  if (f.soloCheckpoint) return `${habitual} del CheckPoint`;
  return "";
}

/** Las filas que devuelve `tc_checkpoint_frecuencia`, convertidas. Tolera lo que venga. */
export function pasosDesdeFilas(filas: unknown): Map<string, PasoCheckpoint> {
  const mapa = new Map<string, PasoCheckpoint>();
  if (!Array.isArray(filas)) return mapa;
  for (const f of filas as Array<Record<string, unknown>>) {
    const id = f?.vehiculo_id ? String(f.vehiculo_id) : "";
    const semanas = Number(f?.semanas);
    if (!id || !Number.isFinite(semanas) || semanas <= 0) continue;
    const informe = Number(f?.semanas_informe);
    const pasadas = Number(f?.pasadas);
    mapa.set(id, {
      semanas,
      pasadas: Number.isFinite(pasadas) && pasadas >= semanas ? pasadas : semanas,
      ultima: f?.ultima ? String(f.ultima) : null,
      // Nadie puede haber pasado en más semanas de las que midió el arco: si
      // el denominador viene roto, se cae al propio recuento antes que
      // enseñar «9 de 3».
      semanasInforme: Number.isFinite(informe) && informe >= semanas ? informe : semanas,
    });
  }
  return mapa;
}
