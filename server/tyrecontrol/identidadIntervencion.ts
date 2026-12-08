/**
 * Identidad única de una intervención, venga de Assist o de Central.
 *
 * Una misma avería puede existir dos veces en la base:
 *
 *  · Central la crea en `connect_assistances` y, al asignarla a un taller
 *    Assist, la inyecta en `roadside_assistances` (`injectIntoCore`), dejando
 *    el enlace en `connect_assistances."coreAssistanceId"`.
 *  · Assist la crea y el espejo económico (`assistMirror`) la copia a Central
 *    con el mismo enlace.
 *
 * Si cada producto construyese su propia clave (`assist:1234` y
 * `central:AS-2026-00012`), la misma rueda podría acabar registrada DOS veces
 * en TyreControl. Por eso la clave se resuelve siempre a la asistencia de
 * Assist cuando existe, que es donde trabaja el técnico: es el ancla.
 * Solo una asistencia de Central sin pareja en Assist (taller Lite o externo)
 * usa su propio id.
 *
 * El formato `assist:<id>` es el que ya usa la cola desde el principio, así
 * que no hay claves antiguas que migrar.
 */

import db from "../db.ts";

export type OrigenIntervencion =
  | { assistanceId: number | string }
  | { centralAssistanceId: number | string };

/** Clave de una asistencia de Assist. Pura: no consulta nada. */
export function identidadAssist(assistanceId: number | string): string {
  const id = String(assistanceId).trim();
  if (!/^\d+$/.test(id)) throw new Error(`Id de asistencia no válido: ${id}`);
  return `assist:${id}`;
}

/**
 * Resuelve la identidad canónica.
 *
 * Una asistencia de Central enlazada a Assist devuelve la clave de Assist;
 * sin enlace, `central:<id>`. Una de Assist devuelve siempre la suya.
 */
export async function resolverIdentidadIntervencion(origen: OrigenIntervencion): Promise<string> {
  if ("assistanceId" in origen) return identidadAssist(origen.assistanceId);

  const centralId = String(origen.centralAssistanceId).trim();
  if (!centralId) throw new Error("Falta el id de la asistencia de Central");
  const r = await db.query(
    `SELECT "coreAssistanceId" FROM connect_assistances WHERE id::text = $1 OR uuid::text = $1 LIMIT 1`,
    [centralId],
  );
  if (!r.rows.length) throw new Error(`No existe la asistencia de Central ${centralId}`);
  const core = r.rows[0].coreAssistanceId;
  return core != null && String(core).trim() !== "" ? identidadAssist(core) : `central:${centralId}`;
}
