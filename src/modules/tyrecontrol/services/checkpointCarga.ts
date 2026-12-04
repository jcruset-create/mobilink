/**
 * Las decisiones de la CARGA del informe del CheckPoint que no dependen de
 * la base: cómo se lee entero lo que la base corta, cuál es la última
 * medición guardada de cada vehículo, de qué neumático es una medición y qué
 * se hace con un vehículo que el arco mide y aquí está dado de baja.
 *
 * Código puro: las consultas se inyectan. Lo comparten el importador del
 * servidor (`server/tyrecontrol/checkpointImport.ts`, el que corre solo cada
 * día) y el del panel (`importCheckpoint.ts`).
 *
 * ── Por qué existe ──────────────────────────────────────────────────────────
 *
 * El importador tenía tres lecturas sin paginar, y PostgREST corta en mil
 * filas SIN dar error. Lo que se encontró el 3/12/2026 mirando producción:
 *
 *  · La de «última medición de cada vehículo» pedía todas las revisiones de
 *    200 vehículos de una vez: miles de filas, llegaban mil. El importador
 *    creía que casi todo el informe era nuevo y REESCRIBÍA cada día las
 *    mediciones que ya tenía. El registro decía «2.182 mediciones cargadas»
 *    en días con cero revisiones nuevas.
 *
 *  · La de neumáticos montados pedía los de 200 vehículos (más de mil
 *    ruedas). A los vehículos que caían fuera del corte se les guardaba la
 *    medición SIN neumático: en 60 días, 3.761 mediciones de 97 vehículos que
 *    no salen en el historial de su goma.
 *
 *  · La de vehículos cabía (826 activos), pero a partir de mil los de fuera
 *    del corte se habrían tratado como desconocidos.
 *
 * Y un cuarto fallo que las dos primeras hacían posible juntas: al reescribir
 * una medición antigua se colgaba del neumático montado HOY. Si entre medias
 * se había cambiado la goma, la profundidad de la vieja acababa en el
 * historial de la nueva, con fecha anterior a su propio montaje.
 *
 * ── Lo que salió al día siguiente (4/12/2026) ──────────────────────────────
 *
 * El primer arreglo dejó dos cosas mal, y la primera importación las juntó:
 *
 *  · Quedaba una reescritura diaria que no se vio: cuando un vehículo pasa
 *    DOS veces el mismo día, la revisión guardada conserva la hora de la
 *    primera pasada, la segunda siempre parece nueva y se reescribe en cada
 *    importación hasta que el vehículo pasa otro día. 438 de las 1.240
 *    «mediciones» de esa importación eran eso.
 *
 *  · La regla de «no colgar de una goma montada después de medir» se fiaba
 *    de `fecha_montaje`, y en los montajes de la carga de inventario (3.300
 *    en agosto, sin técnico) esa fecha es la del REGISTRO, no la del montaje.
 *
 * Juntas: las mediciones antiguas que se reescribían a diario perdieron su
 * neumático. Unas 280, de las que unas 232 estaban bien colgadas.
 *
 * De ahí las tres reglas de `medicionesAEscribir` y de `neumaticoMedido`:
 * no se escribe lo que no ha cambiado, un neumático ya asignado no se toca
 * nunca, y de la fecha de montaje solo se duda cuando el montaje lo hizo
 * alguien.
 */
import type { FilaCheckpoint } from "./checkpoint";

/** Filas por página. Por debajo de cualquier tope razonable de PostgREST. */
export const PAGINA = 500;

/**
 * Lee una consulta ENTERA, a páginas.
 *
 * Si se llega al tope, LANZA. Una lectura que devuelve de menos y sigue
 * adelante es la peor clase de fallo: el resultado parece correcto. Es lo que
 * pasó tres veces en este importador.
 *
 * `traer` tiene que pedir con un ORDEN ESTABLE (por id): sin él, una página
 * puede repetir filas de la anterior o saltarse alguna.
 */
export async function leerEntero<T>(
  traer: (desde: number, hasta: number) => Promise<T[]>,
  que: string,
  opciones: { pagina?: number; maximo?: number } = {},
): Promise<T[]> {
  const pagina = opciones.pagina ?? PAGINA;
  const maximo = opciones.maximo ?? 50_000;
  const filas: T[] = [];
  for (let desde = 0; ; desde += pagina) {
    if (desde >= maximo) {
      throw new Error(`Demasiadas filas al leer ${que} (más de ${maximo}): no se sigue con la lista a medias.`);
    }
    const p = await traer(desde, desde + pagina - 1);
    filas.push(...p);
    if (p.length < pagina) return filas;
  }
}

