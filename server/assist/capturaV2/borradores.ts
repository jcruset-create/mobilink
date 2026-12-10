/**
 * Captura WhatsApp v2 · borradores del alta, guardados en el servidor.
 *
 * Un borrador es el alta en preparación: sobrevive al cierre de Safari, a la
 * pérdida de cobertura, a una recarga y a un reinicio del servidor. Lleva su
 * clave de alta (la de A2), así que crear la asistencia desde él es
 * idempotente.
 *
 *   abierto ──enviar──▶ enviando ──alta──▶ convertido
 *      │                    │
 *      │ 72 h sin tocar     └─ NUNCA caduca solo: se resuelve consultando la
 *      ▼                       clave en A2 (creada → convertido; anulada →
 *   caducado ──(30 días)──▶ purgado          descartado) o por el operador.
 *      │ recuperar → abierto
 *   descartado ──(30 días)──▶ purgado
 *
 * Solo lo ve y lo toca quien lo creó, dentro de su ámbito. Un id ajeno da
 * 404, igual que uno que no existe.
 */

import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";

import db from "../../db.ts";
import { anularClave } from "../altaIdempotente/alta.ts";
import { caducidadBorradorMs, conservacionMs } from "./config.ts";
import { aplicarAccion, CAMPOS, ErrorCampo, faltan, pendientesDeRevision, type Accion, type Datos } from "./campos.ts";
import type { Operador } from "./identidad.ts";
import { apuntar } from "./registro.ts";
import { motivo, type FilaBorrador } from "./filas.ts";

type Consultor = Pick<PoolClient, "query">;

export class ErrorBorrador extends Error {
  constructor(readonly http: number, readonly codigo: string, mensaje: string, readonly extra?: Record<string, unknown>) {
    super(mensaje);
  }
}

export type BorradorPublico = {
  id: string;
  claveAlta: string;
  estado: string;
  revision: number;
  datos: Datos;
  asistenciaId: number | null;
  creadoAtMs: number;
  actualizadoAtMs: number;
  caducaAtMs: number;
  finAtMs: number | null;
  pendientesDeRevision: string[];
  faltan: string[];
};

export function publicoBorrador(f: FilaBorrador): BorradorPublico {
  const datos = f.datos ?? {};
  return {
    id: f.id,
    claveAlta: f.claveAlta,
    estado: f.estado,
    revision: Number(f.revision),
    datos,
    asistenciaId: f.asistenciaId != null ? Number(f.asistenciaId) : null,
    creadoAtMs: Number(f.creadoAtMs),
    actualizadoAtMs: Number(f.actualizadoAtMs),
    caducaAtMs: Number(f.caducaAtMs),
    finAtMs: f.finAtMs != null ? Number(f.finAtMs) : null,
    pendientesDeRevision: pendientesDeRevision(datos),
    faltan: faltan(datos),
  };
}

export async function enTransaccion<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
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

/** El borrador del operador (bloqueado para escribir si `paraEscribir`), o 404. */
export async function borradorPropio(c: Consultor, op: Operador, id: unknown, paraEscribir = false): Promise<FilaBorrador> {
  const r = await c.query<FilaBorrador>(
    `SELECT * FROM assist_borradores_alta WHERE id = $1 AND usuario = $2 AND ambito = $3${paraEscribir ? " FOR UPDATE" : ""}`,
    [String(id ?? ""), op.usuario, op.ambito],
  );
  if (!r.rows[0] || r.rows[0].estado === "purgado") throw new ErrorBorrador(404, "NO_ENCONTRADO", "Borrador no encontrado");
  return r.rows[0];
}

export async function crearBorrador(op: Operador, ahoraMs = Date.now()): Promise<BorradorPublico> {
  return enTransaccion(async (c) => {
    const id = randomUUID();
    // Misma forma que una clave de A2 (UUID sin guiones también vale).
    const clave = randomUUID();
    const r = await c.query<FilaBorrador>(
      `INSERT INTO assist_borradores_alta (id, usuario, ambito, "claveAlta", "creadoAtMs", "actualizadoAtMs", "caducaAtMs")
       VALUES ($1, $2, $3, $4, $5, $5, $6) RETURNING *`,
      [id, op.usuario, op.ambito, clave, ahoraMs, ahoraMs + caducidadBorradorMs()],
    );
    await apuntar(c, { usuario: op.usuario, ambito: op.ambito, accion: "borrador_creado", recurso: "borrador", recursoId: id });
    return publicoBorrador(r.rows[0]);
  });
}

