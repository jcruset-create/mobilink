/**
 * Mobilink Driver · el servicio.
 *
 * Dos caras, con reglas distintas:
 *
 *   · La del OPERADOR (Assist o Central). Siempre con un `Ambito` que viene de
 *     la sesión, y siempre contra un expediente que el adaptador ha cargado
 *     DENTRO de ese ámbito. Lo que no está en su ámbito es 404.
 *
 *   · La del CONDUCTOR. Sin sesión: el token es lo único que da acceso, y da
 *     acceso a UNA solicitud. El tenant y el expediente salen de la fila de la
 *     solicitud, nunca de lo que mande el móvil.
 *
 * Nada de lo que devuelve la cara pública sale de las tablas de negocio salvo
 * la referencia del expediente, quién firma y las matrículas que se piden
 * confirmar. Ni costes, ni notas, ni cliente, ni proveedor.
 */

import type { PoolClient } from "pg";

import db from "../db.ts";
import { registrarEvento } from "../eventlog/servicio.ts";
import { type AdaptadorDriver, type Ambito, type Cambio, ADAPTADORES, type Expediente, type SistemaDriver, tenantDeAmbito } from "./adaptadores.ts";
import { almacen, huella, MAX_BYTES_FOTO, procesarFoto, tipoDeImagen } from "./almacen.ts";
import {
  type CampoDriver, type DatosRespuesta, ETIQUETA_CAMPO, faltanDeVerdad, MAX_FOTOS, normalizarCampos, normalizarTelefono,
  enmascararTelefono, validarRespuesta, valorLegible, PRESETS, type PuntoCarretera, type Ubicacion,
} from "./campos.ts";
import { comparar, type Decision, revisarDecisiones } from "./comparar.ts";
import { canalesReales, envioRealGlobal } from "./activacion.ts";
import { enviarEnlace, type ResultadoEnvio } from "./envio.ts";
import { canalValido, idiomaValido, IDIOMAS_ACTIVOS, textoMensaje, urlPortal } from "./mensaje.ts";
import {
  admiteComplemento, admiteLectura, admiteRespuesta, caducidadMs, claveIdempotenciaValida, estadoEfectivo, formatoValido,
  generarToken, hashToken, permisosParaCampos,
} from "./tokens.ts";

export class ErrorDriver extends Error {
  constructor(public status: number, public codigo: string, mensaje: string, public extra?: unknown) {
    super(mensaje);
  }
}

export type Actor = { id: string | null; nombre: string };

/** Solicitudes por expediente en 24 h. Más que esto es un bucle o un abuso. */
export const MAX_SOLICITUDES_DIA = 20;

/* ── Utilidades ──────────────────────────────────────────────────────────── */

async function evento(cliente: Pick<PoolClient, "query">, solicitudId: number, tipo: string, actor: string | null, detalle?: unknown) {
  await cliente.query(
    `INSERT INTO driver_eventos ("solicitudId", tipo, actor, detalle, "atMs") VALUES ($1,$2,$3,$4,$5)`,
    [solicitudId, tipo, actor, detalle == null ? null : JSON.stringify(detalle), Date.now()],
  );
}

async function enTransaccion<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

function adaptador(sistema: SistemaDriver): AdaptadorDriver {
  return ADAPTADORES[sistema];
}

async function expedienteOError(sistema: SistemaDriver, id: number, ambito: Ambito, cliente?: PoolClient): Promise<Expediente> {
  if (!Number.isInteger(id) || id <= 0) throw new ErrorDriver(404, "no_encontrado", "Asistencia no encontrada");
  const e = await adaptador(sistema).cargar(id, ambito, cliente);
  // Sin el módulo encendido para su taller o central, el expediente «no existe»
  // para Mobilink Driver: mismo 404, para no anunciar nada.
  if (!e || !e.activo) throw new ErrorDriver(404, "no_encontrado", "Asistencia no encontrada");
  return e;
}

/** Fila de solicitud para el panel. Sin hash de token, con el teléfono tapado. */
function paraPanel(s: any, respuesta?: any) {
  return {
    id: Number(s.id),
    estado: estadoEfectivo(s),
    campos: s.campos,
    canal: s.canal,
    idioma: s.idioma,
    telefono: enmascararTelefono(s.telefono),
    nombreContacto: s.nombreContacto,
    mensaje: s.mensaje,
    creadaPor: s.creadaPor,
    creadaAtMs: Number(s.creadaAtMs),
    expiraAtMs: Number(s.expiraAtMs),
    abiertaAtMs: s.abiertaAtMs == null ? null : Number(s.abiertaAtMs),
    respondidaAtMs: s.respondidaAtMs == null ? null : Number(s.respondidaAtMs),
    incorporadaAtMs: s.incorporadaAtMs == null ? null : Number(s.incorporadaAtMs),
    revocadaAtMs: s.revocadaAtMs == null ? null : Number(s.revocadaAtMs),
    envio: { estado: s.envioEstado, error: s.envioError, atMs: s.envioAtMs == null ? null : Number(s.envioAtMs) },
    tieneRespuesta: Boolean(respuesta ?? s.respuestaId),
  };
}

/* ── Cara del operador ───────────────────────────────────────────────────── */

/** Lo que el modal necesita para rellenarse: teléfono, nombre, presets e idiomas. */
export async function contexto(sistema: SistemaDriver, expedienteId: number, ambito: Ambito) {
  const e = await expedienteOError(sistema, expedienteId, ambito);
  return {
    referencia: e.referencia,
    firma: e.firma,
    telefono: e.telefono,
    nombreContacto: e.nombreContacto,
    cerrado: e.cerrado,
    presets: PRESETS,
    idiomasActivos: IDIOMAS_ACTIVOS,
    envioReal: envioRealGlobal(),
    canalesReales: canalesReales(process.env, e.ajustes),
  };
}

