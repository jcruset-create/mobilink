/**
 * Alta idempotente · rutas.
 *
 *   GET /api/assist/alta-idempotente/estado        → { activa }
 *   GET /api/assist/alta-idempotente/clave/:clave  → la asistencia de esa clave
 *
 * La segunda es la que usa el navegador cuando perdió la respuesta del alta
 * (Safari sin cobertura, la pestaña cerrada…): pregunta si ya se creó antes de
 * dejar volver a pulsar. Solo contesta a QUIEN usó la clave, desde el mismo
 * ámbito. Si no, 404, igual que si no existiera.
 */

import { Router, type Request, type RequestHandler } from "express";

import { altaIdempotenteActiva, claveValida } from "./config.ts";
import { asistenciaDeClave } from "./alta.ts";
import type { Identidad } from "./identidad.ts";

const LIMITE_POR_MINUTO = 30;

export function createAltaIdempotenteRouter(opts: {
  proteger: RequestHandler;
  identidad: (req: Request) => Promise<Identidad | null>;
  normalizar: (fila: any) => any;
}): Router {
  const r = Router();
  const consultas = new Map<string, { desde: number; n: number }>();

  r.get("/estado", opts.proteger, (_req, res) => {
    res.json({ activa: altaIdempotenteActiva() });
  });

  r.get("/clave/:clave", opts.proteger, async (req, res) => {
    if (!altaIdempotenteActiva()) return res.status(404).json({ error: "No disponible", codigo: "IDEMPOTENCIA_APAGADA" });
    const clave = req.params.clave;
    if (!claveValida(clave)) return res.status(404).json({ error: "No encontrada" });
    try {
      const identidad = await opts.identidad(req);
      if (!identidad) return res.status(404).json({ error: "No encontrada" });

      // Límite por identidad: nadie necesita preguntar más de 30 veces por minuto.
      const ahora = Date.now();
      const c = consultas.get(identidad.usuario);
      if (!c || ahora - c.desde > 60_000) consultas.set(identidad.usuario, { desde: ahora, n: 1 });
      else if (++c.n > LIMITE_POR_MINUTO) return res.status(429).json({ error: "Demasiadas consultas" });
      if (consultas.size > 5_000) consultas.clear();

      const fila = await asistenciaDeClave(identidad, clave);
      if (!fila) return res.status(404).json({ error: "No encontrada" });
      res.json({ asistencia: opts.normalizar(fila) });
    } catch (e: any) {
      console.error("GET alta-idempotente/clave:", e?.message ?? e);
      res.status(500).json({ error: "Error consultando el alta" });
    }
  });

  return r;
}
