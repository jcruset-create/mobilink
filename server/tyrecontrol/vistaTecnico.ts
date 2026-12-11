/**
 * Fase 2 · F2-2 — Lo que ve el técnico de un vehículo vinculado (decisión D3).
 *
 * El técnico está en la cuneta con la rueda delante: necesita saber qué
 * neumático hay en cada posición y nada más. Por eso esto es una LISTA BLANCA:
 * se construye cada objeto campo a campo, nunca copiando ni filtrando el
 * estado de TC. Un campo nuevo en `EstadoVehiculoTc` no llega al técnico hasta
 * que alguien lo añada aquí a propósito.
 *
 * Fuera, siempre: la empresa de TC, el vehículo (matrícula, flota, cliente),
 * todo lo económico, el simulacro, los montajes, kilómetros, alertas, fotos y
 * demás datos de revisiones.
 *
 * «Última profundidad disponible»: la que TC mantiene como actual
 * (`profundidad_actual_mm`); si no la tiene, la de la última revisión. Se dice
 * de dónde sale, porque no son el mismo dato (ver `NeumaticoTc` en types.ts).
 */

import type { EstadoVehiculoTc, PosicionTc } from "./types.ts";

export type NeumaticoTecnico = {
  marca: string | null;
  modelo: string | null;
  medida: string | null;
  dot: string | null;
  identificacion: { numeroSerie: string | null; rfid: string | null };
};

export type ProfundidadTecnico = {
  mm: number;
  origen: "actual" | "revision";
  /** Solo si sale de una revisión: cuándo se midió. */
  fecha: string | null;
} | null;

export type PosicionTecnico = {
  posicionId: string;
  codigo: string;
  eje: number | null;
  lado: string | null;
  interiorExterior: string | null;
  neumatico: NeumaticoTecnico | null;
  ultimaProfundidad: ProfundidadTecnico;
};

export type VistaTecnicoVehiculo = { posiciones: PosicionTecnico[] };

const texto = (v: unknown): string | null => (v == null || v === "" ? null : String(v));
const numero = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function ultimaProfundidad(p: PosicionTc): ProfundidadTecnico {
  const actual = numero(p.neumatico?.profundidadActualMm);
  if (actual != null) return { mm: actual, origen: "actual", fecha: null };
  // La revisión es de la POSICIÓN: solo vale si hay neumático montado, y no si
  // la revisión dice que no había neumático o no se pudo medir.
  const r = p.ultimaRevision;
  const deRevision = p.neumatico && r && !r.neumaticoAusente && !r.noAccesible ? numero(r.profundidadMm) : null;
  if (deRevision != null) return { mm: deRevision, origen: "revision", fecha: texto(r?.fecha) };
  return null;
}

/** Una posición, campo a campo. */
export function posicionParaTecnico(p: PosicionTc): PosicionTecnico {
  const n = p.neumatico;
  return {
    posicionId: String(p.posicionId),
    codigo: String(p.codigoPosicion),
    eje: numero(p.eje),
    lado: texto(p.lado),
    interiorExterior: texto(p.interiorExterior),
    neumatico: n ? {
      marca: texto(n.marca),
      modelo: texto(n.modelo),
      medida: texto(n.medida),
      dot: texto(n.dot),
      identificacion: { numeroSerie: texto(n.numeroSerie), rfid: texto(n.rfid) },
    } : null,
    ultimaProfundidad: ultimaProfundidad(p),
  };
}

/** El vehículo vinculado tal y como lo ve el técnico. Sin datos del vehículo ni de la empresa. */
export function vistaTecnicoVehiculo(estado: Pick<EstadoVehiculoTc, "posiciones"> | null | undefined): VistaTecnicoVehiculo {
  const posiciones = [...(estado?.posiciones ?? [])]
    .sort((a, b) => (a.ordenVisual ?? 0) - (b.ordenVisual ?? 0))
    .map(posicionParaTecnico);
  return { posiciones };
}