/**
 * El texto tal como lo recibirá el conductor, con el enlace tapado. Sale de
 * las mismas plantillas que el envío: lo que ve el operador es lo que se manda.
 */
export async function vistaPrevia(sistema: SistemaDriver, expedienteId: number, ambito: Ambito, entrada: EntradaSolicitud, baseUrl: string) {
  const e = await expedienteOError(sistema, expedienteId, ambito);
  const horas = Math.round((caducidadMs(entrada?.horas, 0)) / 3_600_000);
  const texto = textoMensaje({
    idioma: idiomaValido(entrada?.idioma),
    quien: e.firma,
    url: `${baseUrl.replace(/\/+$/, "")}/conductor#••••••••`,
    horas,
    mensajeLibre: typeof entrada?.mensaje === "string" ? entrada.mensaje : null,
  });
  return { texto, caracteres: texto.length };
}

export async function listar(sistema: SistemaDriver, expedienteId: number, ambito: Ambito) {
  const e = await expedienteOError(sistema, expedienteId, ambito);
  const r = await db.query(
    `SELECT s.*, r.id AS "respuestaId"
       FROM driver_solicitudes s
       LEFT JOIN driver_respuestas r ON r."solicitudId" = s.id
      WHERE s.sistema = $1 AND s."expedienteId" = $2
      ORDER BY s."creadaAtMs" DESC
      LIMIT 50`,
    [sistema, e.id],
  );
  return r.rows.map((s) => paraPanel(s));
}

export type EntradaSolicitud = {
  campos?: unknown;
  preset?: unknown;
  telefono?: unknown;
  nombreContacto?: unknown;
  idioma?: unknown;
  canal?: unknown;
  mensaje?: unknown;
  horas?: unknown;
};

/**
 * Crea una solicitud y la manda.
 *
 * Devuelve el enlace EN CLARO una sola vez: es lo que el operador copia si el
 * envío es simulado o ha fallado. Después no se puede recuperar —en la base
 * solo queda el hash—; si hace falta otro, se reenvía y sale uno nuevo.
 */
export async function crear(opts: {
  sistema: SistemaDriver;
  expedienteId: number;
  ambito: Ambito;
  entrada: EntradaSolicitud;
  actor: Actor;
  baseUrl: string;
}) {
  const e = await expedienteOError(opts.sistema, opts.expedienteId, opts.ambito);
  if (e.cerrado) throw new ErrorDriver(409, "expediente_cerrado", "La asistencia está cerrada: no se pueden pedir más datos");

  const b = opts.entrada ?? {};
  const desdePreset = typeof b.preset === "string" && b.preset in PRESETS ? PRESETS[b.preset as keyof typeof PRESETS] : null;
  const campos = normalizarCampos(desdePreset ?? b.campos);
  if (!campos.length) throw new ErrorDriver(422, "sin_campos", "Marca al menos un dato que pedir al conductor");

  const canal = canalValido(b.canal) ?? "copiar";
  const telefono = b.telefono == null || b.telefono === "" ? null : normalizarTelefono(b.telefono);
  if (b.telefono && !telefono) throw new ErrorDriver(422, "telefono_invalido", "El teléfono no es válido");
  if (canal !== "copiar" && !telefono) throw new ErrorDriver(422, "falta_telefono", "Para enviarlo por WhatsApp o SMS hace falta el teléfono");
  comprobarCanal(canal, e);
  const idioma = idiomaValido(b.idioma);
  // Solo idiomas con el portal traducido de verdad; los demás no se ofrecen.
  if (!IDIOMAS_ACTIVOS.includes(idioma)) throw new ErrorDriver(422, "idioma_no_disponible", "Ese idioma todavía no está disponible");
  const mensaje = typeof b.mensaje === "string" ? b.mensaje.trim().slice(0, 300) || null : null;
  const nombreContacto = typeof b.nombreContacto === "string" ? b.nombreContacto.trim().slice(0, 80) || null : null;
  const ahora = Date.now();
  const expira = caducidadMs(b.horas, ahora);

  const recientes = await db.query(
    `SELECT COUNT(*)::int AS n FROM driver_solicitudes
      WHERE sistema = $1 AND "expedienteId" = $2 AND "creadaAtMs" > $3`,
    [opts.sistema, e.id, ahora - 86_400_000],
  );
  if (recientes.rows[0].n >= MAX_SOLICITUDES_DIA) {
    throw new ErrorDriver(429, "demasiadas_solicitudes", "Se han creado demasiadas solicitudes para esta asistencia hoy");
  }

  const { token, hash } = generarToken();
  const ins = await db.query(
    `INSERT INTO driver_solicitudes
       ("tokenHash", sistema, "expedienteId", "tenantId", campos, permisos, telefono, "nombreContacto",
        idioma, canal, mensaje, estado, "creadaPor", "creadaPorId", "creadaAtMs", "expiraAtMs")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pendiente',$12,$13,$14,$15)
     RETURNING *`,
    [hash, opts.sistema, e.id, e.tenantId, JSON.stringify(campos), JSON.stringify(permisosParaCampos(campos)),
      telefono, nombreContacto, idioma, canal, mensaje, opts.actor.nombre, opts.actor.id, ahora, expira],
  );
  const s = ins.rows[0];
  await evento(db, s.id, "creada", opts.actor.nombre, { campos, canal, idioma });

  const envio = await mandar(s, e, token, opts.baseUrl);

  void registrarEvento({
    system: opts.sistema,
    tenantId: e.tenantId,
    assistanceId: e.id,
    eventType: "INFORMATION_REQUESTED",
    actorType: "user",
    actorId: opts.actor.id,
    actorName: opts.actor.nombre,
    // Ni el token ni el teléfono: el diario lo leen más personas que el modal.
    payload: { via: "mobilink_driver", solicitudId: s.id, campos, canal, envio: envio.estado },
    dedupeKey: `driver:solicitud:${s.id}`,
  });

  const fila = await db.query(`SELECT * FROM driver_solicitudes WHERE id = $1`, [s.id]);
  return { solicitud: paraPanel(fila.rows[0]), enlace: urlPortal(opts.baseUrl, token), envio };
}

