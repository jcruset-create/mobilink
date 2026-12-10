/**
 * Adaptador Teltonika RUT241 (RutOS 7.x). Todo lo que se habla con el router
 * pasa por aquí: si Teltonika cambia un endpoint, se cambia este fichero.
 *
 * COMPROBADO en «Mobilink - Puerta 01» (RUT2M_R_00.07.24.5), por la VPN:
 *
 *   REST     POST /api/login {username,password} → data.token (Bearer)
 *            POST /api/io/dout1/actions/change_state {"data":{"value":"1","time":"2000"}}
 *              → success, value 1, «State will be changed back after 2000ms»;
 *              el propio router vuelve a 0 al cabo de `time` MILISEGUNDOS.
 *            GET  /api/io/dout1/status → value 0 (reposo) / 1 (activada)
 *   JSON-RPC POST /ubus  session.login → result[1].ubus_rpc_session
 *            uci.get / uci.set / uci.commit (config user_groups, sección 1,
 *              grupo «Puerta», campo `tel`) y file.exec reload_config
 *
 * La SECCIÓN del grupo no tiene por qué ser «1» en todos los routers: con
 * `grupo.seccion: "auto"` se busca por el NOMBRE del grupo (tiene que haber
 * exactamente uno) y se vuelve a comprobar el nombre en cada lectura.
 *
 * Reglas:
 *   · la apertura es UNA orden con el impulso temporizado en el router; no hay
 *     segunda petición para apagar;
 *   · nunca se reintenta una apertura si no se sabe si la primera llegó. Sólo
 *     un 401 (el router la rechazó sin ejecutarla) se repite una vez con
 *     sesión nueva;
 *   · las operaciones de teléfonos van en fila por dispositivo (cerrojo), leen
 *     el estado real antes y después, y no dan nada por bueno sin releerlo;
 *   · `file.exec` sólo con el comando fijo `reload_config`: no se expone.
 *
 * Estado de la salida ≠ estado de la puerta: `value 1` dice que el router
 * activó la salida, no que la puerta se abriera. Eso sólo lo dirá un sensor
 * (p. ej. en din1), cuando lo haya.
 */

import { ErrorTransporte, peticion, type DestinoTls, type Respuesta } from "./transporte.ts";
import { calcularLista, canonico, cumplePlan, enmascarar, type ListaCalculada, type OpcionesFormato, type PlanTelefonos } from "./telefonos.ts";

export type GrupoTelefonos = {
  config: string;
  /** Identificador de la sección uci, o «auto» para buscarla por el nombre del grupo. */
  seccion: string;
  nombre: string;
  campo: string;
};

/** Identificador de sección uci aceptable (nombre o «cfgXXXXXX» anónima). */
export const SECCION_VALIDA = /^[A-Za-z0-9_]{1,64}$/;

export type ConfigRut241 = DestinoTls & {
  id: string;
  nombre: string;
  /** Salida digital: «dout1». */
  salida: string;
  grupo: GrupoTelefonos;
  formato: OpcionesFormato;
  /** Cómo se deja una lista sin ningún número: no todos los firmwares aceptan `tel: []`. */
  listaVacia: "borrar_opcion" | "lista_vacia";
  tiempoMs?: number;
  credenciales: () => { usuario: string; contrasena: string };
};

/** Lo que pasó con una apertura, sin adornos. */
export type EstadoApertura =
  /** El router aceptó la orden y devolvió la salida activada. */
  | "impulso_confirmado"
  /** El router contestó que no (no se ejecutó). */
  | "rechazada"
  /** No se llegó a mandar la orden (sin conexión, sesión imposible…). Seguro: no se ejecutó. */
  | "error_comunicacion"
  /** Se mandó y no hubo respuesta: puede haberse ejecutado o no. NO se reintenta. */
  | "desconocido";

/** Dónde se va el tiempo de una apertura (para medir la latencia real). */
export type TiemposApertura = { sesionMs: number; ordenMs: number | null; conexionReutilizada: boolean | null; sesionNueva: boolean };

