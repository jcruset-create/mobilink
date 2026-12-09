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
import { clasificarErrorDeRed, clasificarRespuestaAjena, diagnosticoDeCodigo, esDeLaPasarela, type Clasificacion } from "./diagnostico.ts";
import {
  ErrorDispositivo,
  type AccessDeviceAdapter,
  type Diagnostico,
  type Entrega,
  type EstadoOrdenAnterior,
  type ModoEjecucion,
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

type Respuesta = { status: number; j: Record<string, unknown>; requestId: string };

/**
 * Error hablando con la pasarela, con su clasificación por capas. Es un
 * `ErrorDispositivo` (mismo `code`), así que quien sólo mira el código sigue
 * funcionando igual.
 */
export class ErrorPasarela extends ErrorDispositivo {
  readonly diagnosis: Diagnostico;
  readonly delivery: Entrega;
  constructor(c: Clasificacion) {
    super(c.code, c.message);
    this.diagnosis = c.diagnosis;
    this.delivery = c.delivery;
  }
}

/** Errores de red en los que la petición no llegó a salir (no hay conexión). */
export function sinConectar(e: unknown): boolean {
  return clasificarErrorDeRed(e).delivery === "no_enviada";
}

async function llamar(metodo: "GET" | "POST" | "DELETE", ruta: string, cuerpo?: unknown, idem?: string): Promise<Respuesta> {
  let d: Destino;
  try {
    d = destino();
  } catch (e) {
    const m = e instanceof Error ? e.message : "La pasarela no está configurada.";
    throw new ErrorPasarela({ code: "NOT_CONFIGURED", delivery: "no_enviada", diagnosis: { capa: "config_mobilink", certeza: "confirmada", codigo: "SIN_CONFIGURAR" }, message: m });
  }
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
    // «no enviada» sólo si es seguro que la petición NO salió. Cualquier otro
    // corte (tiempo agotado, conexión cerrada a mitad) puede haber llegado:
    // resultado desconocido, y no se reintenta.
    throw new ErrorPasarela(clasificarErrorDeRed(e));
  }
  const j = ((await r.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  // Contestó algo que NO es la pasarela (Cloudflare u otro proxy): se clasifica
  // por capas y NUNCA se interpreta como una respuesta de la pasarela (INC-03).
  if (!esDeLaPasarela(j)) throw new ErrorPasarela(clasificarRespuestaAjena(r.status));
  if (r.status === 401) {
    throw new ErrorPasarela({ code: "AUTH_FAILED", delivery: "no_enviada", diagnosis: diagnosticoDeCodigo("FIRMA_NO_VALIDA"), message: "La pasarela rechazó la firma del servidor (secreto o reloj)." });
  }
  return { status: r.status, j, requestId };
}

function clave(d: DispositivoAcceso): string {
  if (!d.gatewayKey) throw new ErrorDispositivo("NOT_CONFIGURED", "El dispositivo no tiene clave de la pasarela.");
  return encodeURIComponent(d.gatewayKey);
}

const sinPrefijoEs = (n: string) => (/^[6789]\d{8}$/.test(n) ? `+34${n}` : n);
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x) : null);
export const modoDeRespuesta = (j: Record<string, unknown>): ModoEjecucion | null => (j.modo === "real" ? "real" : j.modo === "simulacion" ? "simulacion" : null);

/**
 * Estado de una operación de apertura del registro de la pasarela → qué se
 * sabe. Sólo «impulso_confirmado» es «ejecutada»; sólo los estados en los que
 * es SEGURO que no salió impulso son «no_ejecutada». Todo lo demás, incierta.
 */
export function resultadoDeOperacion(estado: string, codigo: string | null): EstadoOrdenAnterior["resultado"] {
  if (estado === "impulso_confirmado") return "ejecutada";
  if (estado === "caducada" || estado === "limitada" || estado === "error_comunicacion") return "no_ejecutada";
  // Rechazada ANTES de mandarla (laboratorio, sin caducidad) o por el router con un 4xx: no hubo impulso.
  if (estado === "rechazada" && (codigo === "EN_LABORATORIO" || codigo === "SIN_CADUCIDAD" || /^HTTP_4\d\d$/.test(codigo ?? ""))) return "no_ejecutada";
  return "incierta";
}

