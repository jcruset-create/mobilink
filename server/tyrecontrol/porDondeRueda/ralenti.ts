/**
 * Ralentí por vehículo (Jordi, 04/12/2026).
 *
 * Movertis no cuenta el ralentí: el aparato da horas de motor, revoluciones,
 * contacto y velocidad, pero ningún contador de motor en marcha con el
 * vehículo parado. Se calcula:
 *
 *     ralentí = horas de motor (resta de dos fotos del aparato)
 *             − tiempo en marcha del GPS entre esas dos fotos
 *
 * Las fotos (lecturasAparato/worker.ts) se toman de 04:00 a 14:00, cuando el
 * aparato despierta, así que el tiempo en marcha se resta entre las dos HORAS
 * EXACTAS de las fotos, con los segundos en marcha de cada hora que guarda
 * «Por dónde ruedan» (clasificar.ts, `porHora`). Por eso solo vale para los
 * vehículos marcados en «Por dónde ruedan»: son los únicos con GPS analizado.
 *
 * No se enseña un ralentí inventado: un tramo sin GPS de alguno de sus días,
 * o con más tiempo en marcha que horas de motor, se marca y no suma.
 */

import { fechaLocal } from "../lecturasAparato/worker.ts";
import type { FilaLectura } from "./consumo.ts";

/** Litros por hora de un autobús al ralentí. Se cambia en la pantalla. */
export const LITROS_HORA_RALENTI = 2.5;
/** Margen para dar por buena una resta: el GPS y el contador no van al segundo. */
const MARGEN_H = 0.25;
const MARGEN_PCT = 0.1;

const HORA_MS = 3600 * 1000;
const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Lo que el GPS sabe de un día: si se analizó y su tiempo en marcha por horas. */
export interface DiaGps { fecha: string; estado: string; mov_por_hora: Record<string, number> | null }

export type EstadoTramo = "ok" | "sin_gps" | "no_fiable";

export interface TramoRalenti {
  desde: string; // leido_en de la primera foto
  hasta: string; // leido_en de la segunda
  fechaDesde: string;
  fechaHasta: string;
  horasMotor: number | null;
  horasMarcha: number | null;
  horasRalenti: number | null;
  km: number | null;
  litros: number | null;
  estado: EstadoTramo;
  motivo: string | null;
}

/** Segundos en marcha entre dos instantes, con las horas del GPS (se reparte a prorrata la hora partida). */
export function segundosEnMarcha(t0: number, t1: number, porHora: Map<string, number>): number {
  let s = 0;
  for (let ini = t0; ini < t1;) {
    const inicioHora = Math.floor(ini / HORA_MS) * HORA_MS;
    const fin = Math.min(t1, inicioHora + HORA_MS);
    const enHora = porHora.get(new Date(inicioHora).toISOString().slice(0, 13)) ?? 0;
    s += (enHora * (fin - ini)) / HORA_MS;
    ini = fin;
  }
  return s;
}

