/* eslint-disable @typescript-eslint/no-explicit-any -- filas de Supabase sin tipar, como el resto de rutas del servidor */
/**
 * Imprimir desde la tablet en la impresora de un PC de la base.
 *
 *   GET  /api/tyrecontrol/impresion/impresoras            las de mi empresa, con si están en línea
 *   POST /api/tyrecontrol/impresion/impresoras            {nombre} da de alta (o recupera) este PC
 *   POST /api/tyrecontrol/impresion/impresoras/:id/latido el PC sigue ahí: devuelve sus trabajos nuevos
 *   GET  /api/tyrecontrol/impresion/impresoras/:id/trabajos los últimos, para la pantalla del PC
 *   POST /api/tyrecontrol/impresion/trabajos              {impresoraId, revisionId} o {impresoraId, fecha}
 *   POST /api/tyrecontrol/impresion/trabajos/:id/estado   {estado: impreso|error, error?}
 *
 * Las impresoras son de la empresa TyreControl del usuario (la del taller,
 * tc_usuarios.empresa_id), que es la que comparten la tablet y el PC. El
 * permiso sobre la revisión se mira al pedir el trabajo (tablet) y otra vez
 * al bajar el PDF (PC, con su sesión): nadie imprime lo que no puede ver.
 */

import { json, type Express, type Request, type RequestHandler, type Response } from "express";

import { supabase } from "../../supabase.ts";
import { puedeVerEmpresaDeRequest } from "../empresaAcceso.ts";
import { enLinea, RECOGIDO_CADUCA_MS, rutaPdf, type Trabajo } from "./cola.ts";

const UUID = /^[0-9a-f-]{36}$/i;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;

function fallo(res: Response, e: unknown) {
  console.error("[impresion] error:", (e as Error)?.message ?? e);
  res.status(500).json({ error: "Error en la impresión" });
}

/** La empresa TyreControl del usuario (la del taller). */
async function miEmpresa(req: Request): Promise<string | null> {
  const ctx = req.authCtx;
  if (!ctx) return null;
  const { data } = await supabase.from("tc_usuarios").select("empresa_id").eq("id", ctx.userId).maybeSingle();
  return (data as any)?.empresa_id ? String((data as any).empresa_id) : null;
}

/** La impresora, si es de la empresa del usuario (o es super-admin). */
async function impresoraMia(req: Request, id: string): Promise<any | null> {
  if (!UUID.test(id)) return null;
  const { data } = await supabase.from("tc_impresoras").select("*").eq("id", id).maybeSingle();
  if (!data) return null;
  if (req.authCtx?.esSuperadmin) return data;
  return String((data as any).empresa_id) === (await miEmpresa(req)) ? data : null;
}

const conRuta = (t: any) => ({ ...t, ruta: rutaPdf(t as Trabajo) });

