/**
 * Captura WhatsApp v2 · registro de accesos y cambios.
 *
 * Se apunta quién hizo qué y cuándo: altas y bajas de teléfonos,
 * verificaciones, capturas iniciadas, pausadas, reabiertas y cerradas,
 * asignaciones y movimientos, vínculos con asistencias, descartes, caducidades,
 * purgas y cada consulta de un supervisor.
 *
 * NUNCA datos personales completos, códigos de verificación ni enlaces: el
 * `detalle` lleva ids, estados y teléfonos enmascarados.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";

type Consultor = Pick<PoolClient, "query">;

export type Apunte = {
  usuario: string;
  ambito: string;
  accion: string;
  recurso: "telefono" | "borrador" | "captura" | "mensaje" | "sistema" | "ambito";
  recursoId?: string | number | null;
  detalle?: Record<string, unknown>;
};

/**
 * Dentro de una transacción: si no se puede apuntar, la operación entera se
 * deshace (un cambio sin registro no se acepta). Fuera, con `c` = pool.
 */
export async function apuntar(c: Consultor, a: Apunte): Promise<void> {
  await c.query(
    `INSERT INTO assist_capturav2_registro ("atMs", usuario, ambito, accion, recurso, "recursoId", detalle)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [Date.now(), a.usuario, a.ambito, a.accion, a.recurso, a.recursoId == null ? null : String(a.recursoId), a.detalle ? JSON.stringify(a.detalle) : null],
  );
}

/** Para lecturas (supervisor): si el registro falla, la lectura NO se sirve. */
export async function apuntarLectura(a: Apunte): Promise<void> {
  await apuntar(db, a);
}