async function mandar(s: any, e: Expediente, token: string, baseUrl: string): Promise<ResultadoEnvio> {
  const url = urlPortal(baseUrl, token);
  const horas = Math.max(1, Math.round((Number(s.expiraAtMs) - Date.now()) / 3_600_000));
  const texto = textoMensaje({ idioma: idiomaValido(s.idioma), quien: e.firma, url, horas, mensajeLibre: s.mensaje });
  const envio = await enviarEnlace({ canal: s.canal, telefono: s.telefono, texto, firma: e.firma, url });
  await db.query(
    `UPDATE driver_solicitudes SET "envioEstado" = $2, "envioSid" = $3, "envioError" = $4, "envioAtMs" = $5 WHERE id = $1`,
    [s.id, envio.estado, envio.sid ?? null, envio.error ?? null, Date.now()],
  );
  await evento(db, s.id, `envio_${envio.estado}`, null, envio.error ? { error: envio.error } : null);
  return envio;
}

/**
 * Con el envío real encendido, un canal apagado (en general o para esta
 * central) se rechaza: no se finge que se ha mandado. Con el envío real
 * apagado, todo se simula y el panel lo dice.
 */
function comprobarCanal(canal: string, e: Expediente) {
  if (canal === "copiar" || !envioRealGlobal()) return;
  const c = canalesReales(process.env, e.ajustes);
  if (!(c as Record<string, boolean>)[canal]) {
    throw new ErrorDriver(422, "canal_desactivado", `El envío por ${canal === "sms" ? "SMS" : "WhatsApp"} está desactivado. Usa otro canal o copia el enlace.`);
  }
}

/** La solicitud, solo si es de este sistema y de este ámbito. */
async function solicitudEnAmbito(sistema: SistemaDriver, solicitudId: number, ambito: Ambito, cliente?: PoolClient, bloquear = false) {
  if (!Number.isInteger(solicitudId) || solicitudId <= 0) throw new ErrorDriver(404, "no_encontrado", "Solicitud no encontrada");
  const params: unknown[] = [solicitudId, sistema];
  let filtro = "";
  if (tenantDeAmbito(ambito) != null) { params.push(tenantDeAmbito(ambito)); filtro = ` AND "tenantId" = $3`; }
  const r = await (cliente ?? db).query(
    `SELECT * FROM driver_solicitudes WHERE id = $1 AND sistema = $2${filtro}${bloquear ? " FOR UPDATE" : ""}`,
    params,
  );
  if (!r.rows[0]) throw new ErrorDriver(404, "no_encontrado", "Solicitud no encontrada");
  // Y el expediente tiene que seguir siendo visible para quien pregunta.
  await expedienteOError(sistema, Number(r.rows[0].expedienteId), ambito, cliente);
  return r.rows[0];
}

export async function revocar(sistema: SistemaDriver, solicitudId: number, ambito: Ambito, actor: Actor) {
  const s = await solicitudEnAmbito(sistema, solicitudId, ambito);
  if (s.revocadaAtMs != null) return paraPanel(s);
  // Lo ya contestado no se revoca: la respuesta está guardada y se revisa o se descarta campo a campo.
  if (s.estado === "respondida" || s.estado === "incorporada") {
    throw new ErrorDriver(409, "ya_respondida", "El conductor ya ha contestado: revisa o descarta sus datos");
  }
  const r = await db.query(
    `UPDATE driver_solicitudes SET "revocadaAtMs" = $2, "revocadaPor" = $3, estado = 'cancelada'
      WHERE id = $1 RETURNING *`,
    [s.id, Date.now(), actor.nombre],
  );
  await evento(db, s.id, "revocada", actor.nombre);
  return paraPanel(r.rows[0]);
}

/**
 * Reenviar = enlace NUEVO. El anterior deja de valer en el mismo UPDATE.
 *
 * No se puede reenviar «el mismo» porque no se guarda: solo su hash.
 */
export async function reenviar(opts: {
  sistema: SistemaDriver; solicitudId: number; ambito: Ambito; actor: Actor; baseUrl: string;
  canal?: unknown; horas?: unknown;
}) {
  const s = await solicitudEnAmbito(opts.sistema, opts.solicitudId, opts.ambito);
  const ef = estadoEfectivo(s);
  if (ef === "respondida" || ef === "incorporada") throw new ErrorDriver(409, "ya_respondida", "El conductor ya ha contestado");
  if (s.revocadaAtMs != null) throw new ErrorDriver(409, "revocada", "La solicitud está revocada: crea una nueva");
  const e = await expedienteOError(opts.sistema, Number(s.expedienteId), opts.ambito);
  if (e.cerrado) throw new ErrorDriver(409, "expediente_cerrado", "La asistencia está cerrada");
  const canal = canalValido(opts.canal) ?? s.canal;
  if (canal !== "copiar" && !s.telefono) throw new ErrorDriver(422, "falta_telefono", "Esta solicitud no tiene teléfono");
  comprobarCanal(canal, e);
  const { token, hash } = generarToken();
  const r = await db.query(
    `UPDATE driver_solicitudes
        SET "tokenHash" = $2, "versionToken" = "versionToken" + 1, "expiraAtMs" = $3, canal = $4,
            estado = 'pendiente', "abiertaAtMs" = NULL
      WHERE id = $1 RETURNING *`,
    [s.id, hash, caducidadMs(opts.horas), canal],
  );
  await evento(db, s.id, "reenviada", opts.actor.nombre, { canal, version: r.rows[0].versionToken });
  const envio = await mandar(r.rows[0], e, token, opts.baseUrl);
  const fila = await db.query(`SELECT * FROM driver_solicitudes WHERE id = $1`, [s.id]);
  return { solicitud: paraPanel(fila.rows[0]), enlace: urlPortal(opts.baseUrl, token), envio };
}

