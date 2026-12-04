/**
 * Importa el informe del CheckPoint desde el servidor.
 *
 * El panel ya sabe hacerlo (src/modules/tyrecontrol/services/importCheckpoint.ts),
 * pero lo hace en el navegador y con la sesión del usuario. Un proceso
 * automático no tiene sesión de nadie, así que esta es la misma operación
 * escrita contra el cliente de servicio.
 *
 * Lo que NO se repite es el lector del formato: `leerCheckpoint` y
 * `filtrarNuevas` viven en src/ y se importan tal cual. Son código puro, sin
 * navegador ni base de datos, y tienen sus propias pruebas. Duplicar ahí las
 * tres trampas del formato del arco —que es una foto y no un diario, que la
 * columna "Estado" no sirve de filtro y que emite cuatro huecos por eje
 * trasero— sería garantizar que dentro de un año el panel y el servidor
 * importan cosas distintas.
 */
import * as XLSX from "xlsx";
import { supabase } from "../supabase.ts";
import {
  leerCheckpoint, filtrarNuevas, HOJA_DETALLE,
  type FilaCheckpoint, type VehiculoCheckpoint,
} from "../../src/modules/tyrecontrol/services/checkpoint.ts";
import {
  leerEntero, leerUltimasMediciones, medicionesAEscribir, neumaticoMedido, repartirDesconocidos, ultimaDelInforme,
  type MedicionGuardada, type MedicionYaEscrita, type MontajeActual, type VehiculoDeBaja,
} from "../../src/modules/tyrecontrol/services/checkpointCarga.ts";

/** Vehículos por lote al comprobar qué revisiones ya existen. */
const LOTE_VEHICULOS = 200;
/** Filas por página. Por debajo de cualquier tope razonable de PostgREST. */
const PAGINA_REVISIONES = 500;
/**
 * Tope por lote. Si se supera, se LANZA: una comprobación de duplicados
 * incompleta es peor que una importación que falla, porque la primera
 * duplica en silencio y la segunda se repite.
 */
const MAX_REVISIONES_LOTE = 10_000;

/** Una fila de `revisiones_vehiculo` de las que esto necesita. */
export interface RevisionExistente {
  id: string;
  vehiculo_id: string;
  fecha_revision: string;
  medido_at: string | null;
}

/**
 * De dónde salen las páginas. Se inyecta para poder probar la paginación
 * sin base de datos: el fallo que esto arregla era de paginación, no de SQL.
 */
export type ConsultarExistentes = (
  vehIds: string[], fechaMin: string, fechaMax: string, desde: number, hasta: number,
) => Promise<RevisionExistente[]>;

export interface Existentes {
  /** `vehiculo|fecha` → id de la revisión que ya hay. La primera gana. */
  mapRev: Map<string, string>;
  /** Claves cuya revisión quedó con la hora a medianoche y hay que corregir. */
  aMedianoche: string[];
}

/**
 * Qué revisiones YA EXISTEN para esos vehículos en ese rango de fechas.
 *
 * ── El fallo que esto arregla ──────────────────────────────────────────────
 *
 * Antes se pedían TODAS las revisiones de cada lote de 200 vehículos, sin
 * paginar y sin acotar por fecha. Plana tiene casi 17.000: un lote
 * arrastraba miles de filas y PostgREST cortaba la respuesta en su tope.
 *
 * El mapa llegaba incompleto, así que el importador creía que esas
 * revisiones eran nuevas y las volvía a crear. Cada importación del mismo
 * fichero dejaba otra copia: en producción se acumularon 8.180 revisiones
 * sobrantes, con un vehículo repetido 51 veces el mismo día.
 *
 * No avisaba de nada. Una consulta que devuelve de menos y sigue adelante es
 * la peor clase de fallo: el resultado parece correcto.
 *
 * ── Lo que se hace ahora ───────────────────────────────────────────────────
 *
 *   · Se acota por FECHA al rango del fichero: no hacen falta las revisiones
 *     de hace dos años para saber si la de ayer ya está.
 *   · Se PAGINA.
 *   · Y si aun así se llegara al tope, se LANZA en vez de seguir. Mejor una
 *     importación que falla y se repite que una que duplica en silencio.
 */