export class GatewayAdapter implements AccessDeviceAdapter {
  async testConnection(d: DispositivoAcceso): Promise<ResultadoConexion> {
    const t0 = Date.now();
    try {
      const { status, j } = await llamar("GET", `/devices/${clave(d)}/status`);
      // Es JSON de la propia pasarela (llamar lo garantiza): aquí sí es «no está en su registro».
      if (status === 404) return { ok: false, latencyMs: Date.now() - t0, code: "NOT_CONFIGURED", message: "La pasarela no tiene ese dispositivo en su registro.", diagnosis: diagnosticoDeCodigo("NO_EXISTE") };
      if (status !== 200) return { ok: false, latencyMs: Date.now() - t0, code: "ERROR", message: String(j.mensaje ?? `La pasarela contestó ${status}.`), diagnosis: diagnosticoDeCodigo(j.codigo, "pasarela") };
      // La pasarela contesta y dice que el ROUTER no: ahora sí es el router (o la VPN).
      if (j.online !== true) return { ok: false, latencyMs: Date.now() - t0, code: "OFFLINE", message: String(j.mensaje ?? "El router no contesta a la pasarela."), diagnosis: diagnosticoDeCodigo(j.codigo, "vpn_rms") };
      return { ok: true, latencyMs: Date.now() - t0 };
    } catch (e) {
      return fallo(e, t0);
    }
  }

  async getStatus(d: DispositivoAcceso) {
    const r = await this.testConnection(d);
    return { online: r.ok, latencyMs: r.latencyMs, code: r.code, message: r.message, diagnosis: r.diagnosis };
  }

  async activateOutput(d: DispositivoAcceso, s: SalidaAcceso): Promise<ResultadoSalida> {
    const t0 = Date.now();
    if (!s.gatewayDoorKey) {
      return { ok: false, latencyMs: 0, code: "NOT_CONFIGURED", delivery: "no_enviada", message: "La salida no tiene clave de puerta de la pasarela.", diagnosis: { capa: "config_mobilink", certeza: "confirmada", codigo: "SIN_CLAVE_PUERTA" } };
    }
    try {
      const { status, j, requestId } = await llamar(
        "POST",
        `/doors/${encodeURIComponent(s.gatewayDoorKey)}/open`,
        { caducaEn: Date.now() + CADUCIDAD_APERTURA_MS, solicitante: s.solicitante ?? null },
        s.idempotencyKey ?? randomUUID()
      );
      const estado = String(j.estado ?? "");
      const tiempos = (j.tiempos ?? null) as { conexionReutilizada?: unknown } | null;
      const base = {
        latencyMs: Date.now() - t0,
        httpStatus: status,
        message: typeof j.mensaje === "string" ? j.mensaje : undefined,
        // El modo lo dice QUIEN EJECUTÓ la orden, en su respuesta (INC-01).
        mode: modoDeRespuesta(j),
        requestId,
        operationId: typeof j.operacion === "string" ? j.operacion : null,
        gatewayMs: num(j.enPasarelaMs),
        routerMs: num(j.latenciaMs),
        sessionReused: typeof tiempos?.conexionReutilizada === "boolean" ? tiempos.conexionReutilizada : null,
      };
      if (status === 200 && j.ok === true && estado === "impulso_confirmado") return { ok: true, ...base, delivery: "enviada" };
      // Se mandó y no se sabe si se ejecutó: NO se reintenta (la pasarela tampoco).
      if (estado === "desconocido") return { ok: false, ...base, code: "TIMEOUT", delivery: "desconocida", diagnosis: diagnosticoDeCodigo(j.codigo ?? "SIN_CONFIRMAR", "apertura_incierta") };
      // La orden no llegó a salir hacia el router.
      if (estado === "error_comunicacion") return { ok: false, ...base, code: "OFFLINE", delivery: "no_enviada", diagnosis: diagnosticoDeCodigo(j.codigo, "vpn_rms") };
      if (status === 404) return { ok: false, ...base, code: "NOT_CONFIGURED", delivery: "no_enviada", message: "La pasarela no tiene esa puerta en su registro.", diagnosis: diagnosticoDeCodigo("NO_EXISTE") };
      // La misma clave sigue en curso en la pasarela: no se sabe todavía; no se manda otra.
      if (status === 409) return { ok: false, ...base, code: "TIMEOUT", delivery: "desconocida", diagnosis: { capa: "apertura_incierta", certeza: "confirmada", codigo: String(j.codigo ?? "EN_CURSO") } };
      if (status === 429) return { ok: false, ...base, code: "ERROR", delivery: "no_enviada", message: String(j.mensaje ?? "Demasiadas órdenes seguidas a esta puerta."), diagnosis: { capa: "pasarela", certeza: "confirmada", codigo: String(j.codigo ?? "DEMASIADO_SEGUIDO") } };
      if (status === 410) return { ok: false, ...base, code: "ERROR", delivery: "no_enviada", diagnosis: { capa: "tiempo_agotado", certeza: "confirmada", codigo: "CADUCADA" } };
      // Rechazada por el router (llegó) o por la pasarela antes de mandarla (423 laboratorio, 422…).
      return { ok: false, ...base, code: "OUTPUT_FAILED", delivery: estado === "rechazada" && status !== 423 ? "enviada" : "no_enviada", diagnosis: diagnosticoDeCodigo(j.codigo, "api_rutos") };
    } catch (e) {
      // Sin respuesta de la pasarela: si pudo llegar, resultado desconocido (TIMEOUT), nunca se repite.
      const f = fallo(e, t0);
      return f.delivery === "desconocida" ? { ...f, code: "TIMEOUT" } : f;
    }
  }

