/* eslint-disable @typescript-eslint/no-explicit-any -- filas de Supabase sin tipar, como el resto de lectores del servidor */
/**
 * Lo que necesita el informe de una revisión, leído de la base con
 * `service_role` (el permiso se comprueba en `index.ts`, no aquí).
 */

import { supabase } from "../../supabase.ts";
import { horaMadrid, type DetalleFila, type IncidenciaFila, type RevisionCabecera } from "./armar.ts";

/** Tope de revisiones en un mismo PDF (un operario en un día no llega). */
export const MAX_REVISIONES_PDF = 60;

export interface RevisionLeida {
  cabecera: RevisionCabecera;
  empresaId: string;
  /** Lo que necesita `planoDelVehiculo` (parte/index.ts). */
  vehiculo: Record<string, unknown> | null;
  detalle: DetalleFila[];
  incidencias: IncidenciaFila[];
  /** A partir de qué diferencia entre bandas se avisa (null = apagado). */
  deltaIrregular: number | null;
}

const SELECT_REV =
  "id, empresa_id, fecha_revision, medido_at, created_at, km_vehiculo, estado_revision, observaciones, tecnico_id, "
  + "tecnico:tc_usuarios!revisiones_vehiculo_tecnico_id_fkey(nombre), "
  + "empresa:tc_empresas(nombre), "
  + "vehiculo:tc_vehiculos!revisiones_vehiculo_vehiculo_id_fkey(id, matricula, numero_unidad, config_ejes_id, marca, marca_id, "
  + "config:tc_config_ejes(nombre), delegacion:tc_delegaciones(nombre), tipo:tc_tipos_vehiculo(nombre, imagen_chasis_url))";

const num = (v: unknown) => (v == null || v === "" ? null : Number(v));

/** Las revisiones de un operario en un día (hora de Madrid), en orden de hora. */
export async function idsDelDia(p: { tecnicoId: string; fecha: string; empresaId?: string | null }): Promise<string[]> {
  let q = supabase.from("revisiones_vehiculo").select("id, medido_at, created_at")
    .eq("tecnico_id", p.tecnicoId).eq("fecha_revision", p.fecha).neq("estado_revision", "anulada");
  if (p.empresaId) q = q.eq("empresa_id", p.empresaId);
  const { data, error } = await q.limit(MAX_REVISIONES_PDF + 1);
  if (error) throw new Error(error.message);
  return ((data ?? []) as { id: string; medido_at: string | null; created_at: string }[])
    .sort((a, b) => String(a.medido_at ?? a.created_at).localeCompare(String(b.medido_at ?? b.created_at)))
    .map((r) => String(r.id));
}