export type ResultadoApertura = { estado: EstadoApertura; latenciaMs: number; codigo?: string; mensaje: string; valorSalida?: number | null; tiempos?: TiemposApertura };

export type ResultadoEstado = { online: boolean; latenciaMs: number; valorSalida: number | null; codigo?: string; mensaje?: string; conexionReutilizada?: boolean | null };

export type PasoTelefonos = { paso: "leer" | "set" | "delete" | "commit" | "revert" | "reload" | "releer"; ok: boolean; detalle?: string };

export type ResultadoTelefonos = {
  ok: boolean;
  /** completado | sin_cambios | error | parcial (guardado pero sin aplicar o sin poder comprobar) */
  estado: "completado" | "sin_cambios" | "error" | "parcial";
  antes: string[];
  despues: string[] | null;
  calculo: ListaCalculada | null;
  pasos: PasoTelefonos[];
  codigo?: string;
  mensaje?: string;
};

export type CodigoRouter = "AUTENTICACION" | "GRUPO_NO_COINCIDE" | "RESPUESTA_NO_VALIDA" | "UCI" | "CONFIGURACION";

export class ErrorRouter extends Error {
  readonly codigo: CodigoRouter;
  constructor(codigo: CodigoRouter, mensaje: string) {
    super(mensaje);
    this.name = "ErrorRouter";
    this.codigo = codigo;
  }
}

const SESION_VACIA = "00000000000000000000000000000000";
const MARGEN_MS = 30_000;

// ── Cerrojo por dispositivo ─────────────────────────────────────────────────
const colas = new Map<string, Promise<unknown>>();
/** Una operación de teléfonos detrás de otra, por dispositivo: dos cambios a la vez no se pisan. */
export async function enFila<T>(clave: string, f: () => Promise<T>): Promise<T> {
  const anterior = colas.get(clave) ?? Promise.resolve();
  const actual = anterior.catch(() => undefined).then(f);
  colas.set(clave, actual);
  try {
    return await actual;
  } finally {
    if (colas.get(clave) === actual) colas.delete(clave);
  }
}

export class Rut241 {
  private token: { valor: string; caduca: number } | null = null;
  private sesionUbus: { valor: string; caduca: number } | null = null;
  /** Sección encontrada con «auto» (se olvida si deja de coincidir el nombre). */
  private seccionHallada: string | null = null;
  readonly cfg: ConfigRut241;
  constructor(cfg: ConfigRut241) {
    this.cfg = cfg;
  }

  private get tiempo() {
    return this.cfg.tiempoMs ?? 8_000;
  }

  // ── REST ─────────────────────────────────────────────────────────────────
  private async loginRest(forzar = false): Promise<string> {
    if (!forzar && this.token && this.token.caduca > Date.now()) return this.token.valor;
    const c = this.cfg.credenciales();
    const r = await peticion(this.cfg, "POST", "/api/login", { username: c.usuario, password: c.contrasena }, {}, this.tiempo);
    const j = r.json as { success?: boolean; data?: { token?: string; expires?: number } } | null;
    if (r.status === 401 || r.status === 403 || !j?.success || !j.data?.token) {
      this.token = null;
      throw new ErrorRouter("AUTENTICACION", `El router rechazó el inicio de sesión REST (HTTP ${r.status}).`);
    }
    const segundos = typeof j.data.expires === "number" && j.data.expires > 0 ? j.data.expires : 299;
    this.token = { valor: j.data.token, caduca: Date.now() + segundos * 1000 - MARGEN_MS };
    return j.data.token;
  }

  private async rest(metodo: "GET" | "POST", ruta: string, cuerpo?: unknown): Promise<Respuesta> {
    const t = await this.loginRest();
    const r = await peticion(this.cfg, metodo, ruta, cuerpo, { Authorization: `Bearer ${t}` }, this.tiempo);
    if (r.status !== 401) return r;
    // Token caducado o anulado: el router NO ejecutó nada. Una vez, con sesión nueva.
    const t2 = await this.loginRest(true);
    return peticion(this.cfg, metodo, ruta, cuerpo, { Authorization: `Bearer ${t2}` }, this.tiempo);
  }

