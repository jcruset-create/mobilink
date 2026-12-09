/**
 * Mobilink Driver · rutas HTTP.
 *
 *   · `createDriverPublicoRouter()` → /api/public/driver
 *     Sin sesión. El token llega en la cabecera `x-driver-token` (la página lo
 *     saca del fragmento de la URL). Límite por IP y por solicitud.
 *
 *   · `createDriverOperadorRouter(...)` → /api/driver/assist y /api/connect/bo/driver
 *     Con la guarda de cada producto y una función que dice el ámbito (taller
 *     o centro de control) a partir de la SESIÓN. El cuerpo nunca lo decide.
 */

import express, { type Request, type RequestHandler, type Response } from "express";
import multer from "multer";

import { ipDe } from "../satisfaction/ipCliente.ts";
import { consumir, type Limite } from "../satisfaction/rateLimit.ts";
import type { Ambito, SistemaDriver } from "./adaptadores.ts";
import { MAX_BYTES_FOTO } from "./almacen.ts";
import * as svc from "./servicio.ts";
import { hashToken } from "./tokens.ts";

function responderError(res: Response, e: unknown) {
  if (e instanceof svc.ErrorDriver) {
    return res.status(e.status).json({ error: { code: e.codigo, message: e.message, detalle: e.extra ?? undefined } });
  }
  console.error("[Driver] error:", (e as any)?.message ?? e);
  return res.status(500).json({ error: { code: "interno", message: "No se ha podido completar la operación" } });
}

/* ── Público ─────────────────────────────────────────────────────────────── */

const LIMITE_IP_LECTURA: Limite = { peticiones: 60, ventanaMs: 10 * 60_000 };
const LIMITE_IP_ESCRITURA: Limite = { peticiones: 30, ventanaMs: 10 * 60_000 };
const LIMITE_POR_SOLICITUD: Limite = { peticiones: 40, ventanaMs: 10 * 60_000 };

function tokenDe(req: Request): string {
  const t = req.headers["x-driver-token"];
  return Array.isArray(t) ? t[0] ?? "" : String(t ?? "");
}

export function createDriverPublicoRouter(): express.Router {
  const router = express.Router();

  // Ninguna respuesta de aquí se cachea, se indexa ni deja Referer al salir.
  router.use((_req, res, next) => {
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("X-Content-Type-Options", "nosniff");
    next();
  });

  const frenar = (limite: Limite): RequestHandler => (req, res, next) => {
    const ip = consumir(`drv:ip:${req.method}:${ipDe(req)}`, limite);
    const token = tokenDe(req);
    // La clave por solicitud es el hash: el token en claro no se guarda ni en memoria.
    const porSolicitud = token ? consumir(`drv:tk:${hashToken(token).slice(0, 32)}`, LIMITE_POR_SOLICITUD) : { permitido: true, reintentarEnS: 0 };
    if (!ip.permitido || !porSolicitud.permitido) {
      res.setHeader("Retry-After", String(Math.max(ip.reintentarEnS, porSolicitud.reintentarEnS)));
      return res.status(429).json({ error: { code: "demasiadas_peticiones", message: "Demasiados intentos. Espera un momento." } });
    }
    next();
  };

  router.get("/solicitud", frenar(LIMITE_IP_LECTURA), async (req, res) => {
    try { res.json(await svc.verPublica(tokenDe(req))); } catch (e) { responderError(res, e); }
  });

  const subida = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES_FOTO, files: 1, fields: 2 } });
  router.post("/fotos", frenar(LIMITE_IP_ESCRITURA), (req, res) => {
    subida.single("foto")(req, res, async (err: any) => {
      if (err) {
        const grande = err?.code === "LIMIT_FILE_SIZE";
        return res.status(grande ? 413 : 400).json({
          error: { code: grande ? "demasiado_grande" : "subida", message: grande ? "La foto es demasiado grande" : "No se ha podido leer la foto" },
        });
      }
      try { res.json(await svc.subirFoto(tokenDe(req), (req as any).file?.buffer)); } catch (e) { responderError(res, e); }
    });
  });

  router.post("/respuesta", frenar(LIMITE_IP_ESCRITURA), express.json({ limit: "64kb" }), async (req, res) => {
    try {
      res.json(await svc.responder(tokenDe(req), req.headers["idempotency-key"], req.body?.datos));
    } catch (e) { responderError(res, e); }
  });

  // Añadir lo que se dejó en blanco, después de enviar.
  router.post("/complemento", frenar(LIMITE_IP_ESCRITURA), express.json({ limit: "64kb" }), async (req, res) => {
    try {
      res.json(await svc.complementar(tokenDe(req), req.headers["idempotency-key"], req.body?.datos));
    } catch (e) { responderError(res, e); }
  });

  return router;
}