/** Los días locales que toca el intervalo [t0, t1]. */
function diasEntre(t0: number, t1: number, zona?: string): string[] {
  const out: string[] = [];
  const f1 = fechaLocal(new Date(t1), zona);
  for (let f = fechaLocal(new Date(t0), zona), i = 0; i < 60; i++) {
    out.push(f);
    if (f >= f1) break;
    f = new Date(Date.parse(`${f}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  }
  return out;
}

/** Los tramos entre fotos seguidas con horas de motor de UN vehículo. */
export function tramosRalenti(lecturas: FilaLectura[], dias: DiaGps[], zona?: string): TramoRalenti[] {
  const porHora = new Map<string, number>();
  const diaOk = new Map<string, boolean>();
  for (const d of dias) {
    const conDato = (d.estado === "ok" && d.mov_por_hora != null) || d.estado === "sin_puntos";
    diaOk.set(d.fecha, conDato);
    for (const [k, v] of Object.entries(d.mov_por_hora ?? {})) porHora.set(k, (porHora.get(k) ?? 0) + Number(v));
  }
  const fotos = lecturas.filter((l) => num(l.horas_motor) != null && Number.isFinite(Date.parse(l.leido_en)))
    .sort((a, b) => Date.parse(a.leido_en) - Date.parse(b.leido_en));
  const out: TramoRalenti[] = [];
  for (let i = 1; i < fotos.length; i++) {
    const a = fotos[i - 1], b = fotos[i];
    const t0 = Date.parse(a.leido_en), t1 = Date.parse(b.leido_en);
    const horasMotor = num(b.horas_motor)! - num(a.horas_motor)!;
    const ka = num(a.odometro_km), kb = num(b.odometro_km);
    const la = num(a.consumido_l), lb = num(b.consumido_l);
    const base: TramoRalenti = {
      desde: a.leido_en, hasta: b.leido_en, fechaDesde: a.fecha, fechaHasta: b.fecha,
      horasMotor: Math.round(horasMotor * 100) / 100, horasMarcha: null, horasRalenti: null,
      km: ka != null && kb != null && kb >= ka ? Math.round((kb - ka) * 10) / 10 : null,
      litros: la != null && lb != null && lb >= la ? Math.round((lb - la) * 10) / 10 : null,
      estado: "ok", motivo: null,
    };
    const faltan = diasEntre(t0, t1, zona).filter((f) => !diaOk.get(f));
    if (faltan.length) {
      out.push({ ...base, estado: "sin_gps", motivo: `Sin GPS analizado del ${faltan.map((f) => f.split("-").reverse().slice(0, 2).join("/")).join(", ")}` });
      continue;
    }
    const horasMarcha = segundosEnMarcha(t0, t1, porHora) / 3600;
    const tramo = { ...base, horasMarcha: Math.round(horasMarcha * 100) / 100 };
    if (horasMotor < 0 || horasMotor > (t1 - t0) / HORA_MS + MARGEN_H) {
      out.push({ ...tramo, estado: "no_fiable", motivo: "El contador de horas de motor da un salto imposible" });
    } else if (horasMarcha > horasMotor + Math.max(MARGEN_H, horasMotor * MARGEN_PCT)) {
      out.push({ ...tramo, estado: "no_fiable", motivo: "El GPS ve más horas en marcha que horas de motor" });
    } else {
      out.push({ ...tramo, horasRalenti: Math.round(Math.max(0, horasMotor - horasMarcha) * 100) / 100 });
    }
  }
  return out;
}

export type FiabilidadRalenti = "alta" | "media" | "no_fiable" | "sin_horas_motor" | "sin_datos";

export interface RalentiPeriodo {
  horasMotor: number;
  horasMarcha: number;
  horasRalenti: number;
  /** Ralentí ÷ horas de motor, de los tramos buenos. */
  pctRalenti: number | null;
  fiabilidad: FiabilidadRalenti;
  tramosOk: number;
  tramosMalos: number;
  tramos: TramoRalenti[];
}

/** El ralentí del periodo: solo suman los tramos buenos, y se dice cuántos no. */
export function ralentiPeriodo(lecturas: FilaLectura[], dias: DiaGps[], desde: string, cierre: string, zona?: string): RalentiPeriodo {
  const conHoras = lecturas.filter((l) => num(l.horas_motor) != null);
  const tramos = tramosRalenti(lecturas, dias, zona).filter((t) => t.fechaDesde >= desde && t.fechaHasta <= cierre);
  const ok = tramos.filter((t) => t.estado === "ok");
  const suma = (f: (t: TramoRalenti) => number | null) => Math.round(ok.reduce((s, t) => s + (f(t) ?? 0), 0) * 100) / 100;
  const horasMotor = suma((t) => t.horasMotor), horasMarcha = suma((t) => t.horasMarcha), horasRalenti = suma((t) => t.horasRalenti);
  const malos = tramos.length - ok.length;
  const fiabilidad: FiabilidadRalenti =
    lecturas.length > 0 && conHoras.length === 0 ? "sin_horas_motor"
      : tramos.length === 0 ? "sin_datos"
        : ok.length === 0 ? "no_fiable"
          : ok.length >= 3 && malos === 0 ? "alta" : "media";
  return {
    horasMotor, horasMarcha, horasRalenti,
    pctRalenti: horasMotor > 0 ? Math.round((horasRalenti / horasMotor) * 1000) / 10 : null,
    fiabilidad, tramosOk: ok.length, tramosMalos: malos, tramos,
  };
}