export async function leerExistentes(
  vehIds: string[], fechaMin: string, fechaMax: string, consultar: ConsultarExistentes,
): Promise<Existentes> {
  const mapRev = new Map<string, string>();
  const aMedianoche: string[] = [];
  for (let i = 0; i < vehIds.length; i += LOTE_VEHICULOS) {
    const lote = vehIds.slice(i, i + LOTE_VEHICULOS);
    for (let desde = 0; ; desde += PAGINA_REVISIONES) {
      if (desde >= MAX_REVISIONES_LOTE) {
        throw new Error(
          "Demasiadas revisiones existentes para comprobar los duplicados "
          + `(más de ${MAX_REVISIONES_LOTE} entre ${fechaMin} y ${fechaMax}). `
          + "Importa un fichero con menos días: si siguiera, crearía copias.",
        );
      }
      const pagina = await consultar(lote, fechaMin, fechaMax, desde, desde + PAGINA_REVISIONES - 1);
      for (const r of pagina) {
        const k = `${r.vehiculo_id}|${String(r.fecha_revision).slice(0, 10)}`;
        // La primera gana: si ya hay duplicados de antes, se reutiliza una y
        // no se añade otra más.
        if (!mapRev.has(k)) mapRev.set(k, r.id);
        // Las importadas antes de arreglar la lectura de la hora quedaron a
        // las 00:00:00Z: el histórico las pinta todas a la misma hora. Se
        // corrigen al reimportar, pero SOLO esas — una hora real distinta, la
        // de un técnico o la de otra pasada, no se toca.
        if (r.medido_at && String(r.medido_at).match(/T00:00:00(\.0+)?(Z|\+00:00)$/)) aMedianoche.push(k);
      }
      if (pagina.length < PAGINA_REVISIONES) break;
    }
  }
  return { mapRev, aMedianoche };
}

export interface ResultadoCheckpoint {
  mediciones: number;
  revisiones: number;
  /** Revisiones nuevas a las que la telemática pudo ponerle kilometraje. */
  conKilometraje: number;
  /** Y las que se quedaron sin él, con el motivo de cada una. */
  sinKilometraje: string[];
  altas: string[];
  yaCargados: string[];
  sinMedir: string[];
  /**
   * Vehículos del informe que aquí están dados de baja. No se dan de alta ni
   * se cargan; solo avisan si el arco los ha medido hace poco. Ver
   * `repartirDesconocidos`.
   */
  deBaja: VehiculoDeBaja[];
  avisos: string[];
  empresaId: string | null;
}

// Mismo criterio que el panel: la configuración que dice el arco casada con
// nuestro catálogo de tipos.
const TIPO_POR_EJES: Record<string, string[]> = {
  "2x2": ["furgoneta", "turismo"],
  "2x4": ["autobus", "camion_2_ejes"],
  "2x4x2": ["autocar"],
  "2x4x4": ["autocar_2x4x4", "tractora"],
};

/** Saca las filas de la hoja del arco de un .xlsx en memoria. */
export function filasDelExcel(buf: Buffer): any[] {
  const wb = XLSX.read(buf, { cellDates: true });
  if (!wb.SheetNames.includes(HOJA_DETALLE)) {
    throw new Error(`El fichero no tiene la hoja "${HOJA_DETALLE}": no parece del CheckPoint`);
  }
  // Las cabeceras están en la segunda fila; la primera es el título con la
  // fecha del informe.
  return XLSX.utils.sheet_to_json(wb.Sheets[HOJA_DETALLE], { range: 1, defval: "" }) as any[];
}

