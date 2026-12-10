/**
 * Avisos de WhatsApp de Assist · las puertas de entrada desde `server/index.ts`.
 *
 * Tres situaciones:
 *
 *   1. Alta de una asistencia con «enviar seguimiento» marcado:
 *      `altaConSeguimiento` mete el INSERT de la asistencia y el del aviso en
 *      la MISMA transacción. O existen los dos, o ninguno.
 *   2. «Reenviar seguimiento» desde la ficha: `encolarSeguimientoManual`.
 *   3. Cambios de estado (asignada, en camino, finalizada):
 *      `encolarAvisoEstado`, que sustituye al envío directo cuando el outbox
 *      está activo.
 *
 * En modo `legado` ninguna de las tres hace nada nuevo: `altaConSeguimiento`
 * ejecuta el INSERT tal cual, como siempre, y las otras dos ni se llaman (lo
 * comprueba `index.ts` antes).
 */

import { randomUUID } from "node:crypto";

import type { PoolClient, QueryResult } from "pg";

import db from "../../db.ts";
import { modoNotificaciones, outboxActivo } from "./config.ts";
import { ETIQUETA_ESTADO, type EstadoAviso } from "./estados.ts";
import { contentSidDe, telefonoE164, VARIABLE_PLANTILLA, variablesDe, type DatosAsistencia, type TipoAviso } from "./plantillas.ts";
import { guardarFalloDeEncolado, type FalloEncolado } from "./recuperacion.ts";
import { avisoEnCurso, encolar, type Consultor, type FilaAviso } from "./repositorio.ts";
import { procesarAhora } from "./worker.ts";

/** Lo que se le cuenta al panel de un aviso. */
export type ResumenAviso = {
  id: number;
  tipo: TipoAviso;
  estado: EstadoAviso;
  etiqueta: string;
  motivo: string | null;
  modo: "simulado" | "real";
  nuevo: boolean;
};

export function resumen(a: FilaAviso, nuevo = true): ResumenAviso {
  return { id: a.id, tipo: a.tipo, estado: a.estado, etiqueta: ETIQUETA_ESTADO[a.estado], motivo: a.motivo, modo: a.modo, nuevo };
}

type Asistencia = DatosAsistencia & {
  id: number; customerPhone?: string | null; trackingToken?: string | null; reportToken?: string | null;
};

async function encolarTipo(c: Consultor, p: {
  tipo: TipoAviso; clave: string; asistencia: Asistencia; autorizadoPor: string | null;
  urls: { seguimiento?: string | null; informe?: string | null }; urlEstado: string | null; ahoraMs: number;
}) {
  const modo = modoNotificaciones();
  if (modo === "legado") throw new Error("encolar con el outbox en modo legado");
  const telefono = telefonoE164(p.asistencia.customerPhone) || null;
  const variables = variablesDe(p.tipo, p.asistencia, p.urls);
  const contentSid = contentSidDe(p.tipo);
  const omitidoPor = !telefono
    ? "sin teléfono válido del conductor"
    : !variables
      ? "falta el enlace que necesita el aviso"
      : null;
  return encolar(c, {
    asistenciaId: p.asistencia.id, tipo: p.tipo, clave: p.clave, modo,
    telefonoE164: telefono, autorizadoPor: p.autorizadoPor,
    plantillaVar: VARIABLE_PLANTILLA[p.tipo], contentSid, variables, urlEstado: p.urlEstado,
    omitidoPor, ahoraMs: p.ahoraMs,
  });
}

export type OpcionesSeguimientoAlta = {
  quiereSeguimiento: boolean;
  autorizadoPor: string | null;
  urlSeguimiento: (fila: any) => string;
  urlEstado: string | null;
};

/** ¿El alta tiene que encolar el seguimiento? Solo con el outbox activo y la casilla marcada. */
export function altaLlevaSeguimiento(opts: OpcionesSeguimientoAlta): boolean {
  return outboxActivo() && opts.quiereSeguimiento;
}

/**
 * Encola el seguimiento del alta con el cliente de la transacción del alta.
 * Lo usan `altaConSeguimiento` y el alta idempotente (assist/altaIdempotente).
 */
