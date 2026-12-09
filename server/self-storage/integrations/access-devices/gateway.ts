/**
 * Dispositivos detrás de la pasarela del VPS (`connection_type = 'gateway'`).
 *
 *   servidor Mobilink → HTTPS + firma HMAC → mobilink-access-server (VPS) → VPN RMS → RUT241
 *
 * Aquí no hay IPs, credenciales de routers ni duraciones de impulso: sólo la
 * CLAVE del dispositivo o de la puerta en el registro de la pasarela. La
 * pasarela verifica la firma, fija el certificado del router, aplica el
 * impulso de su registro y no repite una apertura de resultado desconocido.
 *
 * Configuración (variables de entorno del servidor, en Render):
 *   ACCESS_GATEWAY_URL     https://accesos.<dominio>   (http sólo en 127.0.0.1, para pruebas)
 *   ACCESS_GATEWAY_SECRET  el mismo secreto que PASARELA_SECRETOS en el VPS
 *   ACCESS_GATEWAY_CF_CLIENT_ID / ACCESS_GATEWAY_CF_CLIENT_SECRET
 *                          (opcionales) token de servicio de Cloudflare Access,
 *                          si la pasarela se publica con Cloudflare Tunnel. Es
 *                          una capa MÁS: la firma HMAC se comprueba igual.
 *
 * Firma (igual que mobilink-access-server/src/security/firma.ts; una prueba
 * comprueba que coinciden):
 *   base = ts \n MÉTODO \n ruta \n request-id \n sha256(cuerpo)
 */

import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  ErrorDispositivo,
  type AccessDeviceAdapter,
  type DispositivoAcceso,
  type PlanTelefonos,
  type ResultadoConexion,
  type ResultadoPlan,
  type ResultadoSalida,
  type SalidaAcceso,
} from "./types.ts";

const TIEMPO_MS = 15_000;
/** Una apertura que no llegue a tiempo a la pasarela se descarta allí. */
const CADUCIDAD_APERTURA_MS = 10_000;

type Destino = { url: string; secreto: string; cf: { id: string; secreto: string } | null };

function destino(): Destino {
  const url = (process.env.ACCESS_GATEWAY_URL ?? "").replace(/\/+$/, "");
  const secreto = process.env.ACCESS_GATEWAY_SECRET ?? "";
  if (!url || !secreto) throw new ErrorDispositivo("NOT_CONFIGURED", "La pasarela de accesos no está configurada en el servidor (ACCESS_GATEWAY_URL y ACCESS_GATEWAY_SECRET).");
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ErrorDispositivo("NOT_CONFIGURED", "ACCESS_GATEWAY_URL no es una URL válida.");
  }
  const local = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  if (u.protocol !== "https:" && !local) throw new ErrorDispositivo("NOT_CONFIGURED", "La pasarela de accesos tiene que ir por https.");
  if (secreto.length < 32) throw new ErrorDispositivo("NOT_CONFIGURED", "ACCESS_GATEWAY_SECRET es demasiado corto.");
  const cfId = process.env.ACCESS_GATEWAY_CF_CLIENT_ID ?? "";
  const cfSecreto = process.env.ACCESS_GATEWAY_CF_CLIENT_SECRET ?? "";
  if (!!cfId !== !!cfSecreto) throw new ErrorDispositivo("NOT_CONFIGURED", "Falta ACCESS_GATEWAY_CF_CLIENT_ID o ACCESS_GATEWAY_CF_CLIENT_SECRET (van las dos o ninguna).");
  return { url, secreto, cf: cfId ? { id: cfId, secreto: cfSecreto } : null };
}

export function firmaPasarela(secreto: string, ts: string, metodo: string, ruta: string, requestId: string, cuerpo: string): string {
  const base = `${ts}\n${metodo.toUpperCase()}\n${ruta}\n${requestId}\n${createHash("sha256").update(cuerpo).digest("hex")}`;
  return `v1=${createHmac("sha256", secreto).update(base).digest("hex")}`;
}

