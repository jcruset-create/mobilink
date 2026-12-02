/**
 * Presión de neumáticos y consumo: ¿gasta más un vehículo los días que rueda
 * con los neumáticos bajos? Puro, para poder probarlo.
 *
 * ── Cómo se mide ────────────────────────────────────────────────────────────
 *
 *   · La unidad es el VEHÍCULO-DÍA: cada tramo entre dos fotos de madrugada
 *     del contador del aparato (litros y km). Solo tramos limpios: 50 km o
 *     más, sin aviso del contador, de 30 h o menos y con cifra creíble.
 *   · La presión de ese día es la de la ÚLTIMA REVISIÓN hecha ese día o antes,
 *     de como mucho 7 días (decidido con Jordi, 02/12/2026). Más vieja, el
 *     tramo no cuenta.
 *   · La presión objetivo: la configurada para el vehículo y eje, o para su
 *     tipo y eje (tc_presiones_objetivo); si no hay, 8,0 bar para autobús y
 *     autocar (Jordi, 02/12/2026). Los demás tipos quedan fuera hasta que
 *     tengan una.
 *   · CADA VEHÍCULO CONTRA SÍ MISMO: comparar un autobús con otro mezcla
 *     modelo, ruta, carga y conductor. Se resta a cada tramo la media del
 *     propio vehículo y se mira si sus días de presión baja gastan más que
 *     sus días buenos. La pendiente sale de una regresión con esas
 *     diferencias (efecto fijo por vehículo), con su margen de error.
 *
 * ── Lo que se puede esperar ─────────────────────────────────────────────────
 *
 * El efecto conocido es pequeño (1–3 % de consumo por cada 10–20 % de
 * presión baja) y el consumo diario baila mucho más. Con pocos datos lo
 * honrado es decir «todavía no hay datos suficientes», y eso es lo que sale.
 */

import { tramos, type Delta } from "../lecturasAparato/calculo.ts";
import { aFoto, type FilaLectura } from "./consumo.ts";

/** Antigüedad máxima de la revisión que da la presión de un día. */
export const DIAS_VALIDEZ_PRESION = 7;
/** Presión objetivo por defecto, por tipo de vehículo (bar). */
export const OBJETIVO_POR_TIPO: Record<string, number> = { autobus: 8.0, autocar: 8.0 };
/** Mínimos para dar un veredicto. */
export const MIN_TRAMOS = 200;
export const MIN_VEHICULOS = 10;

export interface RuedaMedida { eje: number | null; presion: number }
export interface RevisionPresion { vehiculoId: string; fecha: string; ruedas: RuedaMedida[] }
/** Presión objetivo configurada: por vehículo o por tipo, y por eje (null = todos). */
export interface ObjetivoConfig { vehiculoId: string | null; tipoId: string | null; eje: number | null; bar: number }
export interface VehiculoPresion { id: string; tipoId: string | null; tipo: string | null }

export type Grupo = "correcta" | "algo_baja" | "baja";
export const NOMBRE_GRUPO: Record<Grupo, string> = {
  correcta: "Correcta (hasta −5 %)", algo_baja: "Algo baja (−5 % a −10 %)", baja: "Baja (más de −10 %)",
};

export interface PuntoTramo { vehiculoId: string; fecha: string; km: number; litros: number; l100: number; desv: number; grupo: Grupo }