/** La revisión: qué ha contestado y cómo encaja con lo que ya hay. */
export async function revision(sistema: SistemaDriver, solicitudId: number, ambito: Ambito) {
  const s = await solicitudEnAmbito(sistema, solicitudId, ambito);
  const e = await expedienteOError(sistema, Number(s.expedienteId), ambito);
  const r = await db.query(`SELECT * FROM driver_respuestas WHERE "solicitudId" = $1`, [s.id]);
  const resp = r.rows[0] ?? null;
  const fotos = await db.query(
    `SELECT id, mime, bytes, "creadoAtMs" FROM driver_archivos WHERE "solicitudId" = $1 ORDER BY id`, [s.id]);
  const eventos = await db.query(
    `SELECT tipo, actor, "atMs" FROM driver_eventos WHERE "solicitudId" = $1 ORDER BY id`, [s.id]);
  const campos = normalizarCampos(s.campos);
  const datos: DatosRespuesta = resp?.datos ?? {};
  return {
    solicitud: paraPanel(s, resp),
    referencia: e.referencia,
    respuesta: resp ? {
      recibidaAtMs: Number(resp.recibidaAtMs),
      datos: resp.datos,
      decisiones: resp.decisiones,
      incorporadaPor: resp.incorporadaPor,
      incorporadaAtMs: resp.incorporadaAtMs == null ? null : Number(resp.incorporadaAtMs),
      // Cuántas veces ha añadido datos el conductor. El panel la devuelve al
      // incorporar: si ha cambiado, la revisión que vio ya no está completa.
      version: Array.isArray(resp.complementos) ? resp.complementos.length : 0,
      complementos: (Array.isArray(resp.complementos) ? resp.complementos : [])
        .map((x: { campos: string[]; atMs: number | string }) => ({ campos: x.campos, atMs: Number(x.atMs) })),
    } : null,
    filas: resp ? comparar(campos, e.conocidos, datos, adaptador(sistema).columnas) : [],
    ubicacionActual: e.conocidos.ubicacion ?? null,
    fotos: fotos.rows.map((f) => ({ id: Number(f.id), mime: f.mime, bytes: Number(f.bytes), atMs: Number(f.creadoAtMs) })),
    eventos: eventos.rows.map((v) => ({ tipo: v.tipo, actor: v.actor, atMs: Number(v.atMs) })),
  };
}

export async function foto(sistema: SistemaDriver, solicitudId: number, fotoId: number, ambito: Ambito) {
  const s = await solicitudEnAmbito(sistema, solicitudId, ambito);
  const r = await db.query(`SELECT * FROM driver_archivos WHERE id = $1 AND "solicitudId" = $2`, [fotoId, s.id]);
  if (!r.rows[0]) throw new ErrorDriver(404, "no_encontrado", "Foto no encontrada");
  const buf = await almacen().leer(r.rows[0].ruta);
  if (!buf) throw new ErrorDriver(404, "no_encontrado", "Foto no disponible");
  return { mime: r.rows[0].mime as string, buf };
}

/**
 * Incorporar al expediente lo que la central acepta.
 *
 * Todo en una transacción: o se aplica todo lo decidido y la solicitud queda
 * «incorporada», o no se toca nada. Lo que no tiene columna propia se anota
 * en un único bloque de texto con la fecha y el número de solicitud.
 */