/** Una revisión guardada: lo mínimo para saber cuándo se midió. */
export interface MedicionGuardada {
  vehiculo_id: string;
  medido_at: string | null;
}

/**
 * De dónde salen las revisiones guardadas de unos vehículos, medidas DESDE
 * un momento. Tiene que venir ordenada de forma estable y por páginas.
 */
export type ConsultarMediciones = (
  vehIds: string[], desdeIso: string, desde: number, hasta: number,
) => Promise<MedicionGuardada[]>;

interface VehiculoDelInforme { matricula: string; id: string; primera: Date }

/**
 * Parte los vehículos en lotes de fechas parecidas.
 *
 * Cada lote se consulta «desde la medición más antigua del lote». Si en un
 * lote cayeran juntos un autobús medido ayer y otro medido hace un año, la
 * consulta arrastraría un año de revisiones de todos. Agrupando por fecha,
 * el lote de los recientes pide unos días y el de los antiguos —que por
 * definición casi no tienen nada después— pide poco aunque mire lejos.
 *
 * Llegan ordenados del más reciente al más antiguo.
 */
export function lotesPorFecha<T extends { primera: Date }>(
  ordenados: readonly T[], maximoPorLote: number, diasPorLote: number,
): T[][] {
  const lotes: T[][] = [];
  let actual: T[] = [];
  for (const v of ordenados) {
    const lleno = actual.length >= maximoPorLote;
    const lejos = actual.length > 0
      && actual[0].primera.getTime() - v.primera.getTime() > diasPorLote * 86_400_000;
    if (lleno || lejos) { lotes.push(actual); actual = []; }
    actual.push(v);
  }
  if (actual.length) lotes.push(actual);
  return lotes;
}

/**
 * La última medición guardada de cada vehículo del informe, por matrícula.
 *
 * Es lo que `filtrarNuevas` necesita para convertir la foto del arco en un
 * diario. No hace falta el máximo de toda la historia: para saber si la
 * medición del informe es nueva basta con mirar si hay algo guardado DESDE
 * ella. Por eso cada lote se acota por fecha, y un vehículo del que no vuelve
 * nada no aparece en el mapa (= su medición es nueva).
 *
 * Solo entran los vehículos que traen medición y que conocemos.
 */
export async function leerUltimasMediciones(
  filas: readonly Pick<FilaCheckpoint, "matricula" | "medidoAt">[],
  idPorMatricula: ReadonlyMap<string, string>,
  consultar: ConsultarMediciones,
  opciones: { lote?: number; pagina?: number; maximo?: number; diasPorLote?: number } = {},
): Promise<Map<string, Date | null>> {
  const lote = opciones.lote ?? 200;
  const diasPorLote = opciones.diasPorLote ?? 14;

  // La medición más temprana de cada vehículo en el informe: sus ruedas no
  // se miden todas en el mismo segundo.
  const primera = new Map<string, Date>();
  for (const f of filas) {
    if (!f.medidoAt) continue;
    const p = primera.get(f.matricula);
    if (!p || f.medidoAt < p) primera.set(f.matricula, f.medidoAt);
  }
  const vehiculos: VehiculoDelInforme[] = [];
  for (const [matricula, cuando] of primera) {
    const id = idPorMatricula.get(matricula);
    if (id) vehiculos.push({ matricula, id, primera: cuando });
  }
  vehiculos.sort((a, b) => b.primera.getTime() - a.primera.getTime());

  const matriculaDe = new Map(vehiculos.map((v) => [v.id, v.matricula]));
  const ultima = new Map<string, Date | null>();
  for (const grupo of lotesPorFecha(vehiculos, lote, diasPorLote)) {
    const desdeIso = grupo[grupo.length - 1].primera.toISOString();
    const ids = grupo.map((v) => v.id);
    const guardadas = await leerEntero(
      (desde, hasta) => consultar(ids, desdeIso, desde, hasta),
      "las mediciones ya guardadas",
      { pagina: opciones.pagina, maximo: opciones.maximo ?? 20_000 },
    );
    for (const r of guardadas) {
      const matricula = matriculaDe.get(r.vehiculo_id);
      if (!matricula || !r.medido_at) continue;
      const d = new Date(r.medido_at);
      if (Number.isNaN(d.getTime())) continue;
      const previa = ultima.get(matricula);
      if (!previa || d > previa) ultima.set(matricula, d);
    }
  }
  return ultima;
}

