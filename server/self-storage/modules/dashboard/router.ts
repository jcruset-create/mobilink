import { Router } from "express";
import { exigirPermiso } from "../../auth/permissions.ts";
import { actorDe, esUuid, ruta } from "../../http.ts";
import * as servicio from "./service.ts";
import { indicadores } from "./kpis.ts";

export function routerDashboard(): Router {
  const r = Router();
  r.get("/dashboard", exigirPermiso("ss.view"), ruta(async (req, res) => {
    res.json(await servicio.dashboard(actorDe(req), esUuid(req.query.centerId) ? req.query.centerId : null, Boolean(req.ssPermisos?.includes("ss.billing.view"))));
  }));
  // Indicadores de contratos, fianzas y deuda: son cifras de negocio.
  r.get("/kpis", exigirPermiso("ss.billing.view"), ruta(async (req, res) => {
    res.json(await indicadores(actorDe(req).empresaId, esUuid(req.query.centerId) ? req.query.centerId : null));
  }));
  return r;
}