  private rutaSalida(salida = this.cfg.salida) {
    if (!/^dout\d{1,2}$/.test(salida)) throw new ErrorRouter("CONFIGURACION", "La salida configurada no es una salida digital (doutN).");
    return `/api/io/${salida}`;
  }

  async estado(salida = this.cfg.salida): Promise<ResultadoEstado> {
    const t0 = Date.now();
    try {
      const r = await this.rest("GET", `${this.rutaSalida(salida)}/status`);
      if (r.status >= 300) return { online: true, latenciaMs: Date.now() - t0, valorSalida: null, codigo: "HTTP", mensaje: `HTTP ${r.status} al consultar la salida`, conexionReutilizada: r.reutilizada ?? null };
      return { online: true, latenciaMs: Date.now() - t0, valorSalida: valorDe(r.json), conexionReutilizada: r.reutilizada ?? null };
    } catch (e) {
      const f = describir(e);
      // Cualquier fallo de transporte (sin conexión, sin respuesta, certificado, destino no permitido) = no conectado.
      return { online: !(e instanceof ErrorTransporte), latenciaMs: Date.now() - t0, valorSalida: null, codigo: f.codigo, mensaje: f.mensaje };
    }
  }

  /**
   * Abre: UNA orden con el impulso temporizado en el router. La duración la
   * pone la configuración de la pasarela, no quien pide abrir.
   */
  async abrir(pulsoMs: number, salida = this.cfg.salida): Promise<ResultadoApertura> {
    const t0 = Date.now();
    let ruta: string;
    try {
      ruta = `${this.rutaSalida(salida)}/actions/change_state`;
    } catch (e) {
      return { estado: "error_comunicacion", latenciaMs: 0, ...describir(e) };
    }
    if (!Number.isInteger(pulsoMs) || pulsoMs < 500 || pulsoMs > 10_000) {
      return { estado: "error_comunicacion", latenciaMs: 0, codigo: "CONFIGURACION", mensaje: "Duración de impulso fuera de rango (500–10 000 ms)." };
    }
    const cuerpo = { data: { value: "1", time: String(pulsoMs) } };
    const tiempos: TiemposApertura = { sesionMs: 0, ordenMs: null, conexionReutilizada: null, sesionNueva: false };
    const noSalio = (e: unknown): ResultadoApertura => ({ estado: "error_comunicacion", latenciaMs: Date.now() - t0, tiempos, ...describir(e) });
    // La sesión va aparte: si falla, la orden de abrir no ha salido.
    const sesion = async (forzar: boolean): Promise<string> => {
      const ts = Date.now();
      const hay = !forzar && this.token !== null && this.token.caduca > Date.now();
      try {
        return await this.loginRest(forzar);
      } finally {
        tiempos.sesionMs += Date.now() - ts;
        if (!hay) tiempos.sesionNueva = true;
      }
    };
    let token: string;
    try {
      token = await sesion(false);
    } catch (e) {
      return noSalio(e);
    }
    const enviar = async (t: string): Promise<Respuesta | ResultadoApertura> => {
      try {
        const r = await peticion(this.cfg, "POST", ruta, cuerpo, { Authorization: `Bearer ${t}` }, this.tiempo);
        tiempos.ordenMs = r.duracionMs;
        tiempos.conexionReutilizada = r.reutilizada;
        return r;
      } catch (e) {
        // Mandada y sin respuesta: puede haberse abierto. No se repite.
        if (e instanceof ErrorTransporte && e.enviada) return { estado: "desconocido", latenciaMs: Date.now() - t0, tiempos, ...describir(e) };
        return noSalio(e);
      }
    };
    let r = await enviar(token);
    if ("estado" in r) return r;
    if (r.status === 401) {
      // Token caducado: el router la rechazó SIN ejecutarla. Una vez, con sesión nueva.
      try {
        token = await sesion(true);
      } catch (e) {
        return noSalio(e);
      }
      r = await enviar(token);
      if ("estado" in r) return r;
    }
    const j = r.json as { success?: boolean } | null;
    const valor = valorDe(r.json);
    if (r.status < 300 && j?.success === true && valor === 1) {
      return { estado: "impulso_confirmado", latenciaMs: Date.now() - t0, valorSalida: 1, tiempos, mensaje: `Salida activada; el router la devuelve a reposo en ${pulsoMs} ms.` };
    }
    if (r.status < 300 && j?.success === true) {
      // Aceptada, pero sin confirmar el valor: no se afirma que se abriera.
      return { estado: "desconocido", latenciaMs: Date.now() - t0, valorSalida: valor, tiempos, codigo: "SIN_CONFIRMAR", mensaje: "El router aceptó la orden pero no confirmó la salida activada." };
    }
    return { estado: "rechazada", latenciaMs: Date.now() - t0, valorSalida: valor, tiempos, codigo: `HTTP_${r.status}`, mensaje: `El router rechazó la orden (HTTP ${r.status}).` };
  }

