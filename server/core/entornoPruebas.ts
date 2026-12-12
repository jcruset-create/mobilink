/**
 * Mobilink Staging: en el entorno de PRUEBAS no sale nada real.
 *
 * Se activa con `MOBILINK_ENTORNO=staging` (variable del servicio de pruebas)
 * y, como red de seguridad, también si la base lleva la marca
 * `mobilink.entorno = 'pruebas'` (ver `comprobarMarcaDePruebas`). En
 * producción no hay ni la variable ni la marca: este módulo no hace NADA.
 *
 * Qué hace al activarse:
 *
 *   1. Si la base o el Supabase son los de PRODUCCIÓN, el proceso se para.
 *      Un servicio de pruebas mal configurado no arranca contra producción.
 *   2. Corta TODA conexión saliente que no vaya a la base o al Supabase de
 *      pruebas: `fetch`, `http`, `https`, `net` y `tls`. Es un único punto de
 *      control en lugar de uno por integración, así que cubre también lo que
 *      nadie se acordó de revisar: WhatsApp y SMS (API de Twilio), correo
 *      (SMTP), notificaciones push (Firebase), webhooks a partners, Webfleet,
 *      Movertis, el ERP (Business Central), Stripe, OpenAI, proveedores y
 *      plataformas de asistencia, y las tareas en segundo plano que llamen a
 *      cualquiera de ellos. Una asistencia de pruebas no puede movilizar a un
 *      proveedor real porque no hay por dónde avisarle.
 *   3. Lo cortado falla como falla una red caída (un error asíncrono normal),
 *      no tumba el servidor, y queda en el log con `[STAGING] bloqueado`.
 *
 * Hosts permitidos: el de `DATABASE_URL`, los de `SUPABASE_URL` y
 * `VITE_SUPABASE_URL`, localhost y los de `STAGING_HOSTS_PERMITIDOS` (lista
 * separada por comas, para un simulador o un sandbox de pruebas). Nunca se
 * permite un host de producción.
 */

import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

/** Proyecto Supabase de producción. */
export const REF_PRODUCCION = "qhbtpebfkckzmtdcutvv";
/** Hosts de producción que staging no puede tocar ni aunque se pongan en la lista. */
const PRODUCCION = [REF_PRODUCCION, "sea-tarragona.onrender.com", "mobilink-solutions.com", "app.mobilink.es"];

type Env = Record<string, string | undefined>;

let activo = false;
let permitidos = new Set<string>();
const bloqueados: { host: string; via: string; ms: number }[] = [];
const ultimoAviso = new Map<string, number>();

export function entornoPruebasActivo(): boolean {
  return activo;
}

/** Lo bloqueado desde que se activó (para las pruebas y el panel de diagnóstico). */
export function bloqueosRegistrados(): { host: string; via: string; ms: number }[] {
  return [...bloqueados];
}