/** Lo que hace falta de un montaje para decidir si la medición es suya. */
export interface MontajeActual {
  neumatico_id: string;
  /** Fecha (o momento) del montaje. Null si no se apuntó. */
  fecha_montaje: string | null;
  /**
   * Quién lo montó. Null en los montajes que vienen de una carga de
   * inventario: ahí nadie montó nada ese día, solo se registró lo que había.
   */
  tecnico_id?: string | null;
}

/**
 * De qué neumático es una medición del arco: del que hay montado en esa
 * posición, SALVO que se montara después de medir.
 *
 * El arco no sabe qué goma mide; lo sabemos nosotros por lo que hay montado.
 * Pero «lo que hay montado» es lo de HOY, y la medición puede ser de hace
 * tiempo: el informe repite la última de cada vehículo, tenga la edad que
 * tenga. Si la goma se cambió entre medias, la medida es de la anterior, y
 * colgársela a la nueva le pone en el historial una profundidad gastada con
 * fecha anterior a su propio montaje.
 *
 * Ante esa duda, sin neumático: una medición sin goma se ve y se puede
 * arreglar; una colgada de la goma equivocada parece correcta.
 *
 * ── Solo se duda de un montaje que alguien HIZO ─────────────────────────────
 *
 * `fecha_montaje` no significa siempre lo mismo. En un montaje hecho por un
 * técnico es el día que se puso la goma. En uno de la carga de inventario es
 * el día que se REGISTRÓ lo que el vehículo ya llevaba: la goma estaba ahí
 * desde antes, no se sabe desde cuándo. En producción se distinguen sin
 * excepción: los 3.300 de las cargas de julio y agosto de 2026 no llevan
 * técnico; los montajes de verdad, todos.
 *
 * Aplicar la regla a los de inventario le quitó el neumático a 232
 * mediciones que estaban bien colgadas (4/12/2026). Así que la fecha solo
 * manda cuando hay técnico.
 *
 * El mismo día cuenta como «montado antes»: la fecha no da para más.
 */
export function neumaticoMedido(montaje: MontajeActual | undefined | null, fechaMedicion: string): string | null {
  if (!montaje?.neumatico_id) return null;
  if (!montaje.tecnico_id) return montaje.neumatico_id;
  const montado = montaje.fecha_montaje ? String(montaje.fecha_montaje).slice(0, 10) : "";
  if (montado && montado > fechaMedicion.slice(0, 10)) return null;
  return montaje.neumatico_id;
}

/** Una medición que ya está guardada, lo justo para compararla. */
export interface MedicionYaEscrita {
  revision_id: string;
  posicion_id: string;
  neumatico_id: string | null;
  profundidad_mm: number | string | null;
  presion_bar: number | string | null;
}

/** Lo mínimo de una medición que se va a escribir. */
export interface MedicionCandidata {
  revision_id: string;
  posicion_id: string;
  neumatico_id: string | null;
  profundidad_mm: number | null;
  presion_bar: number | null;
}

const mismoNumero = (a: number | string | null | undefined, b: number | string | null | undefined): boolean => {
  const x = a == null || a === "" ? null : Number(a);
  const y = b == null || b === "" ? null : Number(b);
  if (x === null || y === null) return x === y;
  return Math.abs(x - y) < 1e-6;
};

/**
 * De las mediciones del informe, cuáles hay que ESCRIBIR de verdad.
 *
 * El informe repite la última medición de cada vehículo, y saber si es nueva
 * por la hora falla en un caso: dos pasadas el mismo día. La revisión es una
 * por vehículo y día y conserva la hora de la primera, así que la segunda
 * parece nueva en cada importación. Aquí se corta eso mirando lo que hay
 * guardado, y de paso se protege lo que no se debe pisar:
 *
 *  1. Lo que ya está guardado IGUAL no se escribe. Importar dos veces el
 *     mismo informe tiene que dejar la base como estaba.
 *
 *  2. Un neumático ya asignado NO SE CAMBIA NUNCA. De quién es una medición
 *     se decide una vez, cuando se guarda; reescribirla meses después con lo
 *     que haya montado ese día es como una goma hereda las medidas de otra.
 *     Si los valores cambian (la segunda pasada del día), se actualizan los
 *     valores y el neumático se queda.
 *
 *  3. La que está guardada SIN neumático y ahora sí se sabe de cuál es, se
 *     completa. Es lo que devuelve su goma a las que la perdieron por el
 *     corte de mil filas, sin esperar a ninguna reparación.
 */
