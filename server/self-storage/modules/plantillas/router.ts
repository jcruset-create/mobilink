import { Router } from "express";
import { exigirPermiso } from "../../auth/permissions.ts";
import { actorDe, idDe, ruta, validar } from "../../http.ts";
import { plantillaAlta, plantillaCambio, plantillaPublicacion } from "../../schemas.ts";
import * as servicio from "./service.ts";

/** Configuración → Plantillas de contrato. Sólo quien gestiona la configuración. */
export function routerPlantillas(): Router {
  const r = Router();
  const gestiona = exigirPermiso("ss.settings.manage");

  r.get("/contract-templates", gestiona, ruta(async (req, res) => {
    res.json(await servicio.listar(actorDe(req).empresaId));
  }));
  r.post("/contract-templates", gestiona, ruta(async (req, res) => {
    res.status(201).json(await servicio.crear(actorDe(req), validar(plantillaAlta, req.body)));
  }));
  r.get("/contract-templates/compare", gestiona, ruta(async (req, res) => {
    const a = String(req.query.from ?? "");
    const b = String(req.query.to ?? "");
    req.params.a = a;
    req.params.b = b;
    res.json(await servicio.comparar(actorDe(req).empresaId, idDe(req, "a", "La plantilla"), idDe(req, "b", "La plantilla")));
  }));
  r.get("/contract-templates/:id", gestiona, ruta(async (req, res) => {
    res.json(await servicio.obtener(actorDe(req).empresaId, idDe(req, "id", "La plantilla")));
  }));
  r.patch("/contract-templates/:id", gestiona, ruta(async (req, res) => {
    res.json(await servicio.actualizar(actorDe(req), idDe(req, "id", "La plantilla"), validar(plantillaCambio, req.body)));
  }));
  r.delete("/contract-templates/:id", gestiona, ruta(async (req, res) => {
    res.json(await servicio.borrar(actorDe(req), idDe(req, "id", "La plantilla")));
  }));
  r.post("/contract-templates/:id/publish", gestiona, ruta(async (req, res) => {
    res.json(await servicio.publicar(actorDe(req), idDe(req, "id", "La plantilla"), validar(plantillaPublicacion, req.body)));
  }));
  r.post("/contract-templates/:id/archive", gestiona, ruta(async (req, res) => {
    res.json(await servicio.archivar(actorDe(req), idDe(req, "id", "La plantilla")));
  }));
  r.get("/contract-templates/:id/preview.pdf", gestiona, ruta(async (req, res) => {
    const pdf = await servicio.vistaPrevia(actorDe(req).empresaId, idDe(req, "id", "La plantilla"));
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", 'inline; filename="vista-previa-contrato.pdf"');
    res.set("Cache-Control", "no-store");
    res.send(pdf);
  }));
  return r;
}
