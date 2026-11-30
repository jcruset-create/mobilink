/* eslint-disable @typescript-eslint/no-explicit-any -- filas de Supabase sin tipar, como el resto de lectores del servidor */
/**
 * Lee de la base todo lo que lleva el informe de una intervención. Con
 * `service_role`: el permiso lo comprueba quien llama (`index.ts`).
 */

import { supabase } from "../../supabase.ts";
import type { IntervencionLeida, OperacionLeida } from "./armar.ts";

export interface IntervencionInforme {
  empresaId: string;
  vehiculo: any;                 // lo que pide planoDelVehiculo
  intervencion: IntervencionLeida;
  operaciones: OperacionLeida[];
  servicios: Array<{ nombre: string; cantidad: number; unidad: string | null }>;
  medicionRevision: Record<string, { mm: number | null; presion: number | null }> | null;
  catalogos: { motivos: Record<string, string>; destinos: Record<string, string> };
  firmaClienteUrl: string | null;
  firmaTecnicoUrl: string | null;
}

const n = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export async function leerIntervencionInforme(id: string): Promise<IntervencionInforme | null> {
  const { data: iv, error } = await supabase.from("tc_intervenciones")
    .select(`*, vehiculo:tc_vehiculos(id, matricula, numero_unidad, km_actual, config_ejes_id, marca, marca_id,
               tipo:tc_tipos_vehiculo(nombre, imagen_chasis_url), empresa:tc_empresas(nombre))`)
    .eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!iv) return null;
  const x = iv as any;

  const [opsR, servR, pgR, tecR, motR, desR] = await Promise.all([
    supabase.from("operaciones_neumaticos")
      .select(`tipo_operacion, motivo, destino, estado_anterior, observaciones, is_anulada, status, created_at, km_vehiculo,
               neumatico:tc_neumaticos(marca, modelo, medida, numero_serie, dot, numero_interno, reesculturado),
               posicion_origen:tc_posiciones_vehiculo!operaciones_neumaticos_posicion_origen_id_fkey(codigo_posicion),
               posicion_destino:tc_posiciones_vehiculo!operaciones_neumaticos_posicion_destino_id_fkey(codigo_posicion)`)
      .eq("intervencion_id", id).order("created_at"),
    supabase.from("tc_intervencion_servicios").select("servicio, cantidad").eq("intervencion_id", id),
    supabase.from("tc_partes_guiados").select("revision_id").eq("intervencion_id", id).maybeSingle(),
    x.tecnico_id ? supabase.from("tc_usuarios").select("nombre").eq("id", x.tecnico_id).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from("tc_cat_motivos").select("codigo, nombre"),
    supabase.from("tc_cat_destinos").select("codigo, nombre"),
  ]);
  if (opsR.error) throw new Error(opsR.error.message);

  // Los nombres de los servicios, del catálogo.
  const servicios = (servR.data ?? []) as Array<{ servicio: string; cantidad: number }>;
  const nombresServ: Record<string, { nombre: string; unidad: string | null }> = {};
  if (servicios.length) {
    const { data: cat } = await supabase.from("tc_cat_servicios").select("codigo, nombre, unidad")
      .in("codigo", servicios.map((s) => s.servicio));
    for (const c of (cat ?? []) as any[]) nombresServ[c.codigo] = { nombre: c.nombre, unidad: c.unidad ?? null };
  }

  // Lo medido en la revisión del propio parte, si la hubo.
  let medicionRevision: IntervencionInforme["medicionRevision"] = null;
  const revId = (pgR.data as any)?.revision_id;
  if (revId) {
    const { data: det } = await supabase.from("revisiones_neumaticos_detalle")
      .select("profundidad_mm, presion_bar, posicion:tc_posiciones_vehiculo(codigo_posicion)")
      .eq("revision_id", revId);
    medicionRevision = {};
    for (const d of (det ?? []) as any[]) {
      const cod = d.posicion?.codigo_posicion;
      if (cod) medicionRevision[cod] = { mm: n(d.profundidad_mm), presion: n(d.presion_bar) };
    }
    if (!Object.keys(medicionRevision).length) medicionRevision = null;
  }

  const mapa = (rows: any[] | null) => Object.fromEntries((rows ?? []).map((r) => [r.codigo, r.nombre]));
  const v = x.vehiculo ?? {};

  return {
    empresaId: String(x.empresa_id),
    vehiculo: x.vehiculo,
    intervencion: {
      numero: x.numero ?? null,
      fecha: String(x.fecha ?? x.created_at ?? "").slice(0, 10),
      inicio_at: x.inicio_at ?? x.mecanico_inicio_at ?? null,
      fin_at: x.fin_at ?? x.mecanico_fin_at ?? null,
      duracion_seg: n(x.duracion_seg),
      pausa_seg: n(x.pausa_seg),
      cliente: v.empresa?.nombre ?? null,
      matricula: v.matricula ?? null,
      unidad: v.numero_unidad ?? null,
      tipoVehiculo: v.tipo?.nombre ?? null,
      kmVehiculo: n(v.km_actual),
      tecnico: (tecR.data as any)?.nombre ?? null,
      lugar: x.lugar_servicio ?? null,
      ordenFlota: x.orden_flota ?? null,
      resumen: x.resumen ?? null,
      resumenIa: x.resumen_ia ?? null,
      incidencias: Array.isArray(x.incidencias) ? x.incidencias : null,
      antes: Array.isArray(x.montaje_antes) ? x.montaje_antes : null,
      despues: Array.isArray(x.montaje_despues) ? x.montaje_despues : null,
      firmaClienteNombre: x.firma_cliente_nombre ?? null,
      firmaClienteDni: x.firma_cliente_dni ?? null,
      firmaTecnicoNombre: x.firma_tecnico_nombre ?? null,
      firmadoAt: x.firmado_at ?? null,
    },
    operaciones: ((opsR.data ?? []) as any[]).map((o) => ({
      tipo_operacion: o.tipo_operacion ?? null, motivo: o.motivo ?? null, destino: o.destino ?? null,
      estado_anterior: o.estado_anterior ?? null, observaciones: o.observaciones ?? null,
      is_anulada: o.is_anulada ?? null, status: o.status ?? null, created_at: o.created_at ?? null,
      km_vehiculo: n(o.km_vehiculo), neumatico: o.neumatico ?? null,
      origen: o.posicion_origen?.codigo_posicion ?? null, destinoPos: o.posicion_destino?.codigo_posicion ?? null,
    })),
    servicios: servicios.map((s) => ({
      nombre: nombresServ[s.servicio]?.nombre ?? s.servicio, cantidad: Number(s.cantidad), unidad: nombresServ[s.servicio]?.unidad ?? null,
    })),
    medicionRevision,
    catalogos: { motivos: mapa(motR.data as any[]), destinos: mapa(desR.data as any[]) },
    firmaClienteUrl: x.firma_cliente_url ?? null,
    firmaTecnicoUrl: x.firma_tecnico_url ?? null,
  };
}