export async function leerRevisionesInforme(ids: string[]): Promise<RevisionLeida[]> {
  if (!ids.length) return [];
  const { data: revs, error } = await supabase.from("revisiones_vehiculo").select(SELECT_REV).in("id", ids);
  if (error) throw new Error(error.message);
  const porId = new Map(((revs ?? []) as any[]).map((r) => [String(r.id), r]));

  // Detalle de todas a la vez. `*` a propósito: las columnas de las dos
  // bandas solo existen si se pegó la migración de la medición doble.
  const { data: det, error: e2 } = await supabase.from("revisiones_neumaticos_detalle")
    .select("*, posicion:tc_posiciones_vehiculo!revisiones_neumaticos_detalle_posicion_id_fkey(id, codigo_posicion, nombre, orden_visual, orden_revision, pos_x, pos_y, pos_w, pos_h), "
      + "neumatico:tc_neumaticos!revisiones_neumaticos_detalle_neumatico_id_fkey(numero_interno, marca, modelo, medida)")
    .in("revision_id", ids);
  if (e2) throw new Error(e2.message);

  // Umbral de cada rueda: la misma regla que el informe de periodo.
  const umbral = new Map<string, { minimo: number | null; aviso: number | null }>();
  const porEmpresa = new Map<string, string[]>();
  for (const r of porId.values()) porEmpresa.set(String(r.empresa_id), [...(porEmpresa.get(String(r.empresa_id)) ?? []), String(r.id)]);
  for (const [empresa, lote] of porEmpresa) {
    const { data: u, error: e3 } = await supabase.rpc("tc_informe_revisiones_mediciones", { p_empresa: empresa, p_revisiones: lote });
    if (e3) throw new Error(e3.message);
    for (const m of (u ?? []) as any[]) umbral.set(`${m.revision_id}|${m.posicion}`, { minimo: num(m.minimo_mm), aviso: num(m.aviso_mm) });
  }

  // Delta de desgaste irregular por empresa (puede no existir la columna).
  const delta = new Map<string, number | null>();
  for (const empresa of porEmpresa.keys()) {
    const { data: c } = await supabase.from("tc_config_umbrales").select("*").eq("empresa_id", empresa).maybeSingle();
    const v = (c as Record<string, unknown> | null)?.desgaste_irregular_delta_mm;
    delta.set(empresa, v === undefined ? 2 : num(v));
  }

  const { data: incs, error: e4 } = await supabase.from("tc_incidencias")
    .select("revision_id, gravedad, estado, accion_recomendada, posicion:tc_posiciones_vehiculo!tc_incidencias_posicion_id_fkey(nombre, codigo_posicion), problemas:tc_incidencia_problemas(tipo)")
    .in("revision_id", ids);
  if (e4) throw new Error(e4.message);
  const { data: tipos } = await supabase.from("tc_cat_tipos_incidencia").select("clave, etiqueta");
  const etiqueta = new Map(((tipos ?? []) as any[]).map((t) => [String(t.clave), String(t.etiqueta)]));

  return ids.map((id) => porId.get(id)).filter(Boolean).map((r: any) => {
    const v = r.vehiculo ?? null;
    const empresaId = String(r.empresa_id);
    const detalle: DetalleFila[] = ((det ?? []) as any[]).filter((d) => d.revision_id === r.id).map((d) => {
      const p = d.posicion ?? {};
      const nombre = p.nombre ?? p.codigo_posicion ?? null;
      const u = umbral.get(`${r.id}|${nombre}`) ?? { minimo: null, aviso: null };
      return {
        posicionId: p.id ?? null, codigo: p.codigo_posicion ?? null, nombre,
        orden: num(p.orden_visual) ?? num(p.orden_revision),
        caja: p.pos_x == null || p.pos_y == null ? null
          : { x: Number(p.pos_x), y: Number(p.pos_y), w: Number(p.pos_w ?? 10), h: Number(p.pos_h ?? 12) },
        neumatico: d.neumatico?.numero_interno ?? null,
        marca: d.neumatico?.marca ?? null, modelo: d.neumatico?.modelo ?? null, medida: d.neumatico?.medida ?? null,
        profundidad: num(d.profundidad_mm), int: num(d.profundidad_int_mm), ext: num(d.profundidad_ext_mm),
        presion: num(d.presion_bar), minimo: u.minimo, aviso: u.aviso,
        noAccesible: d.no_accesible === true, ausente: d.neumatico_ausente === true,
        observaciones: d.observaciones ?? null, estadoVisual: d.estado_visual ?? null,
      };
    });
    const incidencias: IncidenciaFila[] = ((incs ?? []) as any[]).filter((i) => i.revision_id === r.id).map((i) => ({
      posicion: i.posicion?.nombre ?? i.posicion?.codigo_posicion ?? null,
      gravedad: i.gravedad ?? null, estado: i.estado ?? null,
      problemas: ((i.problemas ?? []) as any[]).map((p) => etiqueta.get(String(p.tipo)) ?? String(p.tipo)),
      accion: i.accion_recomendada ?? null,
    }));
    const cabecera: RevisionCabecera = {
      id: String(r.id), fecha: String(r.fecha_revision ?? "").slice(0, 10), hora: horaMadrid(r.medido_at ?? r.created_at),
      matricula: v?.matricula ?? null, unidad: v?.numero_unidad ?? null, empresa: r.empresa?.nombre ?? null,
      base: v?.delegacion?.nombre ?? null, configuracion: v?.config?.nombre ?? v?.tipo?.nombre ?? null,
      km: num(r.km_vehiculo) || null, operario: r.tecnico?.nombre ?? null, estado: String(r.estado_revision ?? ""),
      observaciones: r.observaciones ?? null,
    };
    const leida: RevisionLeida = { cabecera, empresaId, vehiculo: v, detalle, incidencias, deltaIrregular: delta.get(empresaId) ?? null };
    return leida;
  });
}
