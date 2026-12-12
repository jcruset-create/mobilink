/**
 * Tandas del ralentí y ajustes del gasto (tc_ralenti_tandas, tc_ralenti_config).
 * Las reglas, puras y probadas, en tandas.ts.
 */

import { supabase } from "../../supabase.ts";
import type { FilaLectura } from "./consumo.ts";
import { LITROS_HORA_RALENTI } from "./ralenti.ts";
import { DIAS_ESPERA_SI_FRENA, PRECIO_LITRO, TAMANO_TANDA, esCandidato, kmRodados, planificar, proximoLunes } from "./tandas.ts";

export interface ConfigRalenti {
  precioLitro: number;
  litrosHoraDefecto: number;
  litrosHoraTipo: Record<string, number>;
  tamanoTanda: number;
  tandasPausadas: boolean;
}

export const CONFIG_POR_DEFECTO: ConfigRalenti = {
  precioLitro: PRECIO_LITRO, litrosHoraDefecto: LITROS_HORA_RALENTI, litrosHoraTipo: {}, tamanoTanda: TAMANO_TANDA, tandasPausadas: false,
};

/** Los ajustes de la empresa; sin fila (o sin la migración), los de por defecto. */
export async function leerConfig(empresaId: string): Promise<ConfigRalenti> {
  const { data, error } = await supabase.from("tc_ralenti_config").select("*").eq("empresa_id", empresaId).maybeSingle();
  if (error || !data) return { ...CONFIG_POR_DEFECTO };
  const d = data as Record<string, unknown>;
  const tipo: Record<string, number> = {};
  for (const [k, v] of Object.entries((d.litros_hora_tipo as Record<string, unknown>) ?? {})) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) tipo[k] = n;
  }
  return {
    precioLitro: Number(d.precio_litro) || PRECIO_LITRO,
    litrosHoraDefecto: Number(d.litros_hora_defecto) || LITROS_HORA_RALENTI,
    litrosHoraTipo: tipo,
    tamanoTanda: Number(d.tamano_tanda) || TAMANO_TANDA,
    tandasPausadas: d.tandas_pausadas === true,
  };
}

export async function guardarConfig(empresaId: string, cambios: Partial<ConfigRalenti>): Promise<ConfigRalenti> {
  const actual = await leerConfig(empresaId);
  const c = { ...actual, ...cambios };
  const { error } = await supabase.from("tc_ralenti_config").upsert({
    empresa_id: empresaId,
    precio_litro: c.precioLitro,
    litros_hora_defecto: c.litrosHoraDefecto,
    litros_hora_tipo: c.litrosHoraTipo,
    tamano_tanda: c.tamanoTanda,
    tandas_pausadas: c.tandasPausadas,
    updated_at: new Date().toISOString(),
  }, { onConflict: "empresa_id" });
  if (error) throw new Error(`No se han podido guardar los ajustes del ralentí: ${error.message}`);
  return c;
}

export interface FilaTandaGuardada { vehiculo_id: string; tanda: number; entra_el: string; marcado_at: string | null }

export async function leerTandas(empresaId: string): Promise<FilaTandaGuardada[]> {
  const { data, error } = await supabase.from("tc_ralenti_tandas")
    .select("vehiculo_id, tanda, entra_el, marcado_at").eq("empresa_id", empresaId).order("tanda").limit(5000);
  if (error) return [];
  return (data ?? []) as FilaTandaGuardada[];
}

const hoyIso = (ahora = new Date()) => new Date(ahora.getTime()).toISOString().slice(0, 10);

/**
 * Pone en cola, por tandas, los vehículos de la empresa que dan consumo y
 * horas de motor y aún no están marcados ni en cola. Mira las fotos del
 * aparato de los últimos 30 días. Devuelve cuántos ha puesto.
 */