export function mountImpresion(app: Express, ...guards: RequestHandler[]): void {
  const base = "/api/tyrecontrol/impresion";
  const j = json({ limit: "16kb" });

  app.get(`${base}/impresoras`, ...guards, async (req, res) => {
    try {
      const empresa = await miEmpresa(req);
      if (!empresa) return res.json({ impresoras: [] });
      const { data, error } = await supabase.from("tc_impresoras").select("id, nombre, ultimo_latido, activo")
        .eq("empresa_id", empresa).eq("activo", true).order("nombre");
      if (error) throw new Error(error.message);
      res.json({ impresoras: (data ?? []).map((i: any) => ({ id: i.id, nombre: i.nombre, ultimoLatido: i.ultimo_latido, enLinea: enLinea(i.ultimo_latido) })) });
    } catch (e) { fallo(res, e); }
  });

  app.post(`${base}/impresoras`, ...guards, j, async (req, res) => {
    try {
      const empresa = await miEmpresa(req);
      if (!empresa) return res.status(400).json({ error: "Tu usuario no tiene empresa de TyreControl" });
      const nombre = String(req.body?.nombre ?? "").trim().slice(0, 60);
      if (!nombre) return res.status(400).json({ error: "Pon un nombre a este PC (p. ej. «PC Taller Tarragona»)" });
      const { data, error } = await supabase.from("tc_impresoras")
        .upsert({ empresa_id: empresa, nombre, activo: true, creado_por: req.authCtx?.userId ?? null }, { onConflict: "empresa_id,nombre" })
        .select("id, nombre").single();
      if (error) throw new Error(error.message);
      res.json(data);
    } catch (e) { fallo(res, e); }
  });

  app.post(`${base}/impresoras/:id/latido`, ...guards, async (req, res) => {
    try {
      const imp = await impresoraMia(req, String(req.params.id));
      if (!imp) return res.status(404).json({ error: "Impresora no encontrada" });
      const ahora = new Date();
      await supabase.from("tc_impresoras").update({ ultimo_latido: ahora.toISOString() }).eq("id", imp.id);
      // Lo recogido hace rato y sin confirmar vuelve a la cola: el PC se cerró a mitad.
      await supabase.from("tc_trabajos_impresion").update({ estado: "pendiente", recogido_at: null })
        .eq("impresora_id", imp.id).eq("estado", "imprimiendo")
        .lt("recogido_at", new Date(ahora.getTime() - RECOGIDO_CADUCA_MS).toISOString());
      // Recoger: lo pendiente pasa a «imprimiendo». El update con filtro de
      // estado hace que dos pestañas abiertas no impriman lo mismo dos veces.
      const { data, error } = await supabase.from("tc_trabajos_impresion")
        .update({ estado: "imprimiendo", recogido_at: ahora.toISOString() })
        .eq("impresora_id", imp.id).eq("estado", "pendiente")
        .select("id, tipo, revision_id, tecnico_id, fecha, filtro_empresa_id, descripcion, created_at");
      if (error) throw new Error(error.message);
      const trabajos = (data ?? []).sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at))).map(conRuta);
      res.json({ trabajos });
    } catch (e) { fallo(res, e); }
  });

  app.get(`${base}/impresoras/:id/trabajos`, ...guards, async (req, res) => {
    try {
      const imp = await impresoraMia(req, String(req.params.id));
      if (!imp) return res.status(404).json({ error: "Impresora no encontrada" });
      const { data, error } = await supabase.from("tc_trabajos_impresion")
        .select("id, tipo, descripcion, estado, error, pedido_desde, created_at, impreso_at")
        .eq("impresora_id", imp.id).order("created_at", { ascending: false }).limit(25);
      if (error) throw new Error(error.message);
      res.json({ impresora: { id: imp.id, nombre: imp.nombre }, trabajos: data ?? [] });
    } catch (e) { fallo(res, e); }
  });

  app.post(`${base}/trabajos`, ...guards, j, async (req, res) => {
    try {
      const imp = await impresoraMia(req, String(req.body?.impresoraId ?? ""));
      if (!imp) return res.status(404).json({ error: "Impresora no encontrada" });
      const ctx = req.authCtx!;
      const desde = String(req.body?.desde ?? "").slice(0, 60) || null;
      let fila: Record<string, unknown>;
      if (req.body?.revisionId) {
        const revisionId = String(req.body.revisionId);
        if (!UUID.test(revisionId)) return res.status(400).json({ error: "Revisión no válida" });
        const { data: r } = await supabase.from("revisiones_vehiculo")
          .select("id, empresa_id, vehiculo:tc_vehiculos!revisiones_vehiculo_vehiculo_id_fkey(matricula)").eq("id", revisionId).maybeSingle();
        if (!r || !(await puedeVerEmpresaDeRequest(req, String((r as any).empresa_id)))) {
          return res.status(404).json({ error: "Revisión no encontrada" });
        }
        fila = { tipo: "revision", revision_id: revisionId, descripcion: `Revisión ${(r as any).vehiculo?.matricula ?? ""}`.trim() };
      } else {
        const fecha = String(req.body?.fecha ?? "");
        if (!FECHA.test(fecha)) return res.status(400).json({ error: "Falta la revisión o el día" });
        // Las del propio operario. Para otro operario hace falta ser administrador.
        const tecnico = req.body?.tecnicoId && ctx.esAdmin ? String(req.body.tecnicoId) : ctx.userId;
        const { count } = await supabase.from("revisiones_vehiculo").select("id", { count: "exact", head: true })
          .eq("tecnico_id", tecnico).eq("fecha_revision", fecha).neq("estado_revision", "anulada");
        if (!count) return res.status(404).json({ error: "No hay revisiones ese día" });
        fila = { tipo: "dia", tecnico_id: tecnico, fecha, descripcion: `Informes del día ${fecha.split("-").reverse().join("/")} (${count})` };
      }
      const { data, error } = await supabase.from("tc_trabajos_impresion")
        .insert({ ...fila, impresora_id: imp.id, empresa_id: imp.empresa_id, pedido_por: ctx.userId, pedido_desde: desde })
        .select("id").single();
      if (error) throw new Error(error.message);
      res.json({ id: (data as any).id, impresora: imp.nombre, enLinea: enLinea(imp.ultimo_latido) });
    } catch (e) { fallo(res, e); }
  });

  app.post(`${base}/trabajos/:id/estado`, ...guards, j, async (req, res) => {
    try {
      const id = String(req.params.id);
      if (!UUID.test(id)) return res.status(400).json({ error: "Trabajo no válido" });
      const { data: t } = await supabase.from("tc_trabajos_impresion").select("id, impresora_id").eq("id", id).maybeSingle();
      if (!t || !(await impresoraMia(req, String((t as any).impresora_id)))) return res.status(404).json({ error: "Trabajo no encontrado" });
      const estado = req.body?.estado === "impreso" ? "impreso" : "error";
      await supabase.from("tc_trabajos_impresion").update({
        estado, error: estado === "error" ? String(req.body?.error ?? "Error al imprimir").slice(0, 300) : null,
        impreso_at: estado === "impreso" ? new Date().toISOString() : null,
      }).eq("id", id);
      res.json({ ok: true });
    } catch (e) { fallo(res, e); }
  });
}