  // ── JSON-RPC (ubus) ──────────────────────────────────────────────────────
  private async loginUbus(forzar = false): Promise<string> {
    if (!forzar && this.sesionUbus && this.sesionUbus.caduca > Date.now()) return this.sesionUbus.valor;
    const c = this.cfg.credenciales();
    const r = await peticion(
      this.cfg,
      "POST",
      "/ubus",
      { jsonrpc: "2.0", id: 1, method: "call", params: [SESION_VACIA, "session", "login", { username: c.usuario, password: c.contrasena }] },
      {},
      this.tiempo
    );
    const res = (r.json as { result?: [number, { ubus_rpc_session?: string; expires?: number }?] } | null)?.result;
    if (!res || res[0] !== 0 || !res[1]?.ubus_rpc_session) {
      this.sesionUbus = null;
      throw new ErrorRouter("AUTENTICACION", "El router rechazó el inicio de sesión JSON-RPC.");
    }
    const segundos = typeof res[1].expires === "number" && res[1].expires > 0 ? res[1].expires : 300;
    this.sesionUbus = { valor: res[1].ubus_rpc_session, caduca: Date.now() + segundos * 1000 - MARGEN_MS };
    return res[1].ubus_rpc_session;
  }

  /**
   * Llamada ubus. Una sesión antigua da «Access denied» (-32002) o permiso
   * denegado (6): se renueva UNA vez. Todas las llamadas que se hacen aquí son
   * repetibles sin efecto doble (leer, fijar la lista completa, guardar, recargar).
   */
  private async ubus(objeto: string, metodo: string, args: Record<string, unknown>): Promise<unknown[]> {
    const llamar = async (sesion: string) => {
      const r = await peticion(this.cfg, "POST", "/ubus", { jsonrpc: "2.0", id: Date.now() % 100000, method: "call", params: [sesion, objeto, metodo, args] }, {}, this.tiempo);
      const j = r.json as { result?: unknown[]; error?: { code?: number } } | null;
      const denegado = j?.error?.code === -32002 || (Array.isArray(j?.result) && j.result[0] === 6);
      return { j, denegado };
    };
    let { j, denegado } = await llamar(await this.loginUbus());
    if (denegado) ({ j, denegado } = await llamar(await this.loginUbus(true)));
    if (denegado) throw new ErrorRouter("AUTENTICACION", `Sin permiso para ${objeto}.${metodo} en el router.`);
    if (!Array.isArray(j?.result)) throw new ErrorRouter("RESPUESTA_NO_VALIDA", `Respuesta no válida de ${objeto}.${metodo}.`);
    return j.result;
  }

