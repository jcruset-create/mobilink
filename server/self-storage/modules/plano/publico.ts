/**
 * API PÚBLICA del plano (`/api/self-storage/public`): sin sesión, para la web
 * del centro (o un iframe en ella). Sólo lectura y sólo lo que puede saber un
 * visitante: qué box está libre. Lo decide `planoPublico`.
 *
 * Sin sesión no hay a quién pedir cuentas: se limita por IP.
 */

import { Router, type NextFunction, type Request, type Response } from "express";
import { idDe, ruta } from "../../http.ts";
import { planoPublico } from "./service.ts";

const VENTANA_MS = 60_000;
export const PETICIONES_POR_MINUTO = 60;
const contadores = new Map<string, { desde: number; n: number }>();

/** Ventana fija por IP. En memoria: basta para frenar un bucle o un raspado torpe. */
export function limitePorIp(req: Request, res: Response, next: NextFunction) {
  const ahora = Date.now();
  const ip = req.ip ?? "?";
  let c = contadores.get(ip);
  if (!c || ahora - c.desde >= VENTANA_MS) {
    c = { desde: ahora, n: 0 };
    contadores.set(ip, c);
    if (contadores.size > 10_000) {
      for (const [k, v] of contadores) if (ahora - v.desde >= VENTANA_MS) contadores.delete(k);
    }
  }
  if (++c.n > PETICIONES_POR_MINUTO) {
    res.set("Retry-After", String(Math.ceil((c.desde + VENTANA_MS - ahora) / 1000)));
    return res.status(429).json({ error: "Demasiadas peticiones. Prueba dentro de un minuto.", code: "DEMASIADAS_PETICIONES" });
  }
  next();
}

export function createPublicRouter(): Router {
  const r = Router();
  r.use(limitePorIp);
  r.get("/centers/:id/floor-plan", ruta(async (req, res) => {
    const datos = await planoPublico(idDe(req, "id", "El plano"));
    // Lo que se ve cambia al alquilar: poca caché, y el ETag evita volver a bajar el SVG si no ha cambiado nada.
    res.set("Cache-Control", "public, max-age=30");
    res.json(datos);
  }));
  return r;
}
