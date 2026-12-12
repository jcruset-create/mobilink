/**
 * Ubicación pegada (Alta móvil y WhatsApp · C1), lado del servidor.
 *
 *   POST /api/assist/ubicacion/resolver  { texto }
 *     → { lat, lng, direccion, origen, enlace }
 *
 * El panel ya saca sin red las coordenadas que vienen escritas o dentro de un
 * enlace largo (`src/modules/ubicacionPegada.ts`). Aquí se hace lo que solo se
 * puede hacer desde el servidor:
 *
 *   · expandir un enlace corto de Google Maps (`maps.app.goo.gl/…`) con
 *     `fetchSeguro`: lista blanca de hosts revalidada en cada redirección,
 *     como mucho 5 saltos, 5 s y 2 MB (lo mismo que el webhook);
 *   · la dirección aproximada (geocodificación inversa), que se PROPONE: el
 *     panel no pisa una dirección ya escrita sin que alguien lo confirme.
 *
 * APAGADO POR DEFECTO: la ruta solo se monta con `ASSIST_ALTA_RAPIDA_UBICACION=1`.
 * El webhook de WhatsApp no se toca en esta fase (se unifica en la Fase D).
 */

import { Router, type RequestHandler } from "express";

import { fetchSeguro, HOSTS_MAPAS } from "../../core/red.ts";
import { coordenadasDeUrl, leerUbicacionPegada, type OrigenUbicacion } from "../../../src/modules/ubicacionPegada.ts";

type Env = Record<string, string | undefined>;

export function ubicacionPegadaActiva(env: Env = process.env): boolean {
  return String(env.ASSIST_ALTA_RAPIDA_UBICACION ?? "").trim() === "1";
}

export type Resuelta = {
  lat: number;
  lng: number;
  direccion: string | null;
  origen: OrigenUbicacion;
  /** El enlace tal como se pegó (para guardarlo en «Google Maps»). */
  enlace: string | null;
};

export type Dependencias = {
  /** URL final tras seguir las redirecciones del enlace corto. */
  expandir: (url: string) => Promise<string>;
  /** Dirección aproximada de unas coordenadas, o null. */
  inversa: (lat: number, lng: number) => Promise<string | null>;
};

export const dependenciasReales: Dependencias = {
  expandir: async (url) => (await fetchSeguro(url, {
    hostsPermitidos: HOSTS_MAPAS,
    maxRedirecciones: 5,
    maxBytes: 2 * 1024 * 1024,
    timeoutMs: 5000,
  })).urlFinal,
  inversa: async (lat, lng) => {
    try {
      const r = await fetch(
        `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&zoom=17`,
        { headers: { "User-Agent": "sea-tarragona-app/1.0" }, signal: AbortSignal.timeout(3000) },
      );
      const j = (r.ok ? await r.json() : null) as { display_name?: unknown } | null;
      return typeof j?.display_name === "string" && j.display_name ? j.display_name : null;
    } catch {
      return null;
    }
  },
};

export async function resolverUbicacion(
  texto: unknown,
  deps: Dependencias = dependenciasReales,
): Promise<{ ok: true; ubicacion: Resuelta } | { ok: false; http: number; error: string }> {
  if (typeof texto !== "string" || !texto.trim()) return { ok: false, http: 400, error: "Pega un enlace de Google Maps o unas coordenadas." };
  if (texto.length > 4000) return { ok: false, http: 400, error: "El texto es demasiado largo." };
  const leida = leerUbicacionPegada(texto);
  const enlaceDe = (t: string) => t.match(/https?:\/\/\S+/)?.[0] ?? null;

  let lat: number, lng: number, origen: OrigenUbicacion, enlace: string | null = null;
  if (leida.tipo === "coordenadas") {
    ({ lat, lng, origen } = leida);
    if (origen === "enlace_maps") enlace = enlaceDe(texto);
  } else if (leida.tipo === "enlace") {
    let final: string;
    try {
      final = await deps.expandir(leida.url);
    } catch {
      return { ok: false, http: 422, error: "No se ha podido abrir el enlace de Google Maps. Pega las coordenadas o busca la dirección." };
    }
    const c = coordenadasDeUrl(final);
    if (!c) return { ok: false, http: 422, error: "El enlace no trae coordenadas. Pega las coordenadas o busca la dirección." };
    ({ lat, lng } = c);
    origen = "enlace_maps";
    enlace = leida.url;
  } else if (leida.tipo === "ambiguo") {
    return { ok: false, http: 422, error: leida.motivo };
  } else {
    return { ok: false, http: 422, error: "No se ha encontrado ninguna ubicación en el texto." };
  }
  const direccion = await deps.inversa(lat, lng).catch(() => null);
  return { ok: true, ubicacion: { lat, lng, direccion, origen, enlace } };
}

export function createUbicacionPegadaRouter(proteger: RequestHandler, deps: Dependencias = dependenciasReales): Router {
  const r = Router();
  const usos = new Map<string, { desde: number; n: number }>();
  r.post("/resolver", proteger, async (req, res) => {
    // Cada enlace corto es una petición a Google: con tope por cliente.
    const quien = String(req.ip ?? "?");
    const ahora = Date.now();
    const u = usos.get(quien);
    if (!u || ahora - u.desde > 60_000) usos.set(quien, { desde: ahora, n: 1 });
    else if (++u.n > 30) return res.status(429).json({ error: "Demasiadas consultas; espera un minuto." });
    if (usos.size > 5_000) usos.clear();
    try {
      const x = await resolverUbicacion(req.body?.texto, deps);
      if (x.ok === false) return res.status(x.http).json({ error: x.error });
      res.json(x.ubicacion);
    } catch (e) {
      console.error("POST /api/assist/ubicacion/resolver:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Error interpretando la ubicación" });
    }
  });
  return r;
}
