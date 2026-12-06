/**
 * Cliente de «Ralentí y eficiencia energética».
 *
 * El resumen lo calcula el servidor con lo que ya hay guardado (no llama a
 * Movertis). Los parámetros y los precios se escriben aquí, directos a la
 * base: quién puede lo decide la base (RLS), no esta pantalla.
 */

import { authHeaders } from "./data";
import { supabase } from "./supabase";

const API = import.meta.env.PROD ? "" : "http://localhost:4000";

export interface ConfigRalenti {
  litrosHora: number; litrosHoraClima: number; kgCo2Litro: number; objetivoPct: number | null;
  velocidadMaxKmh: number; minDeteccionS: number; alerta1Min: number; alerta2Min: number; prolongadoMin: number; criticoMin: number;
}
export interface PrecioGasoleo { desde: string; eurLitro: number }
export type FiabilidadRalenti = "alta" | "media" | "no_fiable" | "sin_horas_motor" | "sin_datos";

export interface RalentiVehiculo {
  vehiculoId: string; matricula: string | null; numeroUnidad: string | null; tipoVehiculoId?: string | null; tipo?: string | null; base?: string | null;
  conGps: boolean;
  horasMotor: number; km: number | null; litros: number | null; kmPorHoraMotor: number | null;
  horasMarcha: number | null; horasRalenti: number | null; pctRalenti: number | null;
  fiabilidad: FiabilidadRalenti | null; tramosOk: number; tramosMalos: number;
  litrosHora: number; litrosRalenti: number | null; costeRalenti: number | null; kgCo2Ralenti: number | null;
}
export interface DiaRalenti { fecha: string; horasMotor: number; horasRalenti: number; litrosRalenti: number; costeRalenti: number }
export interface TotalesRalenti {
  vehiculos: number; conHorasMotor: number; conRalentiMedido: number;
  horasMotorFlota: number; litrosFlota: number; kmFlota: number;
  horasMotorMedidos: number; horasMarcha: number; horasRalenti: number; pctRalenti: number | null;
  litrosRalenti: number; costeRalenti: number; kgCo2Ralenti: number;
}
export interface ResumenRalenti {
  empresaId: string; desde: string; hasta: string; recortado: boolean; diasMax: number; faltaMigracion: boolean;
  config: ConfigRalenti; configPorDefecto: ConfigRalenti; precioPorDefectoEurLitro: number;
  precios: PrecioGasoleo[]; litrosPorTipo: { tipoVehiculoId: string; litrosHora: number }[];
  totales: TotalesRalenti; anterior: TotalesRalenti | null;
  vehiculos: RalentiVehiculo[]; dias: DiaRalenti[]; precioPorDefecto: boolean;
}

export async function resumenRalenti(p: { empresaId: string; desde: string; hasta: string }): Promise<ResumenRalenti> {
  const r = await fetch(`${API}/api/tyrecontrol/ralenti/resumen?${new URLSearchParams(p)}`, { headers: await authHeaders() });
  const cuerpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((cuerpo as { error?: string })?.error ?? `Error ${r.status}`);
  return cuerpo as ResumenRalenti;
}

export async function guardarConfigRalenti(empresaId: string, c: ConfigRalenti): Promise<void> {
  const { error } = await supabase.from("tc_ralenti_config").upsert({
    empresa_id: empresaId,
    litros_hora: c.litrosHora, litros_hora_clima: c.litrosHoraClima, kg_co2_litro: c.kgCo2Litro, objetivo_pct: c.objetivoPct,
    velocidad_max_kmh: c.velocidadMaxKmh, min_deteccion_s: c.minDeteccionS,
    alerta_1_min: c.alerta1Min, alerta_2_min: c.alerta2Min, prolongado_min: c.prolongadoMin, critico_min: c.criticoMin,
    updated_at: new Date().toISOString(),
  }, { onConflict: "empresa_id" });
  if (error) throw new Error(error.message);
}