export async function incorporar(opts: {
  sistema: SistemaDriver; solicitudId: number; ambito: Ambito; actor: Actor; decisiones: unknown;
  /** `respuesta.version` de la revisión que ha visto el operador. */
  version?: unknown;
}) {
  const ad = adaptador(opts.sistema);
  const res = await enTransaccion(async (c) => {
    const s = await solicitudEnAmbito(opts.sistema, opts.solicitudId, opts.ambito, c, true);
    if (s.estado === "incorporada") throw new ErrorDriver(409, "ya_incorporada", "Esta respuesta ya se incorporó");
    if (s.estado !== "respondida") throw new ErrorDriver(409, "sin_respuesta", "El conductor todavía no ha contestado");
    const r = await c.query(`SELECT * FROM driver_respuestas WHERE "solicitudId" = $1 FOR UPDATE`, [s.id]);
    const resp = r.rows[0];
    if (!resp) throw new ErrorDriver(409, "sin_respuesta", "El conductor todavía no ha contestado");
    // El conductor ha añadido datos después de que el operador abriera la
    // revisión: lo nuevo no tiene decisión y se perdería sin avisar.
    const version = Array.isArray(resp.complementos) ? resp.complementos.length : 0;
    const vista = opts.version == null ? 0 : Number(opts.version);
    if (vista !== version) {
      throw new ErrorDriver(409, "respuesta_ampliada", "El conductor ha añadido datos mientras revisabas. Vuelve a abrir la revisión.");
    }

    const e = await expedienteOError(opts.sistema, Number(s.expedienteId), opts.ambito, c);
    if (e.cerrado) throw new ErrorDriver(409, "expediente_cerrado", "La asistencia está cerrada");
    const campos = normalizarCampos(s.campos);
    const datos: DatosRespuesta = resp.datos ?? {};
    const filas = comparar(campos, e.conocidos, datos, ad.columnas);
    const rev = revisarDecisiones(filas, e.conocidos, opts.decisiones);
    if (rev.ok === false) {
      const mal = rev as { errores: unknown; conflicto: boolean };
      throw new ErrorDriver(mal.conflicto ? 409 : 422, mal.conflicto ? "expediente_cambiado" : "decisiones_invalidas",
        mal.conflicto ? "La asistencia ha cambiado mientras revisabas. Vuelve a abrir la revisión." : "Revisa las decisiones",
        mal.errores);
    }
    const decididas = (rev as { decisiones: Decision[] }).decisiones;

    const cambios: Cambio[] = [];
    const lineas: string[] = [];
    for (const d of decididas) {
      if (d.accion === "descartar") continue;
      const campo = d.campo as CampoDriver;
      const valor = d.accion === "corregir" ? d.valor! : (datos as any)[campo];
      if (ad.columnas.includes(campo)) {
        if (campo === "ubicacion") {
          const u = valor as Ubicacion;
          if (u.lat != null && u.lng != null) cambios.push({ campo: "ubicacion", valor: u });
          else lineas.push(`${ETIQUETA_CAMPO.ubicacion}: ${valorLegible("ubicacion", u)}`);
        } else if (campo === "puntoCarretera") {
          cambios.push({ campo: "puntoCarretera", valor: valor as PuntoCarretera });
        } else {
          cambios.push({ campo: campo as Exclude<CampoDriver, "ubicacion" | "fotos" | "puntoCarretera">, valor: String(valor) });
        }
      } else if (campo === "fotos") {
        lineas.push(`${ETIQUETA_CAMPO.fotos}: ${(valor as unknown[]).length} en la solicitud #${s.id}`);
      } else {
        lineas.push(`${ETIQUETA_CAMPO[campo]}: ${d.accion === "corregir" ? valor : valorLegible(campo, valor)}`);
      }
    }
    const ahora = Date.now();
    const fecha = new Date(ahora).toLocaleString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    const nota = lineas.length ? `[Mobilink Driver · solicitud #${s.id} · ${fecha}]\n${lineas.join("\n")}` : null;

    await ad.aplicar(c, e.id, cambios, nota, ahora);
    await c.query(
      `UPDATE driver_respuestas SET decisiones = $2, "incorporadaPor" = $3, "incorporadaAtMs" = $4 WHERE id = $1`,
      [resp.id, JSON.stringify(decididas), opts.actor.nombre, ahora],
    );
    await c.query(`UPDATE driver_solicitudes SET estado = 'incorporada', "incorporadaAtMs" = $2 WHERE id = $1`, [s.id, ahora]);
    await evento(c, s.id, "incorporada", opts.actor.nombre, {
      aplicados: cambios.map((x) => x.campo),
      anotados: lineas.length,
      descartados: decididas.filter((d) => d.accion === "descartar").map((d) => d.campo),
    });
    return { e, s, cambios, decididas };
  });

  void registrarEvento({
    system: opts.sistema,
    tenantId: res.e.tenantId,
    assistanceId: res.e.id,
    eventType: "DRIVER_INFO_INCORPORATED",
    actorType: "user",
    actorId: opts.actor.id,
    actorName: opts.actor.nombre,
    payload: {
      solicitudId: res.s.id,
      decisiones: res.decididas.map((d) => ({ campo: d.campo, accion: d.accion })),
    },
    dedupeKey: `driver:incorporada:${res.s.id}`,
  });
  return revision(opts.sistema, opts.solicitudId, opts.ambito);
}

/* ── Cara del conductor ──────────────────────────────────────────────────── */

async function solicitudPorToken(token: unknown, cliente?: PoolClient, bloquear = false) {
  if (!formatoValido(token)) return null;
  const r = await (cliente ?? db).query(
    `SELECT * FROM driver_solicitudes WHERE "tokenHash" = $1${bloquear ? " FOR UPDATE" : ""}`,
    [hashToken(token)],
  );
  return r.rows[0] ?? null;
}

/** Un único error para «no existe», «caducado» y «revocado»: no se da pistas a quien prueba tokens. */
const ENLACE_NO_VALIDO = () => new ErrorDriver(404, "enlace_no_valido", "Este enlace no es válido o ha caducado");

/** Si se apaga el módulo para ese taller o central, sus enlaces dejan de valer en el acto. */
async function exigirModuloActivo(s: any, cliente?: PoolClient) {
  const e = await adaptador(s.sistema).cargar(Number(s.expedienteId), { todos: true }, cliente);
  if (!e || !e.activo) throw ENLACE_NO_VALIDO();
}

/**
 * Lo que ve el conductor al abrir el enlace.
 *
 * Marca la primera apertura. Solo enseña los campos pedidos y, de los datos
 * del expediente, únicamente las matrículas que se le piden confirmar.
 */