/** Los del operador que siguen vivos: abiertos, enviando (inciertos) y caducados recuperables. */
export async function listarBorradores(op: Operador): Promise<BorradorPublico[]> {
  const r = await db.query<FilaBorrador>(
    `SELECT * FROM assist_borradores_alta
      WHERE usuario = $1 AND ambito = $2 AND estado IN ('abierto','enviando','caducado')
      ORDER BY "actualizadoAtMs" DESC LIMIT 50`,
    [op.usuario, op.ambito],
  );
  return r.rows.map(publicoBorrador);
}

/**
 * Cambiar campos. Con `revision`: si otro dispositivo o pestaña lo cambió
 * entretanto, 409 con el borrador actual; nada se pisa sin verlo.
 */
export async function cambiarCampos(
  op: Operador, id: string, revision: unknown, cambios: { campo: string; accion: Accion }[], ahoraMs = Date.now(),
): Promise<BorradorPublico> {
  if (!Array.isArray(cambios) || !cambios.length || cambios.length > 40) {
    throw new ErrorBorrador(400, "CAMBIOS_NO_VALIDOS", "No hay cambios que guardar.");
  }
  return enTransaccion(async (c) => {
    const f = await borradorPropio(c, op, id, true);
    if (f.estado !== "abierto") {
      throw new ErrorBorrador(409, "BORRADOR_NO_EDITABLE", f.estado === "enviando"
        ? "Esta alta se está enviando: espera a saber si se ha creado."
        : "Este borrador ya no se puede cambiar.", { borrador: publicoBorrador(f) });
    }
    if (Number(revision) !== Number(f.revision)) {
      throw new ErrorBorrador(409, "BORRADOR_CAMBIADO", "El borrador ha cambiado en otro sitio. Revisa los datos actuales.", { borrador: publicoBorrador(f) });
    }
    const datos: Datos = { ...(f.datos ?? {}) };
    for (const { campo, accion } of cambios) {
      if (!CAMPOS[campo]) throw new ErrorBorrador(400, "CAMPO_DESCONOCIDO", `Campo desconocido: ${campo}`);
      let nuevo;
      try {
        nuevo = aplicarAccion(campo, datos[campo], accion, ahoraMs);
      } catch (e) {
        if (e instanceof ErrorCampo) throw new ErrorBorrador(400, e.codigo, e.message);
        throw new ErrorBorrador(400, "ACCION_NO_VALIDA", "Acción no válida");
      }
      if (nuevo) datos[campo] = nuevo;
      else delete datos[campo];
    }
    const r = await c.query<FilaBorrador>(
      `UPDATE assist_borradores_alta SET datos = $2, revision = revision + 1, "actualizadoAtMs" = $3, "caducaAtMs" = $4
        WHERE id = $1 RETURNING *`,
      [f.id, JSON.stringify(datos), ahoraMs, ahoraMs + caducidadBorradorMs()],
    );
    await apuntar(c, {
      usuario: op.usuario, ambito: op.ambito, accion: "borrador_campos", recurso: "borrador", recursoId: f.id,
      detalle: { campos: cambios.map((x) => `${x.campo}:${x.accion.accion}`) },
    });
    return publicoBorrador(r.rows[0]);
  });
}

/**
 * Antes de crear la asistencia: comprueba que no queda ninguna discrepancia
 * que exija revisión y pasa el borrador a «enviando». Desde ahí no caduca ni
 * se purga hasta saber si el alta se creó. Repetirlo es seguro.
 */
