/* eslint-disable @typescript-eslint/no-explicit-any -- req de Express con authCtx, como el resto de rutas */
/**
 * El informe completo de una intervención en PDF.
 *
 *   GET  /api/tyrecontrol/informes/intervencion/:id/pdf          el PDF (web)
 *   POST /api/tyrecontrol/informes/intervencion/:id/pdf/enlace   enlace firmado de 1 h (tablet:
 *        el visor del sistema no lleva la sesión, igual que el PDF del parte)
 *
 * Se lee con `service_role`, que se salta la RLS: el permiso se comprueba
 * aquí con la misma regla que el parte (`puedeVerEmpresaDeRequest`).
 */

import type { Express, RequestHandler } from "express";

import { supabase } from "../../supabase.ts";
import { puedeVerEmpresaDeRequest } from "../empresaAcceso.ts";
import { planoDelVehiculo } from "../parte/index.ts";
import { armarInformeIntervencion } from "./armar.ts";
import { leerIntervencionInforme } from "./datos.ts";
import { generarInformeIntervencion } from "./pdf.ts";

const UUID = /^[0-9a-f-]{36}$/i;
const BUCKET = "tc-revisiones-fotos";

/** Una firma del bucket, solo si es PNG o JPEG (pdf-lib no sabe más). */
async function bajarFirma(url: string | null): Promise<Uint8Array | null> {
  const u = (url ?? "").trim();
  if (!u) return null;
  try {
    const r = await fetch(u);
    if (!r.ok) return null;
    const tipo = r.headers.get("content-type") ?? "";
    if (tipo && !/image\/(png|jpe?g)/i.test(tipo)) return null;
    return new Uint8Array(await r.arrayBuffer());
  } catch {
    return null;
  }
}

async function construir(req: any, id: string): Promise<{ estado: number; error: string } | { pdf: Uint8Array; nombre: string }> {
  if (!UUID.test(id)) return { estado: 400, error: "Intervención no válida" };
  const d = await leerIntervencionInforme(id);
  if (!d) return { estado: 404, error: "Intervención no encontrada" };
  if (!(await puedeVerEmpresaDeRequest(req, d.empresaId))) return { estado: 403, error: "Sin permiso sobre esta intervención" };
  const inf = armarInformeIntervencion(d.intervencion, d.operaciones, d.servicios, d.medicionRevision, d.catalogos);
  const [imagen, tecnico, cliente] = await Promise.all([
    planoDelVehiculo(d.vehiculo).catch(() => null), bajarFirma(d.firmaTecnicoUrl), bajarFirma(d.firmaClienteUrl),
  ]);
  const pdf = await generarInformeIntervencion(inf, imagen, { tecnico, cliente });
  const nombre = `informe-${(d.intervencion.numero || id.slice(0, 8)).replace(/[^\w.-]/g, "_")}.pdf`;
  return { pdf, nombre };
}

export function mountInformeIntervencion(app: Express, ...guards: RequestHandler[]): void {
  app.get("/api/tyrecontrol/informes/intervencion/:id/pdf", ...guards, async (req, res) => {
    try {
      const r = await construir(req, String(req.params.id ?? ""));
      if ("error" in r) return res.status(r.estado).json({ error: r.error });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="${r.nombre}"`);
      res.end(Buffer.from(r.pdf));
    } catch (e: any) {
      console.error("[informe-intervencion] error:", e?.message ?? e);
      res.status(500).json({ error: "No se ha podido generar el informe" });
    }
  });

  app.post("/api/tyrecontrol/informes/intervencion/:id/pdf/enlace", ...guards, async (req, res) => {
    try {
      const id = String(req.params.id ?? "");
      const r = await construir(req, id);
      if ("error" in r) return res.status(r.estado).json({ error: r.error });
      const ruta = `partes/${id}/${r.nombre}`;
      const { error } = await supabase.storage.from(BUCKET)
        .upload(ruta, Buffer.from(r.pdf), { contentType: "application/pdf", upsert: true });
      if (error) throw new Error(error.message);
      // Firmado y con caducidad: lleva matrícula, cliente y firmas.
      const { data, error: e2 } = await supabase.storage.from(BUCKET).createSignedUrl(ruta, 60 * 60);
      if (e2 || !data?.signedUrl) throw new Error(e2?.message || "No se ha podido firmar el enlace");
      res.json({ url: data.signedUrl });
    } catch (e: any) {
      console.error("[informe-intervencion] error:", e?.message ?? e);
      res.status(500).json({ error: "No se ha podido generar el informe" });
    }
  });
}
