/**
 * API de «Ralentí y eficiencia energética» (/api/tyrecontrol/ralenti).
 *
 *   · GET /resumen?empresaId&desde&hasta   el periodo, con coste y CO₂, de
 *     toda la flota (quien pueda ver la empresa).
 *
 * Solo LEE lo que ya hay guardado: las fotos diarias del aparato
 * (`tc_lecturas_aparato`) y el GPS analizado (`tc_recorrido_dia`). No hace ni
 * una petición a Movertis, así que si Movertis no responde esto sigue igual.
 *
 * Los parámetros y los precios los escribe el navegador por Supabase: el
 * permiso lo decide la base (RLS), no este fichero.
 */

import { Router, type Response } from "express";

import { supabase } from "../../supabase.ts";
import { puedeVerEmpresa } from "../empresaAcceso.ts";
import { resolverSolicitante } from "../conciliacion/router.ts";
import type { FilaLectura } from "../porDondeRueda/consumo.ts";
import type { DiaGps } from "../porDondeRueda/ralenti.ts";
import {
  CONFIG_POR_DEFECTO, PRECIO_POR_DEFECTO, configDeFila, diaSiguiente, diasAtras, diasDelPeriodo, resumenRalenti,
  type PrecioGasoleo, type VehiculoDeFlota,
} from "./economia.ts";

const PAGINA = 1000;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
/** Más de esto son demasiadas fotos para leerlas en una petición (y se lee el doble, para comparar). */
export const DIAS_MAX = 92;

const hoyMenos = (dias: number) => new Date(Date.now() - dias * 86_400_000).toISOString().slice(0, 10);

function fallo(res: Response, e: unknown) {
  console.error("[ralenti] error:", (e as Error)?.message ?? e);
  return res.status(500).json({ error: "Error en «Ralentí y eficiencia»" });
}

/** Todas las filas, de mil en mil: la API corta en mil sin avisar. */
async function todas<T>(pagina: (desde: number, hasta: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await pagina(desde, desde + PAGINA - 1);
    if (error) throw new Error(error.message);
    const filas = (data ?? []) as T[];
    out.push(...filas);
    if (filas.length < PAGINA) return out;
  }
}