export async function importarCheckpoint(filas: any[]): Promise<ResultadoCheckpoint> {
  const lectura = leerCheckpoint(filas);
  const avisos = [...lectura.avisos];

  // TODOS los vehículos, activos y de baja, y a páginas: de una vez la base
  // corta en mil filas sin avisar, y los de fuera del corte se tratarían como
  // desconocidos. Los de baja hacen falta para no intentar darlos de alta.
  type Veh = { id: string; matricula: string; empresa_id: string; tipo_vehiculo_id: string | null; activo: boolean | null };
  const todos = await leerEntero<Veh>(async (desde, hasta) => {
    const { data, error } = await supabase.from("tc_vehiculos")
      .select("id, matricula, empresa_id, tipo_vehiculo_id, activo")
      .order("id", { ascending: true }).range(desde, hasta);
    if (error) throw new Error("Vehículos: " + error.message);
    return (data ?? []) as Veh[];
  }, "los vehículos");
  const mat = (v: { matricula: string }) => String(v.matricula).trim().toUpperCase();
  // `=== true`, que es lo que pedía el `.eq("activo", true)` de antes.
  const vehs = todos.filter((v) => v.activo === true);
  const porMatricula = new Map(vehs.map((v) => [mat(v), v]));

  // Qué es nuevo. El informe es una foto: cada día repite la última medición
  // de toda la flota, así que solo entra lo medido después de lo que ya
  // tenemos de ese vehículo.
  //
  // Esta lectura iba sin paginar y sin acotar: llegaban mil revisiones de
  // las miles que hay, casi todo el informe parecía nuevo y se reescribía a
  // diario. Ver la cabecera de `checkpointCarga.ts`.
  const idPorMatricula = new Map(vehs.map((v) => [mat(v), v.id]));
  const ultima = await leerUltimasMediciones(lectura.filas, idPorMatricula,
    async (vehIds, desdeIso, desde, hasta) => {
      const { data, error } = await supabase.from("revisiones_vehiculo")
        .select("vehiculo_id, medido_at")
        .in("vehiculo_id", vehIds)
        .gte("medido_at", desdeIso)
        .order("id", { ascending: true })
        .range(desde, hasta);
      if (error) throw new Error("Mediciones guardadas: " + error.message);
      return (data ?? []) as MedicionGuardada[];
    });
  const { nuevas, yaEstaban } = filtrarNuevas(lectura.filas, ultima);

  const empresaId = empresaMayoritaria(lectura.vehiculos, porMatricula);

  // Los que el arco mide y no están entre nuestros activos, solo si traen
  // medición. El que no existe se da de alta; el que está DE BAJA en esa
  // empresa no se toca (la clave única lo impediría, y el informe lo repetiría
  // cada día): va a su lista y solo avisa si el arco lo ha medido hace poco.
  const conMedicion = new Set(nuevas.map((f) => f.matricula));
  const desconocidos = lectura.vehiculos.filter((v) => conMedicion.has(v.matricula) && !porMatricula.has(v.matricula));
  const deBajaAqui = new Set(
    todos.filter((v) => v.activo !== true && empresaId != null && v.empresa_id === empresaId).map(mat),
  );
  const reparto = repartirDesconocidos(desconocidos, deBajaAqui, ultimaDelInforme(nuevas), new Date());
  avisos.push(...reparto.avisos);
  const faltan = reparto.aCrear;
  const altas: string[] = [];
  if (faltan.length) {
    if (!empresaId) {
      avisos.push(
        `${faltan.length} vehículos del informe no están dados de alta y no sé de qué empresa son. ` +
        `No se han creado.`);
    } else {
      const { data: tipos } = await supabase
        .from("tc_tipos_vehiculo").select("id, nombre, configuracion_ejes").eq("activo", true);
      for (const v of faltan) {
        const tipoId = tipoPara(v, (tipos ?? []) as any[]);
        if (!tipoId) {
          avisos.push(`${v.matricula}: no hay ningún tipo para "${v.tipoCheckpoint}", no se da de alta`);
          continue;
        }
        const { error } = await supabase.from("tc_vehiculos").insert({
          empresa_id: empresaId, matricula: v.matricula, numero_unidad: v.idFlota,
          tipo_vehiculo_id: tipoId, km_actual: 0, origen_km: "manual", activo: true,
        });
        if (error) { avisos.push(`${v.matricula}: no se ha podido dar de alta (${error.message})`); continue; }
        altas.push(v.matricula);
      }
      if (altas.length) {
        const { data: nuevosVeh } = await supabase
          .from("tc_vehiculos").select("id, matricula, empresa_id, tipo_vehiculo_id").in("matricula", altas);
        for (const v of (nuevosVeh ?? []) as any[]) {
          porMatricula.set(String(v.matricula).trim().toUpperCase(), v);
        }
      }
    }
  }

  const { mediciones, revisiones, conKilometraje, sinKilometraje, avisos: avisosCarga } =
    await cargar(nuevas, porMatricula, lectura.vehiculos, empresaId);

  return {
    mediciones, revisiones, altas, conKilometraje, sinKilometraje,
    yaCargados: yaEstaban,
    sinMedir: lectura.sinMedir,
    deBaja: reparto.deBaja,
    avisos: [...avisos, ...avisosCarga],
    empresaId,
  };
}

