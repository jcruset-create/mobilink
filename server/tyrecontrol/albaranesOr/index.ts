/**
 * «Importar albaranes y OR» (Entrada de datos): el servidor dice qué está ya
 * importado y GUARDA los documentos de cada operación. El PDF lo parte el
 * navegador (pdf-lib): el servidor corta toda petición por encima de 10 MB y
 * un lote de 24 páginas escaneadas se queda justo; página a página no.
 *
 *   POST /api/tyrecontrol/albaranes-or/estado       {empresaId, albaranes[], ors[]}
 *   POST /api/tyrecontrol/albaranes-or/documentos   {intervencionId, fecha, documentos[], tipoPrincipal?, resumen?}
 *   GET  /api/tyrecontrol/albaranes-or/intervencion/:id   los documentos, con enlace de 1 h
 *
 * Leer cada página lo hace el lector del «Parte del taller», y montar y
 * descontar lo hace `tc_guardar_parte_guiado` desde el panel, con la sesión
 * del usuario (sus permisos, no los de service_role). Ver
 * src/modules/tyrecontrol/services/albaranesOr.ts.
 *
 * Este servidor lee y escribe con service_role: el permiso sobre la empresa
 * se comprueba aquí (`puedeVerEmpresaDeRequest`), en cada ruta.
 */

import { json, type Express, type Request, type RequestHandler, type Response } from "express";
import { PDFDocument } from "pdf-lib";

import { supabase } from "../../supabase.ts";
import { puedeVerEmpresaDeRequest } from "../empresaAcceso.ts";

const BUCKET = "tc-revisiones-fotos";
const UUID = /^[0-9a-f-]{36}$/i;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;

function fallo(res: Response, e: unknown) {
  console.error("[albaranes-or] error:", (e as Error)?.message ?? e);
  res.status(500).json({ error: "Error importando albaranes y OR" });
}

const limpio = (s: unknown, max = 60) => String(s ?? "").trim().slice(0, max);
const archivo = (s: string) => s.replace(/[^\w.-]+/g, "_");

/** Junta las páginas (PDF de una hoja o imágenes no: solo PDF) en un documento. */
async function unirPaginas(paginas: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const p of paginas) {
    const coma = p.indexOf(",");
    if (!/^data:application\/pdf/i.test(p) || coma < 0) throw new Error("Cada página tiene que ser un PDF");
    const src = await PDFDocument.load(Buffer.from(p.slice(coma + 1), "base64"), { ignoreEncryption: true });
    for (const pg of await doc.copyPages(src, src.getPageIndices())) doc.addPage(pg);
  }
  return doc.save();
}