  /**
   * Qué hizo la pasarela con una orden anterior (la buscamos por el id del
   * evento, que va como `solicitante.id` y como Idempotency-Key). Sólo lectura:
   * `GET /operations`, nunca un POST (eso podría ejecutarla si no le llegó).
   */
  async consultarApertura(_d: DispositivoAcceso, q: { doorKey: string | null | undefined; idempotencyKey: string }): Promise<EstadoOrdenAnterior> {
    if (!q.doorKey) return { resultado: "no_encontrada" };
    const { status, j } = await llamar("GET", `/operations?tipo=apertura&puerta=${encodeURIComponent(q.doorKey)}&limite=200`);
    if (status !== 200 || !Array.isArray(j.operaciones)) return { resultado: "incierta", codigo: String(j.codigo ?? `HTTP_${status}`) };
    const op = (j.operaciones as Record<string, unknown>[]).find((o) => (o?.solicitante as { id?: unknown } | null | undefined)?.id === q.idempotencyKey);
    if (!op) return { resultado: "no_encontrada" };
    const codigo = typeof op.codigo === "string" ? op.codigo : null;
    return {
      resultado: resultadoDeOperacion(String(op.estado ?? ""), codigo),
      operationId: typeof op.id === "string" ? op.id : null,
      codigo,
      mode: modoDeRespuesta(op),
    };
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
  const latencyMs = Date.now() - t0;
  if (e instanceof ErrorPasarela) return { ok: false as const, latencyMs, code: e.code, message: e.message, diagnosis: e.diagnosis, delivery: e.delivery };
  if (e instanceof ErrorDispositivo) {
    return { ok: false as const, latencyMs, code: e.code, message: e.message, delivery: "no_enviada" as Entrega, diagnosis: { capa: e.code === "NOT_CONFIGURED" ? ("config_mobilink" as const) : ("desconocida" as const), certeza: "probable" as const, codigo: e.code } };
  }
  return { ok: false as const, latencyMs, code: "ERROR" as const, message: "Error inesperado hablando con la pasarela de accesos.", delivery: "desconocida" as Entrega, diagnosis: { capa: "desconocida" as const, certeza: "probable" as const, codigo: "INESPERADO" } };
}

/**
 * Estado del REGISTRO de la pasarela tal y como se ha podido consultar (INC-03):
 *   consultado          la pasarela contestó con su registro (presente/ausente es fiable)
 *   inalcanzable        no se llegó a la pasarela (red, túnel, servicio parado…)
 *   error_autenticacion Cloudflare Access o la firma HMAC rechazaron al servidor
 *   error_servidor      la pasarela contestó con un error
 *   sin_configurar      faltan las variables en el servidor de Mobilink
 *   desconocido         cualquier otra cosa
 * Un fallo de comunicación NUNCA se convierte en una lista vacía: se devuelve
 * el último registro bueno, marcado como ANTIGUO (`stale`).
 */
export type EstadoRegistro = "consultado" | "inalcanzable" | "error_autenticacion" | "error_servidor" | "sin_configurar" | "desconocido";

/**
 * Lo que dice la pasarela de sí misma: si está configurada y contesta, en qué
 * modo está (SIMULACIÓN o REAL) y qué claves tiene en su registro. Sirve para
 * que el panel no enseñe «REAL» de un dispositivo que la pasarela simula.
 * No incluye IPs, credenciales ni teléfonos (la pasarela no los da).
 */
export type InfoPasarela = {
  configured: boolean;
  /** Sólo true si contestó LA PASARELA (su JSON), no un proxy delante. */
  reachable: boolean;
  mode: "simulacion" | "real" | null;
  registry: EstadoRegistro;
  /** true = `devices`/`doors` son del último registro bueno, no de ahora. */
  stale: boolean;
  checkedAt: string;
  lastGoodAt: string | null;
  diagnosis: Diagnostico | null;
  devices: { key: string; name: string; model: string; protectedCount: number; stage: "laboratorio" | "produccion" | null }[];
  doors: { key: string; name: string; device: string; pulseMs: number }[];
  message: string | null;
};

type Registro = Pick<InfoPasarela, "mode" | "devices" | "doors">;
let ultimoBueno: { registro: Registro; en: string } | null = null;
/** Sólo para las pruebas. */
export function olvidarRegistroPasarela() {
  ultimoBueno = null;
}

export async function infoPasarela(): Promise<InfoPasarela> {
  const ahora = new Date().toISOString();
  const conAntiguo = (registry: EstadoRegistro, message: string, diagnosis: Diagnostico | null, configured = true): InfoPasarela => ({
    configured,
    reachable: false,
    registry,
    stale: !!ultimoBueno,
    checkedAt: ahora,
    lastGoodAt: ultimoBueno?.en ?? null,
    diagnosis,
    mode: ultimoBueno?.registro.mode ?? null,
    devices: ultimoBueno?.registro.devices ?? [],
    doors: ultimoBueno?.registro.doors ?? [],
    message,
  });
  if (!process.env.ACCESS_GATEWAY_URL || !process.env.ACCESS_GATEWAY_SECRET) {
    return { ...conAntiguo("sin_configurar", "Falta ACCESS_GATEWAY_URL o ACCESS_GATEWAY_SECRET en el servidor.", { capa: "config_mobilink", certeza: "confirmada", codigo: "SIN_CONFIGURAR" }, false), stale: false, devices: [], doors: [], mode: null, lastGoodAt: null };
  }
  try {
    const { status, j } = await llamar("GET", "/devices");
    if (status !== 200 || !Array.isArray(j.dispositivos)) {
      return { ...conAntiguo("error_servidor", String(j.mensaje ?? `La pasarela contestó ${status}.`), diagnosticoDeCodigo(j.codigo, "pasarela")), reachable: true };
    }
    const lista = (x: unknown) => (Array.isArray(x) ? (x as Record<string, unknown>[]) : []);
    const registro: Registro = {
      mode: modoDeRespuesta(j),
      devices: lista(j.dispositivos).map((d) => ({
        key: String(d.clave),
        name: String(d.nombre ?? ""),
        model: String(d.modelo ?? ""),
        protectedCount: Number(d.protegidos ?? 0),
        stage: d.etapa === "produccion" ? "produccion" : d.etapa === "laboratorio" ? "laboratorio" : null,
      })),
      doors: lista(j.puertas).map((p) => ({ key: String(p.clave), name: String(p.nombre ?? ""), device: String(p.dispositivo ?? ""), pulseMs: Number(p.impulsoMs ?? 0) })),
    };
    ultimoBueno = { registro, en: ahora };
    return { configured: true, reachable: true, registry: "consultado", stale: false, checkedAt: ahora, lastGoodAt: ahora, diagnosis: null, ...registro, message: null };
  } catch (e) {
    const f = fallo(e, Date.now());
    const registry: EstadoRegistro = f.code === "AUTH_FAILED" ? "error_autenticacion" : f.code === "OFFLINE" || f.code === "TIMEOUT" ? "inalcanzable" : f.code === "NOT_CONFIGURED" ? "sin_configurar" : "desconocido";
    return conAntiguo(registry, `${f.code}: ${f.message}`, f.diagnosis ?? null);
  }
}