interface ResultadoCarga {
  mediciones: number;
  revisiones: number;
  conKilometraje: number;
  sinKilometraje: string[];
  avisos: string[];
}

const CARGA_VACIA: ResultadoCarga = {
  mediciones: 0, revisiones: 0, conKilometraje: 0, sinKilometraje: [], avisos: [],
};

/** Crea las revisiones y su detalle. Reimportar actualiza, no duplica. */
async function cargar(
  filas: FilaCheckpoint[],
  porMatricula: Map<string, { id: string; empresa_id: string; tipo_vehiculo_id: string | null }>,
  vehiculos: VehiculoCheckpoint[],
  empresaId: string | null,
): Promise<ResultadoCarga> {
  const avisos = new Set<string>();
  if (!filas.length) return CARGA_VACIA;

  // Posiciones por tipo, una vez.
  const tiposUsados = [...new Set(
    filas.map((f) => porMatricula.get(f.matricula)?.tipo_vehiculo_id).filter(Boolean),
  )] as string[];
  const posPorTipo = new Map<string, any[]>();
  if (tiposUsados.length) {
    const { data } = await supabase.from("tc_posiciones_vehiculo")
      .select("id, tipo_vehiculo_id, codigo_posicion, eje, lado, interior_exterior, orden_visual")
      .in("tipo_vehiculo_id", tiposUsados).eq("activo", true);
    for (const p of (data ?? []) as any[]) {
      if (!posPorTipo.has(p.tipo_vehiculo_id)) posPorTipo.set(p.tipo_vehiculo_id, []);
      posPorTipo.get(p.tipo_vehiculo_id)!.push(p);
    }
    for (const ps of posPorTipo.values()) ps.sort((a, b) => (a.orden_visual ?? 0) - (b.orden_visual ?? 0));
  }

  // Una revisión por vehículo y fecha.
  interface Grupo { veh: { id: string; empresa_id: string; tipo_vehiculo_id: string | null }; fecha: string; medido: Date; filas: FilaCheckpoint[] }
  const grupos = new Map<string, Grupo>();
  for (const f of filas) {
    const veh = porMatricula.get(f.matricula);
    if (!veh) continue;
    if (!veh.tipo_vehiculo_id || !posPorTipo.get(veh.tipo_vehiculo_id)?.length) {
      avisos.add(`${f.matricula}: su tipo no tiene posiciones, se salta`);
      continue;
    }
    const fecha = iso(f.medidoAt!);
    const k = `${veh.id}|${fecha}`;
    if (!grupos.has(k)) grupos.set(k, { veh, fecha, medido: f.medidoAt!, filas: [] });
    const g = grupos.get(k)!;
    if (f.medidoAt! > g.medido) g.medido = f.medidoAt!;
    g.filas.push(f);
  }
  if (!grupos.size) return { ...CARGA_VACIA, avisos: [...avisos] };

  // Qué revisiones ya existen, paginado y acotado por fecha. Ver
  // `leerExistentes`: hacerlo mal fue lo que duplicó 8.180 revisiones.
  const vehIds = [...new Set([...grupos.values()].map((g) => g.veh.id))];
  const fechas = [...grupos.values()].map((g) => g.fecha).sort();
  const { mapRev, aMedianoche } = await leerExistentes(
    vehIds, fechas[0], fechas[fechas.length - 1],
    async (lote, fechaMin, fechaMax, desde, hasta) => {
      const { data, error } = await supabase.from("revisiones_vehiculo")
        .select("id, vehiculo_id, fecha_revision, medido_at")
        .in("vehiculo_id", lote)
        .gte("fecha_revision", fechaMin)
        .lte("fecha_revision", fechaMax)
        .order("fecha_revision", { ascending: true })
        .order("id", { ascending: true })   // desempate estable: sin esto una
        .range(desde, hasta);               // página puede repetir o saltarse filas
      if (error) throw new Error("Revisiones existentes: " + error.message);
      return (data ?? []) as RevisionExistente[];
    });

  for (const k of aMedianoche) {
    const g = grupos.get(k);
    const id = mapRev.get(k);
    if (!g || !id) continue;
    const real = g.medido.toISOString();
    if (real.match(/T00:00:00(\.0+)?(Z|\+00:00)$/)) continue; // el arco midió a esa hora
    await supabase.from("revisiones_vehiculo").update({ medido_at: real }).eq("id", id);
  }

  const porCrear = [...grupos.values()].filter((g) => !mapRev.has(`${g.veh.id}|${g.fecha}`));
  // Las revisiones que YA estaban: sus mediciones hay que mirarlas antes de
  // escribir encima. Se apuntan ahora, antes de que `mapRev` gane las nuevas.
  const revisionesQueYaEstaban = [...grupos.values()]
    .map((g) => mapRev.get(`${g.veh.id}|${g.fecha}`))
    .filter(Boolean) as string[];
  for (let i = 0; i < porCrear.length; i += 200) {
    const parte = porCrear.slice(i, i + 200).map((g) => ({
      empresa_id: g.veh.empresa_id, vehiculo_id: g.veh.id, fecha_revision: g.fecha,
      estado_revision: "completada", medido_at: g.medido.toISOString(),
    }));
    const { data, error } = await supabase.from("revisiones_vehiculo")
      .insert(parte).select("id, vehiculo_id, fecha_revision");
    if (error) throw new Error("Revisiones: " + error.message);
    for (const r of (data ?? []) as any[]) {
      mapRev.set(`${r.vehiculo_id}|${String(r.fecha_revision).slice(0, 10)}`, r.id);
    }
  }

  // ── El kilometraje de cada revisión nueva ─────────────────────────────────
  //
  // Va DESPUÉS de crear las revisiones, y no dentro del insert, a propósito: es
  // la única parte de esta importación que depende de que un proveedor externo
  // conteste. Preguntando antes, una caída de Movertis se llevaría por delante
  // las profundidades y las presiones de toda la flota; preguntando después, lo
  // único que falta es un número, y la revisión ya está guardada.
  //
  // El arco no lee kilómetros: salen de la telemática, y solo valen si se puede
  // demostrar que el vehículo no se ha movido desde que se le midió. Eso lo
  // decide `kilometrajeParaRevision`, que nunca lanza.
  const kmDeRevisiones = await ponerKilometraje(porCrear, mapRev, empresaId);

  // Montajes existentes, para colgar cada medición de su neumático si lo hay.
  //
  // A páginas: 200 vehículos son más de mil ruedas, y la base cortaba en mil
  // sin avisar. A los vehículos de fuera del corte se les guardaba la
  // medición SIN neumático (3.761 en sesenta días, a 3/12/2026).
  type Montaje = MontajeActual & { vehiculo_id: string; posicion_id: string };
  const mapMontaje = new Map<string, MontajeActual>();
  for (let i = 0; i < vehIds.length; i += 200) {
    const lote = vehIds.slice(i, i + 200);
    const montajes = await leerEntero<Montaje>(async (desde, hasta) => {
      const { data, error } = await supabase.from("tc_montajes_actuales")
        .select("vehiculo_id, posicion_id, neumatico_id, fecha_montaje, tecnico_id")
        .in("vehiculo_id", lote)
        .order("id", { ascending: true }).range(desde, hasta);
      if (error) throw new Error("Montajes: " + error.message);
      return (data ?? []) as Montaje[];
    }, "los neumáticos montados");
    for (const m of montajes) mapMontaje.set(`${m.vehiculo_id}|${m.posicion_id}`, m);
  }

  const detalles: any[] = [];
  for (const g of grupos.values()) {
    const revId = mapRev.get(`${g.veh.id}|${g.fecha}`);
    if (!revId) continue;
    const ps = posPorTipo.get(g.veh.tipo_vehiculo_id!)!;
    for (const f of g.filas) {
      // Por código y, si el tipo usa otra nomenclatura, por las señas de la
      // rueda: eje, lado e interior/exterior. Los tipos sembrados en la Fase 3
      // llaman DEL_IZQ a lo que aquí es E1_IZQ.
      const p = ps.find((x) => String(x.codigo_posicion).toUpperCase() === f.codigoPosicion)
        ?? ps.find((x) => x.eje === f.eje && String(x.lado ?? "") === f.lado
              && (x.interior_exterior ?? null) === f.interiorExterior);
      if (!p) { avisos.add(`${f.matricula}: su tipo no tiene la posición ${f.codigoPosicion}`); continue; }
      detalles.push({
        revision_id: revId, empresa_id: g.veh.empresa_id, vehiculo_id: g.veh.id, posicion_id: p.id,
        // Del que hay montado, salvo que se montara DESPUÉS de esta medición:
        // entonces la medida es de la goma anterior. Ver `neumaticoMedido`.
        neumatico_id: neumaticoMedido(mapMontaje.get(`${g.veh.id}|${p.id}`), g.fecha),
        profundidad_mm: f.profundidadMm, presion_bar: f.presionBar,
        metodo_profundidad: f.profundidadMm != null ? "checkpoint" : null,
        metodo_presion: f.presionBar != null ? "checkpoint" : null,
        // Aquí NO va la medida. revisiones_neumaticos_detalle no tiene esa
        // columna y PostgREST rechaza el lote entero, no la columna sobrante:
        // una medición es lo que marca el arco, y la medida ya vive en el
        // vehículo y en el neumático.
        no_accesible: false, neumatico_ausente: false,
      });
    }
  }

  // Lo que ya hay guardado en las revisiones que existían. Sin mirarlo, la
  // segunda pasada de un mismo día se reescribía en cada importación, y cada
  // reescritura volvía a decidir de qué neumático era la medición con lo que
  // hubiera montado ESE día. Ver `medicionesAEscribir`.
  const guardadas: MedicionYaEscrita[] = [];
  for (let i = 0; i < revisionesQueYaEstaban.length; i += 100) {
    const lote = revisionesQueYaEstaban.slice(i, i + 100);
    guardadas.push(...await leerEntero<MedicionYaEscrita>(async (desde, hasta) => {
      const { data, error } = await supabase.from("revisiones_neumaticos_detalle")
        .select("revision_id, posicion_id, neumatico_id, profundidad_mm, presion_bar")
        .in("revision_id", lote)
        .order("id", { ascending: true }).range(desde, hasta);
      if (error) throw new Error("Mediciones de las revisiones existentes: " + error.message);
      return (data ?? []) as MedicionYaEscrita[];
    }, "las mediciones de las revisiones que ya existían"));
  }
  const { escribir } = medicionesAEscribir(detalles, guardadas);

  for (let i = 0; i < escribir.length; i += 400) {
    const { error } = await supabase.from("revisiones_neumaticos_detalle")
      .upsert(escribir.slice(i, i + 400), { onConflict: "revision_id,posicion_id" });
    if (error) throw new Error("Detalle de revisión: " + error.message);
  }

  return {
    // Las que se han ESCRITO, no las que traía el informe: antes este número
    // contaba también lo que se volvía a escribir igual, y no decía nada.
    mediciones: escribir.length,
    revisiones: porCrear.length,
    conKilometraje: kmDeRevisiones.conKilometraje,
    sinKilometraje: kmDeRevisiones.sinKilometraje,
    avisos: [...avisos],
  };
}

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function empresaMayoritaria(
  vehiculos: VehiculoCheckpoint[],
  porMatricula: Map<string, { empresa_id: string }>,
): string | null {
  const cuenta = new Map<string, number>();
  for (const v of vehiculos) {
    const e = porMatricula.get(v.matricula)?.empresa_id;
    if (e) cuenta.set(e, (cuenta.get(e) ?? 0) + 1);
  }
  let mejor: string | null = null; let n = 0;
  for (const [e, c] of cuenta) if (c > n) { mejor = e; n = c; }
  return mejor;
}