export function mountAlbaranesOr(app: Express, ...guards: RequestHandler[]): void {
  const base = "/api/tyrecontrol/albaranes-or";
  const grande = json({ limit: "10mb" });

  // Qué está ya dentro: los documentos importados y los albaranes cuya salida
  // ya apuntó el módulo Almacén (para no descontar dos veces).
  app.post(`${base}/estado`, ...guards, json({ limit: "64kb" }), async (req, res) => {
    try {
      const empresaId = limpio(req.body?.empresaId, 40);
      if (!UUID.test(empresaId) || !(await puedeVerEmpresaDeRequest(req, empresaId))) {
        return res.status(404).json({ error: "Empresa no encontrada" });
      }
      const lista = (x: unknown) => (Array.isArray(x) ? x : []).map((n) => limpio(n)).filter(Boolean).slice(0, 200);
      const albaranes = lista(req.body?.albaranes), ors = lista(req.body?.ors);
      const numeros = [...new Set([...albaranes, ...ors])];
      const importados = numeros.length ? (await supabase.from("tc_intervencion_documentos")
        .select("tipo, numero, intervencion_id, intervencion:tc_intervenciones(numero)")
        .eq("empresa_id", empresaId).in("numero", numeros)).data ?? [] : [];
      const salidas = albaranes.length ? (await supabase.from("movimientos_stock")
        .select("documento_numero").eq("tipo", "SALIDA").eq("documento_tipo", "GENES").in("documento_numero", albaranes)).data ?? [] : [];
      res.json({
        importados: (importados as unknown as Array<{ tipo: string; numero: string; intervencion_id: string; intervencion: { numero?: string } | null }>)
          .map((d) => ({ tipo: d.tipo, numero: d.numero, intervencionId: d.intervencion_id, parte: d.intervencion?.numero ?? null })),
        salidasApuntadas: [...new Set((salidas as Array<{ documento_numero: string }>).map((s) => s.documento_numero))],
      });
    } catch (e) { fallo(res, e); }
  });

  // Los PDF de una operación ya guardada: se suben, se ligan y la salida de
  // almacén que hizo el montaje queda marcada con su albarán.
  app.post(`${base}/documentos`, ...guards, grande, async (req, res) => {
    try {
      const intervencionId = limpio(req.body?.intervencionId, 40);
      if (!UUID.test(intervencionId)) return res.status(400).json({ error: "Operación no válida" });
      const { data: iv } = await supabase.from("tc_intervenciones").select("id, empresa_id, vehiculo_id").eq("id", intervencionId).maybeSingle();
      if (!iv || !(await puedeVerEmpresaDeRequest(req, String(iv.empresa_id)))) return res.status(404).json({ error: "Operación no encontrada" });
      const docs = (Array.isArray(req.body?.documentos) ? req.body.documentos : []).slice(0, 4) as Array<Record<string, unknown>>;
      const usuario = (req as Request & { authCtx?: { userId?: string } }).authCtx?.userId ?? null;
      const guardados: Array<{ tipo: string; numero: string; ruta: string }> = [];

      for (const d of docs) {
        const tipo = d.tipo === "or" ? "or" : d.tipo === "albaran" ? "albaran" : null;
        const numero = limpio(d.numero);
        const paginas = (Array.isArray(d.paginas) ? d.paginas : []).map(String).slice(0, 10);
        if (!tipo || !numero || !paginas.length) continue;
        const pdf = await unirPaginas(paginas);
        const ruta = `intervenciones/${intervencionId}/${tipo}-${archivo(numero)}.pdf`;
        const { error: eSube } = await supabase.storage.from(BUCKET).upload(ruta, Buffer.from(pdf), { contentType: "application/pdf", upsert: true });
        if (eSube) throw new Error(eSube.message);
        const fecha = FECHA.test(String(d.fecha ?? "")) ? String(d.fecha) : null;
        const importe = Number.isFinite(Number(d.importe)) ? Number(d.importe) : null;
        const { error } = await supabase.from("tc_intervencion_documentos").upsert({
          intervencion_id: intervencionId, empresa_id: iv.empresa_id, tipo, numero, fecha, importe_total: importe,
          proveedor: limpio(d.proveedor, 80) || null, ruta, paginas: paginas.length, creado_por: usuario,
        }, { onConflict: "empresa_id,tipo,numero" });
        if (error) throw new Error(error.message);
        guardados.push({ tipo, numero, ruta });
      }

      // La fecha de la operación es la del albarán, no la del día que se importa.
      const fecha = String(req.body?.fecha ?? "");
      if (FECHA.test(fecha)) await supabase.from("tc_intervenciones").update({ fecha }).eq("id", intervencionId);

      // Una operación sin neumáticos (tacógrafo, revisión de flota…) se cierra
      // sin resumen de operaciones: se le pone el de sus documentos, y la de
      // tacógrafo queda marcada como tal en el historial del vehículo. Solo se
      // rellena lo que esté vacío: lo que ya escribió el cierre manda.
      const tipoPrincipal = req.body?.tipoPrincipal === "tacografo" ? "tacografo" : null;
      const resumen = limpio(req.body?.resumen, 500);
      if (tipoPrincipal || resumen) {
        const { data: actual } = await supabase.from("tc_intervenciones").select("tipo_principal, resumen").eq("id", intervencionId).maybeSingle();
        const cambio: Record<string, string> = {};
        if (tipoPrincipal && !actual?.tipo_principal) cambio.tipo_principal = tipoPrincipal;
        if (resumen && !String(actual?.resumen ?? "").trim()) cambio.resumen = resumen;
        if (Object.keys(cambio).length) await supabase.from("tc_intervenciones").update(cambio).eq("id", intervencionId);
      }

      // Las salidas de almacén que han hecho los montajes de esta operación
      // salen sin documento: se les pone el albarán y su PDF, para que el
      // módulo Almacén las reconozca y no se vuelva a descontar.
      const albaran = guardados.find((g) => g.tipo === "albaran");
      let salidas = 0;
      if (albaran) {
        const { data: ops } = await supabase.from("operaciones_neumaticos")
          .select("neumatico:tc_neumaticos(numero_interno)").eq("intervencion_id", intervencionId).eq("tipo_operacion", "montaje");
        for (const o of (ops ?? []) as unknown as Array<{ neumatico: { numero_interno?: string | null } | null }>) {
          const n = o.neumatico?.numero_interno;
          if (!n) continue;
          const { data: act } = await supabase.from("movimientos_stock").update({
            documento_tipo: "GENES", documento_numero: albaran.numero, documento_adjunto_url: albaran.ruta,
            documento_adjunto_nombre: `${albaran.numero}.pdf`, vehiculo_id: iv.vehiculo_id,
          }).eq("tipo", "SALIDA").is("documento_numero", null).like("observaciones", `%neumático ${n}%`).select("id");
          salidas += (act ?? []).length;
        }
      }
      res.json({ guardados, salidasMarcadas: salidas });
    } catch (e) { fallo(res, e); }
  });

  app.get(`${base}/intervencion/:id`, ...guards, async (req, res) => {
    try {
      const id = String(req.params.id ?? "");
      if (!UUID.test(id)) return res.status(400).json({ error: "Operación no válida" });
      const { data: iv } = await supabase.from("tc_intervenciones").select("empresa_id").eq("id", id).maybeSingle();
      if (!iv || !(await puedeVerEmpresaDeRequest(req, String(iv.empresa_id)))) return res.status(404).json({ error: "Operación no encontrada" });
      const { data } = await supabase.from("tc_intervencion_documentos")
        .select("tipo, numero, fecha, importe_total, ruta, paginas").eq("intervencion_id", id).order("tipo");
      const documentos = [];
      for (const d of (data ?? []) as Array<{ tipo: string; numero: string; fecha: string | null; importe_total: number | null; ruta: string | null; paginas: number | null }>) {
        let url: string | null = null;
        if (d.ruta) url = (await supabase.storage.from(BUCKET).createSignedUrl(d.ruta, 3600)).data?.signedUrl ?? null;
        documentos.push({ tipo: d.tipo, numero: d.numero, fecha: d.fecha, importe: d.importe_total, paginas: d.paginas, url });
      }
      res.json({ documentos });
    } catch (e) { fallo(res, e); }
  });
}
