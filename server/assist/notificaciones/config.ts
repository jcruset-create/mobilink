/**
 * Avisos de WhatsApp de Mobilink Assist · configuración y modo.
 *
 * ── Tres modos, y por qué el de por defecto es «legado» ─────────────────────
 *
 *   · `legado` (o la variable sin definir): el servidor se comporta EXACTAMENTE
 *     como antes de existir este módulo. No se crean tablas, no se encola nada,
 *     no arranca ningún worker y los avisos salen por el camino de siempre
 *     (`sendRoadsideTrackingWhatsApp` y `sendRoadsideStatusWhatsApp` en
 *     `server/index.ts`). Mergear este código no cambia nada en producción.
 *   · `simulado`: cada aviso se registra en el outbox y queda «simulado». No se
 *     llama a Twilio nunca. Sirve para ver en producción o en staging qué se
 *     habría enviado, a quién y con qué plantilla, sin mandar nada.
 *   · `real`: el outbox envía de verdad, pero SOLO a los teléfonos de la lista
 *     de prueba (`ASSIST_WHATSAPP_TELEFONOS_PRUEBA`). Con la lista vacía no sale
 *     nada. Abrirlo a todo el mundo exige escribir `todos` a propósito.
 *
 * Así, activar el modo real no puede provocar un envío masivo: hay lista
 * cerrada, un tope por hora y caducidad de lo encolado. Y como cada aviso guarda
 * el modo con el que se encoló, nada que se encolara en `simulado` sale después
 * de verdad al cambiar a `real`.
 */

export type ModoNotificaciones = "legado" | "simulado" | "real";

type Env = Record<string, string | undefined>;

export function modoNotificaciones(env: Env = process.env): ModoNotificaciones {
  const v = String(env.ASSIST_WHATSAPP_MODO ?? "").trim().toLowerCase();
  if (v === "simulado") return "simulado";
  if (v === "real") return "real";
  return "legado";
}

/** ¿Pasan los avisos por el outbox? (todo menos legado) */
export function outboxActivo(env: Env = process.env): boolean {
  return modoNotificaciones(env) !== "legado";
}

/**
 * La lista de teléfonos que pueden recibir en modo real.
 *
 * `todos` abre a cualquiera; cualquier otra cosa es una lista de números
 * separados por comas, que se normalizan a E.164. Vacía = nadie.
 */
export type ListaPrueba = { todos: true } | { todos: false; telefonos: Set<string> };

export function listaDePrueba(env: Env = process.env, normalizar: (t: string) => string): ListaPrueba {
  const crudo = String(env.ASSIST_WHATSAPP_TELEFONOS_PRUEBA ?? "").trim();
  if (crudo.toLowerCase() === "todos") return { todos: true };
  const telefonos = new Set<string>();
  for (const t of crudo.split(",")) {
    const n = normalizar(t.trim());
    if (n) telefonos.add(n);
  }
  return { todos: false, telefonos };
}

function entero(v: string | undefined, porDefecto: number, min: number, max: number): number {
  const n = Number(String(v ?? "").trim());
  if (!Number.isFinite(n) || String(v ?? "").trim() === "") return porDefecto;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** Minutos que un aviso puede esperar en cola antes de darse por caducado. */
export function caducidadMs(env: Env = process.env): number {
  return entero(env.ASSIST_WHATSAPP_CADUCIDAD_MIN, 15, 1, 24 * 60) * 60_000;
}

/** Tope de envíos REALES por hora (red de seguridad contra un envío masivo). */
export function maximoPorHora(env: Env = process.env): number {
  return entero(env.ASSIST_WHATSAPP_MAX_HORA, 30, 0, 10_000);
}

/** Cuánto puede estar un aviso «enviando» antes de que se le busque dueño. */
export const ENVIANDO_ATASCADO_MS = 2 * 60_000;

/** Esperas entre intentos de un error que SÍ se puede reintentar sin riesgo. */
export const ESPERAS_REINTENTO_MS = [30_000, 2 * 60_000, 5 * 60_000];
export const MAX_INTENTOS = ESPERAS_REINTENTO_MS.length;
