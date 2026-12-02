/**
 * Qué se hizo en cada intervención, dicho con etiquetas: NEUMÁTICOS,
 * EQUILIBRADO, PINCHAZO, ALINEACIÓN, TACÓGRAFO. Una intervención puede llevar
 * varias (cambio de ruedas + equilibrado + alineación). Jordi, 02/12/2026.
 *
 * Salen de lo que la intervención tiene DENTRO, no de un campo que alguien
 * rellena: sus servicios del parte (tc_intervencion_servicios) y sus
 * operaciones de neumático (operaciones_neumaticos). Así valen también para el
 * histórico importado de GENES, que no tiene operaciones pero sí servicios.
 *
 * La MISMA regla está en SQL, en tc_intervenciones_por_etiqueta (migración
 * tyrecontrol_etiquetas_intervencion.sql), que es la que filtra el listado
 * paginado. Si se cambia aquí, se cambia allí: una prueba comprueba que los
 * códigos coinciden.
 */

export type Etiqueta = "neumaticos" | "equilibrado" | "pinchazo" | "alineacion" | "tacografo";

export interface DefinicionEtiqueta {
  nombre: string;
  /** Códigos de tc_cat_servicios que la ponen. */
  servicios: string[];
  /** tipo_operacion de operaciones_neumaticos (no anuladas) que la ponen. */
  operaciones: string[];
  /** tc_intervenciones.tipo_principal que la pone. */
  tipoPrincipal?: string;
}

/** En el orden en que se enseñan. */
export const ETIQUETAS: Record<Etiqueta, DefinicionEtiqueta> = {
  neumaticos: {
    nombre: "Neumáticos",
    servicios: ["desmontar_montar_cubierta", "quitar_poner_rueda", "rayados", "valvulas"],
    operaciones: ["montaje", "desmontaje", "sustitucion", "cambio_posicion", "intercambio", "correccion_montado", "correccion_posicion"],
  },
  equilibrado: { nombre: "Equilibrado", servicios: ["equilibrado"], operaciones: [] },
  pinchazo: { nombre: "Pinchazo", servicios: ["pinchazo"], operaciones: ["reparacion"] },
  alineacion: { nombre: "Alineación", servicios: ["alineacion_standard", "alineacion_compleja"], operaciones: ["alineacion"] },
  tacografo: { nombre: "Tacógrafo", servicios: ["revision_tacografo"], operaciones: [], tipoPrincipal: "tacografo" },
};

export const ORDEN_ETIQUETAS = Object.keys(ETIQUETAS) as Etiqueta[];

/** Lo que hace falta de una intervención para saber sus etiquetas. */
export interface ContenidoIntervencion {
  tipo_principal?: string | null;
  servicios?: Array<{ servicio: string }> | null;
  ops_etiqueta?: Array<{ tipo_operacion: string | null; is_anulada?: boolean | null }> | null;
}

export function etiquetasDe(i: ContenidoIntervencion): Etiqueta[] {
  const srv = new Set((i.servicios ?? []).map((s) => s.servicio));
  const ops = new Set((i.ops_etiqueta ?? []).filter((o) => !o.is_anulada).map((o) => o.tipo_operacion ?? ""));
  return ORDEN_ETIQUETAS.filter((e) => {
    const d = ETIQUETAS[e];
    return d.servicios.some((s) => srv.has(s)) || d.operaciones.some((o) => ops.has(o))
      || (!!d.tipoPrincipal && i.tipo_principal === d.tipoPrincipal);
  });
}

// ── Las alineaciones de un vehículo ────────────────────────────────────────

export interface IntervencionConAlineacion extends ContenidoIntervencion {
  id: string;
  fecha: string;
  numero?: string | null;
  mecanico_km?: number | string | null;
  ops_etiqueta?: Array<{ tipo_operacion: string | null; is_anulada?: boolean | null; km_vehiculo?: number | string | null }> | null;
}

export interface Alineacion<T> {
  intervencion: T;
  fecha: string;
  /** standard / compleja según el servicio del parte; null si solo consta la operación. */
  tipo: "standard" | "compleja" | null;
  km: number | null;
  /** Lo demás que se hizo en el mismo trabajo. */
  ademas: Etiqueta[];
}

/** Las alineaciones, de la más reciente a la más antigua. */
export function alineacionesDe<T extends IntervencionConAlineacion>(intervenciones: T[]): Alineacion<T>[] {
  return intervenciones
    .filter((i) => etiquetasDe(i).includes("alineacion"))
    .map((i) => {
      const srv = new Set((i.servicios ?? []).map((s) => s.servicio));
      const kmOps = (i.ops_etiqueta ?? []).map((o) => Number(o.km_vehiculo)).filter((k) => Number.isFinite(k) && k > 0);
      const km = Number(i.mecanico_km) > 0 ? Number(i.mecanico_km) : kmOps.length ? Math.max(...kmOps) : null;
      return {
        intervencion: i,
        fecha: i.fecha,
        tipo: srv.has("alineacion_compleja") ? "compleja" as const : srv.has("alineacion_standard") ? "standard" as const : null,
        km,
        ademas: etiquetasDe(i).filter((e) => e !== "alineacion"),
      };
    })
    .sort((a, b) => b.fecha.localeCompare(a.fecha));
}