export async function verPublica(token: unknown) {
  const s = await solicitudPorToken(token);
  if (!s || !admiteLectura(s)) throw ENLACE_NO_VALIDO();
  const e = await adaptador(s.sistema).cargar(Number(s.expedienteId), { todos: true });
  if (!e || !e.activo) throw ENLACE_NO_VALIDO();

  if (s.estado === "pendiente") {
    const ahora = Date.now();
    const r = await db.query(
      `UPDATE driver_solicitudes SET estado = 'abierta', "abiertaAtMs" = $2 WHERE id = $1 AND estado = 'pendiente' RETURNING id`,
      [s.id, ahora],
    );
    if (r.rows[0]) await evento(db, s.id, "abierta", "conductor");
  }

  const campos = normalizarCampos(s.campos);
  const confirmar: Record<string, string> = {};
  if (campos.includes("matricula") && e.conocidos.matricula) confirmar.matricula = e.conocidos.matricula;
  if (campos.includes("matriculaRemolque") && e.conocidos.matriculaRemolque) confirmar.matriculaRemolque = e.conocidos.matriculaRemolque;

  const resp = await db.query(`SELECT "recibidaAtMs", datos, complementos FROM driver_respuestas WHERE "solicitudId" = $1`, [s.id]);
  const ef = estadoEfectivo(s);
  const r0 = resp.rows[0];
  // Lo que dejó en blanco, y de eso lo que de verdad falta (ver faltanDeVerdad).
  const sinDato = r0 ? camposSinDato(campos, r0.datos ?? {}) : [];
  const faltan = r0 ? faltanDeVerdad(sinDato, r0.datos ?? {}) : [];
  const faltaObservaciones = sinDato.includes("observaciones");
  const complementos = Array.isArray(r0?.complementos) ? r0.complementos : [];
  return {
    estado: ef === "incorporada" ? "respondida" : ef,
    campos,
    idioma: s.idioma,
    firma: e.firma,
    referencia: e.referencia,
    mensaje: s.mensaje,
    confirmar,
    expiraAtMs: Number(s.expiraAtMs),
    recibidaAtMs: r0 ? Number(r0.recibidaAtMs) : null,
    maxFotos: MAX_FOTOS,
    faltan,
    // «Algo más» va aparte: no es un dato que falte, pero se puede añadir.
    faltaObservaciones,
    puedeCompletar: (faltan.length > 0 || faltaObservaciones) && admiteComplemento(s),
    // Solo la ubicación, y solo a quien tiene el enlace con el que la mandó:
    // para que vea dónde dijo que estaba al añadir lo que falta.
    enviado: ubicacionEnviada(r0?.datos),
    revisada: ef === "incorporada",
    completadaAtMs: complementos.length ? Number(complementos[complementos.length - 1].atMs) : null,
  };
}

function ubicacionEnviada(datos: unknown): { ubicacion: { lat: number | null; lng: number | null; direccion: string | null } } | null {
  const u = (datos as DatosRespuesta | null | undefined)?.ubicacion;
  if (!u) return null;
  return { ubicacion: { lat: u.lat ?? null, lng: u.lng ?? null, direccion: u.direccion ?? null } };
}

/** Campos pedidos que no tienen dato en la respuesta guardada. */
function camposSinDato(campos: readonly CampoDriver[], datos: Record<string, unknown>): CampoDriver[] {
  return campos.filter((c) => {
    const v = datos[c];
    if (v == null || v === "") return true;
    return Array.isArray(v) && v.length === 0;
  });
}

export async function subirFoto(token: unknown, buf: Buffer | undefined) {
  const s = await solicitudPorToken(token);
  if (!s || !admiteLectura(s)) throw ENLACE_NO_VALIDO();
  await exigirModuloActivo(s);
  if (!admiteRespuesta(s) && !(await fotosPorCompletar(s))) throw new ErrorDriver(409, "ya_respondida", "Ya has enviado tus datos");
  if (!(s.permisos ?? []).includes("fotos")) throw new ErrorDriver(403, "sin_permiso", "Este enlace no admite fotos");
  if (!buf?.length) throw new ErrorDriver(422, "sin_archivo", "No ha llegado ninguna foto");
  if (buf.length > MAX_BYTES_FOTO) throw new ErrorDriver(413, "demasiado_grande", "La foto es demasiado grande");
  const tipo = tipoDeImagen(buf);
  if (!tipo) throw new ErrorDriver(415, "formato", "Solo se admiten fotos (JPG, PNG o WEBP)");
  // HEIC: el servidor no puede quitarle los metadatos, así que no se guarda.
  // Safari en iPhone ya la convierte a JPEG al subirla desde la página.
  if (tipo.mime === "image/heic") throw new ErrorDriver(415, "formato_heic", "Este formato de foto no se admite. Hazla con la cámara desde esta página.");

  // La huella es la del ORIGINAL: un reintento de la misma foto se reconoce
  // aunque el JPEG procesado salga con algún byte distinto.
  const sha = huella(buf);
  const ya = await db.query(`SELECT id FROM driver_archivos WHERE "solicitudId" = $1 AND sha256 = $2`, [s.id, sha]);
  // Reintento de la misma foto tras perder la conexión: misma respuesta.
  if (ya.rows[0]) return { id: Number(ya.rows[0].id), repetida: true };

  const n = await db.query(`SELECT COUNT(*)::int AS n FROM driver_archivos WHERE "solicitudId" = $1`, [s.id]);
  if (n.rows[0].n >= MAX_FOTOS) throw new ErrorDriver(409, "demasiadas_fotos", `Como máximo ${MAX_FOTOS} fotos`);

  const limpia = await procesarFoto(buf);
  if (!limpia) throw new ErrorDriver(415, "formato", "No se ha podido leer la foto. Prueba a hacerla otra vez.");

  const ruta = `driver/${s.sistema}/${s.expedienteId}/${s.id}/${sha.slice(0, 24)}.jpg`;
  await almacen().guardar(ruta, limpia, "image/jpeg");
  const r = await db.query(
    `INSERT INTO driver_archivos ("solicitudId", ruta, mime, bytes, sha256, "creadoAtMs")
     VALUES ($1,$2,'image/jpeg',$3,$4,$5)
     ON CONFLICT ("solicitudId", sha256) DO UPDATE SET sha256 = EXCLUDED.sha256
     RETURNING id`,
    [s.id, ruta, limpia.length, sha, Date.now()],
  );
  await evento(db, s.id, "foto", "conductor", { bytesOriginal: buf.length, bytes: limpia.length, origen: tipo.mime });
  return { id: Number(r.rows[0].id), repetida: false };
}

/**
 * La respuesta del conductor.
 *
 * Idempotente por `Idempotency-Key`: si se corta la conexión después de
 * guardar y el móvil reintenta, recibe la misma confirmación. Con otra clave,
 * una vez respondida, es 409: el enlace es de un solo uso.
 */