function tipoPara(
  v: VehiculoCheckpoint,
  tipos: { id: string; nombre: string; configuracion_ejes?: string | null }[],
): string | null {
  const cfg = v.ejes.join("x");
  if (!cfg) return null;
  const porCfg = tipos.find((t) => (t.configuracion_ejes ?? "").toLowerCase() === cfg);
  if (porCfg) return porCfg.id;
  for (const nombre of TIPO_POR_EJES[cfg] ?? []) {
    const t = tipos.find((x) => x.nombre === nombre);
    if (t) return t.id;
  }
  return null;
}

/**
 * Le pone kilometraje a las revisiones que se acaban de crear.
 *
 * ── Solo a las NUEVAS ───────────────────────────────────────────────────────
 *
 * Reimportar el informe de la semana pasada no debe volver a preguntar por 196
 * vehículos ni, peor, reescribir un kilometraje que ya se guardó con su prueba
 * en el momento bueno. Cuanto más se tarda en preguntar, más probable es que el
 * autobús haya salido y la respuesta pase de un número a un null: un segundo
 * intento no mejora el dato, lo empeora.
 *
 * ── De a poco, y sin poder atascarse ────────────────────────────────────────
 *
 * Son dos llamadas HTTP al proveedor por vehículo, y un informe semanal trae la
 * flota entera. En serie eso son minutos con el worker del correo bloqueado; de
 * golpe, doscientas peticiones simultáneas contra una API que ya devuelve 502
 * cuando se le pide de más. Así que van en tandas pequeñas.
 *
 * Y ninguna puede tumbar la importación: `kilometrajeParaRevision` no lanza, y
 * el `update` que falla se anota como aviso. Las presiones y profundidades ya
 * están guardadas antes de llegar aquí.
 */
