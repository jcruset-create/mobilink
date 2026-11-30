/* eslint-disable @typescript-eslint/no-explicit-any -- filas de Supabase sin tipar, como el resto de lectores del servidor */
/**
 * El informe de revisión en PDF: una revisión, o todas las de un operario en
 * un día (los informes completos, uno detrás de otro).
 *
 *   GET /api/tyrecontrol/informes/revision/:id/pdf
 *   GET /api/tyrecontrol/informes/revisiones-dia/pdf?tecnico=…&fecha=AAAA-MM-DD[&empresa=…]
 *
 * El servidor lee con `service_role`, que se salta la RLS: el permiso se
 * comprueba aquí, revisión a revisión, con la misma regla que el parte
 * (`puedeVerEmpresaDeRequest`). Lo que no se puede ver no sale, y si no queda
 * nada se dice que no hay permiso.
 */

import type { Express, RequestHandler, Response } from "express";

import { puedeVerEmpresaDeRequest } from "../empresaAcceso.ts";
import { planoDelVehiculo } from "../parte/index.ts";
import { armarInforme } from "./armar.ts";
import { idsDelDia, leerRevisionesInforme, MAX_REVISIONES_PDF, type RevisionLeida } from "./datos.ts";
import { generarInformesRevision } from "./pdf.ts";

const UUID = /^[0-9a-f-]{36}$/i;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;

/** La imagen de cada revisión, bajando una sola vez la de cada tipo de vehículo. */
async function imagenes(revs: RevisionLeida[]): Promise<Array<Uint8Array | null>> {
  const cache = new Map<string, Promise<Uint8Array | null>>();
  return Promise.all(revs.map((r) => {
    const v = (r.vehiculo ?? {}) as any;
    const clave = `${v.config_ejes_id ?? ""}|${v.marca_id ?? v.marca ?? ""}|${v.tipo?.imagen_chasis_url ?? ""}`;
    if (!cache.has(clave)) cache.set(clave, planoDelVehiculo(v).catch(() => null));
    return cache.get(clave)!;
  }));
}

async function responder(req: any, res: Response, ids: string[], nombre: string) {
  const leidas = await leerRevisionesInforme(ids);
  const visibles: RevisionLeida[] = [];
  for (const r of leidas) if (await puedeVerEmpresaDeRequest(req, r.empresaId)) visibles.push(r);
  if (!visibles.length) {
    return res.status(leidas.length ? 403 : 404).json({ error: leidas.length ? "Sin permiso sobre estas revisiones" : "No hay revisiones" });
  }
  const informes = visibles.map((r) => armarInforme(r.cabecera, r.detalle, r.incidencias, r.deltaIrregular));
  const pdf = await generarInformesRevision(informes, await imagenes(visibles));
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="${nombre}"`);
  res.end(Buffer.from(pdf));
}

const archivo = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function mountInformeRevision(app: Express, ...guards: RequestHandler[]): void {
  app.get("/api/tyrecontrol/informes/revision/:id/pdf", ...guards, async (req, res) => {
    try {
      const id = String(req.params.id ?? "");
      if (!UUID.test(id)) return res.status(400).json({ error: "Revisión no válida" });
      await responder(req, res, [id], `revision-${id.slice(0, 8)}.pdf`);
    } catch (e: any) {
      console.error("[informe-revision] error:", e?.message ?? e);
      res.status(500).json({ error: "No se ha podido generar el informe" });
    }
  });

  app.get("/api/tyrecontrol/informes/revisiones-dia/pdf", ...guards, async (req, res) => {
    try {
      const tecnicoId = String(req.query.tecnico ?? "");
      const fecha = String(req.query.fecha ?? "");
      const empresa = String(req.query.empresa ?? "").trim() || null;
      if (!UUID.test(tecnicoId)) return res.status(400).json({ error: "Falta el operario" });
      if (!FECHA.test(fecha)) return res.status(400).json({ error: "Falta el día (AAAA-MM-DD)" });
      if (empresa && !UUID.test(empresa)) return res.status(400).json({ error: "Empresa no válida" });
      const ids = await idsDelDia({ tecnicoId, fecha, empresaId: empresa });
      if (!ids.length) return res.status(404).json({ error: "Ese operario no tiene revisiones ese día" });
      if (ids.length > MAX_REVISIONES_PDF) return res.status(400).json({ error: `Más de ${MAX_REVISIONES_PDF} revisiones: filtra por cliente` });
      await responder(req, res, ids, `informes-${fecha}-${archivo(String(req.query.nombre ?? "operario")) || "operario"}.pdf`);
    } catch (e: any) {
      console.error("[informe-revision] error:", e?.message ?? e);
      res.status(500).json({ error: "No se han podido generar los informes" });
    }
  });
}