export async function responder(token: unknown, clave: unknown, entrada: unknown) {
  if (!claveIdempotenciaValida(clave)) throw new ErrorDriver(400, "falta_clave", "Falta la clave de idempotencia");
  const res = await enTransaccion(async (c) => {
    const s = await solicitudPorToken(token, c, true);
    if (!s) throw ENLACE_NO_VALIDO();
    await exigirModuloActivo(s, c);
    const previa = await c.query(`SELECT "idempotencyKey", "recibidaAtMs" FROM driver_respuestas WHERE "solicitudId" = $1`, [s.id]);
    if (previa.rows[0]) {
      if (previa.rows[0].idempotencyKey === clave) {
        return { s, recibidaAtMs: Number(previa.rows[0].recibidaAtMs), repetida: true };
      }
      throw new ErrorDriver(409, "ya_respondida", "Ya has enviado tus datos");
    }
    if (!admiteRespuesta(s)) throw ENLACE_NO_VALIDO();

    const campos = normalizarCampos(s.campos);
    const fotos = await c.query(`SELECT id FROM driver_archivos WHERE "solicitudId" = $1`, [s.id]);
    const v = validarRespuesta(campos, entrada, fotos.rows.map((f) => Number(f.id)));
    if (v.ok === false) throw new ErrorDriver(422, "datos_invalidos", "Revisa los datos", (v as { errores: unknown }).errores);
    const valido = v as { datos: DatosRespuesta; ignorados: string[] };

    const ahora = Date.now();
    await c.query(
      `INSERT INTO driver_respuestas ("solicitudId", "idempotencyKey", datos, ignorados, "recibidaAtMs")
       VALUES ($1,$2,$3,$4,$5)`,
      [s.id, clave, JSON.stringify(valido.datos), JSON.stringify(valido.ignorados), ahora],
    );
    await c.query(`UPDATE driver_solicitudes SET estado = 'respondida', "respondidaAtMs" = $2 WHERE id = $1`, [s.id, ahora]);
    await evento(c, s.id, "respondida", "conductor", { campos: Object.keys(valido.datos), ignorados: valido.ignorados });
    return { s, recibidaAtMs: ahora, repetida: false };
  });

  if (!res.repetida) {
    void registrarEvento({
      system: res.s.sistema,
      tenantId: res.s.tenantId,
      assistanceId: Number(res.s.expedienteId),
      eventType: "DRIVER_INFO_RECEIVED",
      actorType: "system",
      actorName: "Conductor (Mobilink Driver)",
      payload: { solicitudId: res.s.id },
      dedupeKey: `driver:respuesta:${res.s.id}`,
    });
  }
  return { ok: true, recibidaAtMs: res.recibidaAtMs, repetida: res.repetida };
}

/** ¿Contestó sin fotos y todavía puede añadirlas? */
async function fotosPorCompletar(s: Parameters<typeof admiteComplemento>[0] & { id: number; campos: unknown }): Promise<boolean> {
  if (!admiteComplemento(s) || !normalizarCampos(s.campos).includes("fotos")) return false;
  const r = await db.query(`SELECT datos FROM driver_respuestas WHERE "solicitudId" = $1`, [s.id]);
  return Boolean(r.rows[0]) && camposSinDato(["fotos"], r.rows[0].datos ?? {}).length > 0;
}

/**
 * El conductor añade lo que dejó en blanco al enviar.
 *
 * Mientras la central no haya incorporado la respuesta y el enlace siga vivo.
 * Solo se aceptan los campos que estaban vacíos: lo ya contestado no se puede
 * cambiar por aquí (lo que llegue para esos campos se ignora). Idempotente por
 * `Idempotency-Key`, como la respuesta.
 */
export async function complementar(token: unknown, clave: unknown, entrada: unknown) {
  if (!claveIdempotenciaValida(clave)) throw new ErrorDriver(400, "falta_clave", "Falta la clave de idempotencia");
  const res = await enTransaccion(async (c) => {
    const s = await solicitudPorToken(token, c, true);
    if (!s) throw ENLACE_NO_VALIDO();
    await exigirModuloActivo(s, c);
    const r = await c.query(`SELECT * FROM driver_respuestas WHERE "solicitudId" = $1 FOR UPDATE`, [s.id]);
    const resp = r.rows[0];
    const previos: { clave: string; campos: string[]; atMs: number }[] = Array.isArray(resp?.complementos) ? resp.complementos : [];
    const repetido = previos.find((x) => x.clave === clave);
    if (resp && repetido) return { s, atMs: Number(repetido.atMs), campos: repetido.campos, n: previos.length, repetida: true };
    if (!resp) throw new ErrorDriver(409, "sin_respuesta", "Todavía no has enviado tus datos");
    if (s.estado === "incorporada") throw new ErrorDriver(409, "ya_revisada", "La central ya ha revisado tus datos");
    if (!admiteComplemento(s)) throw ENLACE_NO_VALIDO();

    const datosPrevios: DatosRespuesta = resp.datos ?? {};
    const faltan = camposSinDato(normalizarCampos(s.campos), datosPrevios as Record<string, unknown>);
    if (!faltan.length) throw new ErrorDriver(409, "nada_que_completar", "Ya has enviado todos los datos");
    const fotos = await c.query(`SELECT id FROM driver_archivos WHERE "solicitudId" = $1`, [s.id]);
    // Se valida contra lo que falta: lo ya contestado queda fuera (ignorado).
    const v = validarRespuesta(faltan, entrada, fotos.rows.map((f) => Number(f.id)));
    if (v.ok === false) throw new ErrorDriver(422, "datos_invalidos", "Revisa los datos", (v as { errores: unknown }).errores);
    const nuevos = (v as { datos: DatosRespuesta }).datos;
    const campos = Object.keys(nuevos);
    if (!campos.length) throw new ErrorDriver(422, "sin_datos", "No has añadido ningún dato");

    const ahora = Date.now();
    const complementos = [...previos, { clave, campos, atMs: ahora }];
    await c.query(
      `UPDATE driver_respuestas SET datos = $2, complementos = $3 WHERE id = $1`,
      [resp.id, JSON.stringify({ ...datosPrevios, ...nuevos }), JSON.stringify(complementos)],
    );
    await evento(c, s.id, "completada", "conductor", { campos });
    return { s, atMs: ahora, campos, n: complementos.length, repetida: false };
  });

  if (!res.repetida) {
    void registrarEvento({
      system: res.s.sistema,
      tenantId: res.s.tenantId,
      assistanceId: Number(res.s.expedienteId),
      eventType: "DRIVER_INFO_COMPLETED",
      actorType: "system",
      actorName: "Conductor (Mobilink Driver)",
      payload: { solicitudId: res.s.id, campos: res.campos },
      dedupeKey: `driver:complemento:${res.s.id}:${res.n}`,
    });
  }
  return { ok: true, completadaAtMs: res.atMs, campos: res.campos, repetida: res.repetida };
}