const TANDA_KM = 5;

async function ponerKilometraje(
  porCrear: { veh: { id: string }; fecha: string; medido: Date }[],
  mapRev: Map<string, string>,
  empresaId: string | null,
): Promise<{ conKilometraje: number; sinKilometraje: string[] }> {
  const sinKilometraje: string[] = [];
  if (!porCrear.length) return { conKilometraje: 0, sinKilometraje };
  if (!empresaId) {
    // Sin empresa no hay tenant al que preguntar. Pasa cuando el informe trae
    // solo vehículos que no conocemos, y entonces no hay revisiones tampoco.
    return { conKilometraje: 0, sinKilometraje: ["sin empresa: no se pudo preguntar a la telemática"] };
  }

  const { kilometrajeParaRevision } = await import("./kilometrajeRevision.ts");
  let conKilometraje = 0;

  for (let i = 0; i < porCrear.length; i += TANDA_KM) {
    const tanda = porCrear.slice(i, i + TANDA_KM);
    await Promise.all(
      tanda.map(async (g) => {
        const revId = mapRev.get(`${g.veh.id}|${g.fecha}`);
        if (!revId) return;

        const km = await kilometrajeParaRevision({
          tcEmpresaId: empresaId,
          tcVehicleId: g.veh.id,
          medidoAt: g.medido,
          correlationId: `checkpoint:${g.fecha}:${revId}`,
        });

        if (km.km === null) {
          sinKilometraje.push(`${g.veh.id}: ${km.nota}`);
          return;
        }

        const { error } = await supabase
          .from("revisiones_vehiculo")
          .update({
            km_vehiculo: km.km,
            origen_km: km.origen,
            km_capturado_at: km.capturadoAt?.toISOString() ?? null,
            km_desfase_min: km.desfaseMin,
            // La nota va a las observaciones de la revisión porque es donde la
            // ve quien audita el dato después. Un número sin procedencia es lo
            // que el Telematics Hub existe para no producir.
            observaciones: km.nota,
          })
          .eq("id", revId);
        if (error) {
          sinKilometraje.push(`${g.veh.id}: no se pudo guardar el kilometraje (${error.message})`);
          return;
        }
        conKilometraje++;
      }),
    );
  }

  return { conKilometraje, sinKilometraje };
}
