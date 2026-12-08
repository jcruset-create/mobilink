/**
 * SIMULADOR del RUT241: un servidor HTTPS que contesta como el router en las
 * rutas comprobadas (REST /api/login, /api/io/doutN/…; JSON-RPC /ubus con
 * session.login, uci.get/set/delete/commit/revert y file.exec reload_config).
 *
 * Sirve para dos cosas:
 *   · las pruebas automáticas: el adaptador REAL habla con él por HTTPS con el
 *     certificado fijado, igual que hablará con el router;
 *   · el modo SIMULACIÓN de la pasarela mientras no hay VPS: nada sale hacia
 *     un equipo físico.
 *
 * Lo que imita (y sólo eso, sin inventar):
 *   · token REST y sesión ubus con caducidad (configurable, corta en pruebas);
 *   · la salida vuelve SOLA a 0 al cabo de `time` milisegundos;
 *   · `uci set` deja el cambio pendiente hasta `commit`; `revert` lo descarta;
 *     `reload_config` aplica lo guardado;
 *   · el grupo `user_groups` sección «1» (configurable: otro router puede
 *     tenerla con otro identificador), nombre «Puerta», campo `tel`, y otros
 *     grupos al lado (`otrosGrupos`) que nunca se deben tocar;
 *   · `uci get` sin sección devuelve todas las secciones de la config.
 *
 * Fallos inyectables (`fallos`): sin conexión, sin respuesta a la apertura,
 * login rechazado, set/commit/reload que fallan, lista vacía no admitida,
 * otro nombre de grupo. Registra cada llamada recibida para las pruebas.
 */

import https from "node:https";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";

export type FallosSimulador = {
  /** Corta toda conexión (router apagado o sin VPN). */
  sinConexion?: boolean;
  /** La apertura se recibe y se ejecuta, pero no se contesta (resultado desconocido). */
  aperturaSinRespuesta?: boolean;
  /** La apertura se recibe y el router la rechaza. */
  aperturaRechazada?: boolean;
  loginRechazado?: boolean;
  setFalla?: boolean;
  commitFalla?: boolean;
  reloadFalla?: boolean;
  /** Este firmware no admite `tel: []`. */
  listaVaciaNoAdmitida?: boolean;
};

export type OpcionesSimulador = {
  clave: string;
  certificado: string;
  usuario: string;
  contrasena: string;
  telefonos?: string[];
  nombreGrupo?: string;
  /** Identificador de la sección del grupo (por defecto «1»). */
  seccion?: string;
  /** Otros grupos de `user_groups`, por sección: no se deben tocar nunca. */
  otrosGrupos?: Record<string, { name: string; tel?: string[] }>;
  /** Duración de un token REST, en ms (299 s en el router). */
  duracionTokenMs?: number;
  /** Duración de una sesión ubus, en ms (300 s en el router). */
  duracionSesionMs?: number;
  host?: string;
  puerto?: number;
};

export type LlamadaRecibida = { ruta: string; metodo: string; operacion: string; cuerpo: unknown; en: number };

export class Rut241Simulado {
  readonly opciones: OpcionesSimulador;
  fallos: FallosSimulador = {};
  /** Estado de la salida dout1 (0 reposo, 1 activada). */
  salida = 0;
  aperturas = 0;
  recargas = 0;
  /** set/delete sobre un grupo que NO es el de la puerta (debe quedarse en 0). */
  escriturasAjenas = 0;
  llamadas: LlamadaRecibida[] = [];
  /** Lista guardada (lo que hay tras commit). */
  telefonos: string[] | undefined;
  /** Cambio escrito con set y aún sin commit. */
  private pendiente: { tel: string[] | undefined } | null = null;
  nombreGrupo: string;
  readonly seccion: string;
  /** Otros grupos (copias: las pruebas comprueban que siguen igual). */
  otrosGrupos: Record<string, { name: string; tel?: string[] }>;
  private tokens = new Map<string, number>();
  private sesiones = new Map<string, number>();
  private temporizador: NodeJS.Timeout | null = null;
  private servidor: https.Server | null = null;

  constructor(o: OpcionesSimulador) {
    this.opciones = o;
    this.telefonos = o.telefonos ? [...o.telefonos] : undefined;
    this.nombreGrupo = o.nombreGrupo ?? "Puerta";
    this.seccion = o.seccion ?? "1";
    this.otrosGrupos = structuredClone(o.otrosGrupos ?? {});
  }

  get puerto(): number {
    return (this.servidor?.address() as AddressInfo | null)?.port ?? 0;
  }