type Respuesta = { status: number; j: Record<string, unknown> };

/** Errores de red en los que la petición no llegó a salir (no hay conexión). */
const SIN_CONECTAR = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  // El certificado de la pasarela no se pudo verificar: se cortó antes de mandar nada.
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);
/**
 * Respuestas de Cloudflare cuando NO llegó a conectar con el origen (521: el
 * origen rechaza, 522/523: no se alcanza, 530: túnel sin conectar). En esos
 * casos es seguro que la orden no salió hacia la pasarela.
 */
const PROXY_SIN_ORIGEN = new Set([521, 522, 523, 530]);

export function sinConectar(e: unknown): boolean {
  const causa = (e as { cause?: { code?: unknown; cause?: { code?: unknown } } })?.cause;
  const codigo = causa?.code ?? causa?.cause?.code;
  return typeof codigo === "string" && SIN_CONECTAR.has(codigo);
}

async function llamar(metodo: "GET" | "POST" | "DELETE", ruta: string, cuerpo?: unknown, idem?: string): Promise<Respuesta> {
  const d = destino();
  const texto = cuerpo === undefined ? "" : JSON.stringify(cuerpo);
  const requestId = randomUUID();
  const ts = String(Date.now());
  const cab: Record<string, string> = {
    Accept: "application/json",
    "X-Mobilink-Timestamp": ts,
    "X-Mobilink-Request-Id": requestId,
    "X-Mobilink-Signature": firmaPasarela(d.secreto, ts, metodo, ruta, requestId, texto),
  };
  if (texto) cab["Content-Type"] = "application/json";
  if (idem) cab["Idempotency-Key"] = idem;
  if (d.cf) {
    cab["CF-Access-Client-Id"] = d.cf.id;
    cab["CF-Access-Client-Secret"] = d.cf.secreto;
  }
  let r: globalThis.Response;
  try {
    // Sin seguir redirecciones: la firma y el token no se reenvían a otro sitio.
    r = await fetch(`${d.url}${ruta}`, { method: metodo, headers: cab, body: texto || undefined, redirect: "manual", signal: AbortSignal.timeout(TIEMPO_MS) });
  } catch (e) {
    // «OFFLINE» sólo si es seguro que la petición NO salió (no se pudo conectar).
    // Cualquier otro corte (tiempo agotado, conexión cerrada a mitad) puede
    // haber llegado: «TIMEOUT», resultado desconocido, y no se reintenta.
    if (sinConectar(e)) throw new ErrorDispositivo("OFFLINE", "No se llega a la pasarela de accesos.");
    const tiempo = (e as Error).name === "TimeoutError";
    throw new ErrorDispositivo("TIMEOUT", tiempo ? "La pasarela de accesos no contesta." : "Se cortó la conexión con la pasarela: no se sabe si la orden llegó.");
  }
  const j = ((await r.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  if (r.status === 401) throw new ErrorDispositivo("AUTH_FAILED", "La pasarela rechazó la firma del servidor (secreto o reloj).");
  // Cloudflare Access corta ANTES de llegar a la pasarela (token de servicio
  // ausente o malo): no salió ninguna orden.
  if ((r.status === 302 || r.status === 403) && !("ok" in j) && !("estado" in j)) {
    throw new ErrorDispositivo("AUTH_FAILED", "El acceso a la pasarela (Cloudflare Access) rechazó al servidor: revisa el token de servicio.");
  }
  return { status: r.status, j };
}

function clave(d: DispositivoAcceso): string {
  if (!d.gatewayKey) throw new ErrorDispositivo("NOT_CONFIGURED", "El dispositivo no tiene clave de la pasarela.");
  return encodeURIComponent(d.gatewayKey);
}

const sinPrefijoEs = (n: string) => (/^[6789]\d{8}$/.test(n) ? `+34${n}` : n);

export class GatewayAdapter implements AccessDeviceAdapter {
  async testConnection(d: DispositivoAcceso): Promise<ResultadoConexion> {
    const t0 = Date.now();
    try {
      const { status, j } = await llamar("GET", `/devices/${clave(d)}/status`);
      if (status === 404) return { ok: false, latencyMs: Date.now() - t0, code: "NOT_CONFIGURED", message: "La pasarela no tiene ese dispositivo en su registro." };
      if (j.online !== true) return { ok: false, latencyMs: Date.now() - t0, code: "OFFLINE", message: String(j.mensaje ?? "El router no contesta a la pasarela.") };
      return { ok: true, latencyMs: Date.now() - t0 };
    } catch (e) {
      return fallo(e, t0);
    }
  }

  async getStatus(d: DispositivoAcceso) {
    const r = await this.testConnection(d);
    return { online: r.ok, latencyMs: r.latencyMs, code: r.code, message: r.message };
  }

  async activateOutput(d: DispositivoAcceso, s: SalidaAcceso): Promise<ResultadoSalida> {
    const t0 = Date.now();
    if (!s.gatewayDoorKey) return { ok: false, latencyMs: 0, code: "NOT_CONFIGURED", message: "La salida no tiene clave de puerta de la pasarela." };
    try {
      const { status, j } = await llamar(
        "POST",
        `/doors/${encodeURIComponent(s.gatewayDoorKey)}/open`,
        { caducaEn: Date.now() + CADUCIDAD_APERTURA_MS, solicitante: s.solicitante ?? null },
        s.idempotencyKey ?? randomUUID()
      );
      const estado = String(j.estado ?? "");
      const base = { latencyMs: Date.now() - t0, httpStatus: status, message: typeof j.mensaje === "string" ? j.mensaje : undefined };
      // Contestó algo que NO es la pasarela (un proxy delante, p. ej. Cloudflare).
      if (typeof j.estado !== "string" && typeof j.ok !== "boolean") {
        // El proxy no llegó a conectar con el origen: la orden no salió.
        if (PROXY_SIN_ORIGEN.has(status)) return { ok: false, ...base, code: "OFFLINE", message: "No se llega a la pasarela de accesos." };
        // Cualquier otra cosa (502, 504, 524…): puede haber llegado. Sin confirmar, y no se repite.
        return { ok: false, ...base, code: "TIMEOUT", message: "Respuesta inesperada entre Mobilink y la pasarela: no se sabe si la orden llegó." };
      }
      if (status === 200 && j.ok === true && estado === "impulso_confirmado") return { ok: true, ...base };
      // Se mandó y no se sabe si se ejecutó: NO se reintenta (la pasarela tampoco).
      if (estado === "desconocido") return { ok: false, ...base, code: "TIMEOUT" };
      if (estado === "error_comunicacion") return { ok: false, ...base, code: "OFFLINE" };
      if (status === 404) return { ok: false, ...base, code: "NOT_CONFIGURED", message: "La pasarela no tiene esa puerta en su registro." };
      if (status === 429) return { ok: false, ...base, code: "ERROR", message: String(j.mensaje ?? "Demasiadas órdenes seguidas a esta puerta.") };
      return { ok: false, ...base, code: "OUTPUT_FAILED" };
    } catch (e) {
      // Sin respuesta de la pasarela: puede que la orden llegara. Resultado desconocido.
      return fallo(e, t0);
    }
  }

  /** La pasarela no reescribe listas enteras a ciegas: se usa `applyPhonePlan`. */
  async syncAuthorizedPhones() {
    return { ok: false, applied: [], code: "NOT_SUPPORTED" as const, message: "Con la pasarela, los teléfonos se aplican por plan (asegurar/quitar/protegidos)." };
  }

  async getAuthorizedPhones(d: DispositivoAcceso): Promise<string[]> {
    const { status, j } = await llamar("GET", `/devices/${clave(d)}/phones`);
    if (status !== 200 || !Array.isArray(j.telefonos)) throw new ErrorDispositivo("SYNC_FAILED", String(j.mensaje ?? "La pasarela no pudo leer la lista del router."));
    return (j.telefonos as unknown[]).map((n) => sinPrefijoEs(String(n))).sort();
  }

  async applyPhonePlan(d: DispositivoAcceso, plan: PlanTelefonos): Promise<ResultadoPlan> {
    try {
      const { status, j } = await llamar("POST", `/devices/${clave(d)}/sync`, { asegurar: plan.ensure, quitar: plan.remove, protegidos: plan.protected }, randomUUID());
      const estado = String(j.estado ?? "error");
      const onDevice = Array.isArray(j.enEquipo) ? (j.enEquipo as unknown[]).map((n) => sinPrefijoEs(String(n))) : null;
      const unknown = Array.isArray(j.desconocidos) ? (j.desconocidos as unknown[]).map((n) => sinPrefijoEs(String(n))) : [];
      const state: ResultadoPlan["state"] = estado === "completado" ? "completed" : estado === "sin_cambios" ? "no_changes" : estado === "parcial" ? "partial" : "error";
      return {
        ok: status === 200 && j.ok === true,
        state,
        onDevice,
        unknown,
        operationId: typeof j.operacion === "string" ? j.operacion : null,
        code: typeof j.codigo === "string" ? j.codigo : undefined,
        message: typeof j.mensaje === "string" ? j.mensaje : undefined,
      };
    } catch (e) {
      const f = fallo(e, Date.now());
      return { ok: false, state: "error", onDevice: null, unknown: [], code: f.code, message: f.message };
    }
  }
}

function fallo(e: unknown, t0: number) {
  const err = e instanceof ErrorDispositivo ? e : new ErrorDispositivo("ERROR", "Error inesperado hablando con la pasarela de accesos.");
  return { ok: false as const, latencyMs: Date.now() - t0, code: err.code, message: err.message };
}

/**
 * Lo que dice la pasarela de sí misma: si está configurada y contesta, en qué
 * modo está (SIMULACIÓN o REAL) y qué claves tiene en su registro. Sirve para
 * que el panel no enseñe «REAL» de un dispositivo que la pasarela simula.
 * No incluye IPs, credenciales ni teléfonos (la pasarela no los da).
 */
export type InfoPasarela = {
  configured: boolean;
  reachable: boolean;
  mode: "simulacion" | "real" | null;
  devices: { key: string; name: string; model: string; protectedCount: number }[];
  doors: { key: string; name: string; device: string; pulseMs: number }[];
  message: string | null;
};

export async function infoPasarela(): Promise<InfoPasarela> {
  const vacia = { devices: [], doors: [] };
  if (!process.env.ACCESS_GATEWAY_URL || !process.env.ACCESS_GATEWAY_SECRET) {
    return { configured: false, reachable: false, mode: null, ...vacia, message: "Falta ACCESS_GATEWAY_URL o ACCESS_GATEWAY_SECRET en el servidor." };
  }
  try {
    const { status, j } = await llamar("GET", "/devices");
    if (status !== 200) return { configured: true, reachable: true, mode: null, ...vacia, message: String(j.mensaje ?? `La pasarela contestó ${status}.`) };
    const lista = (x: unknown) => (Array.isArray(x) ? (x as Record<string, unknown>[]) : []);
    return {
      configured: true,
      reachable: true,
      mode: j.modo === "real" ? "real" : j.modo === "simulacion" ? "simulacion" : null,
      devices: lista(j.dispositivos).map((d) => ({ key: String(d.clave), name: String(d.nombre ?? ""), model: String(d.modelo ?? ""), protectedCount: Number(d.protegidos ?? 0) })),
      doors: lista(j.puertas).map((p) => ({ key: String(p.clave), name: String(p.nombre ?? ""), device: String(p.dispositivo ?? ""), pulseMs: Number(p.impulsoMs ?? 0) })),
      message: null,
    };
  } catch (e) {
    const f = fallo(e, Date.now());
    return { configured: true, reachable: false, mode: null, ...vacia, message: `${f.code}: ${f.message}` };
  }
}