  /**
   * Sección del grupo. Fija si el registro la da; con «auto», la única sección
   * de `config` cuyo `name` es el del grupo. Cero o varias: no se toca nada.
   */
  private async seccion(): Promise<string> {
    const { config, seccion, nombre } = this.cfg.grupo;
    if (seccion !== "auto") {
      if (!SECCION_VALIDA.test(seccion)) throw new ErrorRouter("CONFIGURACION", "Sección uci no válida en el registro.");
      return seccion;
    }
    if (this.seccionHallada) return this.seccionHallada;
    const res = await this.ubus("uci", "get", { config });
    if (res[0] !== 0) throw new ErrorRouter("UCI", `No se pudo leer ${config} (código ${String(res[0])}).`);
    const todas = (res[1] as { values?: Record<string, unknown> } | undefined)?.values ?? {};
    const coinciden = Object.entries(todas)
      .filter(([, v]) => v !== null && typeof v === "object" && String((v as Record<string, unknown>).name ?? "") === nombre)
      .map(([k, v]) => String((v as Record<string, unknown>)[".name"] ?? k));
    if (coinciden.length === 0) throw new ErrorRouter("GRUPO_NO_COINCIDE", `No hay ningún grupo «${nombre}» en ${config}: no se toca nada.`);
    if (coinciden.length > 1) throw new ErrorRouter("GRUPO_NO_COINCIDE", `Hay ${coinciden.length} grupos «${nombre}» en ${config}: indica la sección en el registro; no se toca nada.`);
    const hallada = coinciden[0]!;
    if (!SECCION_VALIDA.test(hallada)) throw new ErrorRouter("RESPUESTA_NO_VALIDA", "El router devolvió un identificador de sección no válido.");
    this.seccionHallada = hallada;
    return hallada;
  }

  /** Lee el grupo y comprueba que es el de la puerta correcta antes de devolver nada. */
  private async leerGrupo(): Promise<{ seccion: string; tel: string[] }> {
    const { config, nombre, campo } = this.cfg.grupo;
    const seccion = await this.seccion();
    const res = await this.ubus("uci", "get", { config, section: seccion });
    if (res[0] !== 0) {
      this.seccionHallada = null;
      throw new ErrorRouter("UCI", `No se pudo leer ${config}.${seccion} (código ${String(res[0])}).`);
    }
    const valores = (res[1] as { values?: Record<string, unknown> } | undefined)?.values ?? {};
    if (String(valores.name ?? "") !== nombre) {
      // Con «auto», la próxima vez se vuelve a buscar (alguien reordenó los grupos).
      this.seccionHallada = null;
      throw new ErrorRouter("GRUPO_NO_COINCIDE", `La sección ${config}.${seccion} no es el grupo «${nombre}»: no se toca nada.`);
    }
    const tel = valores[campo];
    if (tel === undefined || tel === null || tel === "") return { seccion, tel: [] };
    return { seccion, tel: (Array.isArray(tel) ? tel : [tel]).map((n) => canonico(String(n))) };
  }

  async telefonos(): Promise<string[]> {
    return enFila(this.cfg.id, async () => (await this.leerGrupo()).tel);
  }

