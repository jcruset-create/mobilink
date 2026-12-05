/**
 * Mobilink Driver · montaje.
 *
 * `index.ts` solo llama a `montarDriver` y a `initDriver`. Aquí se decide, para
 * cada producto, la guarda y de dónde sale el ámbito:
 *
 *   · Assist: rol de supervisión del panel. El taller sale de
 *     `assist_panel_users` con el mismo criterio que la lista de asistencias:
 *     admin → todos; con taller → el suyo; sin taller y sin ser admin → nada.
 *     Sin Bearer (token de administrador del panel) → todos, porque
 *     `requireSupervisorRole` ya ha comprobado que es admin o supervisor.
 *
 *   · Central: `requireConnectRole("operator")`. Superadmin → todos; el resto,
 *     su `controlCenterId`, y sin centro no ve nada (más estricto que algunas
 *     rutas antiguas del backoffice, a propósito).
 */

import { existsSync } from "node:fs";
import path from "node:path";

import type { Express, Request, RequestHandler } from "express";

import { requireConnectRole } from "../connect/rbac.ts";
import { ambitoAssist, ambitoCentral, type PanelUser } from "./ambito.ts";
import { createDriverOperadorRouter, createDriverPublicoRouter } from "./router.ts";
import { limpiarHuerfanos } from "./servicio.ts";

export { initDriver } from "./schema.ts";
export { moduloEncendido, urlPublicaDriver } from "./activacion.ts";
export { ambitoAssist, ambitoCentral } from "./ambito.ts";

export function montarDriver(app: Express, deps: {
  requireSupervisorRole: RequestHandler;
  getAssistPanelUser: (req: Request) => Promise<PanelUser>;
  baseUrl: (req: Request) => string;
  /** Carpeta del build del panel. Si trae `conductor.html`, `/conductor` la sirve. */
  distDir?: string;
}): void {
  app.use("/api/public/driver", createDriverPublicoRouter());

  /*
   * El portal del conductor tiene su propia entrada de build (conductor.html),
   * que no carga el panel. Si no existe (build antiguo), se sigue al
   * comportamiento de siempre: la SPA del panel, que también tiene la ruta.
   */
  if (deps.distDir) {
    const html = path.join(deps.distDir, "conductor.html");
    app.get("/conductor", (_req, res, next) => {
      if (!existsSync(html)) return next();
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(html);
    });
  }

  // Barrido de fotos huérfanas cada 6 horas. Solo existe con el módulo encendido.
  const barrer = () => { void limpiarHuerfanos().then((n) => { if (n) console.log(`[Driver] ${n} foto(s) huérfana(s) borrada(s)`); }).catch(() => {}); };
  setTimeout(barrer, 60_000).unref?.();
  setInterval(barrer, 6 * 3_600_000).unref?.();

  app.use("/api/driver/assist", createDriverOperadorRouter({
    sistema: "assist",
    guarda: deps.requireSupervisorRole,
    ambitoDe: async (req) => ambitoAssist(await deps.getAssistPanelUser(req)),
    actorDe: (req) => {
      const a = (req as any).authCtx;
      return { id: a?.userId ?? null, nombre: a?.nombre ?? a?.username ?? "Oficina" };
    },
    baseUrl: deps.baseUrl,
  }));

  app.use("/api/connect/bo/driver", createDriverOperadorRouter({
    sistema: "central",
    guarda: requireConnectRole("operator"),
    ambitoDe: async (req) => ambitoCentral(req.connectUser),
    actorDe: (req) => ({ id: req.connectUser ? String(req.connectUser.id) : null, nombre: req.connectUser?.name ?? "Central" }),
    baseUrl: deps.baseUrl,
  }));
}