const norm = (t: string | null) => (t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/** La presión objetivo de una rueda, o null si su vehículo no tiene. */
export function objetivoDe(v: VehiculoPresion, eje: number | null, config: ObjetivoConfig[]): number | null {
  const de = (f: (c: ObjetivoConfig) => boolean) => config.find(f)?.bar ?? null;
  return de((c) => c.vehiculoId === v.id && c.eje === eje)
    ?? de((c) => c.vehiculoId === v.id && c.eje == null)
    ?? de((c) => c.vehiculoId == null && c.tipoId != null && c.tipoId === v.tipoId && c.eje === eje)
    ?? de((c) => c.vehiculoId == null && c.tipoId != null && c.tipoId === v.tipoId && c.eje == null)
    ?? OBJETIVO_POR_TIPO[norm(v.tipo)] ?? null;
}

/** Desviación media de presión (%) de una revisión respecto a su objetivo. */
export function desviacion(rev: RevisionPresion, v: VehiculoPresion, config: ObjetivoConfig[]): number | null {
  const ds: number[] = [];
  for (const r of rev.ruedas) {
    const obj = objetivoDe(v, r.eje, config);
    if (obj == null || !(obj > 0) || !(r.presion > 0)) continue;
    ds.push(((r.presion - obj) / obj) * 100);
  }
  return ds.length ? ds.reduce((a, b) => a + b, 0) / ds.length : null;
}

export const grupoDe = (desv: number): Grupo => (desv >= -5 ? "correcta" : desv >= -10 ? "algo_baja" : "baja");

const diasEntre = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

/** ¿Tramo limpio para el análisis? */
export function tramoLimpio(t: Delta): boolean {
  return t.aviso == null && t.km != null && t.km >= 50 && t.litros != null && t.litros > 0
    && t.horasTranscurridas <= 30 && t.l100 != null && t.l100 >= 5 && t.l100 <= 120;
}

/** Cada tramo limpio con la presión de su última revisión válida. */
export function puntos(
  filas: FilaLectura[], revisiones: RevisionPresion[], vehiculos: Map<string, VehiculoPresion>,
  config: ObjetivoConfig[], desde: string, hasta: string,
): { puntos: PuntoTramo[]; sinObjetivo: number; sinPresion: number } {
  const revPorVeh = new Map<string, RevisionPresion[]>();
  for (const r of revisiones) revPorVeh.set(r.vehiculoId, [...(revPorVeh.get(r.vehiculoId) ?? []), r]);
  for (const l of revPorVeh.values()) l.sort((a, b) => a.fecha.localeCompare(b.fecha));
  const fotosPorVeh = new Map<string, FilaLectura[]>();
  for (const f of filas) if (f.vehiculo_id) fotosPorVeh.set(f.vehiculo_id, [...(fotosPorVeh.get(f.vehiculo_id) ?? []), f]);

  const out: PuntoTramo[] = [];
  let sinObjetivo = 0, sinPresion = 0;
  for (const [id, fs] of fotosPorVeh) {
    const v = vehiculos.get(id);
    if (!v || objetivoDe(v, null, []) == null && !revisionesConObjetivo(v, config)) { sinObjetivo++; continue; }
    const revs = revPorVeh.get(id) ?? [];
    for (const t of tramos(fs.map(aFoto))) {
      if (t.desde < desde || t.desde > hasta || !tramoLimpio(t)) continue;
      let rev: RevisionPresion | undefined;
      for (const r of revs) if (r.fecha <= t.desde) rev = r; else break;
      if (!rev || diasEntre(rev.fecha, t.desde) > DIAS_VALIDEZ_PRESION) { sinPresion++; continue; }
      const d = desviacion(rev, v, config);
      if (d == null) { sinPresion++; continue; }
      out.push({ vehiculoId: id, fecha: t.desde, km: t.km!, litros: t.litros!, l100: t.l100!, desv: Math.round(d * 10) / 10, grupo: grupoDe(d) });
    }
  }
  return { puntos: out, sinObjetivo, sinPresion };
}

/** ¿Tiene el vehículo alguna presión objetivo configurada? */
function revisionesConObjetivo(v: VehiculoPresion, config: ObjetivoConfig[]): boolean {
  return config.some((c) => c.vehiculoId === v.id || (c.vehiculoId == null && c.tipoId != null && c.tipoId === v.tipoId));
}

export interface ResultadoGrupo { grupo: Grupo; nombre: string; tramos: number; vehiculos: number; km: number; litros: number; l100: number | null; vsSusDiasBuenos: number | null }
export interface EfectoVehiculo { vehiculoId: string; tramos: number; tramosBajos: number; desvMedia: number; l100Buenos: number | null; l100Bajos: number | null; litrosExtra: number | null }
export interface Pendiente { porPunto: number; ic95: [number, number]; n: number; vehiculos: number }

export interface ResultadoPresionConsumo {
  tramos: number;
  vehiculos: number;
  sinObjetivo: number;
  sinPresion: number;
  grupos: ResultadoGrupo[];
  /** % de consumo por cada 1 % de presión (negativo: menos presión, más gasto). */
  pendiente: Pendiente | null;
  /** «suficientes» si hay muestra y la pendiente es clara; «sin_efecto» si hay muestra pero el margen cruza el cero. */
  estado: "faltan_datos" | "sin_efecto" | "efecto";
  veredicto: string;
  puntos: PuntoTramo[];
  porVehiculo: EfectoVehiculo[];
}

const l100De = (litros: number, km: number) => (km > 0 ? Math.round((1000 * litros) / km) / 10 : null);
const coma = (v: number, dec = 1) => v.toFixed(dec).replace(".", ",");

export function analizarPresionConsumo(
  filas: FilaLectura[], revisiones: RevisionPresion[], vehiculos: Map<string, VehiculoPresion>,
  config: ObjetivoConfig[], desde: string, hasta: string,
): ResultadoPresionConsumo {
  const { puntos: ps, sinObjetivo, sinPresion } = puntos(filas, revisiones, vehiculos, config, desde, hasta);

  // La media de cada vehículo (para restarla) y la de sus días buenos.
  const porVeh = new Map<string, PuntoTramo[]>();
  for (const p of ps) porVeh.set(p.vehiculoId, [...(porVeh.get(p.vehiculoId) ?? []), p]);

  // Regresión con efecto fijo por vehículo: y = % sobre la media del vehículo,
  // x = desviación de presión menos la media del vehículo.
  let sxx = 0, sxy = 0, n = 0;
  const datos: Array<{ x: number; y: number }> = [];
  let vehiculosConVariacion = 0;
  for (const l of porVeh.values()) {
    if (l.length < 2) continue;
    const km = l.reduce((a, p) => a + p.km, 0);
    const mediaL100 = (1000 * l.reduce((a, p) => a + p.litros, 0) / km) / 10;
    const mediaX = l.reduce((a, p) => a + p.desv, 0) / l.length;
    let varia = false;
    for (const p of l) {
      const x = p.desv - mediaX, y = (p.l100 / mediaL100 - 1) * 100;
      if (Math.abs(x) > 0.5) varia = true;
      datos.push({ x, y }); sxx += x * x; sxy += x * y; n++;
    }
    if (varia) vehiculosConVariacion++;
  }
  const grupos = porVeh.size;
  let pendiente: Pendiente | null = null;
  if (n > grupos + 2 && sxx > 0) {
    const b = sxy / sxx;
    const sse = datos.reduce((a, d) => a + (d.y - b * d.x) ** 2, 0);
    const se = Math.sqrt(sse / (n - grupos - 1) / sxx);
    pendiente = { porPunto: Math.round(b * 1000) / 1000, ic95: [Math.round((b - 1.96 * se) * 1000) / 1000, Math.round((b + 1.96 * se) * 1000) / 1000], n, vehiculos: vehiculosConVariacion };
  }

  const suficientes = ps.length >= MIN_TRAMOS && vehiculosConVariacion >= MIN_VEHICULOS && pendiente != null;
  const claro = suficientes && pendiente!.ic95[1] < 0;
  const estado: ResultadoPresionConsumo["estado"] = !suficientes ? "faltan_datos" : claro ? "efecto" : "sin_efecto";
  const veredicto = estado === "faltan_datos"
    ? `Todavía no hay datos suficientes: ${ps.length} vehículo-días con presión y consumo y ${vehiculosConVariacion} vehículos con días de presión distinta (hacen falta ${MIN_TRAMOS} y ${MIN_VEHICULOS}). Se irá llenando solo con las lecturas de cada madrugada.`
    : estado === "efecto"
      ? `Con ${ps.length} vehículo-días: rodar un 10 % por debajo de la presión se asocia a un +${coma(-pendiente!.porPunto * 10)} % de consumo (entre +${coma(-pendiente!.ic95[1] * 10)} % y +${coma(-pendiente!.ic95[0] * 10)} %), comparando cada vehículo consigo mismo.`
      : `Con ${ps.length} vehículo-días no se aprecia que la presión cambie el consumo: el efecto de rodar un 10 % por debajo estaría entre ${coma(-pendiente!.ic95[1] * 10)} % y +${coma(-pendiente!.ic95[0] * 10)} %, y eso incluye el cero.`;

  // Por grupos: L/100 km y cuánto más que los días buenos de esos mismos vehículos.
  const buenos = new Map<string, number | null>();
  for (const [id, l] of porVeh) {
    const b = l.filter((p) => p.grupo === "correcta");
    buenos.set(id, b.length ? l100De(b.reduce((a, p) => a + p.litros, 0), b.reduce((a, p) => a + p.km, 0)) : null);
  }
  const resultadoGrupos: ResultadoGrupo[] = (["correcta", "algo_baja", "baja"] as Grupo[]).map((g) => {
    const l = ps.filter((p) => p.grupo === g);
    const km = l.reduce((a, p) => a + p.km, 0), litros = l.reduce((a, p) => a + p.litros, 0);
    // Contra los días buenos del propio vehículo, ponderado por km.
    let num = 0, den = 0;
    for (const p of l) {
      const base = buenos.get(p.vehiculoId);
      if (base) { num += p.km * (p.l100 / base - 1); den += p.km; }
    }
    return {
      grupo: g, nombre: NOMBRE_GRUPO[g], tramos: l.length, vehiculos: new Set(l.map((p) => p.vehiculoId)).size,
      km: Math.round(km), litros: Math.round(litros), l100: l100De(litros, km),
      vsSusDiasBuenos: g === "correcta" ? 0 : den > 0 ? Math.round((num / den) * 1000) / 10 : null,
    };
  });

  // Por vehículo: sus días bajos y, si el efecto es claro, los litros de más.
  const porVehiculo: EfectoVehiculo[] = [...porVeh.entries()].map(([id, l]) => {
    const bajos = l.filter((p) => p.grupo !== "correcta");
    const extra = estado === "efecto"
      ? Math.round(bajos.reduce((a, p) => {
        const inc = (pendiente!.porPunto * p.desv) / 100; // >0 si la presión es baja
        return a + (inc > 0 ? p.litros * (inc / (1 + inc)) : 0);
      }, 0) * 10) / 10
      : null;
    return {
      vehiculoId: id, tramos: l.length, tramosBajos: bajos.length,
      desvMedia: Math.round((l.reduce((a, p) => a + p.desv, 0) / l.length) * 10) / 10,
      l100Buenos: buenos.get(id) ?? null,
      l100Bajos: bajos.length ? l100De(bajos.reduce((a, p) => a + p.litros, 0), bajos.reduce((a, p) => a + p.km, 0)) : null,
      litrosExtra: extra,
    };
  }).sort((a, b) => (b.litrosExtra ?? 0) - (a.litrosExtra ?? 0) || b.tramosBajos - a.tramosBajos);

  return {
    tramos: ps.length, vehiculos: porVeh.size, sinObjetivo, sinPresion,
    grupos: resultadoGrupos, pendiente, estado, veredicto,
    // Para la nube de puntos basta una muestra.
    puntos: ps.length > 2000 ? ps.filter((_, i) => i % Math.ceil(ps.length / 2000) === 0) : ps,
    porVehiculo,
  };
}