export async function encolarSeguimientoDeAlta(
  cliente: Consultor, filaAsistencia: any, opts: OpcionesSeguimientoAlta,
): Promise<ResumenAviso> {
  const { aviso, nuevo } = await encolarTipo(cliente, {
    tipo: "seguimiento",
    clave: `seguimiento:alta:${filaAsistencia.id}`,
    asistencia: filaAsistencia,
    autorizadoPor: opts.autorizadoPor,
    urls: { seguimiento: opts.urlSeguimiento(filaAsistencia) },
    urlEstado: opts.urlEstado,
    ahoraMs: Date.now(),
  });
  return resumen(aviso, nuevo);
}

/**
 * El alta y su aviso de seguimiento, juntos o ninguno.
 *
 * `insertar` es el INSERT de la asistencia tal cual está en `index.ts`, que
 * recibe con qué ejecutarlo. En modo legado (o sin seguimiento pedido) se le
 * pasa el pool de siempre y no hay transacción: exactamente lo de antes.
 */
export async function altaConSeguimiento(
  opts: OpcionesSeguimientoAlta,
  insertar: (c: Consultor) => Promise<QueryResult>,
): Promise<QueryResult & { avisoSeguimiento?: ResumenAviso }> {
  if (!altaLlevaSeguimiento(opts)) return insertar(db);

  const cliente: PoolClient = await db.connect();
  let resultado: QueryResult & { avisoSeguimiento?: ResumenAviso };
  try {
    await cliente.query("BEGIN");
    resultado = await insertar(cliente);
    resultado.avisoSeguimiento = await encolarSeguimientoDeAlta(cliente, resultado.rows[0], opts);
    await cliente.query("COMMIT");
  } catch (e) {
    await cliente.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    cliente.release();
  }
  procesarAhora();
  return resultado;
}

/**
 * «Enviar seguimiento» desde la ficha. Si ya hay uno que todavía puede salir
 * (en cola, enviándose o incierto) no se crea otro: se devuelve ese con 409,
 * para que una doble pulsación no mande dos WhatsApp.
 */
export async function encolarSeguimientoManual(p: {
  asistencia: Asistencia; autorizadoPor: string | null; urlSeguimiento: string; urlEstado: string | null;
}): Promise<{ http: number; aviso: ResumenAviso }> {
  const enCurso = await avisoEnCurso(db, p.asistencia.id, "seguimiento");
  if (enCurso) return { http: 409, aviso: resumen(enCurso, false) };
  const ahoraMs = Date.now();
  const { aviso, nuevo } = await encolarTipo(db, {
    tipo: "seguimiento", clave: `seguimiento:manual:${p.asistencia.id}:${ahoraMs}`,
    asistencia: p.asistencia, autorizadoPor: p.autorizadoPor,
    urls: { seguimiento: p.urlSeguimiento }, urlEstado: p.urlEstado, ahoraMs,
  });
  procesarAhora();
  return { http: nuevo ? 202 : 409, aviso: resumen(aviso, nuevo) };
}

/** La base pública a partir de la URL de estado (`<base>/api/whatsapp/status`). */
function baseDe(urlEstado: string | null): string | null {
  const u = String(urlEstado ?? "").trim();
  const i = u.indexOf("/api/whatsapp/status");
  return i > 0 ? u.slice(0, i) : null;
}

/**
 * Los enlaces del aviso. Se usan los que pasa quien llama y, si falta alguno,
 * se construye con el token de la asistencia: `send-eta` de la app del técnico
 * no pasa el de seguimiento, y sin él el «en camino» nacería omitido y, al ser
 * uno por asistencia, bloquearía el bueno que llega después.
 */
export function urlsDelAviso(
  asistencia: { trackingToken?: string | null; reportToken?: string | null },
  extra: { trackingUrl?: string; reportUrl?: string } | undefined,
  base: string | null,
): { seguimiento: string | null; informe: string | null } {
  const token = String(asistencia.trackingToken ?? "").trim();
  const informe = String(asistencia.reportToken ?? "").trim();
  return {
    seguimiento: extra?.trackingUrl || (base && token ? `${base}/seguimiento/${token}` : null),
    informe: extra?.reportUrl || (base && informe ? `${base}/informe/${informe}` : null),
  };
}