/** Un precio nuevo desde un día. No se modifica uno anterior: el histórico no se reescribe. */
export async function anadirPrecioGasoleo(empresaId: string, desde: string, eurLitro: number): Promise<void> {
  const { error } = await supabase.from("tc_precio_gasoleo").insert({ empresa_id: empresaId, desde, eur_litro: eurLitro });
  if (error) throw new Error(error.code === "23505" ? "Ya hay un precio con esa fecha. Bórralo antes si estaba mal." : error.message);
}

export async function borrarPrecioGasoleo(empresaId: string, desde: string): Promise<void> {
  const { error } = await supabase.from("tc_precio_gasoleo").delete().eq("empresa_id", empresaId).eq("desde", desde);
  if (error) throw new Error(error.message);
}

/** Litros por hora de un tipo de vehículo; `null` lo devuelve al valor general. */
export async function guardarLitrosTipo(empresaId: string, tipoVehiculoId: string, litrosHora: number | null): Promise<void> {
  const q = litrosHora == null
    ? supabase.from("tc_ralenti_litros_tipo").delete().eq("empresa_id", empresaId).eq("tipo_vehiculo_id", tipoVehiculoId)
    : supabase.from("tc_ralenti_litros_tipo").upsert(
      { empresa_id: empresaId, tipo_vehiculo_id: tipoVehiculoId, litros_hora: litrosHora, updated_at: new Date().toISOString() },
      { onConflict: "empresa_id,tipo_vehiculo_id" });
  const { error } = await q;
  if (error) throw new Error(error.message);
}

// ── Cuentas de la pantalla (puras, con su prueba) ───────────────────────────

/** Cambio respecto al periodo anterior, en %. Null si no hay con qué comparar. */
export function variacionPct(ahora: number | null | undefined, antes: number | null | undefined): number | null {
  if (ahora == null || antes == null || !(antes > 0)) return null;
  return Math.round(((ahora - antes) / antes) * 1000) / 10;
}

/**
 * Lo que se habría ahorrado con el ralentí en el objetivo: las horas por
 * encima del objetivo, a su coste medio. Es el «potencialmente evitable»: NO
 * es dinero ahorrado, es el que se iría si se cumpliera el objetivo.
 */
export function evitable(t: TotalesRalenti, objetivoPct: number | null): { horas: number; litros: number; coste: number; kgCo2: number } | null {
  if (objetivoPct == null || !(t.horasRalenti > 0) || !(t.horasMotorMedidos > 0)) return null;
  const horas = Math.max(0, t.horasRalenti - (t.horasMotorMedidos * objetivoPct) / 100);
  const parte = horas / t.horasRalenti;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return { horas: r2(horas), litros: r2(t.litrosRalenti * parte), coste: r2(t.costeRalenti * parte), kgCo2: r2(t.kgCo2Ralenti * parte) };
}

/**
 * El ahorro CONSEGUIDO respecto al periodo anterior: lo que habría costado
 * este periodo con el % de ralentí del anterior, menos lo que ha costado.
 * Positivo = se ha ahorrado; negativo = ha ido a peor. Se compara el
 * porcentaje y no las horas para que un mes con más servicio no parezca peor.
 */
export function ahorroConseguido(t: TotalesRalenti, antes: TotalesRalenti | null): { horas: number; coste: number } | null {
  if (!antes || antes.pctRalenti == null || t.pctRalenti == null || !(t.horasRalenti > 0)) return null;
  const horasConElDeAntes = (t.horasMotorMedidos * antes.pctRalenti) / 100;
  const horas = horasConElDeAntes - t.horasRalenti;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return { horas: r2(horas), coste: r2((horas * t.costeRalenti) / t.horasRalenti) };
}

/** El precio que vale un día (para enseñar «vigente»). */
export function precioVigente(precios: readonly PrecioGasoleo[], fecha: string): PrecioGasoleo | null {
  let v: PrecioGasoleo | null = null;
  for (const p of [...precios].sort((a, b) => a.desde.localeCompare(b.desde))) if (p.desde <= fecha) v = p;
  return v;
}
