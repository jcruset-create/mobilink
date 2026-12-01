/**
 * Cobros con Stripe de la empresa: conectar su cuenta (OAuth), ver cómo está,
 * refrescarla y desconectarla. Sólo quien gestiona la configuración.
 *
 * La vuelta de Stripe tras conectar (`routerVueltaStripe`) va FUERA del panel:
 * llega sin sesión y la identifica el `state` de un solo uso.
 */

import { Router } from "express";
import { exigirPermiso } from "../../auth/permissions.ts";
import { actorDe, ruta } from "../../http.ts";
import { ErrorSelfStorage } from "../../errors.ts";
import { baseApp } from "../../shared/urls.ts";
import { completarConexion, desconectar, estadoConexion, iniciarConexion, refrescarDeEmpresa } from "../../integrations/stripe/cuentas.ts";

export function routerStripe(): Router {
  const r = Router();
  r.get("/stripe/account", exigirPermiso("ss.settings.manage"), ruta(async (req, res) => {
    res.json(await estadoConexion(actorDe(req).empresaId));
  }));
  r.post("/stripe/account/connect", exigirPermiso("ss.settings.manage"), ruta(async (req, res) => {
    res.json(await iniciarConexion(actorDe(req)));
  }));
  r.post("/stripe/account/refresh", exigirPermiso("ss.settings.manage"), ruta(async (req, res) => {
    res.json(await refrescarDeEmpresa(actorDe(req)));
  }));
  r.post("/stripe/account/disconnect", exigirPermiso("ss.settings.manage"), ruta(async (req, res) => {
    res.json(await desconectar(actorDe(req)));
  }));
  return r;
}

/** Adónde vuelve la persona en el panel, con el resultado en la URL. */
const panel = (resultado: string) => `${baseApp()}/self-storage/configuracion?stripe=${encodeURIComponent(resultado)}#stripe`;

export function routerVueltaStripe(): Router {
  const r = Router();
  r.get("/stripe/oauth/callback", async (req, res) => {
    const q = (k: string) => (typeof req.query[k] === "string" ? (req.query[k] as string) : undefined);
    try {
      await completarConexion({ code: q("code"), state: q("state"), error: q("error") });
      res.redirect(303, panel("conectada"));
    } catch (e) {
      const codigo = e instanceof ErrorSelfStorage ? e.codigo : "STRIPE_OAUTH_ERROR";
      if (!(e instanceof ErrorSelfStorage)) console.error("[Self Storage] vuelta de Stripe Connect:", e);
      res.redirect(303, panel(codigo));
    }
  });
  return r;
}
