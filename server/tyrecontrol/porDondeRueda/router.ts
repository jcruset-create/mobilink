/**
 * API de «Por dónde rueda» (/api/tyrecontrol/por-donde-rueda).
 *
 *   · GET  /vehiculo/:id          resumen de la ficha (quien pueda ver la empresa).
 *   · POST /vehiculo/:id/analizar un día a mano, con los tramos para el mapa
 *                                 (administradores; gasta 2 peticiones de Movertis).
 *   · GET  /flota                 informe por vehículo (quien pueda ver la empresa).
 *   · GET  /ralenti/tandas        tandas del gasto en ralentí y sus ajustes.
 *   · POST /ralenti/tandas/planificar  pone en cola los que faltan (administradores).
 *   · POST /ralenti/config        precio del gasóleo, L/h por tipo, pausa (administradores).
 *   · GET  /vehiculo/:id/ralenti  el ralentí y su gasto de un vehículo, para su ficha.
 *
 * La casilla de la ficha no pasa por aquí: el navegador llama a la función
 * `tc_analisis_vias_activar`, que comprueba el permiso en la base.
 */

import { Router, json, type Response } from "express";

import { supabase } from "../../supabase.ts";
import { puedeVerEmpresa } from "../empresaAcceso.ts";
import { resolverSolicitante } from "../conciliacion/router.ts";
import { ErrorRitmo } from "../../integration-hub/infrastructure/ritmo.ts";
import { reducirPuntos } from "../kilometrajeMensual/recorrido.ts";
import { analizarDia } from "./servicio.ts";
import { estadoSinDatos, resumenFlota, resumenVehiculo, type DiasDeVehiculo, type FilaGuardada } from "./resumen.ts";
import { HORA_FIN, HORA_INICIO, ultimaVuelta } from "./worker.ts";
import { estadoCarga, iniciarCarga, REGIONES } from "./cargaRegion.ts";
import { consumoPeriodoPorVehiculo, consumoPorDias, type FilaLectura } from "./consumo.ts";
import { armarInformeConsumos, type VehiculoMeta } from "./informeConsumos.ts";
import { LITROS_HORA_RALENTI, ralentiPeriodo, type DiaGps } from "./ralenti.ts";
import { patronUso } from "./patronUso.ts";
import { guardarConfig, leerConfig, leerTandas, planificarTandas, type ConfigRalenti } from "./tandasServicio.ts";
import { gastoRalenti, litrosHoraDe } from "./tandas.ts";
import { analizarPresionConsumo, DIAS_VALIDEZ_PRESION, type ObjetivoConfig, type RevisionPresion, type VehiculoPresion } from "./presionConsumo.ts";

const PAGINA = 1000;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;

function fallo(res: Response, e: unknown) {
  console.error("[por-donde-rueda] error:", (e as Error)?.message ?? e);
  return res.status(500).json({ error: "Error en «Por dónde rueda»" });
}

/** Todas las filas, de mil en mil (la API no da más de mil de golpe). */
async function filasTipoVia(filtro: { vehiculoId?: string; empresaId?: string; desde: string; hasta: string }): Promise<FilaGuardada[]> {
  const out: FilaGuardada[] = [];
  for (let desde = 0; ; desde += PAGINA) {
    let q = supabase.from("tc_recorrido_tipo_via").select("vehiculo_id, fecha, tipo, ref, km, segundos")
      .gte("fecha", filtro.desde).lte("fecha", filtro.hasta);
    if (filtro.vehiculoId) q = q.eq("vehiculo_id", filtro.vehiculoId);
    if (filtro.empresaId) q = q.eq("empresa_id", filtro.empresaId);
    const { data, error } = await q.order("fecha").order("vehiculo_id").order("tipo").order("ref").range(desde, desde + PAGINA - 1);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as FilaGuardada[]));
    if ((data ?? []).length < PAGINA) break;
  }
  return out;
}

const hoyMenos = (dias: number) => new Date(Date.now() - dias * 86_400_000).toISOString().slice(0, 10);