export async function prepararEnvio(op: Operador, id: string, ahoraMs = Date.now()): Promise<{ claveAlta: string; borrador: BorradorPublico }> {
  return enTransaccion(async (c) => {
    const f = await borradorPropio(c, op, id, true);
    if (f.estado === "enviando") return { claveAlta: f.claveAlta, borrador: publicoBorrador(f) };
    if (f.estado !== "abierto") throw new ErrorBorrador(409, "BORRADOR_NO_EDITABLE", "Este borrador ya no se puede enviar.", { borrador: publicoBorrador(f) });
    const pendientes = pendientesDeRevision(f.datos ?? {});
    if (pendientes.length) {
      throw new ErrorBorrador(409, "REVISION_PENDIENTE", "Hay datos contradictorios que tienes que revisar antes de crear la asistencia.", { campos: pendientes });
    }
    const r = await c.query<FilaBorrador>(
      `UPDATE assist_borradores_alta SET estado = 'enviando', "actualizadoAtMs" = $2 WHERE id = $1 RETURNING *`,
      [f.id, ahoraMs],
    );
    await apuntar(c, { usuario: op.usuario, ambito: op.ambito, accion: "borrador_enviando", recurso: "borrador", recursoId: f.id });
    return { claveAlta: f.claveAlta, borrador: publicoBorrador(r.rows[0]) };
  });
}

/**
 * Volver a editar un borrador «enviando» SIN crear: solo si la clave de alta
 * se anula antes (A2). Si la asistencia ya existía, el borrador se da por
 * convertido y se devuelve; nunca hay dos.
 */
export async function volverAEditar(op: Operador, id: string, ahoraMs = Date.now()): Promise<BorradorPublico> {
  const f = await borradorPropio(db, op, id);
  if (f.estado !== "enviando") return publicoBorrador(f);
  return resolverIncierto(op, f, "editar", ahoraMs);
}

export async function descartarBorrador(op: Operador, id: string, ahoraMs = Date.now()): Promise<BorradorPublico> {
  const f = await borradorPropio(db, op, id);
  if (f.estado === "convertido" || f.estado === "descartado") return publicoBorrador(f);
  return resolverIncierto(op, f, "descartar", ahoraMs);
}

/**
 * Anula la clave en A2 ANTES de cambiar el borrador: si la petición del alta
 * sigue en camino, al llegar encontrará la clave anulada y no creará nada. Si
 * ya se había creado, el borrador pasa a convertido con su asistencia.
 */
async function resolverIncierto(op: Operador, f: FilaBorrador, para: "editar" | "descartar", ahoraMs: number): Promise<BorradorPublico> {
  let creada: { id: number } | null = null;
  if (f.estado === "enviando" || para === "descartar") {
    const x = await anularClave({ usuario: op.usuario, ambito: op.ambito }, f.claveAlta);
    if (x.estado === "creada") creada = x.asistencia;
    else if (x.estado === "ajena") throw new ErrorBorrador(404, "NO_ENCONTRADO", "Borrador no encontrado");
  }
  return enTransaccion(async (c) => {
    const g = await borradorPropio(c, op, f.id, true);
    if (creada) {
      const r = await c.query<FilaBorrador>(
        `UPDATE assist_borradores_alta SET estado = 'convertido', "asistenciaId" = $2, "finAtMs" = $3 WHERE id = $1 RETURNING *`,
        [g.id, creada.id, ahoraMs],
      );
      await apuntar(c, { usuario: op.usuario, ambito: op.ambito, accion: "borrador_ya_creado", recurso: "borrador", recursoId: g.id, detalle: { asistenciaId: creada.id } });
      return publicoBorrador(r.rows[0]);
    }
    if (para === "descartar") {
      const r = await c.query<FilaBorrador>(
        `UPDATE assist_borradores_alta SET estado = 'descartado', "finAtMs" = $2 WHERE id = $1 RETURNING *`,
        [g.id, ahoraMs],
      );
      await apuntar(c, { usuario: op.usuario, ambito: op.ambito, accion: "borrador_descartado", recurso: "borrador", recursoId: g.id });
      return publicoBorrador(r.rows[0]);
    }
    // Volver a editar: la clave vieja está anulada, así que se le da una nueva.
    const r = await c.query<FilaBorrador>(
      `UPDATE assist_borradores_alta SET estado = 'abierto', "claveAlta" = $2, "actualizadoAtMs" = $3, "caducaAtMs" = $4, revision = revision + 1
        WHERE id = $1 RETURNING *`,
      [g.id, randomUUID(), ahoraMs, ahoraMs + caducidadBorradorMs()],
    );
    await apuntar(c, { usuario: op.usuario, ambito: op.ambito, accion: "borrador_reeditado", recurso: "borrador", recursoId: g.id });
    return publicoBorrador(r.rows[0]);
  });
}