export function medicionesAEscribir<T extends MedicionCandidata>(
  candidatas: readonly T[],
  guardadas: readonly MedicionYaEscrita[],
): { escribir: T[]; sinCambios: number } {
  const porClave = new Map(guardadas.map((g) => [`${g.revision_id}|${g.posicion_id}`, g]));
  const escribir: T[] = [];
  let sinCambios = 0;
  for (const c of candidatas) {
    const ya = porClave.get(`${c.revision_id}|${c.posicion_id}`);
    if (!ya) { escribir.push(c); continue; }
    // Regla 2: el que tenía, se queda. Regla 3: si no tenía, el de ahora.
    const neumatico = ya.neumatico_id ?? c.neumatico_id;
    const iguales = mismoNumero(ya.profundidad_mm, c.profundidad_mm) && mismoNumero(ya.presion_bar, c.presion_bar);
    if (iguales && neumatico === ya.neumatico_id) { sinCambios++; continue; }   // regla 1
    escribir.push({ ...c, neumatico_id: neumatico });
  }
  return { escribir, sinCambios };
}

/** Un vehículo del informe que aquí está dado de baja. */
export interface VehiculoDeBaja {
  matricula: string;
  /** Cuándo lo midió el arco por última vez (YYYY-MM-DD). */
  medido: string;
}

/** Días hacia atrás en que una medición de un vehículo de baja merece aviso. */
export const DIAS_AVISO_BAJA = 7;

/**
 * Qué se hace con los vehículos que el arco mide y que no están entre
 * nuestros activos.
 *
 * Antes se intentaba dar de alta a TODOS. Los que ya existían pero estaban de
 * baja chocaban con la clave única (empresa, matrícula), y como el informe
 * repite cada día la última medición de cada vehículo, chocaban cada día: 17
 * avisos idénticos por importación desde septiembre, todas las pasadas en
 * «con avisos», y un aviso de verdad perdido entre ellos.
 *
 * Ahora:
 *  · el que no existe, se da de alta, como siempre;
 *  · el que está de baja NO se toca, y va a una lista aparte;
 *  · y solo se AVISA si el arco lo ha medido hace poco: eso sí es noticia
 *    —está de baja y sigue circulando— y deja de serlo sola cuando deja de
 *    pasar.
 */
export function repartirDesconocidos<T extends { matricula: string }>(
  desconocidos: readonly T[],
  deBajaEnLaEmpresa: ReadonlySet<string>,
  medidoPorMatricula: ReadonlyMap<string, Date>,
  ahora: Date,
): { aCrear: T[]; deBaja: VehiculoDeBaja[]; avisos: string[] } {
  const aCrear: T[] = [];
  const deBaja: VehiculoDeBaja[] = [];
  const avisos: string[] = [];
  for (const v of desconocidos) {
    if (!deBajaEnLaEmpresa.has(v.matricula)) { aCrear.push(v); continue; }
    const medido = medidoPorMatricula.get(v.matricula);
    deBaja.push({ matricula: v.matricula, medido: medido ? fechaIso(medido) : "" });
    if (medido && ahora.getTime() - medido.getTime() <= DIAS_AVISO_BAJA * 86_400_000) {
      avisos.push(
        `${v.matricula}: está dado de baja, pero el arco lo midió el ${fechaLegible(medido)}. `
        + "Si sigue circulando, hay que reactivarlo: sus mediciones no se están guardando",
      );
    }
  }
  deBaja.sort((a, b) => a.matricula.localeCompare(b.matricula));
  return { aCrear, deBaja, avisos };
}

const dos = (n: number) => String(n).padStart(2, "0");
/** YYYY-MM-DD en hora local, que es como se guarda `fecha_revision`. */
export const fechaIso = (d: Date) => `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
const fechaLegible = (d: Date) => `${dos(d.getDate())}/${dos(d.getMonth() + 1)}/${d.getFullYear()}`;

/** La medición más reciente de cada vehículo en el informe. */
export function ultimaDelInforme(
  filas: readonly Pick<FilaCheckpoint, "matricula" | "medidoAt">[],
): Map<string, Date> {
  const m = new Map<string, Date>();
  for (const f of filas) {
    if (!f.medidoAt) continue;
    const p = m.get(f.matricula);
    if (!p || f.medidoAt > p) m.set(f.matricula, f.medidoAt);
  }
  return m;
}
