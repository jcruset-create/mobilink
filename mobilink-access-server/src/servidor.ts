/**
 * Servidor HTTP de la pasarela (node:http, sin dependencias). Escucha sólo en
 * 127.0.0.1: delante va Caddy con HTTPS (deployment/Caddyfile).
 *
 *   GET    /health                       sin firma; sólo «vivo» y el modo
 *   GET    /devices                      dispositivos y puertas (sin IPs)
 *   GET    /devices/:clave/status        latido y valor de la salida
 *   GET    /doors/:clave/status          conexión y salida de una puerta (NO si
 *                                        la puerta está abierta: no hay sensor)
 *   GET    /devices/:clave/phones        lista del grupo, leída del router
 *   POST   /devices/:clave/phones        {telefonos:[…]} añadir
 *   DELETE /devices/:clave/phones/:tel   quitar uno
 *   POST   /devices/:clave/sync          {asegurar,quitar,protegidos} (lo usa la app)
 *   POST   /doors/:clave/open            {caducaEn, solicitante?}
 *   GET    /operations/:id               una operación reciente
 *   GET    /operations?tipo=&dispositivo=&puerta=&limite=   las últimas (saneadas)
 *
 * Todas las rutas existen también con el prefijo `/api` (/api/health,
 * /api/doors/:clave/open…): la firma se calcula sobre la ruta TAL CUAL llega.
 *
 * Todo menos /health exige firma HMAC (security/firma.ts). Las órdenes que
 * cambian algo exigen además `Idempotency-Key`. La AUTORIZACIÓN de personas
 * (quién puede abrir qué) la decide la app de Mobilink antes de llamar: aquí
 * sólo se aceptan peticiones firmadas por ella, sobre puertas y dispositivos
 * de este registro, con el impulso de este registro.
 */

import http from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Rut241, ResultadoApertura } from "./adapters/teltonika/rut241.ts";
import { aE164, formatoEquipo, TelefonoNoValido, enmascarar, type OpcionesFormato } from "./adapters/teltonika/telefonos.ts";
import { opcionesFormato, protegidosDelRegistro, type Config, type Puerta } from "./config/config.ts";
import { Auditoria, type Operacion } from "./audit/auditoria.ts";
import { VerificadorFirma } from "./security/firma.ts";
import { Idempotencia, LimitePorPuerta } from "./security/limites.ts";
import { registrar } from "./registro.ts";

export const VERSION = "1.2.0";

export type Pasarela = { servidor: http.Server; auditoria: Auditoria; limite: LimitePorPuerta };

type Respuesta = { status: number; cuerpo: unknown };
type Contexto = { metodo: string; ruta: string; consulta: string; cuerpo: Buffer; json: unknown; requestId: string; idemKey: string | null };

const TAM_MAX = 64 * 1024;
const MAX_TELEFONOS = 500;
/** Una apertura no se ejecuta si llega con más retraso que esto (o caducada). */
const CADUCIDAD_MAX_MS = 30_000;
/** Quién puede activar un dispositivo en «laboratorio»: el personal (desde el panel) y la herramienta del VPS. */
const SOLICITANTES_LABORATORIO = new Set(["admin", "pasarela"]);

const err = (status: number, codigo: string, mensaje: string): Respuesta => ({ status, cuerpo: { ok: false, codigo, mensaje } });

/** «/api/doors/x/open» → «/doors/x/open». Sólo quita el prefijo, nada más. */
export const sinPrefijoApi = (ruta: string) => (ruta === "/api" ? "/" : ruta.replace(/^\/api(?=\/)/, ""));

