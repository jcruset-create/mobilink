/**
 * El gasto en ralentí de la flota, por tandas (Jordi, 11/12/2026). Puro, para
 * poder probarlo; lo que toca la base está en tandasServicio.ts.
 *
 * El ralentí (ralenti.ts) necesita el GPS analizado por horas, y eso solo se
 * hace con los vehículos marcados en «Por dónde ruedan»: 2 peticiones de
 * Movertis por vehículo y día. Para llegar a todos los que dan consumo y horas
 * de motor sin ahogar el cupo, se marcan por tandas: 50 cada lunes, primero
 * los que más ruedan, que son los que más pesan en el gasto.
 */

import type { FilaLectura } from "./consumo.ts";

export const TAMANO_TANDA = 50;
export const PRECIO_LITRO = 1.45;
/** Si Movertis frena en las últimas horas, la tanda que tocaba espera esto. */
export const DIAS_ESPERA_SI_FRENA = 7;

const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * ¿Sirve este vehículo para el ralentí? Sus fotos del aparato tienen que dar
 * consumo Y horas de motor, y las dos tienen que subir: un contador que no se
 * mueve en un vehículo que rueda está clavado y no dice nada.
 */
export function esCandidato(lecturas: FilaLectura[]): boolean {
  const sube = (f: (l: FilaLectura) => number | null) => {
    const v = lecturas.map(f).filter((x): x is number => x != null);
    return v.length >= 2 && Math.max(...v) - Math.min(...v) > 0;
  };
  return sube((l) => num(l.consumido_l)) && sube((l) => num(l.horas_motor));
}

/** Km rodados en las fotos dadas (último odómetro menos el primero). */
export function kmRodados(lecturas: FilaLectura[]): number {
  const v = lecturas.map((l) => num(l.odometro_km)).filter((x): x is number => x != null);
  if (v.length < 2) return 0;
  return Math.max(0, Math.max(...v) - Math.min(...v));
}

const DIA_MS = 86_400_000;
const sumar = (fecha: string, dias: number) => new Date(Date.parse(`${fecha}T12:00:00Z`) + dias * DIA_MS).toISOString().slice(0, 10);

/** El primer lunes DESPUÉS de hoy (AAAA-MM-DD): la primera tanda no entra el mismo día que se decide. */
export function proximoLunes(hoy: string): string {
  const dow = new Date(`${hoy}T12:00:00Z`).getUTCDay(); // 0 domingo … 1 lunes
  return sumar(hoy, ((8 - dow) % 7) || 7);
}

export interface FilaTanda { vehiculo_id: string; tanda: number; entra_el: string }

/**
 * Reparte los candidatos en tandas: los que más ruedan primero, [tamano] por
 * tanda, una tanda por semana desde [primerLunes]. [primeraTanda] para seguir
 * la numeración si ya había tandas.
 */
export function planificar(
  candidatos: { vehiculoId: string; km: number }[], tamano: number, primerLunes: string, primeraTanda = 1,
): FilaTanda[] {
  const t = Math.max(1, Math.floor(tamano));
  return [...candidatos]
    .sort((a, b) => b.km - a.km || a.vehiculoId.localeCompare(b.vehiculoId))
    .map((c, i) => ({
      vehiculo_id: c.vehiculoId,
      tanda: primeraTanda + Math.floor(i / t),
      entra_el: sumar(primerLunes, 7 * Math.floor(i / t)),
    }));
}

/** El gasto de unas horas al ralentí: litros y euros. */
export function gastoRalenti(horas: number, litrosHora: number, precioLitro: number): { litros: number; euros: number } {
  const litros = Math.max(0, horas) * litrosHora;
  return { litros: Math.round(litros * 10) / 10, euros: Math.round(litros * precioLitro * 100) / 100 };
}

/** Los litros por hora de un vehículo: los de su tipo, o los de por defecto. */
export function litrosHoraDe(tipoId: string | null | undefined, porTipo: Record<string, number>, defecto: number): number {
  const v = tipoId ? Number(porTipo[tipoId]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : defecto;
}
