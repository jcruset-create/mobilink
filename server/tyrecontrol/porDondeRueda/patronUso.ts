/**
 * El patrón de uso de la flota marcada, para la pestaña «Resumen» de «Por
 * dónde ruedan» (Jordi, 06/12/2026): a qué horas y qué días ruedan, y por qué
 * carreteras. Todo en conjunto, sin nada por vehículo.
 *
 * Las horas salen del tiempo en marcha por horas que guarda cada día
 * analizado (`mov_por_hora`, clave en hora UTC); aquí se pasan a la hora y al
 * día de la semana LOCALES, que es como se lee un horario de trabajo.
 */

import { ZONA_HORARIA_POR_DEFECTO } from "../../integration-hub/domain/meses.ts";
import type { DiaGps } from "./ralenti.ts";
import type { FilaGuardada } from "./resumen.ts";

export interface PatronUso {
  /** Horas en marcha de cada hora local del día (0–23). */
  porHora: number[];
  /** Horas en marcha de cada día de la semana, de lunes (0) a domingo (6). */
  porDiaSemana: number[];
  /** Las carreteras con más km (con referencia: «C-32», «AP-7»…). */
  carreteras: { ref: string; tipo: string; km: number }[];
}

const DIA_ISO: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

export function patronUso(dias: DiaGps[], filas: FilaGuardada[], zona = ZONA_HORARIA_POR_DEFECTO, nCarreteras = 10): PatronUso {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: zona, hourCycle: "h23", hour: "2-digit", weekday: "short" });
  const porHora = Array<number>(24).fill(0);
  const porDiaSemana = Array<number>(7).fill(0);
  for (const d of dias) {
    for (const [clave, s] of Object.entries(d.mov_por_hora ?? {})) {
      const t = Date.parse(`${clave}:00:00Z`);
      const seg = Number(s);
      if (!Number.isFinite(t) || !(seg > 0)) continue;
      const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
      const h = Number(p.hour) % 24, dia = DIA_ISO[p.weekday];
      porHora[h] += seg / 3600;
      if (dia != null) porDiaSemana[dia] += seg / 3600;
    }
  }
  const r1 = (x: number) => Math.round(x * 10) / 10;

  const porRef = new Map<string, { ref: string; tipo: string; km: number }>();
  for (const f of filas) {
    if (!f.ref) continue;
    const k = `${f.ref}|${f.tipo}`;
    const c = porRef.get(k) ?? { ref: f.ref, tipo: f.tipo, km: 0 };
    c.km += Number(f.km) || 0;
    porRef.set(k, c);
  }
  const carreteras = [...porRef.values()].sort((a, b) => b.km - a.km).slice(0, nCarreteras)
    .map((c) => ({ ...c, km: Math.round(c.km) }));

  return { porHora: porHora.map(r1), porDiaSemana: porDiaSemana.map(r1), carreteras };
}
