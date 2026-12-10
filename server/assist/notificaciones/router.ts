/**
 * Avisos de WhatsApp de Assist · rutas del panel.
 *
 *   GET  /api/assist/avisos-whatsapp?asistenciaId=N   avisos de una asistencia
 *   GET  /api/assist/avisos-whatsapp?asistenciaIds=1,2 avisos de varias (lista del panel, máx. 200)
 *   GET  /api/assist/avisos-whatsapp/:id/eventos      su historia completa
 *   POST /api/assist/avisos-whatsapp/:id/resolver     decidir sobre un incierto
 *
 * Se montan con el mismo rol que el resto de la oficina (`requireSupervisorRole`,
 * lo pone `index.ts`). En modo `legado` contestan vacío: las tablas ni existen.
 */

import { Router, type RequestHandler } from "express";

import db from "../../db.ts";
import { modoNotificaciones, outboxActivo } from "./config.ts";
import { resumen } from "./avisos.ts";
import { enmascarar } from "./plantillas.ts";
import { avisosDe, avisosDeVarias, esDecisionIncierta, resolverIncierta, type FilaAviso } from "./repositorio.ts";

export function createAvisosAssistRouter(proteger: RequestHandler, actorDe: (req: any) => string | null): Router {
  const r = Router();

  /** Lo que ve el panel de un aviso: sin el teléfono completo ni las variables. */
  const paraPanel = (a: FilaAviso) => ({
    ...resumen(a, false),
    asistenciaId: a.asistenciaId,
    telefono: enmascarar(a.telefonoE164),
    plantilla: a.plantillaVar,
    errorCode: a.errorCode,
    contradictorio: a.contradictorio,
    creadaAtMs: a.creadaAtMs,
    enviadaAtMs: a.enviadaAtMs,
    estadoAtMs: a.estadoAtMs,
  });

  r.get("/", proteger, async (req, res) => {
    if (req.query.asistenciaIds != null) {
      const ids = [...new Set(String(req.query.asistenciaIds).split(",").map(Number))]
        .filter((n) => Number.isInteger(n) && n > 0);
      if (!ids.length || ids.length > 200) return res.status(400).json({ error: "asistenciaIds no válido (1-200)" });
      if (!outboxActivo()) return res.json({ modo: modoNotificaciones(), porAsistencia: {} });
      try {
        const porAsistencia: Record<string, ReturnType<typeof paraPanel>[]> = {};
        for (const a of await avisosDeVarias(db, ids)) (porAsistencia[a.asistenciaId] ??= []).push(paraPanel(a));
        return res.json({ modo: modoNotificaciones(), porAsistencia });
      } catch (e: any) {
        console.error("GET avisos-whatsapp (varias):", e?.message);
        return res.status(500).json({ error: "Error leyendo los avisos" });
      }
    }
    const id = Number(req.query.asistenciaId);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "asistenciaId no válido" });
    if (!outboxActivo()) return res.json({ modo: modoNotificaciones(), avisos: [] });
    try {
      const avisos = await avisosDe(db, id);
      res.json({
        modo: modoNotificaciones(),
        avisos: avisos.map(paraPanel),
      });
    } catch (e: any) {
      console.error("GET avisos-whatsapp:", e?.message);
      res.status(500).json({ error: "Error leyendo los avisos" });
    }
  });

  r.get("/:id/eventos", proteger, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "id no válido" });
    if (!outboxActivo()) return res.json({ eventos: [] });
    try {
      const e = await db.query(
        `SELECT id, tipo, "estadoAntes", "estadoDespues", "estadoTwilio", "errorCode", "firmaValida",
                aplicado, contradictorio, actor, detalle, "atMs"
           FROM assist_notificacion_eventos WHERE "notificacionId" = $1 ORDER BY id`,
        [id],
      );
      res.json({ eventos: e.rows.map((x: any) => ({ ...x, atMs: Number(x.atMs) })) });
    } catch (e: any) {
      console.error("GET avisos-whatsapp eventos:", e?.message);
      res.status(500).json({ error: "Error leyendo los eventos del aviso" });
    }
  });

  r.post("/:id/resolver", proteger, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "id no válido" });
    if (!outboxActivo()) return res.status(409).json({ error: "Los avisos por outbox no están activos" });
    const decision = req.body?.decision;
    if (!esDecisionIncierta(decision)) {
      return res.status(400).json({ error: "decision debe ser reintentar, dar_por_enviada o descartar" });
    }
    const nota = req.body?.nota != null ? String(req.body.nota).slice(0, 300) : null;
    const actor = actorDe(req) ?? "oficina";
    try {
      const out = await resolverIncierta(id, decision, actor, nota, Date.now());
      if (out.ok === false) return res.status(out.http).json({ error: out.error });
      res.json({ aviso: resumen(out.aviso, false) });
    } catch (e: any) {
      console.error("POST avisos-whatsapp resolver:", e?.message);
      res.status(500).json({ error: "Error resolviendo el aviso" });
    }
  });

  return r;
}
