/**
 * Alta idempotente de Assist · la transacción del alta.
 *
 * Con una clave de idempotencia válida y el interruptor encendido:
 *
 *   BEGIN
 *     reservar (usuario, clave)        ← si otra petición con la misma clave
 *                                        está a mitad, ESPERA aquí a que acabe
 *     INSERT de la asistencia
 *     apuntar la asistencia en la reserva
 *     encolar el seguimiento (si el outbox está activo y se pidió)
 *   COMMIT
 *
 * Si la reserva ya existía:
 *
 *   · misma huella → `repetida`: se devuelve la asistencia ya creada y quien
 *     llama NO repite nada (ni diario, ni push, ni aviso, ni taller…).
 *   · otra huella  → `conflicto`: se cambiaron los datos después de un envío
 *     de resultado desconocido; se devuelve qué asistencia se creó.
 *
 * Sin clave, sin identidad o con el interruptor apagado: el alta de siempre
 * (`altaConSeguimiento`, que en modo legado es el INSERT tal cual).
 */

import type { PoolClient, QueryResult } from "pg";

import db from "../../db.ts";
import {
  altaConSeguimiento, altaLlevaSeguimiento, encolarSeguimientoDeAlta, procesarAhora,
  type OpcionesSeguimientoAlta, type ResumenAviso,
} from "../notificaciones/index.ts";
import { altaIdempotenteActiva, claveValida } from "./config.ts";
import { huellaDelAlta } from "./huella.ts";
import type { Identidad } from "./identidad.ts";

type Consultor = Pick<PoolClient, "query">;

const INCOMPLETA_TRAS_MS = 2 * 60_000;

export type PeticionIdempotente = { clave: unknown; identidad: Identidad | null; cuerpo: unknown };

export type ResultadoAlta =
  | { tipo: "nueva"; resultado: QueryResult & { avisoSeguimiento?: ResumenAviso } }
  | { tipo: "repetida"; fila: any; incompleta: boolean }
  | { tipo: "conflicto"; asistenciaId: number | null; mensaje: string };

/** ¿Esta petición va por el camino idempotente? */
export function usaIdempotencia(p: PeticionIdempotente | null): p is PeticionIdempotente & { clave: string; identidad: Identidad } {
  return !!p && altaIdempotenteActiva() && claveValida(p.clave) && !!p.identidad;
}

export async function altaIdempotente(
  peticion: PeticionIdempotente | null,
  seguimiento: OpcionesSeguimientoAlta,
  insertar: (c: Consultor) => Promise<QueryResult>,
): Promise<ResultadoAlta> {
  if (!usaIdempotencia(peticion)) {
    return { tipo: "nueva", resultado: await altaConSeguimiento(seguimiento, insertar) };
  }
  const { clave, identidad } = peticion;
  const huella = huellaDelAlta(peticion.cuerpo);
  const ahoraMs = Date.now();

  const cliente = await db.connect();
  let resultado: QueryResult & { avisoSeguimiento?: ResumenAviso };
  try {
    await cliente.query("BEGIN");
    const reserva = await cliente.query(
      `INSERT INTO assist_altas_idempotentes (usuario, clave, ambito, huella, "creadaAtMs")
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (usuario, clave) DO NOTHING
       RETURNING usuario`,
      [identidad.usuario, clave, identidad.ambito, huella, ahoraMs],
    );
    if (!reserva.rowCount) {
      const ya = await cliente.query(
        `SELECT r.huella AS "_huella", r."asistenciaId" AS "_asistenciaId", r."completadaAtMs" AS "_completadaAtMs",
                r."creadaAtMs" AS "_reservadaAtMs", a.*
           FROM assist_altas_idempotentes r
           LEFT JOIN roadside_assistances a ON a.id = r."asistenciaId"
          WHERE r.usuario = $1 AND r.clave = $2`,
        [identidad.usuario, clave],
      );
      await cliente.query("ROLLBACK");
      const r = ya.rows[0];
      const asistenciaId = r?._asistenciaId != null ? Number(r._asistenciaId) : null;
      if (!r || asistenciaId == null || r.id == null) {
        return { tipo: "conflicto", asistenciaId, mensaje: "La asistencia de esta clave ya no existe. Recarga y vuelve a crearla." };
      }
      if (r._huella !== huella) {
        return {
          tipo: "conflicto", asistenciaId,
          mensaje: `La asistencia ya se creó (#${asistenciaId}) con los datos que se enviaron primero. Para cambiarlos, edítala: no se crea otra.`,
        };
      }
      const { _huella, _asistenciaId, _completadaAtMs, _reservadaAtMs, ...fila } = r;
      /*
       * La primera petición hace después del COMMIT el resto del alta (taller,
       * país, diario, push…) y al acabar marca `completadaAtMs`. Si un reintento
       * la encuentra sin marcar pasados 2 minutos, el proceso murió a mitad: se
       * avisa para que alguien lo revise, sin repetir nada a ciegas.
       */
      const incompleta = _completadaAtMs == null && ahoraMs - Number(_reservadaAtMs) > INCOMPLETA_TRAS_MS;
      if (incompleta) console.warn(`[Alta idempotente] la asistencia #${asistenciaId} quedó sin completar tras el alta`);
      return { tipo: "repetida", fila, incompleta };
    }

    resultado = await insertar(cliente);
    const filaAsistencia = resultado.rows[0];
    await cliente.query(
      `UPDATE assist_altas_idempotentes SET "asistenciaId" = $3 WHERE usuario = $1 AND clave = $2`,
      [identidad.usuario, clave, filaAsistencia.id],
    );
    if (altaLlevaSeguimiento(seguimiento)) {
      resultado.avisoSeguimiento = await encolarSeguimientoDeAlta(cliente, filaAsistencia, seguimiento);
    }
    await cliente.query("COMMIT");
  } catch (e) {
    await cliente.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    cliente.release();
  }
  if (resultado.avisoSeguimiento) procesarAhora();
  return { tipo: "nueva", resultado };
}

/**
 * Recuperar la asistencia de una clave. Solo la ve QUIEN usó la clave y desde
 * el MISMO ámbito; en cualquier otro caso, `null` (la ruta responde 404, no
 * 403, para no confirmar que la clave existe).
 */
export async function asistenciaDeClave(identidad: Identidad, clave: string): Promise<any | null> {
  const r = await db.query(
    `SELECT a.*
       FROM assist_altas_idempotentes r
       JOIN roadside_assistances a ON a.id = r."asistenciaId"
      WHERE r.usuario = $1 AND r.clave = $2 AND r.ambito = $3`,
    [identidad.usuario, clave, identidad.ambito],
  );
  return r.rows[0] ?? null;
}

/** Lo llama el alta al terminar todo lo que hace después del COMMIT. No lanza. */
export async function marcarAltaCompletada(p: PeticionIdempotente | null): Promise<void> {
  if (!usaIdempotencia(p)) return;
  await db.query(
    `UPDATE assist_altas_idempotentes SET "completadaAtMs" = $3 WHERE usuario = $1 AND clave = $2`,
    [p.identidad.usuario, p.clave, Date.now()],
  ).catch((e) => console.error("[Alta idempotente] marcar completada:", e?.message ?? e));
}

/** Borra las claves de más de `retencionMs`. */
export async function limpiarClaves(ahoraMs: number, retencionMs: number): Promise<number> {
  const r = await db.query(`DELETE FROM assist_altas_idempotentes WHERE "creadaAtMs" < $1`, [ahoraMs - retencionMs]);
  return r.rowCount ?? 0;
}