/* ── Operador ────────────────────────────────────────────────────────────── */

export type OpcionesOperador = {
  sistema: SistemaDriver;
  guarda: RequestHandler | RequestHandler[];
  /** El ámbito de quien pregunta, SACADO DE SU SESIÓN. `null` = no ve nada. */
  ambitoDe: (req: Request) => Promise<Ambito | null>;
  actorDe: (req: Request) => svc.Actor;
  /** Dominio público con el que se construye el enlace. */
  baseUrl: (req: Request) => string;
};

export function createDriverOperadorRouter(o: OpcionesOperador): express.Router {
  const router = express.Router();
  const guardas = Array.isArray(o.guarda) ? o.guarda : [o.guarda];
  router.use(...guardas);
  router.use(express.json({ limit: "64kb" }));

  /** Resuelve el ámbito o corta con 404 (no 403: no se confirma que exista nada). */
  const conAmbito = (fn: (req: Request, res: Response, ambito: Ambito) => Promise<unknown>): RequestHandler =>
    async (req, res) => {
      try {
        const ambito = await o.ambitoDe(req);
        if (!ambito) return res.status(404).json({ error: { code: "no_encontrado", message: "No encontrado" } });
        await fn(req, res, ambito);
      } catch (e) { responderError(res, e); }
    };

  router.get("/expedientes/:id/contexto", conAmbito(async (req, res, a) => {
    res.json(await svc.contexto(o.sistema, Number(req.params.id), a));
  }));

  router.post("/expedientes/:id/vista-previa", conAmbito(async (req, res, a) => {
    res.json(await svc.vistaPrevia(o.sistema, Number(req.params.id), a, req.body ?? {}, o.baseUrl(req)));
  }));

  router.get("/expedientes/:id/solicitudes", conAmbito(async (req, res, a) => {
    res.json({ data: await svc.listar(o.sistema, Number(req.params.id), a) });
  }));

  router.post("/expedientes/:id/solicitudes", conAmbito(async (req, res, a) => {
    const r = await svc.crear({
      sistema: o.sistema, expedienteId: Number(req.params.id), ambito: a,
      entrada: req.body ?? {}, actor: o.actorDe(req), baseUrl: o.baseUrl(req),
    });
    res.status(201).json(r);
  }));

  router.post("/solicitudes/:sid/revocar", conAmbito(async (req, res, a) => {
    res.json(await svc.revocar(o.sistema, Number(req.params.sid), a, o.actorDe(req)));
  }));

  router.post("/solicitudes/:sid/reenviar", conAmbito(async (req, res, a) => {
    res.json(await svc.reenviar({
      sistema: o.sistema, solicitudId: Number(req.params.sid), ambito: a, actor: o.actorDe(req),
      baseUrl: o.baseUrl(req), canal: req.body?.canal, horas: req.body?.horas,
    }));
  }));

  router.get("/solicitudes/:sid/revision", conAmbito(async (req, res, a) => {
    res.json(await svc.revision(o.sistema, Number(req.params.sid), a));
  }));

  router.get("/solicitudes/:sid/fotos/:fid", conAmbito(async (req, res, a) => {
    const f = await svc.foto(o.sistema, Number(req.params.sid), Number(req.params.fid), a);
    res.setHeader("Content-Type", f.mime);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(f.buf);
  }));

  router.post("/solicitudes/:sid/incorporar", conAmbito(async (req, res, a) => {
    res.json(await svc.incorporar({
      sistema: o.sistema, solicitudId: Number(req.params.sid), ambito: a,
      actor: o.actorDe(req), decisiones: req.body?.decisiones, version: req.body?.version,
    }));
  }));

  // Para la lista de asistencias: quién ha respondido y a quién se espera.
  router.get("/resumen", conAmbito(async (_req, res, a) => {
    res.json({ expedientes: await svc.resumenConductor(o.sistema, a) });
  }));

  router.get("/pendientes", conAmbito(async (_req, res, a) => {
    res.json({ expedientes: await svc.pendientesDeRevisar(o.sistema, a) });
  }));

  return router;
}