export function createPorDondeRuedaRouter(): Router {
  const router = Router();
  router.use(json({ limit: "16kb" }));

  router.get("/vehiculo/:id", async (req, res) => {
    try {
      const s = await resolverSolicitante(req, { exigirAdmin: false });
      if (!s) return res.status(401).json({ error: "Sin sesión" });
      const vehiculoId = String(req.params.id ?? "").trim();
      const { data: v } = await supabase.from("tc_vehiculos").select("id, empresa_id").eq("id", vehiculoId).maybeSingle();
      const empresaId = String((v as { empresa_id?: string } | null)?.empresa_id ?? "");
      if (!v || !(await puedeVerEmpresa({ userId: s.usuarioId, esSuperadmin: s.esSuperadmin }, empresaId))) {
        return res.status(404).json({ error: "Vehículo no encontrado" });
      }
      const { data: marca } = await supabase.from("tc_analisis_vias_vehiculo").select("activo").eq("vehiculo_id", vehiculoId).maybeSingle();
      const { data: dias } = await supabase.from("tc_recorrido_dia")
        .select("fecha, estado, puntos, km_puntos, km_resumen, km_sin_via, error")
        .eq("vehiculo_id", vehiculoId).order("fecha", { ascending: false }).limit(40);
      const filas = await filasTipoVia({ vehiculoId, desde: hoyMenos(400), hasta: hoyMenos(-1) });
      res.json({
        vehiculoId,
        activo: (marca as { activo?: boolean } | null)?.activo === true,
        puedeAdministrar: s.esAdmin && (s.esSuperadmin || s.empresaPropia === empresaId),
        ultimosDias: dias ?? [],
        ...resumenVehiculo(filas),
      });
    } catch (e) {
      fallo(res, e);
    }
  });

  // El gasóleo día a día de un vehículo: lo que se despliega al pulsar su
  // consumo medio en «Por dónde ruedan». Ver consumo.ts.
  router.get("/vehiculo/:id/consumo", async (req, res) => {
    try {
      const s = await resolverSolicitante(req, { exigirAdmin: false });
      if (!s) return res.status(401).json({ error: "Sin sesión" });
      const vehiculoId = String(req.params.id ?? "").trim();
      const { data: v } = await supabase.from("tc_vehiculos").select("id, empresa_id").eq("id", vehiculoId).maybeSingle();
      const empresaId = String((v as { empresa_id?: string } | null)?.empresa_id ?? "");
      if (!v || !(await puedeVerEmpresa({ userId: s.usuarioId, esSuperadmin: s.esSuperadmin }, empresaId))) {
        return res.status(404).json({ error: "Vehículo no encontrado" });
      }
      const desde = FECHA.test(String(req.query.desde)) ? String(req.query.desde) : hoyMenos(30);
      const hasta = FECHA.test(String(req.query.hasta)) ? String(req.query.hasta) : hoyMenos(0);
      // La foto del día siguiente a `hasta` es la que cierra el último día.
      const cierre = new Date(Date.parse(`${hasta}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      const { data, error } = await supabase.from("tc_lecturas_aparato")
        .select("fecha, leido_en, horas_motor, consumido_l, odometro_km")
        .eq("vehiculo_id", vehiculoId).gte("fecha", desde).lte("fecha", cierre).order("fecha");
      if (error) throw new Error(error.message);
      const { data: primera } = await supabase.from("tc_lecturas_aparato")
        .select("fecha").eq("vehiculo_id", vehiculoId).order("fecha").limit(1).maybeSingle();
      res.json({
        vehiculoId, desde, hasta,
        primeraFoto: (primera as { fecha?: string } | null)?.fecha ?? null,
        ...consumoPorDias((data ?? []) as FilaLectura[], desde, hasta),
      });
    } catch (e) {
      fallo(res, e);
    }
  });

  // Informes → Consumos: el gasóleo de todos los vehículos de la empresa en
  // el periodo, con su fiabilidad. Solo administradores. Ver informeConsumos.ts.
  router.get("/informe-consumos", async (req, res) => {
    try {
      const s = await resolverSolicitante(req, { exigirAdmin: true });
      if (!s) return res.status(403).json({ error: "Solo para administradores" });
      const empresaId = s.esSuperadmin ? String(req.query.empresaId ?? s.empresaPropia) : s.empresaPropia;
      if (!(await puedeVerEmpresa({ userId: s.usuarioId, esSuperadmin: s.esSuperadmin }, empresaId))) {
        return res.status(404).json({ error: "Empresa no encontrada" });
      }
      const desde = FECHA.test(String(req.query.desde)) ? String(req.query.desde) : hoyMenos(30);
      const hasta = FECHA.test(String(req.query.hasta)) ? String(req.query.hasta) : hoyMenos(0);
      if (desde > hasta) return res.status(400).json({ error: "La fecha de inicio va después de la de fin" });
      const cierre = new Date(Date.parse(`${hasta}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

      const filas: FilaLectura[] = [];
      for (let pag = 0; ; pag += PAGINA) {
        const { data, error } = await supabase.from("tc_lecturas_aparato")
          .select("vehiculo_id, fecha, leido_en, horas_motor, consumido_l, odometro_km")
          .eq("empresa_id", empresaId).gte("fecha", desde).lte("fecha", cierre)
          .order("vehiculo_id").order("fecha").range(pag, pag + PAGINA - 1);
        if (error) throw new Error(error.message);
        filas.push(...((data ?? []) as FilaLectura[]));
        if ((data ?? []).length < PAGINA) break;
      }

      const ids = [...new Set(filas.map((f) => String(f.vehiculo_id)))];
      const meta = new Map<string, VehiculoMeta>();
      for (let i = 0; i < ids.length; i += 150) {
        const { data } = await supabase.from("tc_vehiculos")
          .select("id, matricula, numero_unidad, tipo:tc_tipos_vehiculo(nombre), delegacion:tc_delegaciones(nombre), config:tc_config_ejes(nombre)")
          .in("id", ids.slice(i, i + 150));
        type Fila = { id: string; matricula: string | null; numero_unidad: string | null; tipo: { nombre?: string } | null; delegacion: { nombre?: string } | null; config: { nombre?: string } | null };
        for (const v of (data ?? []) as unknown as Fila[]) {
          meta.set(String(v.id), {
            id: String(v.id), matricula: v.matricula ?? null, unidad: v.numero_unidad ?? null,
            tipo: v.tipo?.nombre ?? null, base: v.delegacion?.nombre ?? null, config: v.config?.nombre ?? null,
          });
        }
      }
      const { count: activos } = await supabase.from("tc_vehiculos")
        .select("id", { count: "exact", head: true }).eq("empresa_id", empresaId).eq("activo", true);

      res.json({ empresaId, vehiculosActivos: activos ?? null, ...armarInformeConsumos(filas, meta, desde, hasta) });
    } catch (e) {
      fallo(res, e);
    }
  });

  // Informes → Consumos → «Presión y consumo»: ¿gasta más un vehículo los
  // días que rueda con los neumáticos bajos? Solo administradores. Ver
  // presionConsumo.ts.
  router.get("/presion-consumo", async (req, res) => {
    try {
      const s = await resolverSolicitante(req, { exigirAdmin: true });
      if (!s) return res.status(403).json({ error: "Solo para administradores" });
      const empresaId = s.esSuperadmin ? String(req.query.empresaId ?? s.empresaPropia) : s.empresaPropia;
      if (!(await puedeVerEmpresa({ userId: s.usuarioId, esSuperadmin: s.esSuperadmin }, empresaId))) {
        return res.status(404).json({ error: "Empresa no encontrada" });
      }
      const desde = FECHA.test(String(req.query.desde)) ? String(req.query.desde) : hoyMenos(90);
      const hasta = FECHA.test(String(req.query.hasta)) ? String(req.query.hasta) : hoyMenos(0);
      if (desde > hasta) return res.status(400).json({ error: "La fecha de inicio va después de la de fin" });
      const dia = (f: string, n: number) => new Date(Date.parse(`${f}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

      // Las fotos del contador.
      const filas: FilaLectura[] = [];
      for (let pag = 0; ; pag += PAGINA) {
        const { data, error } = await supabase.from("tc_lecturas_aparato")
          .select("vehiculo_id, fecha, leido_en, horas_motor, consumido_l, odometro_km")
          .eq("empresa_id", empresaId).gte("fecha", desde).lte("fecha", dia(hasta, 1))
          .order("vehiculo_id").order("fecha").range(pag, pag + PAGINA - 1);
        if (error) throw new Error(error.message);
        filas.push(...((data ?? []) as FilaLectura[]));
        if ((data ?? []).length < PAGINA) break;
      }
      const ids = [...new Set(filas.map((f) => String(f.vehiculo_id)))];

      // Los vehículos, con su tipo (para la presión objetivo).
      const vehiculos = new Map<string, VehiculoPresion>();
      const nombres = new Map<string, { matricula: string | null; unidad: string | null; base: string | null }>();
      for (let i = 0; i < ids.length; i += 150) {
        const { data } = await supabase.from("tc_vehiculos")
          .select("id, matricula, numero_unidad, tipo_vehiculo_id, tipo:tc_tipos_vehiculo(nombre), delegacion:tc_delegaciones(nombre)")
          .in("id", ids.slice(i, i + 150));
        type Fila = { id: string; matricula: string | null; numero_unidad: string | null; tipo_vehiculo_id: string | null; tipo: { nombre?: string } | null; delegacion: { nombre?: string } | null };
        for (const v of (data ?? []) as unknown as Fila[]) {
          vehiculos.set(String(v.id), { id: String(v.id), tipoId: v.tipo_vehiculo_id ?? null, tipo: v.tipo?.nombre ?? null });
          nombres.set(String(v.id), { matricula: v.matricula ?? null, unidad: v.numero_unidad ?? null, base: v.delegacion?.nombre ?? null });
        }
      }

      // Las revisiones con presión, desde 7 días antes del periodo.
      const revs: Array<{ id: string; vehiculo_id: string; fecha_revision: string }> = [];
      for (let pag = 0; ; pag += PAGINA) {
        const { data, error } = await supabase.from("revisiones_vehiculo")
          .select("id, vehiculo_id, fecha_revision")
          .eq("empresa_id", empresaId).gte("fecha_revision", dia(desde, -DIAS_VALIDEZ_PRESION)).lte("fecha_revision", hasta)
          .neq("estado_revision", "anulada").order("id").range(pag, pag + PAGINA - 1);
        if (error) throw new Error(error.message);
        revs.push(...((data ?? []) as typeof revs));
        if ((data ?? []).length < PAGINA) break;
      }
      const ruedas = new Map<string, RevisionPresion["ruedas"]>();
      for (let i = 0; i < revs.length; i += 100) {
        for (let pag = 0; ; pag += PAGINA) {
          const { data, error } = await supabase.from("revisiones_neumaticos_detalle")
            .select("revision_id, presion_bar, posicion:tc_posiciones_vehiculo!revisiones_neumaticos_detalle_posicion_id_fkey(eje)")
            .in("revision_id", revs.slice(i, i + 100).map((r) => r.id)).not("presion_bar", "is", null)
            .order("revision_id").range(pag, pag + PAGINA - 1);
          if (error) throw new Error(error.message);
          type Det = { revision_id: string; presion_bar: number | string; posicion: { eje?: number | null } | null };
          for (const d of (data ?? []) as unknown as Det[]) {
            const l = ruedas.get(d.revision_id) ?? [];
            l.push({ eje: d.posicion?.eje ?? null, presion: Number(d.presion_bar) });
            ruedas.set(d.revision_id, l);
          }
          if ((data ?? []).length < PAGINA) break;
        }
      }
      // Varias revisiones el mismo día: vale la última que se guardó (la lista va por id, así que se junta por día).
      const porDia = new Map<string, RevisionPresion>();
      for (const r of revs) {
        const rs = ruedas.get(r.id);
        if (!rs?.length) continue;
        porDia.set(`${r.vehiculo_id}|${r.fecha_revision}`, { vehiculoId: String(r.vehiculo_id), fecha: String(r.fecha_revision).slice(0, 10), ruedas: rs });
      }

      const { data: cfg } = await supabase.from("tc_presiones_objetivo")
        .select("vehiculo_id, tipo_vehiculo_id, eje, presion_objetivo_bar").eq("empresa_id", empresaId);
      const config: ObjetivoConfig[] = ((cfg ?? []) as Array<{ vehiculo_id: string | null; tipo_vehiculo_id: string | null; eje: number | null; presion_objetivo_bar: number | string }>)
        .map((c) => ({ vehiculoId: c.vehiculo_id ?? null, tipoId: c.tipo_vehiculo_id ?? null, eje: c.eje ?? null, bar: Number(c.presion_objetivo_bar) }));

      const r = analizarPresionConsumo(filas, [...porDia.values()], vehiculos, config, desde, hasta);
      res.json({
        empresaId, desde, hasta, ...r,
        porVehiculo: r.porVehiculo.map((v) => ({ ...v, ...nombres.get(v.vehiculoId) })),
      });
    } catch (e) {
      fallo(res, e);
    }
  });

  router.post("/vehiculo/:id/analizar", async (req, res) => {
    try {
      const s = await resolverSolicitante(req);
      if (!s) return res.status(401).json({ error: "Solo un administrador puede analizar un día" });
      const vehiculoId = String(req.params.id ?? "").trim();
      const fecha = String(req.body?.fecha ?? "").trim();
      if (!FECHA.test(fecha)) return res.status(400).json({ error: "Falta la fecha (AAAA-MM-DD)" });
      const { data: v } = await supabase.from("tc_vehiculos").select("empresa_id").eq("id", vehiculoId).maybeSingle();
      const empresaId = String((v as { empresa_id?: string } | null)?.empresa_id ?? "");
      if (!v || (!s.esSuperadmin && empresaId !== s.empresaPropia)) return res.status(404).json({ error: "Vehículo no encontrado" });
      try {
        const r = await analizarDia(empresaId, vehiculoId, fecha, { esperaMs: 20_000, topeTeselas: 40, plazoMapaMs: 25_000 });
        res.json({
          ...r,
          resumen: r.resumen ? { kmPuntos: r.resumen.kmPuntos, kmSinVia: r.resumen.kmSinVia, filas: r.resumen.filas } : null,
          tramos: r.tramos.map((t) => ({ ...t, puntos: reducirPuntos(t.puntos, 400) })),
        });
      } catch (e) {
        if (e instanceof ErrorRitmo) return res.status(429).json({ error: "Límite de peticiones a Movertis: repite en unos minutos." });
        return res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
      }
    } catch (e) {
      fallo(res, e);
    }
  });

  /** La empresa sobre la que actúa un administrador: la suya, o la pedida si es super-admin. */
  const empresaAdmin = (s: { esSuperadmin: boolean; empresaPropia: string }, pedida: unknown) =>
    s.esSuperadmin && typeof pedida === "string" && pedida ? pedida : s.empresaPropia;

  /** Las tandas, agrupadas, con los tipos de vehículo y cuántos hay de cada uno. */
  async function estadoTandas(empresaId: string) {
    const [config, filas] = await Promise.all([leerConfig(empresaId), leerTandas(empresaId)]);
    const porTanda = new Map<number, { tanda: number; entraEl: string; vehiculos: number; marcados: number }>();
    for (const f of filas) {
      const t = porTanda.get(f.tanda) ?? { tanda: f.tanda, entraEl: f.entra_el, vehiculos: 0, marcados: 0 };
      t.vehiculos++;
      if (f.marcado_at) t.marcados++;
      if (f.entra_el < t.entraEl) t.entraEl = f.entra_el;
      porTanda.set(f.tanda, t);
    }
    const { count: marcadosAntes } = await supabase.from("tc_analisis_vias_vehiculo")
      .select("vehiculo_id", { count: "exact", head: true }).eq("empresa_id", empresaId).eq("activo", true);
    // Los tipos de los vehículos activos, para los litros por hora.
    const { data: veh } = await supabase.from("tc_vehiculos").select("tipo_vehiculo_id").eq("empresa_id", empresaId).eq("activo", true).limit(5000);
    const n = new Map<string, number>();
    for (const v of (veh ?? []) as { tipo_vehiculo_id: string | null }[]) if (v.tipo_vehiculo_id) n.set(v.tipo_vehiculo_id, (n.get(v.tipo_vehiculo_id) ?? 0) + 1);
    const { data: tiposCat } = n.size
      ? await supabase.from("tc_tipos_vehiculo").select("id, nombre, descripcion").in("id", [...n.keys()])
      : { data: [] };
    const tipos = ((tiposCat ?? []) as { id: string; nombre: string | null; descripcion: string | null }[])
      .map((t) => ({ id: t.id, nombre: t.descripcion || t.nombre || "—", vehiculos: n.get(t.id) ?? 0 }))
      .sort((a, b) => b.vehiculos - a.vehiculos);
    return {
      config, tipos,
      marcadosEnPorDonde: marcadosAntes ?? 0,
      tandas: [...porTanda.values()].sort((a, b) => a.tanda - b.tanda),
    };
  }

  router.get("/ralenti/tandas", async (req, res) => {
    try {
      const s = await resolverSolicitante(req, { exigirAdmin: false });
      if (!s) return res.status(401).json({ error: "Sin sesión" });
      const empresaId = s.esSuperadmin ? String(req.query.empresaId ?? s.empresaPropia) : s.empresaPropia;
      if (!(await puedeVerEmpresa({ userId: s.usuarioId, esSuperadmin: s.esSuperadmin }, empresaId))) {
        return res.status(404).json({ error: "Empresa no encontrada" });
      }
      res.json({ empresaId, puedeAdministrar: s.esAdmin, ...(await estadoTandas(empresaId)) });
    } catch (e) {
      fallo(res, e);
    }
  });

  router.post("/ralenti/tandas/planificar", async (req, res) => {
    try {
      const s = await resolverSolicitante(req);
      if (!s) return res.status(401).json({ error: "Solo un administrador puede planificar las tandas" });
      const empresaId = empresaAdmin(s, req.body?.empresaId);
      const r = await planificarTandas(empresaId);
      res.json({ ...r, ...(await estadoTandas(empresaId)) });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  router.post("/ralenti/config", async (req, res) => {
    try {
      const s = await resolverSolicitante(req);
      if (!s) return res.status(401).json({ error: "Solo un administrador puede cambiar los ajustes del ralentí" });
      const empresaId = empresaAdmin(s, req.body?.empresaId);
      const b = (req.body ?? {}) as Record<string, unknown>;
      const cambios: Partial<ConfigRalenti> = {};
      const positivo = (v: unknown, max: number) => {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0 || n > max) throw new Error(`Valor no válido: ${String(v)}`);
        return Math.round(n * 1000) / 1000;
      };
      if (b.precioLitro != null) cambios.precioLitro = positivo(b.precioLitro, 10);
      if (b.litrosHoraDefecto != null) cambios.litrosHoraDefecto = positivo(b.litrosHoraDefecto, 20);
      if (b.tamanoTanda != null) cambios.tamanoTanda = Math.round(positivo(b.tamanoTanda, 500));
      if (typeof b.tandasPausadas === "boolean") cambios.tandasPausadas = b.tandasPausadas;
      if (b.litrosHoraTipo != null && typeof b.litrosHoraTipo === "object") {
        const t: Record<string, number> = {};
        for (const [k, v] of Object.entries(b.litrosHoraTipo as Record<string, unknown>)) {
          if (v == null || v === "") continue; // vacío = el de por defecto
          t[k] = positivo(v, 20);
        }
        cambios.litrosHoraTipo = t;
      }
      await guardarConfig(empresaId, cambios);
      res.json(await estadoTandas(empresaId));
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  // El ralentí de un vehículo en un periodo, con su gasto: la línea de su ficha.
  router.get("/vehiculo/:id/ralenti", async (req, res) => {
    try {
      const s = await resolverSolicitante(req, { exigirAdmin: false });
      if (!s) return res.status(401).json({ error: "Sin sesión" });
      const vehiculoId = String(req.params.id ?? "").trim();
      const { data: v } = await supabase.from("tc_vehiculos").select("id, empresa_id, tipo_vehiculo_id").eq("id", vehiculoId).maybeSingle();
      const vv = v as { empresa_id?: string; tipo_vehiculo_id?: string | null } | null;
      const empresaId = String(vv?.empresa_id ?? "");
      if (!v || !(await puedeVerEmpresa({ userId: s.usuarioId, esSuperadmin: s.esSuperadmin }, empresaId))) {
        return res.status(404).json({ error: "Vehículo no encontrado" });
      }
      const desde = FECHA.test(String(req.query.desde)) ? String(req.query.desde) : hoyMenos(30);
      const hasta = FECHA.test(String(req.query.hasta)) ? String(req.query.hasta) : hoyMenos(0);
      const cierre = new Date(Date.parse(`${hasta}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      const { data: marca } = await supabase.from("tc_analisis_vias_vehiculo").select("activo").eq("vehiculo_id", vehiculoId).maybeSingle();
      const { data: tanda } = await supabase.from("tc_ralenti_tandas").select("tanda, entra_el, marcado_at").eq("vehiculo_id", vehiculoId).maybeSingle();
      const config = await leerConfig(empresaId);
      const litrosHora = litrosHoraDe(vv?.tipo_vehiculo_id, config.litrosHoraTipo, config.litrosHoraDefecto);
      let ralenti = null;
      if ((marca as { activo?: boolean } | null)?.activo) {
        const { data: lect } = await supabase.from("tc_lecturas_aparato")
          .select("vehiculo_id, fecha, leido_en, horas_motor, consumido_l, odometro_km")
          .eq("vehiculo_id", vehiculoId).gte("fecha", desde).lte("fecha", cierre).order("fecha");
        const { data: gps } = await supabase.from("tc_recorrido_dia")
          .select("fecha, estado, mov_por_hora").eq("vehiculo_id", vehiculoId).gte("fecha", desde).lte("fecha", cierre);
        const r = ralentiPeriodo((lect ?? []) as FilaLectura[], (gps ?? []) as DiaGps[], desde, cierre);
        ralenti = { ...r, tramos: undefined, ...gastoRalenti(r.horasRalenti, litrosHora, config.precioLitro) };
      }
      res.json({
        vehiculoId, desde, hasta, litrosHora, precioLitro: config.precioLitro,
        marcado: (marca as { activo?: boolean } | null)?.activo === true,
        tanda: tanda ? { tanda: (tanda as any).tanda, entraEl: (tanda as any).entra_el, marcado: !!(tanda as any).marcado_at } : null,
        ralenti,
      });
    } catch (e) {
      fallo(res, e);
    }
  });

  router.get("/flota", async (req, res) => {
    try {
      const s = await resolverSolicitante(req, { exigirAdmin: false });
      if (!s) return res.status(401).json({ error: "Sin sesión" });
      const empresaId = s.esSuperadmin ? String(req.query.empresaId ?? s.empresaPropia) : s.empresaPropia;
      if (!(await puedeVerEmpresa({ userId: s.usuarioId, esSuperadmin: s.esSuperadmin }, empresaId))) {
        return res.status(404).json({ error: "Empresa no encontrada" });
      }
      const desde = FECHA.test(String(req.query.desde)) ? String(req.query.desde) : hoyMenos(30);
      const hasta = FECHA.test(String(req.query.hasta)) ? String(req.query.hasta) : hoyMenos(0);
      const filas = await filasTipoVia({ empresaId, desde, hasta });
      const { data: marcados } = await supabase.from("tc_analisis_vias_vehiculo")
        .select("vehiculo_id").eq("empresa_id", empresaId).eq("activo", true);
      const marcadosIds = ((marcados ?? []) as { vehiculo_id: string }[]).map((m) => String(m.vehiculo_id));
      const ids = [...new Set([...filas.map((f) => f.vehiculo_id), ...marcadosIds])];
      const nombres = new Map<string, { matricula: string | null; numero_unidad: string | null; tipoVehiculoId: string | null }>();
      for (let i = 0; i < ids.length; i += 150) {
        const { data } = await supabase.from("tc_vehiculos").select("id, matricula, numero_unidad, tipo_vehiculo_id").in("id", ids.slice(i, i + 150));
        for (const v of (data ?? []) as { id: string; matricula: string | null; numero_unidad: string | null; tipo_vehiculo_id: string | null }[]) {
          nombres.set(String(v.id), { matricula: v.matricula ?? null, numero_unidad: v.numero_unidad ?? null, tipoVehiculoId: v.tipo_vehiculo_id ?? null });
        }
      }
      const marcadosSet = new Set(marcadosIds);

      // El gasóleo del periodo (resta de las fotos diarias del contador del
      // aparato) con su fiabilidad, y la media de toda la vida de referencia.
      // Ver consumo.ts. La foto del día siguiente a `hasta` cierra el último día.
      const cierre = new Date(Date.parse(`${hasta}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      const lecturas: FilaLectura[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        for (let pag = 0; ; pag += PAGINA) {
          const { data, error } = await supabase.from("tc_lecturas_aparato")
            .select("vehiculo_id, fecha, leido_en, horas_motor, consumido_l, odometro_km")
            .in("vehiculo_id", ids.slice(i, i + 100)).gte("fecha", desde).lte("fecha", cierre)
            .order("vehiculo_id").order("fecha").range(pag, pag + PAGINA - 1);
          if (error) throw new Error(error.message);
          lecturas.push(...((data ?? []) as FilaLectura[]));
          if ((data ?? []).length < PAGINA) break;
        }
      }
      const consumo = consumoPeriodoPorVehiculo(lecturas, desde, hasta);
      const porVehiculo = new Map(resumenFlota(filas).map((r) => [r.vehiculoId, r]));

      // Qué ha pasado con cada día analizado, para decir POR QUÉ no hay datos
      // en lugar de un «sin datos todavía» que lo mismo es esperar que un error.
      const dias = new Map<string, DiasDeVehiculo>();
      for (let i = 0; i < ids.length; i += 150) {
        const { data } = await supabase.from("tc_recorrido_dia")
          .select("vehiculo_id, fecha, estado, error").in("vehiculo_id", ids.slice(i, i + 150))
          .gte("fecha", desde).lte("fecha", hasta).order("fecha", { ascending: false }).limit(5000);
        for (const r of (data ?? []) as { vehiculo_id: string; estado: string; error: string | null }[]) {
          const d = dias.get(r.vehiculo_id) ?? { ok: 0, sinPuntos: 0, errores: 0, ultimoError: null };
          if (r.estado === "ok") d.ok++;
          else if (r.estado === "sin_puntos") d.sinPuntos++;
          else if (r.estado === "error") { d.errores++; d.ultimoError ??= r.error; }
          dias.set(r.vehiculo_id, d);
        }
      }
      // El ralentí (ralenti.ts): horas de motor de las fotos menos el tiempo en
      // marcha del GPS entre ellas. Solo de los marcados, que son los que
      // tienen el GPS analizado por horas.
      const gpsPor = new Map<string, DiaGps[]>();
      for (let i = 0; i < marcadosIds.length; i += 150) {
        const { data } = await supabase.from("tc_recorrido_dia")
          .select("vehiculo_id, fecha, estado, mov_por_hora").in("vehiculo_id", marcadosIds.slice(i, i + 150))
          .gte("fecha", desde).lte("fecha", cierre).limit(5000);
        for (const r of (data ?? []) as Array<DiaGps & { vehiculo_id: string }>) {
          const l = gpsPor.get(r.vehiculo_id) ?? [];
          l.push({ fecha: r.fecha, estado: r.estado, mov_por_hora: r.mov_por_hora ?? null });
          gpsPor.set(r.vehiculo_id, l);
        }
      }
      const lecturasPor = new Map<string, FilaLectura[]>();
      for (const l of lecturas) {
        const id = String(l.vehiculo_id);
        lecturasPor.set(id, [...(lecturasPor.get(id) ?? []), l]);
      }
      const ralenti = new Map(marcadosIds.map((id) => [id, ralentiPeriodo(lecturasPor.get(id) ?? [], gpsPor.get(id) ?? [], desde, cierre)]));

      // El gasto del ralentí: litros por hora (del tipo o por defecto) y precio,
      // de los ajustes de la empresa. Y los que esperan su tanda.
      const ralentiConfig = await leerConfig(empresaId);
      const tandas = await leerTandas(empresaId);
      const enCola = tandas.filter((t) => !t.marcado_at);
      const nombresCola = new Map<string, { matricula: string | null; numero_unidad: string | null }>();
      for (let i = 0; i < enCola.length; i += 150) {
        const { data } = await supabase.from("tc_vehiculos").select("id, matricula, numero_unidad").in("id", enCola.slice(i, i + 150).map((t) => t.vehiculo_id));
        for (const v of (data ?? []) as { id: string; matricula: string | null; numero_unidad: string | null }[]) nombresCola.set(String(v.id), v);
      }

      const vuelta = ultimaVuelta();
      const { count: teselas } = await supabase.from("tc_vias_osm_teselas").select("tesela", { count: "exact", head: true });
      const { data: ultimaTesela } = await supabase.from("tc_vias_osm_teselas")
        .select("cargada_at").order("cargada_at", { ascending: false }).limit(1).maybeSingle();
      const ventana = { desde: HORA_INICIO, hasta: HORA_FIN };

      res.json({
        empresaId, desde, hasta, litrosHoraRalenti: ralentiConfig.litrosHoraDefecto ?? LITROS_HORA_RALENTI,
        ralentiConfig,
        colaRalenti: enCola.map((t) => ({
          vehiculoId: t.vehiculo_id, tanda: t.tanda, entraEl: t.entra_el,
          matricula: nombresCola.get(t.vehiculo_id)?.matricula ?? null, numero_unidad: nombresCola.get(t.vehiculo_id)?.numero_unidad ?? null,
        })),
        // Pestaña «Resumen»: a qué horas y qué días rueda la flota marcada, y
        // por qué carreteras (patronUso.ts). Los días del periodo, sin el de cierre.
        patron: patronUso([...gpsPor.values()].flat().filter((d) => d.fecha <= hasta), filas),
        trabajo: {
          ultimaVuelta: vuelta, ventana,
          mapa: { teselas: teselas ?? 0, ultimaCarga: (ultimaTesela as any)?.cargada_at ?? null },
        },
        vehiculos: ids.map((id) => ({
          vehiculoId: id, ...nombres.get(id), activo: marcadosSet.has(id),
          consumo: consumo.get(id) ?? null,
          ralenti: ralenti.get(id) ?? null,
          ...(porVehiculo.get(id) ?? { dias: 0, km: 0, porTipo: null, pctUrbana: null }),
          estado: estadoSinDatos(dias.get(id) ?? { ok: 0, sinPuntos: 0, errores: 0, ultimoError: null }, vuelta, ventana),
        })),
      });
    } catch (e) {
      fallo(res, e);
    }
  });

  /**
   * Cargar de una vez el mapa de carreteras de una región (Geofabrik), para no
   * depender de Overpass. Solo super-admin: es una tarea de minutos que escribe
   * cientos de miles de filas. Arranca en segundo plano; el progreso, en GET.
   */
  router.post("/mapa/region", async (req, res) => {
    try {
      const s = await resolverSolicitante(req);
      if (!s) return res.status(401).json({ error: "Sin sesión" });
      if (!s.esSuperadmin) return res.status(403).json({ error: "Solo un super-admin puede cargar el mapa de una región" });
      const region = String((req.body as any)?.region ?? "cataluna");
      if (!REGIONES[region]) return res.status(400).json({ error: "Región desconocida" });
      res.json(iniciarCarga(region));
    } catch (e) {
      const m = e instanceof Error ? e.message : "";
      if (/en marcha/.test(m)) return res.status(409).json({ error: m });
      fallo(res, e);
    }
  });

  router.get("/mapa/region", async (req, res) => {
    try {
      const s = await resolverSolicitante(req, { exigirAdmin: false });
      if (!s) return res.status(401).json({ error: "Sin sesión" });
      res.json({ estado: estadoCarga(), regiones: Object.entries(REGIONES).map(([clave, r]) => ({ clave, nombre: r.nombre })) });
    } catch (e) {
      fallo(res, e);
    }
  });

  return router;
}
