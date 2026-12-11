/**
 * Fase 2 · Unidad 1 — D5: quién puede convertir las marcas de Fase 0.
 *
 * Hace falta las TRES cosas (además, cada marca se filtra por acceso a su
 * asistencia y a su empresa de TC: ver el router):
 *
 *   1. Un usuario identificado. El token clásico del panel NO vale (403): no
 *      dice quién es y la conversión tiene que quedar a nombre de alguien.
 *   2. El permiso específico, que NO da ser administrador de Assist:
 *        · el perfil `convertir_marcas_tc` del módulo Assist
 *          (`app_usuario_modulos`, módulo `assist`), o
 *        · el permiso «validador de neumáticos» de la unidad 2 (#917): el
 *          perfil `validador_neumaticos` o `assist_panel_users."validadorNeumaticos"`.
 *          Mientras #917 no esté en la base, esa columna no existe y la
 *          consulta cuenta como «no lo tiene».
 *
 * El perfil `convertir_marcas_tc` se asigna hoy por SQL (no está en el editor
 * de accesos para no chocar con #917, que añade allí el de validador):
 *   INSERT INTO app_usuario_modulos (user_id, modulo, rol) VALUES ('<uuid>', 'assist', 'convertir_marcas_tc')
 *   ON CONFLICT (user_id, modulo) DO UPDATE SET rol = EXCLUDED.rol;
 * Un usuario solo tiene un perfil por módulo: a un validador no hace falta
 * dárselo, ya puede convertir.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";

export const ROL_CONVERTIR_MARCAS = "convertir_marcas_tc";
const ROLES_QUE_CONVIERTEN = [ROL_CONVERTIR_MARCAS, "validador_neumaticos"];

export async function puedeConvertirMarcas(userId: string | null | undefined, c: Pick<PoolClient, "query"> = db): Promise<boolean> {
  if (!userId) return false;
  const perfil = await c.query(
    `SELECT 1 FROM app_usuario_modulos WHERE user_id::text = $1 AND modulo = 'assist' AND rol = ANY($2::text[]) LIMIT 1`,
    [userId, ROLES_QUE_CONVIERTEN]).catch(() => null);
  if (perfil?.rows.length) return true;
  const validador = await c.query(
    `SELECT 1 FROM assist_panel_users WHERE "userId"::text = $1 AND (to_jsonb(assist_panel_users)->>'validadorNeumaticos')::boolean IS TRUE LIMIT 1`,
    [userId]).catch(() => null);
  return !!validador?.rows.length;
}