function hostDe(valor: string | undefined): string | null {
  if (!valor) return null;
  try {
    return new URL(valor).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function esDeProduccion(texto: string | undefined): boolean {
  const t = String(texto ?? "").toLowerCase();
  return PRODUCCION.some((p) => t.includes(p));
}

export function hostsPermitidos(env: Env): Set<string> {
  const s = new Set<string>(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);
  for (const v of [env.DATABASE_URL, env.SUPABASE_URL, env.VITE_SUPABASE_URL]) {
    const h = hostDe(v);
    if (h) s.add(h);
  }
  for (const h of String(env.STAGING_HOSTS_PERMITIDOS ?? "").split(",")) {
    const x = h.trim().toLowerCase();
    if (x) s.add(x);
  }
  for (const h of [...s]) if (esDeProduccion(h)) s.delete(h);
  return s;
}

export function hostPermitido(host: string | null | undefined): boolean {
  if (!host) return true; // sockets locales (unix) y llamadas sin host
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (esDeProduccion(h)) return false;
  return permitidos.has(h);
}

function anotar(host: string, via: string): Error {
  bloqueados.push({ host, via, ms: Date.now() });
  if (bloqueados.length > 500) bloqueados.shift();
  const ahora = Date.now();
  if ((ultimoAviso.get(host) ?? 0) < ahora - 60_000) {
    ultimoAviso.set(host, ahora);
    console.warn(`[STAGING] bloqueado: conexión saliente a ${host} (${via}). En el entorno de pruebas no sale nada real.`);
  }
  return Object.assign(new Error(`[STAGING] conexión saliente bloqueada a ${host}`), { code: "STAGING_BLOQUEADO" });
}

/** Un socket que falla en el siguiente tick, como una red caída. */
function socketQueFalla(err: Error): net.Socket {
  const s = new net.Socket();
  process.nextTick(() => s.destroy(err));
  return s;
}

function hostDeArgsRequest(args: unknown[]): string | null {
  const a = args[0];
  if (typeof a === "string") return hostDe(a);
  if (a instanceof URL) return a.hostname;
  if (a && typeof a === "object") {
    const o = a as { hostname?: string; host?: string };
    return (o.hostname ?? o.host ?? "localhost").split(":")[0];
  }
  return null;
}

function hostDeArgsConnect(args: unknown[]): string | null {
  const a = args[0];
  if (a && typeof a === "object") {
    const o = a as { host?: string; path?: string };
    if (o.path && !o.host) return null; // socket unix
    return o.host ?? "localhost";
  }
  if (typeof a === "number") return typeof args[1] === "string" ? args[1] : "localhost";
  if (typeof a === "string") return null; // ruta de socket unix
  return null;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- se envuelven firmas sobrecargadas de Node */
function envolverRequest(mod: typeof http | typeof https, via: string) {
  const original = mod.request;
  const envuelta = function (this: unknown, ...args: any[]) {
    const host = hostDeArgsRequest(args);
    if (hostPermitido(host)) return (original as any).apply(this, args);
    const err = anotar(String(host), via);
    // Una petición normal cuya conexión falla: el llamante recibe su 'error'.
    const opciones = typeof args[0] === "object" && !(args[0] instanceof URL) ? { ...args[0] } : {};
    const cb = args.find((x) => typeof x === "function");
    const req = new http.ClientRequest(
      { ...opciones, host: "127.0.0.1", port: 9, createConnection: () => socketQueFalla(err) } as any,
      cb,
    );
    return req;
  };
  (mod as any).request = envuelta;
  (mod as any).get = function (this: unknown, ...args: any[]) {
    const req = (envuelta as any).apply(this, args);
    req.end();
    return req;
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export function activarEntornoPruebas(env: Env = process.env, salir: (codigo: number) => never = process.exit): void {
  if (activo) return;
  for (const clave of ["DATABASE_URL", "SUPABASE_URL", "VITE_SUPABASE_URL"]) {
    if (esDeProduccion(env[clave])) {
      console.error(`[STAGING] ⛔ ${clave} apunta a PRODUCCIÓN. El entorno de pruebas no arranca contra producción.`);
      salir(1);
    }
  }
  permitidos = hostsPermitidos(env);
  activo = true;

  const fetchOriginal = globalThis.fetch;
  if (typeof fetchOriginal === "function") {
    globalThis.fetch = (async (entrada: string | URL | Request, init?: RequestInit) => {
      const url = typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
      const host = hostDe(url);
      if (!hostPermitido(host)) throw anotar(String(host), "fetch");
      return fetchOriginal(entrada, init);
    }) as typeof fetch;
  }

  envolverRequest(http, "http");
  envolverRequest(https, "https");

  for (const [mod, via] of [[net, "net"], [tls, "tls"]] as const) {
    const original = mod.connect;
    const envuelta = function (this: unknown, ...args: unknown[]) {
      const host = hostDeArgsConnect(args);
      if (hostPermitido(host)) return (original as (...a: unknown[]) => net.Socket).apply(this, args);
      return socketQueFalla(anotar(String(host), via));
    };
    (mod as unknown as Record<string, unknown>).connect = envuelta;
    if (mod === net) (net as unknown as Record<string, unknown>).createConnection = envuelta;
  }

  console.warn(
    `[STAGING] ENTORNO DE PRUEBAS — NO PRODUCCIÓN. Conexiones salientes solo a: ${[...permitidos].join(", ")}`,
  );
}

/**
 * Red de seguridad: si la base está marcada como de pruebas, se activa aunque
 * falte la variable. Se llama en cuanto hay conexión a la base.
 */
export async function comprobarMarcaDePruebas(consulta: (sql: string) => Promise<{ rows: { m?: string }[] }>): Promise<void> {
  if (activo) return;
  try {
    const r = await consulta(`select coalesce(current_setting('mobilink.entorno', true), '') as m`);
    if (r.rows[0]?.m === "pruebas") {
      console.warn("[STAGING] La base está marcada como de pruebas: se activa el bloqueo aunque falte MOBILINK_ENTORNO.");
      activarEntornoPruebas();
    }
  } catch {
    /* sin base todavía: no se decide nada aquí */
  }
}

// Al importarse: solo con la variable. En producción, nada.
if (process.env.MOBILINK_ENTORNO === "staging") activarEntornoPruebas();
