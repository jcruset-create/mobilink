/**
 * Fianzas en el panel.
 *
 *   ver                         ss.billing.view
 *   retener, levantar, adjuntar
 *   y enviar el detalle         ss.billing.manage
 *   deducir, aplicar a deudas
 *   y devolver (sale dinero)    ss.billing.admin
 */

import express, { Router } from "express";
import { exigirPermiso } from "../../auth/permissions.ts";
import { actorDe, esUuid, idDe, ruta, validar } from "../../http.ts";
import { ErrorSelfStorage } from "../../errors.ts";
import { aplicacionFianza, deduccionFianza, devolucionFianza, filtroFianzas, motivoFianza } from "../../schemas.ts";
import * as servicio from "./service.ts";

export function routerFianzas(): Router {
  const r = Router();
  r.get("/deposits", exigirPermiso("ss.billing.view"), ruta(async (req, res) => {
    const f = validar(filtroFianzas, req.query);
    res.json(await servicio.listar(actorDe(req).empresaId, { status: f.status, centerId: f.centerId, overdue: !!f.overdue, q: f.q }));
  }));
  r.get("/contracts/:id/deposit", exigirPermiso("ss.billing.view"), ruta(async (req, res) => {
    res.json(await servicio.deContrato(actorDe(req).empresaId, idDe(req, "id", "El contrato")));
  }));
  r.get("/deposits/:id", exigirPermiso("ss.billing.view"), ruta(async (req, res) => {
    res.json(await servicio.obtener(actorDe(req).empresaId, idDe(req, "id", "La fianza")));
  }));
  r.get("/deposits/:id/applicable-invoices", exigirPermiso("ss.billing.view"), ruta(async (req, res) => {
    res.json(await servicio.facturasAplicables(actorDe(req).empresaId, idDe(req, "id", "La fianza")));
  }));
  r.post("/deposits/:id/hold", exigirPermiso("ss.billing.manage"), ruta(async (req, res) => {
    res.json(await servicio.retener(actorDe(req), idDe(req, "id", "La fianza"), validar(motivoFianza, req.body).reason));
  }));
  r.post("/deposits/:id/release", exigirPermiso("ss.billing.manage"), ruta(async (req, res) => {
    res.json(await servicio.liberar(actorDe(req), idDe(req, "id", "La fianza"), validar(motivoFianza, req.body).reason));
  }));
  r.post("/deposits/:id/statement", exigirPermiso("ss.billing.manage"), ruta(async (req, res) => {
    res.json(await servicio.enviarLiquidacion(actorDe(req), idDe(req, "id", "La fianza")));
  }));
  r.post("/deposits/:id/deductions", exigirPermiso("ss.billing.admin"), ruta(async (req, res) => {
    res.status(201).json(await servicio.deducir(actorDe(req), idDe(req, "id", "La fianza"), validar(deduccionFianza, req.body)));
  }));
  r.post("/deposits/:id/apply", exigirPermiso("ss.billing.admin"), ruta(async (req, res) => {
    res.json(await servicio.aplicarADeuda(actorDe(req), idDe(req, "id", "La fianza"), validar(aplicacionFianza, req.body).invoiceId));
  }));
  r.post("/deposits/:id/refunds", exigirPermiso("ss.billing.admin"), ruta(async (req, res) => {
    res.status(201).json(await servicio.devolver(actorDe(req), idDe(req, "id", "La fianza"), validar(devolucionFianza, req.body)));
  }));

  // Justificantes: el fichero va tal cual en el cuerpo (foto o PDF, hasta 10 MB);
  // el nombre y la descripción, en cabeceras (codificadas como URI).
  r.post(
    "/deposits/:id/attachments",
    exigirPermiso("ss.billing.manage"),
    express.raw({ type: () => true, limit: servicio.MAX_ADJUNTO }),
    ruta(async (req, res) => {
      const cabecera = (n: string) => {
        const v = req.get(n);
        if (!v) return null;
        try {
          return decodeURIComponent(v);
        } catch {
          throw new ErrorSelfStorage("CABECERA_NO_VALIDA", `La cabecera ${n} no es válida.`, 400);
        }
      };
      const movementId = cabecera("x-movement-id");
      if (movementId && !esUuid(movementId)) throw new ErrorSelfStorage("MOVIMIENTO_NO_VALIDO", "El movimiento no es válido.", 400);
      const contenido = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      res.status(201).json(
        await servicio.adjuntar(actorDe(req), idDe(req, "id", "La fianza"), {
          nombre: cabecera("x-file-name") ?? "",
          tipo: req.get("content-type") ?? "",
          contenido,
          movementId,
          descripcion: cabecera("x-description"),
        })
      );
    })
  );
  r.get("/deposits/:id/attachments/:aid", exigirPermiso("ss.billing.view"), ruta(async (req, res) => {
    const d = await servicio.descargarAdjunto(actorDe(req).empresaId, idDe(req, "id", "La fianza"), idDe(req, "aid", "El justificante"));
    res.type(d.tipo);
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(d.nombre)}`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.send(d.contenido);
  }));
  return r;
}
