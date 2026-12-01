/**
 * Firma por enlace. Dos routers:
 *   · `routerFirmaPanel`: el personal pide la firma, ve las solicitudes y las anula;
 *   · `routerFirmaPublico`: el cliente, sin sesión, con el token del enlace
 *     (`/api/self-storage/sign/:token`). Limitado por IP.
 */

import { Router, type Request } from "express";
import { exigirPermiso } from "../../auth/permissions.ts";
import { actorDe, idDe, ruta, validar } from "../../http.ts";
import { ErrorSelfStorage } from "../../errors.ts";
import { firmaPorEnlace, solicitudFirma } from "../../schemas.ts";
import { limitePorIp } from "../plano/publico.ts";
import * as servicio from "./service.ts";

export function routerFirmaPanel(): Router {
  const r = Router();
  r.get("/contracts/:id/signature-requests", exigirPermiso("ss.contracts.view"), ruta(async (req, res) => {
    res.json(await servicio.listar(actorDe(req).empresaId, idDe(req, "id", "El contrato")));
  }));
  r.post("/contracts/:id/signature-requests", exigirPermiso("ss.contracts.manage"), ruta(async (req, res) => {
    res.status(201).json(await servicio.solicitar(actorDe(req), idDe(req, "id", "El contrato"), validar(solicitudFirma, req.body ?? {})));
  }));
  r.post("/contracts/:id/signature-requests/:rid/revoke", exigirPermiso("ss.contracts.manage"), ruta(async (req, res) => {
    res.json(await servicio.anular(actorDe(req), idDe(req, "id", "El contrato"), idDe(req, "rid", "La solicitud")));
  }));
  return r;
}

/** El token del enlace: 32 bytes en base64url. Cualquier otra cosa, «no existe». */
function token(req: Request): string {
  const t = String(req.params.token ?? "");
  if (!/^[A-Za-z0-9_-]{43}$/.test(t)) throw new ErrorSelfStorage("ENLACE_NO_VALIDO", "Este enlace de firma no es válido.", 404);
  return t;
}

export function routerFirmaPublico(): Router {
  const r = Router();
  r.use(limitePorIp);
  r.use((_req, res, next) => {
    // Lo que se ve con el enlace no se guarda en cachés intermedias.
    res.set("Cache-Control", "no-store");
    res.set("Referrer-Policy", "no-referrer");
    next();
  });
  r.get("/:token", ruta(async (req, res) => {
    res.json(await servicio.abrir(token(req), req.ip ?? null));
  }));
  r.get("/:token/pdf", ruta(async (req, res) => {
    const d = await servicio.pdf(token(req));
    res.type("application/pdf").setHeader("Content-Disposition", `inline; filename="${d.nombre}"`);
    res.send(d.contenido);
  }));
  r.post("/:token/code", ruta(async (req, res) => {
    res.json(await servicio.enviarCodigo(token(req), req.ip ?? null));
  }));
  r.post("/:token", ruta(async (req, res) => {
    res.json(await servicio.firmar(token(req), validar(firmaPorEnlace, req.body), req.ip ?? null, req.get("user-agent") ?? null));
  }));
  r.post("/:token/checkout", ruta(async (req, res) => {
    res.json(await servicio.pagar(token(req), req.ip ?? null));
  }));
  return r;
}