  /**
   * Deja el grupo según el plan: lee lo que hay, cambia sólo lo afectado,
   * guarda, aplica y vuelve a leer. Sólo es «completado» si lo releído cumple.
   */
  async aplicarTelefonos(plan: PlanTelefonos): Promise<ResultadoTelefonos> {
    return enFila(this.cfg.id, async () => {
      const pasos: PasoTelefonos[] = [];
      const { config, campo } = this.cfg.grupo;
      let antes: string[] = [];
      let calculo: ListaCalculada | null = null;
      let guardado = false;
      try {
        // Se escribe en la MISMA sección que se acaba de leer y comprobar.
        const leido = await this.leerGrupo();
        const seccion = leido.seccion;
        antes = leido.tel;
        pasos.push({ paso: "leer", ok: true, detalle: `${antes.length} números` });
        calculo = calcularLista(antes, plan);
        if (!calculo.cambia) {
          const c = cumplePlan(antes, plan);
          return { ok: c.ok, estado: c.ok ? "sin_cambios" : "error", antes, despues: antes, calculo, pasos, ...(c.ok ? {} : { codigo: "NO_CUMPLE", mensaje: "La lista no cumple el plan y no hay nada que cambiar." }) };
        }
        // 1. Escribir (o borrar el campo si queda vacía y el firmware no admite []).
        if (calculo.final.length === 0 && this.cfg.listaVacia === "borrar_opcion") {
          const r = await this.ubus("uci", "delete", { config, section: seccion, option: campo });
          pasos.push({ paso: "delete", ok: r[0] === 0 });
          if (r[0] !== 0) throw new ErrorRouter("UCI", `uci delete devolvió ${String(r[0])}.`);
        } else {
          const r = await this.ubus("uci", "set", { config, section: seccion, values: { [campo]: calculo.final } });
          pasos.push({ paso: "set", ok: r[0] === 0 });
          if (r[0] !== 0) throw new ErrorRouter("UCI", `uci set devolvió ${String(r[0])}.`);
        }
        // 2. Guardar. Si falla, se deshace lo escrito para no dejarlo a medias.
        const c = await this.ubus("uci", "commit", { config });
        pasos.push({ paso: "commit", ok: c[0] === 0 });
        if (c[0] !== 0) {
          const rv = await this.ubus("uci", "revert", { config }).catch(() => [1]);
          pasos.push({ paso: "revert", ok: rv[0] === 0 });
          throw new ErrorRouter("UCI", `uci commit devolvió ${String(c[0])}; cambios descartados.`);
        }
        guardado = true;
        // 3. Aplicar (comando fijo; nunca otro). Un reintento si falla.
        let aplicado = await this.recargar();
        pasos.push({ paso: "reload", ok: aplicado });
        if (!aplicado) {
          aplicado = await this.recargar();
          pasos.push({ paso: "reload", ok: aplicado, detalle: "segundo intento" });
        }
        // 4. Releer y comprobar.
        const despues = (await this.leerGrupo()).tel;
        const cumple = cumplePlan(despues, plan);
        pasos.push({ paso: "releer", ok: cumple.ok, detalle: cumple.ok ? `${despues.length} números` : `faltan ${cumple.faltan.map(enmascarar).join(",")} sobran ${cumple.sobran.map(enmascarar).join(",")}` });
        if (!aplicado) return { ok: false, estado: "parcial", antes, despues, calculo, pasos, codigo: "SIN_APLICAR", mensaje: "La lista se guardó pero el router no confirmó que la aplicara." };
        if (!cumple.ok) return { ok: false, estado: "parcial", antes, despues, calculo, pasos, codigo: "NO_CUMPLE", mensaje: "Lo releído en el router no coincide con lo pedido." };
        return { ok: true, estado: "completado", antes, despues, calculo, pasos };
      } catch (e) {
        const f = describir(e);
        return { ok: false, estado: guardado ? "parcial" : "error", antes, despues: null, calculo, pasos, codigo: f.codigo, mensaje: f.mensaje };
      }
    });
  }

  private async recargar(): Promise<boolean> {
    try {
      const r = await this.ubus("file", "exec", { command: "reload_config" });
      const codigo = (r[1] as { code?: number } | undefined)?.code;
      return r[0] === 0 && (codigo === undefined || codigo === 0);
    } catch {
      return false;
    }
  }
}

/** `value` de la salida, venga como objeto o como primer elemento de una lista. */
function valorDe(json: unknown): number | null {
  const d = (json as { data?: unknown } | null)?.data;
  const v = Array.isArray(d) ? (d[0] as { value?: unknown } | undefined)?.value : (d as { value?: unknown } | undefined)?.value;
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function describir(e: unknown): { codigo: string; mensaje: string } {
  if (e instanceof ErrorTransporte || e instanceof ErrorRouter) return { codigo: e.codigo, mensaje: e.message };
  return { codigo: "ERROR", mensaje: "Error inesperado hablando con el router." };
}
