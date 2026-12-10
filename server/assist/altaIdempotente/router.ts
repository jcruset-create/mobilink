/**
 * Alta idempotente · rutas.
 *
 *   GET /api/assist/alta-idempotente/estado        → { activa }
 *   GET  /api/assist/alta-idempotente/clave/:clave             → la asistencia de esa clave
 *   POST /api/assist/alta-idempotente/clave/:clave/anular      → descartar sin riesgo de duplicado
 *   POST /api/assist/alta-idempotente/clave/:clave/seguimiento → ¿mando yo el seguimiento? (modo legado)
 *
 * La segunda es la que usa el navegador cuando perdió la respuesta del alta
 * (Safari sin cobertura, la pestaña cerrada…): pregunta si ya se creó antes de
 * dejar volver a pulsar. Solo contesta a QUIEN usó la clave, desde el mismo
 * ámbito. Si no, 404, igual que si no existiera.
 */

import { Router, type Request, type RequestHandler } from "express";

import { altaIdempotenteActiva, claveValida, retencionMs } from "./config.ts";
import { outboxActivo } from "../notificaciones/index.ts";
import { anularClave, asistenciaDeClave, reclamarSeguimiento } from "./alta.ts";
import type { Identidad } from "./identidad.ts";

const LIMITE_POR_MINUTO = 30;

export function createAltaIdempotenteRouter(opts: {
  proteger: RequestHandler;
  identidad: (req: Request) => Promise<Identidad | null>;
  normalizar: (fila: any) => any;
  /** Consultas por minuto y usuario (30 por defecto). */
  limitePorMinuto?: number;
}): Router {
  const limite = opts.limitePorMinuto ?? LIMITE_POR_MINUTO;
  const r = Router();
  const consultas = new Map<string, { desde: number; n: number }>();

  r.get("/estado", opts.proteger, (_req, res) => {
    // La retención le dice al navegador hasta cuándo «no consta» es fiable.
    res.json({ activa: altaIdempotenteActiva(), ...(altaIdempotenteActiva() ? { retencionMs: retencionMs() } : {}) });
  });

  /** Comprobaciones comunes: interruptor, formato, identidad y límite por minuto. */
  async function preparar(req: Request, res: import("express").Response): Promise<{ identidad: Identidad; clave: string } | null> {
    if (!altaIdempotenteActiva()) {
      res.status(404).json({ error: "No disponible", codigo: "IDEMPOTENCIA_APAGADA" });
      return null;
    }
    const clave = String(req.params.clave ?? "");
    if (!claveValida(clave)) {
      res.status(404).json({ error: "No encontrada" });
      return null;
    }
    const identidad = await opts.identidad(req);
    if (!identidad) {
      res.status(404).json({ error: "No encontrada" });
      return null;
    }
    // Límite por identidad: nadie necesita preguntar más de 30 veces por minuto.
    const ahora = Date.now();
    const c = consultas.get(identidad.usuario);
    if (!c || ahora - c.desde > 60_000) consultas.set(identidad.usuario, { desde: ahora, n: 1 });
    else if (++c.n > limite) {
      res.status(429).json({ error: "Demasiadas consultas" });
      return null;
    }
    if (consultas.size > 5_000) consultas.clear();
    return { identidad, clave };
  }

  r.get("/clave/:clave", opts.proteger, async (req, res) => {
    try {
      const p = await preparar(req, res);
      if (!p) return;
      const fila = await asistenciaDeClave(p.identidad, p.clave);
      if (!fila) return res.status(404).json({ error: "No encontrada" });
      res.json({ asistencia: opts.normalizar(fila) });
    } catch (e: any) {
      console.error("GET alta-idempotente/clave:", e?.message ?? e);
      res.status(500).json({ error: "Error consultando el alta" });
    }
  });

  /*
   * Descartar un alta de resultado incierto. Reserva la clave como anulada:
   * si la petición original llega después, no crea nada. Si ya se creó,
   * devuelve la asistencia (y no se descarta).
   */
  r.post("/clave/:clave/anular", opts.proteger, async (req, res) => {
    try {
      const p = await preparar(req, res);
      if (!p) return;
      const x = await anularClave(p.identidad, p.clave);
      if (x.estado === "ajena") return res.status(404).json({ error: "No encontrada" });
      if (x.estado === "creada") return res.json({ estado: "creada", asistencia: opts.normalizar(x.asistencia) });
      res.json({ estado: "anulada" });
    } catch (e: any) {
      console.error("POST alta-idempotente/anular:", e?.message ?? e);
      res.status(500).json({ error: "Error descartando el alta" });
    }
  });

  /*
   * Modo legado (sin outbox): el seguimiento por WhatsApp lo manda el panel
   * después del alta. Esta reserva hace que lo mande UNA vez aunque la
   * respuesta se perdiera y el alta se recupere o se repita. Con el outbox
   * activo lo encola el servidor dentro del alta y aquí se contesta que no.
   */
  r.post("/clave/:clave/seguimiento", opts.proteger, async (req, res) => {
    try {
      const p = await preparar(req, res);
      if (!p) return;
      if (outboxActivo()) return res.json({ enviar: false, motivo: "lo envía el servidor" });
      const enviar = await reclamarSeguimiento(p.identidad, p.clave);
      res.json({ enviar, ...(enviar ? {} : { motivo: "ya enviado o reservado por otro intento" }) });
    } catch (e: any) {
      console.error("POST alta-idempotente/seguimiento:", e?.message ?? e);
      res.status(500).json({ error: "Error reservando el seguimiento" });
    }
  });

  return r;
}
