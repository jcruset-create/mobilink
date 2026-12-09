/**
 * Mobilink Driver · cuándo está encendido y qué puede enviar.
 *
 * ── Por qué así y no con las licencias de empresa ───────────────────────────
 *
 * El sistema de licencias de la plataforma (`app_licencias` +
 * `app_licencia_activa(empresa, módulo)`) da de alta un módulo por EMPRESA y
 * tiene la lista de módulos cerrada con un CHECK en la base: añadir «driver»
 * exige una migración en producción y no baja a taller ni a central. Lo que se
 * pide es encenderlo para UN taller o UNA central de pruebas. Así que se
 * reutiliza lo que ya hace eso en cada producto, sin crear tablas nuevas:
 *
 *   · Interruptor general: `DRIVER_ACTIVO=1`, el mismo patrón de variable de
 *     entorno que `SELF_STORAGE_AI_ASSISTANT_ENABLED`. Sin él no se monta
 *     ninguna ruta, no se crean las tablas y el panel no pinta nada: el
 *     sistema se comporta exactamente como antes del módulo.
 *   · Central Pro: `connect_control_centers.settings.mobilinkDriver`, el mismo
 *     sitio y la misma forma que ya usa `assistMirror`. Por centro.
 *   · Assist: `DRIVER_ASSIST_TALLERES` = lista de ids de `assist_talleres`,
 *     `sin` para las asistencias sin taller, o `todos`. Los talleres no tienen
 *     ajustes propios en la base y no se añade ninguno para esto.
 *
 * Envío real, por capas (todas hacen falta; si falta una, se simula o se
 * rechaza ese canal):
 *
 *   1. `DRIVER_ENVIO_REAL=1`       — sin esto, todo se simula.
 *   2. `DRIVER_CANAL_WHATSAPP=1` / `DRIVER_CANAL_SMS=1` — cada canal aparte.
 *   3. En Central, `settings.mobilinkDriver.whatsapp/sms = false` lo apaga
 *      para ese centro.
 */

export type Env = Record<string, string | undefined>;

export function moduloEncendido(env: Env = process.env): boolean {
  return String(env.DRIVER_ACTIVO ?? "").trim() === "1";
}

/** ¿Está encendido para una asistencia de Assist de este taller? */
export function activoEnAssist(tallerId: number | null, env: Env = process.env): boolean {
  if (!moduloEncendido(env)) return false;
  const lista = String(env.DRIVER_ASSIST_TALLERES ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (lista.includes("todos")) return true;
  if (tallerId == null) return lista.includes("sin");
  return lista.includes(String(tallerId));
}

export type AjustesCentral = { activo: boolean; whatsapp: boolean; sms: boolean };

/** Lee `settings.mobilinkDriver`. Todo apagado si no está o no se entiende. */
export function ajustesCentral(settings: unknown): AjustesCentral {
  let s: any = {};
  if (settings && typeof settings === "object") s = settings;
  else if (typeof settings === "string") {
    try { s = JSON.parse(settings) ?? {}; } catch { s = {}; }
  }
  const d = s?.mobilinkDriver ?? {};
  return {
    activo: d.activo === true,
    // Los canales van encendidos salvo que el centro diga false: el freno
    // general es la variable de entorno.
    whatsapp: d.whatsapp !== false,
    sms: d.sms !== false,
  };
}

export function activoEnCentral(settings: unknown, env: Env = process.env): boolean {
  return moduloEncendido(env) && ajustesCentral(settings).activo;
}

export type Canales = { whatsapp: boolean; sms: boolean };

/**
 * Qué canales pueden enviar DE VERDAD. Si no hay envío real, ninguno: todo
 * se simula, y el panel lo dice.
 */
export function canalesReales(env: Env = process.env, centro?: AjustesCentral | null): Canales {
  if (String(env.DRIVER_ENVIO_REAL ?? "").trim() !== "1") return { whatsapp: false, sms: false };
  return {
    whatsapp: String(env.DRIVER_CANAL_WHATSAPP ?? "").trim() === "1" && (centro ? centro.whatsapp : true),
    sms: String(env.DRIVER_CANAL_SMS ?? "").trim() === "1" && (centro ? centro.sms : true),
  };
}

export function envioRealGlobal(env: Env = process.env): boolean {
  return String(env.DRIVER_ENVIO_REAL ?? "").trim() === "1";
}

/**
 * URL pública del portal del conductor en un entorno de PRUEBAS.
 *
 * El enlace sale de `getPublicAppBaseUrl`, que trata `*.onrender.com` y
 * `localhost` como internos y entonces usa el dominio de PRODUCCIÓN. En un
 * entorno de pruebas eso mandaría al conductor a producción. Con
 * `DRIVER_URL_PUBLICA=https://…` el enlace del conductor usa esa URL, y solo
 * ese enlace: nada más del servidor la lee. Sin definir (producción), `null`
 * y todo sigue como siempre. Solo se acepta https.
 */
export function urlPublicaDriver(env: Env = process.env): string | null {
  const u = String(env.DRIVER_URL_PUBLICA ?? "").trim().replace(/\/+$/, "");
  return /^https:\/\/[^\s/]+(\/[^\s]*)?$/i.test(u) ? u : null;
}