function tipoDeEstado(estado: string): TipoAviso | null {
  return estado === "asignada" ? "asignada" : estado === "en_camino" ? "en_camino" : estado === "finalizada" ? "finalizada" : null;
}

/**
 * Aviso de cambio de estado. Uno por asistencia y tipo: la clave lo garantiza
 * aunque el mismo estado se dispare desde dos sitios (botón, Webfleet, app).
 *
 * Devuelve la misma forma que `sendRoadsideStatusWhatsApp` para no tocar a los
 * que lo llaman: `queued` cuando queda en cola, `skipped` si no procede.
 *
 * Las cinco rutas que cambian el estado ya encolan el aviso DENTRO de su
 * transacción (`cambiarEstadoConAviso`), así que aquí normalmente se encuentra
 * el aviso ya creado y no se hace nada. Esta llamada queda para lo que no
 * cambia el estado (reenviar la ETA desde la ficha).
 *
 * Si encolar falla, se guarda el fallo en la base para que el worker lo
 * reintente. Si ni eso se puede, se devuelve `failed` a quien llama (que lo
 * enseña); no se guarda nada solo en memoria.
 */
export async function encolarAvisoEstado(
  asistencia: Asistencia,
  estado: string,
  extra: { trackingUrl?: string; reportUrl?: string } | undefined,
  urlEstado: string | null,
): Promise<{ status: "queued" | "skipped" | "failed"; reason?: string; aviso?: ResumenAviso }> {
  const tipo = tipoDeEstado(estado);
  if (!tipo) return { status: "skipped", reason: `estado ${estado} sin aviso` };
  const urls = urlsDelAviso(asistencia, extra, baseDe(urlEstado));
  const clave = `${tipo}:${asistencia.id}`;
  const ahoraMs = Date.now();
  let r: { aviso: FilaAviso; nuevo: boolean };
  try {
    r = await encolarTipo(db, {
      tipo, clave, asistencia, autorizadoPor: "sistema (cambio de estado)", urls, urlEstado, ahoraMs,
    });
  } catch (e: any) {
    const guardado = await guardarFalloDeEncolado(db, {
      asistenciaId: asistencia.id, tipo, clave, urls, urlEstado, modo: modoNotificaciones() as "simulado" | "real",
      error: String(e?.message ?? e), atMs: ahoraMs,
    }).then(() => true, (e2: any) => {
      console.error(`[Avisos Assist] no se pudo encolar ${clave} ni guardar el fallo:`, e2?.message ?? e2);
      return false;
    });
    return guardado
      ? { status: "queued", reason: "no se pudo encolar; queda guardado y se reintentará" }
      : { status: "failed", reason: "no se pudo encolar el aviso (base de datos no disponible)" };
  }
  const { aviso, nuevo } = r;
  if (nuevo) procesarAhora();
  if (aviso.estado === "omitida") return { status: "skipped", reason: aviso.motivo ?? "omitido", aviso: resumen(aviso, nuevo) };
  return { status: "queued", reason: nuevo ? "en cola" : "ya estaba en cola o enviado", aviso: resumen(aviso, nuevo) };
}

/** Qué aviso pide un cambio de estado, según la fila ya actualizada. */
export type AvisoDelCambio = {
  estado: string;
  extra?: { trackingUrl?: string; reportUrl?: string };
} | null;

/**
 * El cambio de estado y su aviso, en una transacción: o se guardan los dos, o
 * ninguno. Es lo que pide «no perder un aviso aunque el proceso caiga entre el
 * cambio de estado y el encolado».
 *
 *   · `actualizar` es el UPDATE de siempre (con RETURNING *), que recibe con
 *     qué ejecutarlo.
 *   · `avisoDe(fila)` decide con la fila actualizada si toca aviso: es la
 *     misma condición que tenía cada ruta antes de llamar al envío.
 *
 * El aviso va en un SAVEPOINT: si encolar falla (plantilla, datos raros), se
 * deshace solo el aviso, se anota el fallo DENTRO de la misma transacción y
 * el cambio de estado sigue adelante. Si ni el fallo se puede anotar, la base
 * no está escribiendo y la transacción entera falla: el estado tampoco
 * cambia y quien llama recibe el error, igual que si fallara el UPDATE. En
 * ningún caso queda un estado cambiado sin su aviso o su fallo guardado.
 *
 * En modo legado (o con el outbox apagado) es exactamente el UPDATE de antes,
 * sin transacción.
 */