export function crearPasarela(cfg: Config, dispositivos: Map<string, Rut241>, opciones: { auditoria?: Auditoria; ahora?: () => number } = {}): Pasarela {
  const ahora = opciones.ahora ?? Date.now;
  const auditoria = opciones.auditoria ?? new Auditoria(cfg.carpetaDatos);
  // Lo visto (firmas) y las claves de las aperturas sobreviven a un reinicio.
  const firma = new VerificadorFirma(cfg.secretos, cfg.margenFirmaMs, { fichero: path.join(cfg.carpetaDatos, "firmas-vistas.jsonl"), ahora: ahora() });
  const idem = new Idempotencia<Respuesta>({
    fichero: path.join(cfg.carpetaDatos, "idempotencia.jsonl"),
    // Sólo las aperturas (sus respuestas no llevan teléfonos); los teléfonos se aplican por plan y releyendo.
    persistir: (clave) => /^POST \/doors\/[a-z0-9-]+\/open /.test(clave),
    // El modo es el de cuando EMPEZÓ la orden (guardado con ella), no el de ahora.
    interrumpida: (_clave, meta) => ({
      status: 504,
      cuerpo: {
        // Sin modo guardado (orden empezada con la 1.0.0/1.1.0): «null», nunca el modo de ahora.
        modo: meta?.modo === "real" || meta?.modo === "simulacion" ? meta.modo : null,
        ok: false,
        estado: "desconocido",
        codigo: "INTERRUMPIDA",
        mensaje: "La pasarela se reinició mientras ejecutaba esta orden: no se sabe si llegó al router. No se repite.",
        aperturaFisica: "sin_sensor",
      },
    }),
    ahora: ahora(),
  });
  if (idem.lineasIlegibles > 0) {
    // Un corte a mitad de escribir deja una línea rota: se ignora (no se inventa nada) y se avisa.
    registrar("aviso", "idempotencia.jsonl tenía líneas ilegibles; se han ignorado", { lineas: idem.lineasIlegibles });
  }
  const limite = new LimitePorPuerta();
  const puertas = new Map<string, Puerta>(cfg.registro.puertas.map((p) => [p.clave, p]));
  const fichas = new Map(cfg.registro.dispositivos.map((d) => [d.clave, d]));

  const conModo = (r: Respuesta): Respuesta => ({ status: r.status, cuerpo: { modo: cfg.modo, ...(r.cuerpo as object) } });

  function nuevaOp(c: Contexto, tipo: Operacion["tipo"], dispositivo: string, extra: Partial<Operacion> = {}): Operacion {
    return { id: randomUUID(), requestId: c.requestId, tipo, modo: cfg.modo, dispositivo, recibidaEn: new Date(ahora()).toISOString(), estado: "recibida", ...extra };
  }
  function cerrar(op: Operacion, estado: string, extra: Partial<Operacion> = {}) {
    Object.assign(op, { estado, terminadaEn: new Date(ahora()).toISOString() }, extra);
    auditoria.guardar(op);
  }

  /** Ejecuta una orden con idempotencia: la misma clave nunca llega dos veces al router. */
  async function idempotente(c: Contexto, f: () => Promise<Respuesta>): Promise<Respuesta> {
    if (!c.idemKey || !/^[A-Za-z0-9_-]{8,100}$/.test(c.idemKey)) return err(400, "SIN_IDEMPOTENCIA", "Falta la cabecera Idempotency-Key.");
    const clave = `${c.metodo} ${c.ruta} ${c.idemKey}`;
    // La misma clave para OTRA orden (otra puerta u otra ruta): se rechaza, no se ejecuta.
    if (idem.usadaEnOtra(clave, c.idemKey)) return err(422, "CLAVE_REUTILIZADA", "Esa Idempotency-Key ya se usó para otra orden.");
    const hay = idem.empezar(clave, ahora(), { modo: cfg.modo });
    if (hay?.estado === "en_curso") return err(409, "EN_CURSO", "Esa orden ya se está ejecutando.");
    if (hay?.estado === "hecho") return { status: hay.resultado.status, cuerpo: { ...(hay.resultado.cuerpo as object), repetida: true } };
    try {
      const r = await f();
      idem.terminar(clave, r, ahora());
      return r;
    } catch (e) {
      idem.liberar(clave);
      throw e;
    }
  }

  /**
   * Un número corto corporativo sólo puede venir como PROTEGIDO o para
   * QUITAR, y sólo si el dispositivo admite esa longitud (`numerosCortos` en
   * el registro del VPS). Para ASEGURAR (el acceso de un cliente), nunca.
   */
  function telefonosDe(lista: unknown, campo: string, o: OpcionesFormato, sinCortos = false): string[] {
    if (lista === undefined) return [];
    if (!Array.isArray(lista) || lista.length > MAX_TELEFONOS || !lista.every((x) => typeof x === "string")) {
      throw new TelefonoNoValido(`«${campo}» tiene que ser una lista de teléfonos (máximo ${MAX_TELEFONOS}).`);
    }
    return lista.map((n: string) => {
      if (sinCortos && aE164(n) === null) throw new TelefonoNoValido(`«${n}» es un número corto: sólo puede ir como protegido, nunca como acceso de un cliente.`);
      return formatoEquipo(n, o);
    });
  }

  async function sincronizar(c: Contexto, clave: string, d: Rut241, plan: { asegurar?: unknown; quitar?: unknown; protegidos?: unknown }, solicitante: unknown) {
    const ficha = fichas.get(clave)!;
    const o = opcionesFormato(ficha);
    let asegurar: string[], quitar: string[], protegidos: string[];
    try {
      asegurar = telefonosDe(plan.asegurar, "asegurar", o, true);
      quitar = telefonosDe(plan.quitar, "quitar", o);
      // Los protegidos del registro del VPS siempre cuentan, diga lo que diga la app.
      protegidos = [...telefonosDe(plan.protegidos, "protegidos", o), ...protegidosDelRegistro(ficha)];
    } catch (e) {
      if (e instanceof TelefonoNoValido) return err(422, e.codigo, e.message);
      throw e;
    }
    const op = nuevaOp(c, "telefonos", clave, { solicitante: solicitanteDe(solicitante) });
    const r = await d.aplicarTelefonos({ asegurar, quitar, protegidos });
    cerrar(op, r.estado, {
      codigo: r.codigo,
      mensaje: r.mensaje,
      detalle: {
        pasos: r.pasos,
        anadidos: r.calculo?.anadidos.map(enmascarar) ?? [],
        quitados: r.calculo?.quitados.map(enmascarar) ?? [],
        protegidosRespetados: r.calculo?.protegidosRespetados.map(enmascarar) ?? [],
        desconocidos: r.calculo?.desconocidos.length ?? 0,
        antes: r.antes.length,
        despues: r.despues?.length ?? null,
      },
    });
    return {
      status: r.ok ? 200 : r.estado === "parcial" ? 502 : 502,
      cuerpo: {
        ok: r.ok,
        operacion: op.id,
        estado: r.estado,
        codigo: r.codigo,
        mensaje: r.mensaje,
        // Formato del equipo: lo que hay de verdad en el router tras la operación.
        enEquipo: r.despues,
        anadidos: r.calculo?.anadidos ?? [],
        quitados: r.calculo?.quitados ?? [],
        protegidosRespetados: r.calculo?.protegidosRespetados ?? [],
        desconocidos: r.calculo?.desconocidos ?? [],
        pasos: r.pasos,
      },
    };
  }

  async function abrir(c: Contexto, puerta: Puerta): Promise<Respuesta> {
    const d = dispositivos.get(puerta.dispositivo)!;
    const cuerpo = (c.json ?? {}) as { caducaEn?: unknown; solicitante?: unknown };
    const caducaEn = Number(cuerpo.caducaEn);
    const recibida = ahora();
    const solicitante = solicitanteDe(cuerpo.solicitante);
    const op = nuevaOp(c, "apertura", puerta.dispositivo, { puerta: puerta.clave, solicitante });
    // Segunda llave del laboratorio, independiente de la base de datos de la app:
    // un dispositivo en «laboratorio» sólo lo activa el personal (o esta herramienta).
    const etapa = fichas.get(puerta.dispositivo)?.etapa ?? "laboratorio";
    if (etapa === "laboratorio" && !SOLICITANTES_LABORATORIO.has(solicitante?.tipo ?? "")) {
      cerrar(op, "rechazada", { codigo: "EN_LABORATORIO", mensaje: "Dispositivo en laboratorio: sólo aperturas del personal." });
      return conModo({ status: 423, cuerpo: { ok: false, operacion: op.id, estado: "rechazada", codigo: "EN_LABORATORIO", mensaje: "El dispositivo está en laboratorio en la pasarela: sólo admite aperturas del personal." } });
    }
    // Una apertura no se guarda para luego: si llega tarde, se descarta.
    if (!Number.isFinite(caducaEn) || caducaEn > ahora() + CADUCIDAD_MAX_MS) {
      cerrar(op, "rechazada", { codigo: "SIN_CADUCIDAD", mensaje: "La orden no trae una caducidad válida." });
      return err(422, "SIN_CADUCIDAD", "La orden de apertura necesita «caducaEn» (como mucho 30 s en el futuro).");
    }
    if (caducaEn < ahora()) {
      cerrar(op, "caducada", { codigo: "CADUCADA", mensaje: "La orden llegó caducada y se descarta sin enviarla." });
      return conModo({ status: 410, cuerpo: { ok: false, operacion: op.id, estado: "caducada", codigo: "CADUCADA", mensaje: "La orden llegó tarde y no se ha enviado al router." } });
    }
    const espera = limite.comprobar(puerta.clave, puerta.impulsoMs, ahora());
    if (espera !== null) {
      cerrar(op, "limitada", { codigo: "DEMASIADO_SEGUIDO" });
      return conModo({ status: 429, cuerpo: { ok: false, operacion: op.id, estado: "limitada", codigo: "DEMASIADO_SEGUIDO", mensaje: `Espera ${Math.ceil(espera / 1000)} s antes de volver a abrir esta puerta.` } });
    }
    limite.anotar(puerta.clave, ahora());
    op.estado = "enviada";
    const r: ResultadoApertura = await d.abrir(puerta.impulsoMs, puerta.salida);
    const enPasarelaMs = ahora() - recibida;
    cerrar(op, r.estado, { codigo: r.codigo, mensaje: r.mensaje, detalle: { latenciaMs: r.latenciaMs, enPasarelaMs, tiempos: r.tiempos ?? null, valorSalida: r.valorSalida ?? null, impulsoMs: puerta.impulsoMs } });
    const status = r.estado === "impulso_confirmado" ? 200 : r.estado === "rechazada" ? 502 : r.estado === "desconocido" ? 504 : 503;
    return conModo({
      status,
      cuerpo: {
        ok: r.estado === "impulso_confirmado",
        operacion: op.id,
        estado: r.estado,
        codigo: r.codigo,
        mensaje: r.mensaje,
        latenciaMs: r.latenciaMs,
        enPasarelaMs,
        tiempos: r.tiempos ?? null,
        impulsoMs: puerta.impulsoMs,
        // Lo que se sabe: el router activó la salida. Si la puerta se abrió, no (no hay sensor).
        aperturaFisica: "sin_sensor",
      },
    });
  }

  async function atender(c: Contexto): Promise<Respuesta> {
    const m = (re: RegExp) => c.ruta.match(re);
    if (c.metodo === "GET" && c.ruta === "/devices") {
      return {
        status: 200,
        cuerpo: {
          ok: true,
          dispositivos: cfg.registro.dispositivos.map((d) => ({
            clave: d.clave,
            nombre: d.nombre,
            fabricante: d.fabricante,
            modelo: d.modelo,
            formato: d.formato.formato,
            protegidos: d.telefonosProtegidos.length,
            numerosCortos: d.numerosCortos?.cifras ?? [],
            etapa: d.etapa ?? "laboratorio",
          })),
          puertas: cfg.registro.puertas.map((p) => ({ clave: p.clave, nombre: p.nombre, dispositivo: p.dispositivo, salida: p.salida, impulsoMs: p.impulsoMs })),
        },
      };
    }
    let k = m(/^\/devices\/([a-z0-9-]+)\/(status|phones|sync)$/);
    if (k) {
      const d = dispositivos.get(k[1]!);
      if (!d) return err(404, "NO_EXISTE", "No hay ningún dispositivo con esa clave.");
      if (k[2] === "status" && c.metodo === "GET") {
        const e = await d.estado();
        return { status: 200, cuerpo: { ok: true, dispositivo: k[1], online: e.online, valorSalida: e.valorSalida, latenciaMs: e.latenciaMs, codigo: e.codigo, mensaje: e.mensaje } };
      }
      if (k[2] === "phones" && c.metodo === "GET") {
        try {
          const lista = await d.telefonos();
          return { status: 200, cuerpo: { ok: true, dispositivo: k[1], telefonos: lista } };
        } catch (e) {
          const x = e as { codigo?: string; message?: string };
          return err(502, x.codigo ?? "ERROR", x.message ?? "No se pudo leer la lista del router.");
        }
      }
      if (k[2] === "phones" && c.metodo === "POST") {
        const j = (c.json ?? {}) as { telefonos?: unknown; protegidos?: unknown; solicitante?: unknown };
        return idempotente(c, () => sincronizar(c, k![1]!, d, { asegurar: j.telefonos, protegidos: j.protegidos }, j.solicitante));
      }
      if (k[2] === "sync" && c.metodo === "POST") {
        const j = (c.json ?? {}) as { asegurar?: unknown; quitar?: unknown; protegidos?: unknown; solicitante?: unknown };
        return idempotente(c, () => sincronizar(c, k![1]!, d, j, j.solicitante));
      }
      return err(405, "METODO", "Método no permitido.");
    }
    k = m(/^\/devices\/([a-z0-9-]+)\/phones\/([^/]{3,24})$/);
    if (k && c.metodo === "DELETE") {
      const d = dispositivos.get(k[1]!);
      if (!d) return err(404, "NO_EXISTE", "No hay ningún dispositivo con esa clave.");
      const tel = decodeURIComponent(k[2]!);
      return idempotente(c, () => sincronizar(c, k![1]!, d, { quitar: [tel] }, null));
    }
    k = m(/^\/doors\/([a-z0-9-]+)\/status$/);
    if (k && c.metodo === "GET") {
      const p = puertas.get(k[1]!);
      if (!p) return err(404, "NO_EXISTE", "No hay ninguna puerta con esa clave.");
      const d = dispositivos.get(p.dispositivo)!;
      const e = await d.estado(p.salida);
      return {
        status: 200,
        cuerpo: {
          ok: true,
          puerta: p.clave,
          dispositivo: p.dispositivo,
          online: e.online,
          salida: p.salida,
          salidaActiva: e.valorSalida === null ? null : e.valorSalida === 1,
          latenciaMs: e.latenciaMs,
          // Sin sensor no se puede saber si la puerta está abierta o cerrada.
          estadoPuerta: "desconocido",
          motivoEstadoPuerta: "sin_sensor",
          codigo: e.codigo,
          mensaje: e.mensaje,
        },
      };
    }
    k = m(/^\/doors\/([a-z0-9-]+)\/open$/);
    if (k && c.metodo === "POST") {
      const p = puertas.get(k[1]!);
      if (!p) return err(404, "NO_EXISTE", "No hay ninguna puerta con esa clave.");
      return idempotente(c, () => abrir(c, p));
    }
    k = m(/^\/operations\/([0-9a-f-]{36})$/);
    if (k && c.metodo === "GET") {
      const op = auditoria.buscar(k[1]!);
      return op ? { status: 200, cuerpo: { ok: true, operacion: op } } : err(404, "NO_EXISTE", "Operación no encontrada (o antigua: está en el registro del VPS).");
    }
    if (c.metodo === "GET" && c.ruta === "/operations") {
      const q = new URLSearchParams(c.consulta);
      const tipo = q.get("tipo");
      if (tipo && !["apertura", "telefonos", "estado", "lectura_telefonos"].includes(tipo)) return err(400, "FILTRO", "Tipo de operación desconocido.");
      const limite = Number(q.get("limite") ?? 50);
      const operaciones = auditoria.ultimas({
        limite: Number.isFinite(limite) ? limite : 50,
        tipo: (tipo as Operacion["tipo"] | null) ?? undefined,
        dispositivo: q.get("dispositivo") ?? undefined,
        puerta: q.get("puerta") ?? undefined,
      });
      return { status: 200, cuerpo: { ok: true, operaciones } };
    }
    return err(404, "NO_EXISTE", "Ruta desconocida.");
  }

  const servidor = http.createServer((req, res) => {
    const t0 = Date.now();
    const enviar = (r: Respuesta) => {
      const final = conModo(r);
      // Una línea por petición: ruta (sin consulta), estado y tiempo. Ni cuerpos ni cabeceras.
      if (ruta !== "/health" && ruta !== "/api/health") {
        const c = final.cuerpo as { codigo?: unknown; estado?: unknown; operacion?: unknown };
        registrar(final.status >= 500 ? "error" : final.status >= 400 ? "aviso" : "info", "petición", {
          metodo,
          ruta: sinPrefijoApi(ruta),
          status: final.status,
          ms: Date.now() - t0,
          codigo: typeof c.codigo === "string" ? c.codigo : undefined,
          estado: typeof c.estado === "string" ? c.estado : undefined,
          operacion: typeof c.operacion === "string" ? c.operacion : undefined,
          requestId: typeof req.headers["x-mobilink-request-id"] === "string" ? req.headers["x-mobilink-request-id"].slice(0, 64) : undefined,
        });
      }
      res.writeHead(final.status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(JSON.stringify(final.cuerpo));
    };
    const [ruta = "/", consulta = ""] = (req.url ?? "/").split("?");
    const metodo = req.method ?? "GET";
    if (metodo === "GET" && sinPrefijoApi(ruta) === "/health") return enviar({ status: 200, cuerpo: { ok: true, version: VERSION } });
    const trozos: Buffer[] = [];
    let tam = 0;
    req.on("data", (t: Buffer) => {
      tam += t.length;
      if (tam > TAM_MAX) {
        enviar(err(413, "DEMASIADO_GRANDE", "Petición demasiado grande."));
        req.destroy();
      } else trozos.push(t);
    });
    req.on("end", () => {
      if (res.headersSent) return;
      const cuerpo = Buffer.concat(trozos);
      // Se firma la ruta con su consulta (?tipo=…), tal cual se pide.
      const v = firma.verificar(req.headers, metodo, req.url ?? "/", cuerpo, ahora());
      if (v.ok === false) return enviar(v.motivo === "SATURADA" ? err(503, v.motivo, "Demasiadas peticiones a la vez.") : err(401, v.motivo, "Petición sin firma válida."));
      let json: unknown = null;
      if (cuerpo.length) {
        try {
          json = JSON.parse(cuerpo.toString("utf8"));
        } catch {
          return enviar(err(400, "JSON", "El cuerpo no es JSON."));
        }
      }
      const idemKey = req.headers["idempotency-key"];
      // La firma cubre la ruta tal cual llegó; las rutas internas, sin «/api».
      atender({ metodo, ruta: sinPrefijoApi(ruta), consulta, cuerpo, json, requestId: v.requestId, idemKey: typeof idemKey === "string" ? idemKey : null })
        .then(enviar)
        .catch((e) => {
          registrar("error", "error atendiendo una petición", { ruta: sinPrefijoApi(ruta), motivo: (e as Error).message });
          enviar(err(500, "ERROR", "Error interno de la pasarela."));
        });
    });
  });
  servidor.requestTimeout = 30_000;
  servidor.headersTimeout = 10_000;
  return { servidor, auditoria, limite };
}

function solicitanteDe(v: unknown): Operacion["solicitante"] {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  const corto = (x: unknown) => (typeof x === "string" ? x.slice(0, 80) : undefined);
  return { tipo: corto(s.tipo) ?? "desconocido", id: corto(s.id), centro: corto(s.centro) };
}