/**
 * Fotos huérfanas: las de solicitudes que nunca se contestaron y ya no se
 * pueden contestar (revocadas, o caducadas hace más de `diasGracia` días).
 * Nadie las va a revisar y no deben quedarse guardadas. Se borra primero el
 * fichero y después la fila; si el almacén falla, la fila se queda para el
 * siguiente barrido.
 *
 * Las fotos de solicitudes CONTESTADAS no se tocan aquí: su conservación es
 * una decisión de negocio pendiente (docs/mobilink-driver.md).
 */
export async function limpiarHuerfanos(ahoraMs = Date.now(), diasGracia = 7): Promise<number> {
  const limite = ahoraMs - diasGracia * 86_400_000;
  const r = await db.query(
    `SELECT f.id, f.ruta
       FROM driver_archivos f
       JOIN driver_solicitudes s ON s.id = f."solicitudId"
       LEFT JOIN driver_respuestas r ON r."solicitudId" = s.id
      WHERE r.id IS NULL
        AND ((s."revocadaAtMs" IS NOT NULL AND s."revocadaAtMs" < $1) OR s."expiraAtMs" < $1)
      LIMIT 500`,
    [limite],
  );
  let borradas = 0;
  for (const f of r.rows) {
    try {
      await almacen().borrar(f.ruta);
      await db.query(`DELETE FROM driver_archivos WHERE id = $1`, [f.id]);
      borradas++;
    } catch (e: any) {
      console.error("[Driver] no se ha podido borrar una foto huérfana:", e?.message);
    }
  }
  return borradas;
}

/**
 * Para la lista de asistencias del panel: qué expedientes tienen al conductor
 * con algo pendiente.
 *
 *   · «respondida»: hay una respuesta sin incorporar. `atMs` es la última vez
 *     que el conductor mandó algo (la respuesta o lo que añadió después).
 *   · «esperando»: se le mandó un enlace que sigue vivo y no ha contestado.
 *
 * Si hay las dos cosas, manda «respondida»: es lo que pide trabajo. Los
 * expedientes sin nada de eso no salen.
 */
export type EstadoConductor = { id: number; estado: "respondida" | "esperando"; atMs: number | null };

export async function resumenConductor(sistema: SistemaDriver, ambito: Ambito, ahoraMs = Date.now()): Promise<EstadoConductor[]> {
  const params: unknown[] = [sistema, ahoraMs];
  let filtro = "";
  if (tenantDeAmbito(ambito) != null) { params.push(tenantDeAmbito(ambito)); filtro = ` AND s."tenantId" = $3`; }
  const r = await db.query(
    `SELECT s."expedienteId" AS id,
            bool_or(s.estado = 'respondida') AS respondida,
            MAX(CASE WHEN s.estado = 'respondida' THEN GREATEST(
                  COALESCE(s."respondidaAtMs", 0),
                  COALESCE((SELECT MAX((c->>'atMs')::bigint) FROM jsonb_array_elements(COALESCE(r.complementos, '[]'::jsonb)) c), 0))
                END) AS "respondidaAtMs",
            bool_or(s.estado IN ('pendiente', 'abierta') AND s."revocadaAtMs" IS NULL AND s."expiraAtMs" > $2) AS esperando
       FROM driver_solicitudes s
       LEFT JOIN driver_respuestas r ON r."solicitudId" = s.id
      WHERE s.sistema = $1${filtro}
      GROUP BY s."expedienteId"`,
    params,
  );
  const out: EstadoConductor[] = [];
  for (const x of r.rows) {
    if (x.respondida) out.push({ id: Number(x.id), estado: "respondida", atMs: x.respondidaAtMs == null ? null : Number(x.respondidaAtMs) });
    else if (x.esperando) out.push({ id: Number(x.id), estado: "esperando", atMs: null });
  }
  return out;
}

/** Para el panel de Assist/Central: cuántas respuestas esperan revisión en una lista de expedientes. */
export async function pendientesDeRevisar(sistema: SistemaDriver, ambito: Ambito): Promise<number[]> {
  const params: unknown[] = [sistema];
  let filtro = "";
  if (tenantDeAmbito(ambito) != null) { params.push(tenantDeAmbito(ambito)); filtro = ` AND "tenantId" = $2`; }
  const r = await db.query(
    `SELECT DISTINCT "expedienteId" FROM driver_solicitudes WHERE sistema = $1 AND estado = 'respondida'${filtro}`, params);
  return r.rows.map((x) => Number(x.expedienteId));
}

