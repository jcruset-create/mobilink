/**
 * El gasóleo en «Por dónde ruedan». Puro, para poder probarlo.
 *
 * Sale de las fotos diarias del contador del aparato de Movertis
 * (`tc_lecturas_aparato`, una por vehículo y día a las 04:00). Dos cosas:
 *
 *   · La MEDIA DE TODA LA VIDA: litros totales ÷ km totales de la última
 *     foto, con la misma ventana de cifras creíbles que la ficha
 *     (`consumoMedioL100` de lecturaAparato.ts). Sale ya hoy, sin esperar a
 *     que se junten días.
 *   · El DÍA A DÍA de un periodo: la resta de cada foto con la siguiente
 *     (`tramos` de lecturasAparato/calculo.ts, que ya descarta contadores que
 *     bajan y saltos imposibles). Cada tramo lleva la fecha de su primera
 *     foto: la de las 04:00 del 28 a las 04:00 del 29 es el día 28.
 */

import { consumoMedioL100 } from "../lecturaAparato.ts";
import { tramos, resumen, type Foto, type Resumen } from "../lecturasAparato/calculo.ts";

export interface FilaLectura {
  vehiculo_id?: string;
  fecha: string;
  leido_en: string;
  horas_motor?: number | string | null;
  consumido_l: number | string | null;
  odometro_km: number | string | null;
}

const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function aFoto(f: FilaLectura): Foto {
  return {
    fecha: String(f.fecha).slice(0, 10),
    leidoEnMs: Date.parse(String(f.leido_en)),
    horasMotor: num(f.horas_motor),
    consumidoL: num(f.consumido_l),
    odometroKm: num(f.odometro_km),
  };
}

/** La media de toda la vida por vehículo, con la foto más reciente que tenga litros y km. */
export function mediaDeTodaLaVida(filas: FilaLectura[]): Map<string, number> {
  const ultima = new Map<string, FilaLectura>();
  for (const f of filas) {
    if (!f.vehiculo_id || num(f.consumido_l) == null || num(f.odometro_km) == null) continue;
    const ya = ultima.get(f.vehiculo_id);
    if (!ya || String(f.fecha) > String(ya.fecha)) ultima.set(f.vehiculo_id, f);
  }
  const out = new Map<string, number>();
  for (const [id, f] of ultima) {
    const v = consumoMedioL100(num(f.consumido_l), num(f.odometro_km));
    if (v != null) out.set(id, v);
  }
  return out;
}

export interface DiaConsumo {
  fecha: string; km: number | null; litros: number | null; l100: number | null; aviso: string | null;
  /** Horas que cubre el tramo. Más de 36: faltó la lectura de algún día y el tramo junta varios. */
  horas: number;
}

/**
 * Los días de [desde, hasta]. Hacen falta las fotos de esos días y la del
 * día siguiente a `hasta`, que es la que cierra el último.
 */
export function consumoPorDias(filas: FilaLectura[], desde: string, hasta: string): { dias: DiaConsumo[]; total: Resumen } {
  const ts = tramos(filas.map(aFoto)).filter((t) => t.desde >= desde && t.desde <= hasta);
  return {
    dias: ts.map((t) => ({ fecha: t.desde, km: t.km, litros: t.litros, l100: t.l100, aviso: t.aviso, horas: t.horasTranscurridas })),
    total: resumen(ts),
  };
}

// ── El consumo del periodo y lo fiable que es ───────────────────────────────
//
// Medido con los datos reales (02/12/2026): la resta de dos fotos es buena,
// la media de toda la vida no tanto. En muchos vehículos el contador de
// litros empezó al instalar el aparato y el de km es el de toda la vida del
// vehículo (da 0,6 o 6 L/100 km de «vida» y 35 en el periodo), y en otros el
// de litros se ha quedado parado (cientos de km y ni un litro). Así que lo que
// se enseña es el periodo, y la vida queda de referencia.

/** Km del periodo a partir de los cuales la cifra se da por buena. */
export const KM_FIABLE = 300;
/** Km sin que suba ni un litro para dar el contador de litros por parado. */
export const KM_CONTADOR_PARADO = 300;
const CREIBLE = { min: 5, max: 120 };

export type Fiabilidad = "alta" | "media" | "no_fiable";

export interface ConsumoPeriodo {
  /** L/100 km del periodo (resta de fotos). null si no hay cifra que dar. */
  l100: number | null;
  km: number | null;
  litros: number | null;
  /** L/100 km de toda la vida del contador, solo de referencia. */
  vida: number | null;
  fiabilidad: Fiabilidad | null;
  /** Por qué no es «alta», en palabras. */
  motivo: string | null;
}

/** El consumo de cada vehículo en el periodo, con su fiabilidad. */
export function consumoPeriodoPorVehiculo(filas: FilaLectura[], desde: string, hasta: string): Map<string, ConsumoPeriodo> {
  const porVeh = new Map<string, FilaLectura[]>();
  for (const f of filas) {
    if (!f.vehiculo_id) continue;
    const l = porVeh.get(f.vehiculo_id) ?? [];
    l.push(f);
    porVeh.set(f.vehiculo_id, l);
  }
  const vida = mediaDeTodaLaVida(filas);
  const out = new Map<string, ConsumoPeriodo>();
  for (const [id, fs] of porVeh) {
    if (!fs.some((f) => num(f.consumido_l) != null)) continue;
    const { dias, total } = consumoPorDias(fs, desde, hasta);
    const base = { km: total.km, litros: total.litros, vida: vida.get(id) ?? null };
    const conAviso = dias.some((d) => d.aviso);
    if (total.km != null && total.km >= KM_CONTADOR_PARADO && (total.litros ?? 0) === 0) {
      out.set(id, { ...base, l100: null, fiabilidad: "no_fiable", motivo: "contador de litros parado" });
      continue;
    }
    const l100 = total.litros != null && total.km != null && total.km >= 50 && total.litros > 0
      ? Math.round((1000 * total.litros) / total.km) / 10 : null;
    if (l100 != null && (l100 < CREIBLE.min || l100 > CREIBLE.max)) {
      out.set(id, { ...base, l100: null, fiabilidad: "no_fiable", motivo: `da ${String(l100).replace(".", ",")} L/100 km: imposible` });
      continue;
    }
    if (l100 == null) {
      out.set(id, { ...base, l100: null, fiabilidad: null, motivo: dias.length ? "menos de 50 km en el periodo" : "sin lecturas en el periodo" });
      continue;
    }
    const motivos: string[] = [];
    if ((total.km ?? 0) < KM_FIABLE) motivos.push(`solo ${Math.round(total.km ?? 0)} km`);
    if (conAviso) motivos.push("algún día descartado");
    out.set(id, { ...base, l100, fiabilidad: motivos.length ? "media" : "alta", motivo: motivos.join(" · ") || null });
  }
  return out;
}
