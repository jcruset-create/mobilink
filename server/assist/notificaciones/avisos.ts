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

import type { PoolClient, QueryResult } from "pg";

import db from "../../db.ts";
import { modoNotificaciones, outboxActivo } from "./config.ts";
import { ETIQUETA_ESTADO, type EstadoAviso } from "./estados.ts";
import { contentSidDe, telefonoE164, VARIABLE_PLANTILLA, variablesDe, type DatosAsistencia, type TipoAviso } from "./plantillas.ts";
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

type Asistencia = DatosAsistencia & { id: number; customerPhone?: string | null };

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

/**
 * El alta y su aviso de seguimiento, juntos o ninguno.
 *
 * `insertar` es el INSERT de la asistencia tal cual está en `index.ts`, que
 * recibe con qué ejecutarlo. En modo legado (o sin seguimiento pedido) se le
 * pasa el pool de siempre y no hay transacción: exactamente lo de antes.
 */
export async function altaConSeguimiento(
  opts: {
    quiereSeguimiento: boolean;
    autorizadoPor: string | null;
    urlSeguimiento: (fila: any) => string;
    urlEstado: string | null;
  },
  insertar: (c: Consultor) => Promise<QueryResult>,
): Promise<QueryResult & { avisoSeguimiento?: ResumenAviso }> {
  if (!outboxActivo() || !opts.quiereSeguimiento) return insertar(db);

  const cliente: PoolClient = await db.connect();
  let resultado: QueryResult & { avisoSeguimiento?: ResumenAviso };
  try {
    await cliente.query("BEGIN");
    resultado = await insertar(cliente);
    const filaAsistencia = resultado.rows[0];
    const ahoraMs = Date.now();
    const { aviso, nuevo } = await encolarTipo(cliente, {
      tipo: "seguimiento",
      clave: `seguimiento:alta:${filaAsistencia.id}`,
      asistencia: filaAsistencia,
      autorizadoPor: opts.autorizadoPor,
      urls: { seguimiento: opts.urlSeguimiento(filaAsistencia) },
      urlEstado: opts.urlEstado,
      ahoraMs,
    });
    await cliente.query("COMMIT");
    resultado.avisoSeguimiento = resumen(aviso, nuevo);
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

/**
 * Aviso de cambio de estado. Uno por asistencia y tipo: la clave lo garantiza
 * aunque el mismo estado se dispare desde dos sitios (botón, Webfleet, app).
 *
 * Devuelve la misma forma que `sendRoadsideStatusWhatsApp` para no tocar a los
 * que lo llaman: `queued` cuando queda en cola, `skipped` si no procede.
 */
export async function encolarAvisoEstado(
  asistencia: Asistencia,
  estado: string,
  extra: { trackingUrl?: string; reportUrl?: string } | undefined,
  urlEstado: string | null,
): Promise<{ status: "queued" | "skipped"; reason?: string; aviso?: ResumenAviso }> {
  const tipo: TipoAviso | null = estado === "asignada" ? "asignada" : estado === "en_camino" ? "en_camino" : estado === "finalizada" ? "finalizada" : null;
  if (!tipo) return { status: "skipped", reason: `estado ${estado} sin aviso` };
  const { aviso, nuevo } = await encolarTipo(db, {
    tipo, clave: `${tipo}:${asistencia.id}`, asistencia,
    autorizadoPor: "sistema (cambio de estado)",
    urls: { seguimiento: extra?.trackingUrl ?? null, informe: extra?.reportUrl ?? null },
    urlEstado, ahoraMs: Date.now(),
  });
  if (nuevo) procesarAhora();
  if (aviso.estado === "omitida") return { status: "skipped", reason: aviso.motivo ?? "omitido", aviso: resumen(aviso, nuevo) };
  return { status: "queued", reason: nuevo ? "en cola" : "ya estaba en cola o enviado", aviso: resumen(aviso, nuevo) };
}