  /** Caduca a la fuerza el token REST y la sesión ubus (como un reinicio del router). */
  caducarSesiones(): void {
    this.tokens.clear();
    this.sesiones.clear();
  }

  arrancar(): Promise<void> {
    this.servidor = https.createServer({ key: this.opciones.clave, cert: this.opciones.certificado }, (req, res) => {
      if (this.fallos.sinConexion) {
        req.socket.destroy();
        return;
      }
      const trozos: Buffer[] = [];
      req.on("data", (c: Buffer) => trozos.push(c));
      req.on("end", () => {
        let cuerpo: unknown = null;
        try {
          cuerpo = JSON.parse(Buffer.concat(trozos).toString("utf8") || "null");
        } catch {
          cuerpo = null;
        }
        this.atender(req.method ?? "GET", req.url ?? "/", String(req.headers.authorization ?? ""), cuerpo, (status, json) => {
          if (status === 0) return; // sin respuesta
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(json));
        });
      });
    });
    // Con «sin conexión» se corta también el saludo TLS.
    this.servidor.on("connection", (s) => {
      if (this.fallos.sinConexion) s.destroy();
    });
    return new Promise((ok) => this.servidor!.listen(this.opciones.puerto ?? 0, this.opciones.host ?? "127.0.0.1", () => ok()));
  }

  parar(): Promise<void> {
    if (this.temporizador) clearTimeout(this.temporizador);
    return new Promise((ok) => {
      if (!this.servidor) return ok();
      this.servidor.closeAllConnections();
      this.servidor.close(() => ok());
    });
  }

  private tokenValido(auth: string): boolean {
    const t = auth.replace(/^Bearer\s+/i, "");
    const caduca = this.tokens.get(t);
    return caduca !== undefined && caduca > Date.now();
  }

  private registrar(ruta: string, metodo: string, operacion: string, cuerpo: unknown) {
    // Lo que se registra no lleva la contraseña.
    const limpio = operacion.endsWith("login") ? { usuario: "***" } : cuerpo;
    this.llamadas.push({ ruta, metodo, operacion, cuerpo: limpio, en: Date.now() });
  }

  private atender(metodo: string, url: string, auth: string, cuerpo: unknown, responder: (status: number, json: unknown) => void) {
    const ruta = url.split("?")[0] ?? "/";
    // ── REST ──
    if (metodo === "POST" && ruta === "/api/login") {
      this.registrar(ruta, metodo, "rest.login", cuerpo);
      const c = cuerpo as { username?: string; password?: string } | null;
      if (this.fallos.loginRechazado || c?.username !== this.opciones.usuario || c?.password !== this.opciones.contrasena) {
        return responder(401, { success: false, errors: [{ code: 120, error: "Unauthorized access" }] });
      }
      const token = randomBytes(16).toString("hex");
      const ms = this.opciones.duracionTokenMs ?? 299_000;
      this.tokens.set(token, Date.now() + ms);
      return responder(200, { success: true, data: { username: c.username, token, expires: Math.max(1, Math.round(ms / 1000)) } });
    }
    const io = ruta.match(/^\/api\/io\/(dout\d+)\/(status|actions\/change_state)$/);
    if (io) {
      this.registrar(ruta, metodo, io[2] === "status" ? "rest.status" : "rest.change_state", cuerpo);
      if (!this.tokenValido(auth)) return responder(401, { success: false, errors: [{ code: 120, error: "Unauthorized access" }] });
      if (io[1] !== "dout1") return responder(404, { success: false, errors: [{ code: 404, error: "Not found" }] });
      if (io[2] === "status" && metodo === "GET") {
        return responder(200, { success: true, data: { value: String(this.salida), hr_state: this.salida ? "High level" : "Low level" } });
      }
      if (io[2] === "actions/change_state" && metodo === "POST") {
        const d = (cuerpo as { data?: { value?: string; time?: string } } | null)?.data;
        if (this.fallos.aperturaRechazada || d?.value !== "1") return responder(400, { success: false, errors: [{ code: 121, error: "Invalid value" }] });
        const ms = Number(d.time);
        this.salida = 1;
        this.aperturas++;
        if (this.temporizador) clearTimeout(this.temporizador);
        // El router vuelve SOLO a reposo: no hace falta una segunda orden.
        if (Number.isFinite(ms) && ms > 0) this.temporizador = setTimeout(() => (this.salida = 0), ms);
        if (this.fallos.aperturaSinRespuesta) return responder(0, null);
        return responder(200, { success: true, data: { value: "1", hr_state: "High level", message: `State will be changed back after ${ms}ms.` } });
      }
    }
    // ── JSON-RPC ──
    if (metodo === "POST" && ruta === "/ubus") {
      const r = cuerpo as { id?: number; params?: [string, string, string, Record<string, unknown>] } | null;
      const [sesion, objeto, accion, args] = r?.params ?? ["", "", "", {}];
      const id = r?.id ?? 0;
      this.registrar(ruta, metodo, `${objeto}.${accion}`, args);
      if (objeto === "session" && accion === "login") {
        if (this.fallos.loginRechazado || args.username !== this.opciones.usuario || args.password !== this.opciones.contrasena) {
          return responder(200, { jsonrpc: "2.0", id, result: [6] });
        }
        const s = randomBytes(16).toString("hex");
        const ms = this.opciones.duracionSesionMs ?? 300_000;
        this.sesiones.set(s, Date.now() + ms);
        return responder(200, { jsonrpc: "2.0", id, result: [0, { ubus_rpc_session: s, timeout: Math.round(ms / 1000), expires: Math.round(ms / 1000) }] });
      }
      const caduca = this.sesiones.get(sesion);
      if (caduca === undefined || caduca <= Date.now()) return responder(200, { jsonrpc: "2.0", id, error: { code: -32002, message: "Access denied" } });
      return responder(200, { jsonrpc: "2.0", id, result: this.ubus(objeto, accion, args) });
    }
    return responder(404, { success: false, errors: [{ code: 404, error: "Not found" }] });
  }

  private ubus(objeto: string, accion: string, a: Record<string, unknown>): unknown[] {
    const esGrupo = a.config === "user_groups";
    const esLaSuya = a.section === this.seccion;
    const otro = typeof a.section === "string" ? this.otrosGrupos[a.section] : undefined;
    const valoresDe = (seccion: string, name: string, tel: string[] | undefined) => {
      const v: Record<string, unknown> = { ".type": "group", ".name": seccion, ".anonymous": false, name };
      if (tel !== undefined) v.tel = [...tel];
      return v;
    };
    if (objeto === "uci" && accion === "get") {
      if (!esGrupo) return [4];
      if (a.section === undefined) {
        // Toda la config: { seccion: valores, … }
        const values: Record<string, unknown> = {};
        for (const [s, g] of Object.entries(this.otrosGrupos)) values[s] = valoresDe(s, g.name, g.tel);
        values[this.seccion] = valoresDe(this.seccion, this.nombreGrupo, this.telefonos);
        return [0, { values }];
      }
      if (otro) return [0, { values: valoresDe(String(a.section), otro.name, otro.tel) }];
      if (!esLaSuya) return [4];
      return [0, { values: valoresDe(this.seccion, this.nombreGrupo, this.telefonos) }];
    }
    if (objeto === "uci" && accion === "set") {
      // Escribir en otro grupo se «permite» (como el router) y queda anotado: las pruebas lo vigilan.
      if (esGrupo && otro && !this.fallos.setFalla) {
        this.escriturasAjenas++;
        return [0];
      }
      if (!esGrupo || !esLaSuya || this.fallos.setFalla) return [2];
      const tel = (a.values as { tel?: unknown } | undefined)?.tel;
      if (!Array.isArray(tel)) return [2];
      if (tel.length === 0 && this.fallos.listaVaciaNoAdmitida) return [2];
      this.pendiente = { tel: tel.map(String) };
      return [0];
    }
    if (objeto === "uci" && accion === "delete") {
      if (esGrupo && otro) {
        this.escriturasAjenas++;
        return [0];
      }
      if (!esGrupo || !esLaSuya || a.option !== "tel") return [2];
      this.pendiente = { tel: undefined };
      return [0];
    }
    if (objeto === "uci" && accion === "commit") {
      if (!esGrupo || this.fallos.commitFalla) return [5];
      if (this.pendiente) this.telefonos = this.pendiente.tel;
      this.pendiente = null;
      return [0];
    }
    if (objeto === "uci" && accion === "revert") {
      this.pendiente = null;
      return [0];
    }
    if (objeto === "file" && accion === "exec") {
      // El router real ejecuta cualquier comando permitido; el simulador sólo conoce éste.
      if (a.command !== "reload_config") return [6];
      if (this.fallos.reloadFalla) return [0, { code: 1 }];
      this.recargas++;
      return [0, { code: 0 }];
    }
    return [3];
  }
}