/** Recuperar un borrador caducado (dentro de la conservación). */
export async function recuperarBorrador(op: Operador, id: string, ahoraMs = Date.now()): Promise<BorradorPublico> {
  return enTransaccion(async (c) => {
    const f = await borradorPropio(c, op, id, true);
    if (f.estado !== "caducado") throw new ErrorBorrador(409, "NO_CADUCADO", "Este borrador no está caducado.", { borrador: publicoBorrador(f) });
    const r = await c.query<FilaBorrador>(
      `UPDATE assist_borradores_alta SET estado = 'abierto', "finAtMs" = NULL, "actualizadoAtMs" = $2, "caducaAtMs" = $3 WHERE id = $1 RETURNING *`,
      [f.id, ahoraMs, ahoraMs + caducidadBorradorMs()],
    );
    await apuntar(c, { usuario: op.usuario, ambito: op.ambito, accion: "borrador_recuperado", recurso: "borrador", recursoId: f.id });
    return publicoBorrador(r.rows[0]);
  });
}

/* ── Caducidad y purga (proceso del servidor) ────────────────────────────── */

const SISTEMA = { usuario: "sistema", ambito: "sistema" };

/**
 * Resuelve los borradores «enviando» consultando su clave en A2 (sin
 * crear nada): creada → convertido; anulada → descartado; sin reserva → se
 * quedan como están, inciertos, hasta que el operador decida.
 */
export async function resolverEnviando(ahoraMs = Date.now()): Promise<number> {
  const r = await db.query(
    `UPDATE assist_borradores_alta b SET estado = CASE WHEN a.estado = 'anulada' THEN 'descartado' ELSE 'convertido' END,
            "asistenciaId" = COALESCE(b."asistenciaId", a."asistenciaId"), "finAtMs" = $1
       FROM assist_altas_idempotentes a
      WHERE b.estado = 'enviando' AND a.usuario = b.usuario AND a.clave = b."claveAlta"
        AND (a.estado = 'anulada' OR a."asistenciaId" IS NOT NULL)
      RETURNING b.id, b.estado`,
    [ahoraMs],
  );
  for (const f of r.rows) {
    await apuntar(db, { ...SISTEMA, accion: `borrador_resuelto_${f.estado}`, recurso: "borrador", recursoId: f.id });
  }
  return r.rowCount ?? 0;
}

/**
 * Caduca los abiertos sin tocar. Antes, por si acaso, mira la clave en A2: un
 * borrador cuya alta se creó por otro camino pasa a convertido, no a caducado.
 * Un borrador con una captura activa no caduca (está en uso).
 */
export async function caducarBorradores(ahoraMs = Date.now()): Promise<number> {
  const r = await db.query(
    `UPDATE assist_borradores_alta b SET estado = 'caducado', "finAtMs" = $1
      WHERE b.estado = 'abierto' AND b."caducaAtMs" < $1
        AND NOT EXISTS (SELECT 1 FROM assist_altas_idempotentes a
                         WHERE a.usuario = b.usuario AND a.clave = b."claveAlta" AND a.estado = 'reservada')
        AND NOT EXISTS (SELECT 1 FROM assist_capturas c WHERE c."borradorId" = b.id AND c.estado = 'activa')
      RETURNING b.id`,
    [ahoraMs],
  );
  for (const f of r.rows) await apuntar(db, { ...SISTEMA, accion: "borrador_caducado", recurso: "borrador", recursoId: f.id });
  return r.rowCount ?? 0;
}

/**
 * Purga de lo temporal que nadie convirtió en asistencia, pasado el plazo de
 * conservación. En dos fases, para que no haya carrera con «recuperar»:
 *
 *   1. El borrador pasa a «purgado» con una sola sentencia que vuelve a
 *      comprobar el estado: uno recuperado un instante antes ya no entra.
 *   2. Las capturas de borradores purgados y sin asistencia pierden sus
 *      mensajes y adjuntos. Si el almacén falla, la captura se queda para la
 *      vuelta siguiente (los adjuntos no quedan huérfanos).
 *
 * Nunca toca un borrador «enviando» (incierto), uno convertido ni nada que ya
 * esté en un expediente: eso es del expediente y su conservación es otra.
 */