export async function planificarTandas(empresaId: string, ahora = new Date()): Promise<{ nuevos: number; tandas: number }> {
  const desde = new Date(ahora.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
  const lecturas: (FilaLectura & { vehiculo_id: string })[] = [];
  for (let pag = 0; ; pag += 1000) {
    const { data, error } = await supabase.from("tc_lecturas_aparato")
      .select("vehiculo_id, fecha, leido_en, horas_motor, consumido_l, odometro_km")
      .eq("empresa_id", empresaId).gte("fecha", desde).order("vehiculo_id").order("fecha").range(pag, pag + 999);
    if (error) throw new Error(error.message);
    lecturas.push(...((data ?? []) as (FilaLectura & { vehiculo_id: string })[]));
    if ((data ?? []).length < 1000) break;
  }
  const porVehiculo = new Map<string, FilaLectura[]>();
  for (const l of lecturas) porVehiculo.set(String(l.vehiculo_id), [...(porVehiculo.get(String(l.vehiculo_id)) ?? []), l]);

  const { data: marcados } = await supabase.from("tc_analisis_vias_vehiculo").select("vehiculo_id").eq("empresa_id", empresaId).eq("activo", true);
  const { data: activos } = await supabase.from("tc_vehiculos").select("id").eq("empresa_id", empresaId).eq("activo", true);
  const yaEstan = new Set([
    ...((marcados ?? []) as { vehiculo_id: string }[]).map((m) => String(m.vehiculo_id)),
    ...(await leerTandas(empresaId)).map((t) => String(t.vehiculo_id)),
  ]);
  const vivos = new Set(((activos ?? []) as { id: string }[]).map((v) => String(v.id)));

  const candidatos = [...porVehiculo]
    .filter(([id, ls]) => vivos.has(id) && !yaEstan.has(id) && esCandidato(ls))
    .map(([id, ls]) => ({ vehiculoId: id, km: kmRodados(ls) }));
  if (candidatos.length === 0) return { nuevos: 0, tandas: 0 };

  const previas = await leerTandas(empresaId);
  const ultimaTanda = previas.reduce((m, t) => Math.max(m, t.tanda), 0);
  const ultimoLunes = previas.filter((t) => !t.marcado_at).reduce((m, t) => (t.entra_el > m ? t.entra_el : m), "");
  // Se sigue detrás de las que ya esperan; si no hay ninguna, el lunes que viene.
  const primerLunes = ultimoLunes
    ? new Date(Date.parse(`${ultimoLunes}T12:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10)
    : proximoLunes(hoyIso(ahora));
  const cfg = await leerConfig(empresaId);
  const filas = planificar(candidatos, cfg.tamanoTanda, primerLunes, ultimaTanda + 1);
  for (let i = 0; i < filas.length; i += 500) {
    const { error } = await supabase.from("tc_ralenti_tandas")
      .insert(filas.slice(i, i + 500).map((f) => ({ ...f, empresa_id: empresaId })));
    if (error) throw new Error(`No se han podido guardar las tandas: ${error.message}`);
  }
  return { nuevos: filas.length, tandas: new Set(filas.map((f) => f.tanda)).size };
}

/**
 * Lo llama el trabajo de la mañana antes de analizar: marca en «Por dónde
 * ruedan» los vehículos de las tandas que ya tocan. Si Movertis ha frenado
 * hace poco ([frenadoEn]), las que tocaban esperan una semana: meter 50
 * vehículos más con el cupo justo atascaría a los que ya están.
 * Nunca lanza: si algo falla, el análisis de la mañana sigue igual.
 */
export async function aplicarTandas(ahora: Date, frenadoEn: Date | null): Promise<string> {
  try {
    const hoy = hoyIso(ahora);
    const { data, error } = await supabase.from("tc_ralenti_tandas")
      .select("vehiculo_id, empresa_id, tanda, entra_el").is("marcado_at", null).lte("entra_el", hoy).limit(2000);
    if (error || !data?.length) return "";
    const filas = data as { vehiculo_id: string; empresa_id: string; tanda: number; entra_el: string }[];
    const empresas = [...new Set(filas.map((f) => f.empresa_id))];
    const partes: string[] = [];
    for (const emp of empresas) {
      const cfg = await leerConfig(emp);
      if (cfg.tandasPausadas) continue;
      const deEmp = filas.filter((f) => f.empresa_id === emp);
      if (frenadoEn && ahora.getTime() - frenadoEn.getTime() < 24 * 3600 * 1000) {
        // Todas las pendientes de la empresa, una semana más tarde.
        const { data: pend } = await supabase.from("tc_ralenti_tandas")
          .select("vehiculo_id, entra_el").eq("empresa_id", emp).is("marcado_at", null);
        for (const p of (pend ?? []) as { vehiculo_id: string; entra_el: string }[]) {
          const nueva = new Date(Date.parse(`${p.entra_el}T12:00:00Z`) + DIAS_ESPERA_SI_FRENA * 86_400_000).toISOString().slice(0, 10);
          await supabase.from("tc_ralenti_tandas").update({ entra_el: nueva }).eq("vehiculo_id", p.vehiculo_id);
        }
        partes.push(`tandas de ${emp} aplazadas una semana: Movertis ha frenado`);
        continue;
      }
      const ahoraIso = ahora.toISOString();
      const { error: e1 } = await supabase.from("tc_analisis_vias_vehiculo").upsert(
        deEmp.map((f) => ({ vehiculo_id: f.vehiculo_id, empresa_id: emp, activo: true, updated_at: ahoraIso })),
        { onConflict: "vehiculo_id" },
      );
      if (e1) { partes.push(`no se ha podido marcar la tanda: ${e1.message}`); continue; }
      await supabase.from("tc_ralenti_tandas").update({ marcado_at: ahoraIso }).in("vehiculo_id", deEmp.map((f) => f.vehiculo_id));
      partes.push(`${deEmp.length} vehículos marcados (tanda ${[...new Set(deEmp.map((f) => f.tanda))].join(", ")})`);
    }
    return partes.join("; ");
  } catch (e) {
    return `tandas: ${(e as Error)?.message ?? e}`;
  }
}