/** Una tabla de parámetros que puede no existir todavía: sin ella, vacío y se avisa. */
async function opcional<T>(consulta: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<{ filas: T[]; falta: boolean }> {
  const { data, error } = await consulta;
  if (error) return { filas: [], falta: true };
  return { filas: (Array.isArray(data) ? data : data ? [data] : []) as T[], falta: false };
}

export function createRalentiRouter(): Router {
  const router = Router();

  router.get("/resumen", async (req, res) => {
    try {
      const s = await resolverSolicitante(req, { exigirAdmin: false });
      if (!s) return res.status(401).json({ error: "Sin sesión" });
      const empresaId = s.esSuperadmin ? String(req.query.empresaId ?? s.empresaPropia) : s.empresaPropia;
      if (!(await puedeVerEmpresa({ userId: s.usuarioId, esSuperadmin: s.esSuperadmin }, empresaId))) {
        return res.status(404).json({ error: "Empresa no encontrada" });
      }
      const hasta = FECHA.test(String(req.query.hasta)) ? String(req.query.hasta) : hoyMenos(1);
      let desde = FECHA.test(String(req.query.desde)) ? String(req.query.desde) : diasAtras(hasta, 29);
      if (desde > hasta) return res.status(400).json({ error: "La fecha «desde» es posterior a «hasta»" });
      let recortado = false;
      if (diasDelPeriodo(desde, hasta) > DIAS_MAX) { desde = diasAtras(hasta, DIAS_MAX - 1); recortado = true; }
      const n = diasDelPeriodo(desde, hasta);
      const desdeAnterior = diasAtras(desde, n);
      const cierre = diaSiguiente(hasta);

      type Veh = { id: string; matricula: string | null; numero_unidad: string | null; tipo_vehiculo_id: string | null; tipo: { nombre?: string } | null; delegacion: { nombre?: string } | null };
      const flota = await todas<Veh>((a, b) => supabase.from("tc_vehiculos")
        .select("id, matricula, numero_unidad, tipo_vehiculo_id, tipo:tc_tipos_vehiculo(nombre), delegacion:tc_delegaciones(nombre)")
        .eq("empresa_id", empresaId).eq("activo", true).order("id").range(a, b));

      // Solo las fotos con horas de motor: las demás no dan tramo.
      const lecturas = await todas<FilaLectura>((a, b) => supabase.from("tc_lecturas_aparato")
        .select("vehiculo_id, fecha, leido_en, horas_motor, consumido_l, odometro_km")
        .eq("empresa_id", empresaId).not("horas_motor", "is", null)
        .gte("fecha", desdeAnterior).lte("fecha", cierre)
        .order("vehiculo_id").order("fecha").order("leido_en").range(a, b));
      const lecturasPor = new Map<string, FilaLectura[]>();
      for (const l of lecturas) {
        const id = String(l.vehiculo_id);
        const lista = lecturasPor.get(id);
        if (lista) lista.push(l); else lecturasPor.set(id, [l]);
      }

      const marcados = await todas<{ vehiculo_id: string }>((a, b) => supabase.from("tc_analisis_vias_vehiculo")
        .select("vehiculo_id").eq("empresa_id", empresaId).eq("activo", true).order("vehiculo_id").range(a, b));
      const conGps = new Set(marcados.map((m) => String(m.vehiculo_id)));
      const gpsPor = new Map<string, DiaGps[]>();
      const idsGps = [...conGps];
      for (let i = 0; i < idsGps.length; i += 100) {
        const dias = await todas<DiaGps & { vehiculo_id: string }>((a, b) => supabase.from("tc_recorrido_dia")
          .select("vehiculo_id, fecha, estado, mov_por_hora").in("vehiculo_id", idsGps.slice(i, i + 100))
          .gte("fecha", desdeAnterior).lte("fecha", cierre).order("vehiculo_id").order("fecha").range(a, b));
        for (const r of dias) {
          const l = gpsPor.get(r.vehiculo_id) ?? [];
          l.push({ fecha: r.fecha, estado: r.estado, mov_por_hora: r.mov_por_hora ?? null });
          gpsPor.set(r.vehiculo_id, l);
        }
      }

      // Parámetros. Si la migración no está puesta, valores por defecto y se dice.
      const cfg = await opcional<Record<string, unknown>>(supabase.from("tc_ralenti_config").select("*").eq("empresa_id", empresaId).maybeSingle());
      const tipos = await opcional<{ tipo_vehiculo_id: string; litros_hora: number }>(
        supabase.from("tc_ralenti_litros_tipo").select("tipo_vehiculo_id, litros_hora").eq("empresa_id", empresaId));
      const pre = await opcional<{ desde: string; eur_litro: number }>(
        supabase.from("tc_precio_gasoleo").select("desde, eur_litro").eq("empresa_id", empresaId).order("desde"));
      const config = configDeFila(cfg.filas[0]);
      const precios: PrecioGasoleo[] = pre.filas.map((p) => ({ desde: String(p.desde), eurLitro: Number(p.eur_litro) }));
      const litrosPorTipo = new Map(tipos.filas.map((t) => [String(t.tipo_vehiculo_id), Number(t.litros_hora)]));

      const vehiculos: VehiculoDeFlota[] = flota.map((v) => ({
        id: String(v.id), matricula: v.matricula ?? null, numeroUnidad: v.numero_unidad ?? null, tipoVehiculoId: v.tipo_vehiculo_id ?? null,
      }));
      const resumen = resumenRalenti({ vehiculos, lecturasPor, gpsPor, conGps, desde, hasta, config, litrosPorTipo, precios });
      const extra = new Map(flota.map((v) => [String(v.id), { tipoVehiculoId: v.tipo_vehiculo_id ?? null, tipo: v.tipo?.nombre ?? null, base: v.delegacion?.nombre ?? null }]));

      res.json({
        empresaId, recortado, diasMax: DIAS_MAX,
        faltaMigracion: cfg.falta || tipos.falta || pre.falta,
        config, configPorDefecto: CONFIG_POR_DEFECTO, precioPorDefectoEurLitro: PRECIO_POR_DEFECTO,
        precios, litrosPorTipo: tipos.filas.map((t) => ({ tipoVehiculoId: String(t.tipo_vehiculo_id), litrosHora: Number(t.litros_hora) })),
        ...resumen,
        vehiculos: resumen.vehiculos.map((v) => ({ ...v, ...extra.get(v.vehiculoId) })),
      });
    } catch (e) {
      fallo(res, e);
    }
  });

  return router;
}
