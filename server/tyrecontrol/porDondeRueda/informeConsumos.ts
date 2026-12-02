/**
 * El informe de Consumos (Informes → Consumos). Puro, para poder probarlo.
 *
 * Mismo origen y mismas reglas que la columna de «Por dónde ruedan»
 * (consumo.ts): el consumo es el del periodo, la resta de las fotos diarias
 * del contador del aparato de Movertis, y cada vehículo lleva su fiabilidad.
 * Lo que añade el informe:
 *
 *   · por cada vehículo, sus litros y km de cada semana, para la evolución
 *     (las medias las hace la pantalla, solo con los fiables, y así puede
 *     filtrar por base y tipo sin volver a preguntar);
 *   · cuántos días del periodo tienen la lectura de madrugada completa;
 *   · la lista para Movertis: los contadores de toda la vida imposibles.
 */

import { consumoMedioL100 } from "../lecturaAparato.ts";
import { tramos } from "../lecturasAparato/calculo.ts";
import { aFoto, consumoPeriodoPorVehiculo, type ConsumoPeriodo, type FilaLectura } from "./consumo.ts";

export interface VehiculoMeta { id: string; matricula: string | null; unidad: string | null; tipo: string | null; base: string | null; config?: string | null }

export interface FilaInforme extends VehiculoMeta {
  consumo: ConsumoPeriodo;
  /** Días del periodo con lectura. */
  dias: number;
  /** Litros y km por semana (lunes, AAAA-MM-DD). */
  semanas: Record<string, { litros: number; km: number }>;
}

export interface ProblemaContador extends VehiculoMeta {
  motivo: string;
  litros: number | null;
  km: number | null;
  /** Lo que daría: L/100 km con esos contadores. */
  daria: number | null;
}

export interface InformeConsumos {
  desde: string; hasta: string;
  /** Primera lectura con litros dentro del periodo. */
  primeraLectura: string | null;
  /** Días del periodo desde la primera lectura. */
  diasPeriodo: number;
  /** Días con la lectura de al menos el 90 % de los vehículos del mejor día. */
  diasCubiertos: number;
  vehiculos: FilaInforme[];
  contadores: ProblemaContador[];
}

const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** El lunes de la semana de una fecha, AAAA-MM-DD. */
export function lunes(fecha: string): string {
  const d = new Date(`${fecha.slice(0, 10)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

function diasEntre(desde: string, hasta: string): number {
  return Math.max(0, Math.round((Date.parse(`${hasta}T12:00:00Z`) - Date.parse(`${desde}T12:00:00Z`)) / 86_400_000) + 1);
}

/** Por qué el contador de toda la vida no sirve, o null si sirve. */
export function problemaVida(litros: number | null, km: number | null): string | null {
  if (litros == null) return null;
  if (km == null || km < 100) return "el aparato no da los km";
  if (litros <= 0) return "litros a cero";
  const v = (100 * litros) / km;
  if (v < 5) return "menos de 5 L/100 km";
  if (v > 120) return "más de 120 L/100 km";
  return null;
}

export function armarInformeConsumos(
  filas: FilaLectura[], meta: Map<string, VehiculoMeta>, desde: string, hasta: string,
): InformeConsumos {
  const consumo = consumoPeriodoPorVehiculo(filas, desde, hasta);
  const porVeh = new Map<string, FilaLectura[]>();
  for (const f of filas) if (f.vehiculo_id) porVeh.set(f.vehiculo_id, [...(porVeh.get(f.vehiculo_id) ?? []), f]);

  const vehiculos: FilaInforme[] = [];
  const contadores: ProblemaContador[] = [];
  for (const [id, c] of consumo) {
    const m = meta.get(id) ?? { id, matricula: null, unidad: null, tipo: null, base: null, config: null };
    const fs = porVeh.get(id) ?? [];
    const semanas: FilaInforme["semanas"] = {};
    for (const t of tramos(fs.map(aFoto))) {
      if (t.desde < desde || t.desde > hasta || t.litros == null || t.km == null) continue;
      const s = (semanas[lunes(t.desde)] ??= { litros: 0, km: 0 });
      s.litros = Math.round((s.litros + t.litros) * 10) / 10;
      s.km = Math.round((s.km + t.km) * 10) / 10;
    }
    const dias = new Set(fs.map((f) => String(f.fecha).slice(0, 10)).filter((d) => d >= desde && d <= hasta)).size;
    vehiculos.push({ ...m, consumo: c, dias, semanas });

    // La última foto, para la lista de Movertis.
    const ultima = [...fs].filter((f) => num(f.consumido_l) != null).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)))[0];
    if (ultima) {
      const litros = num(ultima.consumido_l), km = num(ultima.odometro_km);
      const p = problemaVida(litros, km);
      if (p) {
        contadores.push({ ...m, motivo: p, litros, km, daria: litros != null && km ? Math.round((1000 * litros) / km) / 10 : null });
      } else if (c.motivo === "contador de litros parado") {
        contadores.push({ ...m, motivo: `contador de litros parado (${Math.round(c.km ?? 0)} km sin litros)`, litros, km, daria: consumoMedioL100(litros, km) });
      }
    }
  }

  // Días cubiertos: los que tienen la lectura de al menos el 90 % de los
  // vehículos del mejor día. No todos los vehículos con litros salen cada día
  // (los que no se mueven, los de baja temporal), así que la vara es el mejor
  // día del periodo y no el total. Los días antes de la primera lectura no
  // cuentan como «faltan»: entonces aún no se guardaba nada.
  const porDia = new Map<string, Set<string>>();
  for (const f of filas) {
    const d = String(f.fecha).slice(0, 10);
    if (d < desde || d > hasta || !f.vehiculo_id || num(f.consumido_l) == null) continue;
    porDia.set(d, (porDia.get(d) ?? new Set()).add(f.vehiculo_id));
  }
  const mejor = Math.max(0, ...[...porDia.values()].map((x) => x.size));
  const diasCubiertos = [...porDia.values()].filter((x) => mejor > 0 && x.size >= 0.9 * mejor).length;
  const primera = [...porDia.keys()].sort()[0] ?? null;
  const diasPeriodo = primera ? diasEntre(primera > desde ? primera : desde, hasta) : diasEntre(desde, hasta);

  return { desde, hasta, primeraLectura: primera, diasPeriodo, diasCubiertos, vehiculos, contadores };
}