export async function cambiarEstadoConAviso(
  actualizar: (c: Consultor) => Promise<QueryResult>,
  avisoDe: (fila: any) => AvisoDelCambio,
  urlEstado: string | null,
): Promise<QueryResult> {
  if (!outboxActivo()) return actualizar(db);
  const cliente: PoolClient = await db.connect();
  let hayAviso = false;
  try {
    await cliente.query("BEGIN");
    const resultado = await actualizar(cliente);
    let fila = resultado.rows[0];
    /*
     * El token del informe se genera al finalizar (`cierre/finalizacion.ts`),
     * pero DESPUÉS del UPDATE y fuera de él. El aviso «finalizada» lleva el
     * enlace del informe, así que, para que vaya en esta misma transacción, se
     * genera aquí con el mismo criterio (solo si no tiene). El de
     * `finalizacion.ts` lo encuentra puesto y no hace nada.
     */
    if (fila && fila.status === "finalizada" && !fila.reportToken) {
      const rt = await cliente.query(
        `UPDATE roadside_assistances SET "reportToken" = $2 WHERE id = $1 AND "reportToken" IS NULL RETURNING *`,
        [fila.id, randomUUID()],
      );
      if (rt.rows[0]) {
        fila = rt.rows[0];
        resultado.rows[0] = fila;
      }
    }
    const pedido = fila ? avisoDe(fila) : null;
    const tipo = pedido ? tipoDeEstado(pedido.estado) : null;
    if (fila && pedido && tipo) {
      const asistencia: Asistencia = { ...fila, id: Number(fila.id) };
      const urls = urlsDelAviso(asistencia, pedido.extra, baseDe(urlEstado));
      const clave = `${tipo}:${asistencia.id}`;
      const ahoraMs = Date.now();
      await cliente.query("SAVEPOINT aviso_estado");
      try {
        await encolarTipo(cliente, {
          tipo, clave, asistencia, autorizadoPor: "sistema (cambio de estado)", urls, urlEstado, ahoraMs,
        });
        await cliente.query("RELEASE SAVEPOINT aviso_estado");
      } catch (e: any) {
        await cliente.query("ROLLBACK TO SAVEPOINT aviso_estado");
        await guardarFalloDeEncolado(cliente, {
          asistenciaId: asistencia.id, tipo, clave, urls, urlEstado,
          modo: modoNotificaciones() as "simulado" | "real", error: String(e?.message ?? e), atMs: ahoraMs,
        });
      }
      hayAviso = true;
    }
    await cliente.query("COMMIT");
    return resultado;
  } catch (e) {
    await cliente.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    cliente.release();
    if (hayAviso) procesarAhora();
  }
}

/**
 * Reintento de un encolado que falló (lo llama el worker). Recarga la
 * asistencia: el teléfono y los datos son los de ahora. Idempotente por clave.
 */
export async function reencolarFallido(f: FalloEncolado): Promise<{ hecho: boolean; motivo: string }> {
  const r = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1`, [f.asistenciaId]);
  if (!r.rows[0]) return { hecho: true, motivo: "la asistencia ya no existe" };
  const { aviso, nuevo } = await encolarTipo(db, {
    tipo: f.tipo, clave: f.clave, asistencia: { ...r.rows[0], id: Number(r.rows[0].id) },
    autorizadoPor: "sistema (cambio de estado, reintento)", urls: f.urls, urlEstado: f.urlEstado,
    // La vigencia cuenta desde el cambio de estado, no desde el reintento.
    ahoraMs: f.atMs,
  });
  return { hecho: true, motivo: nuevo ? `encolado como aviso #${aviso.id}` : `ya existía el aviso #${aviso.id}` };
}