export async function purgarBorradores(
  borrarAdjuntos: (urls: string[]) => Promise<void>, ahoraMs = Date.now(),
): Promise<number> {
  const limite = ahoraMs - conservacionMs();
  const r = await db.query(
    `UPDATE assist_borradores_alta SET estado = 'purgado', datos = '{}'::jsonb, "purgadoAtMs" = $2
      WHERE id IN (SELECT id FROM assist_borradores_alta
                    WHERE estado IN ('caducado','descartado') AND "finAtMs" < $1 LIMIT 100)
        AND estado IN ('caducado','descartado')
      RETURNING id`,
    [limite, ahoraMs],
  );
  for (const { id } of r.rows) {
    await apuntar(db, { ...SISTEMA, accion: "borrador_purgado", recurso: "borrador", recursoId: id });
    await db.query(`DELETE FROM assist_captura_analisis WHERE "borradorId" = $1`, [id]);
  }

  const capturas = await db.query(
    `SELECT ac."sesionId" FROM assist_capturas ac JOIN assist_borradores_alta b ON b.id = ac."borradorId"
      WHERE b.estado = 'purgado' AND ac."asistenciaId" IS NULL AND ac."purgadaAtMs" IS NULL LIMIT 100`,
  );
  for (const { sesionId } of capturas.rows) {
    const adj = await db.query(
      `SELECT media_stored_url FROM whatsapp_capture_messages WHERE session_id = $1 AND media_stored_url IS NOT NULL`,
      [sesionId],
    );
    try {
      await borrarAdjuntos(adj.rows.map((x) => x.media_stored_url));
    } catch (e) {
      console.warn(`[Captura v2] purga: adjuntos sin borrar (se reintenta): ${motivo(e)}`);
      continue;
    }
    await enTransaccion(async (c) => {
      await c.query(`DELETE FROM whatsapp_capture_messages WHERE session_id = $1`, [sesionId]);
      await c.query(`UPDATE whatsapp_capture_sessions SET ai_suggestions = NULL WHERE id = $1`, [sesionId]);
      await c.query(`UPDATE assist_capturas SET "purgadaAtMs" = $2 WHERE "sesionId" = $1`, [sesionId, ahoraMs]);
    });
  }

  // Mensajes sin asignar que nadie resolvió en el plazo de conservación:
  // primero sus adjuntos; si el almacén falla, se quedan para otra vuelta.
  const sueltos = await db.query(
    `SELECT "messageSid", "mediaStoredUrl" FROM assist_captura_sin_asignar
      WHERE estado IN ('pendiente','descartado') AND "recibidoAtMs" < $1 LIMIT 200`,
    [limite],
  );
  const urls = sueltos.rows.map((x) => x.mediaStoredUrl).filter(Boolean);
  let adjuntosBorrados = true;
  if (urls.length) {
    try {
      await borrarAdjuntos(urls);
    } catch (e) {
      adjuntosBorrados = false;
      console.warn(`[Captura v2] purga: adjuntos sin asignar sin borrar (se reintenta): ${motivo(e)}`);
    }
  }
  if (adjuntosBorrados && sueltos.rows.length) {
    await db.query(
      `UPDATE assist_captura_sin_asignar SET estado = 'purgado', payload = '{}'::jsonb, "mediaStoredUrl" = NULL
        WHERE "messageSid" = ANY($1) AND estado IN ('pendiente','descartado')`,
      [sueltos.rows.map((x) => x.messageSid)],
    );
    // El texto original de esos mensajes también vive en whatsapp_messages
    // (la bandeja de siempre); su conservación es la de la bandeja, no esta.
  }
  return r.rows.length;
}

/** Lectura del supervisor: solo su ámbito. El registro lo hace la ruta. */
export async function borradoresDelAmbito(ambito: string): Promise<(BorradorPublico & { usuario: string })[]> {
  const r = await db.query<FilaBorrador>(
    `SELECT * FROM assist_borradores_alta WHERE ambito = $1 AND estado IN ('abierto','enviando','caducado')
      ORDER BY "actualizadoAtMs" DESC LIMIT 200`,
    [ambito],
  );
  return r.rows.map((f) => ({ ...publicoBorrador(f), usuario: f.usuario }));
}

export async function borradorDelAmbito(ambito: string, id: string): Promise<FilaBorrador | null> {
  const r = await db.query<FilaBorrador>(`SELECT * FROM assist_borradores_alta WHERE id = $1 AND ambito = $2 AND estado <> 'purgado'`, [id, ambito]);
  return r.rows[0] ?? null;
}
