/**
 * Fase 1 · F1-1 — Quién puede hacer qué con los vínculos de TyreControl.
 *
 * Decisión del 10/12/2026: ser administrador de Assist NO da acceso a las
 * empresas de TyreControl. Cinco permisos distintos:
 *
 *   consultarVehiculos(empresa)  ver vehículos y datos de esa empresa de TC.
 *       → usuario de TC activo con permiso sobre ella: superadmin de TC, o su
 *         empresa (`tc_usuarios.empresa_id`), o asignada como operador
 *         (`tc_operador_empresas`).
 *   vincularAsistencia           elegir o confirmar el vehículo de una
 *       asistencia que se ve. Dentro del ámbito: supervisor del panel que ve la
 *       asistencia (lo garantiza el router). Fuera del ámbito: además,
 *       consultarVehiculos sobre la empresa de ESE vehículo.
 *   crearRelacionFlota(empresa)  «Recordar para este cliente» y la pantalla de
 *       flotas. → administrador de Assist Y en TC superadmin o administrador
 *       con permiso sobre esa empresa. Además exige confirmación expresa en la
 *       petición y deja auditoría.
 *   validarIntervenciones        para las fases siguientes (ruedas). →
 *       administrador de Assist. Aquí solo queda declarado.
 *   autorizarEscrituras          encender la escritura en TC. → superadmin de
 *       TC. Aquí solo queda declarado: F1-1 no escribe en TyreControl.
 *
 * Quien entra con el token clásico del panel no tiene identidad en TC: puede
 * vincular dentro del ámbito y nada más.
 */

import db from "../db.ts";

export type Quien = {
  /** Usuario de Supabase (sesión del panel). null = token clásico. */
  userId: string | null;
  nombre: string;
  esAdminAssist: boolean;
};

export type PerfilTc = {
  superadmin: boolean;
  administrador: boolean;
  empresas: Set<string>;
} | null;

/** Lo que el usuario puede en TyreControl. null si no es usuario de TC activo. */
export async function perfilTc(userId: string | null): Promise<PerfilTc> {
  if (!userId) return null;
  const u = (await db.query(
    `SELECT id, empresa_id, rol::text AS rol, es_superadmin FROM tc_usuarios WHERE id = $1 AND activo IS NOT FALSE`, [userId])).rows[0];
  if (!u) return null;
  const empresas = new Set<string>();
  if (u.empresa_id) empresas.add(String(u.empresa_id));
  const op = await db.query(`SELECT empresa_id FROM tc_operador_empresas WHERE usuario_id = $1`, [userId]);
  for (const f of op.rows) empresas.add(String(f.empresa_id));
  return { superadmin: u.es_superadmin === true, administrador: u.rol === "administrador", empresas };
}

export function puedeConsultarVehiculos(p: PerfilTc, empresaId: string): boolean {
  return !!p && (p.superadmin || p.empresas.has(empresaId));
}

export function puedeVincularFueraDeAmbito(p: PerfilTc, empresaId: string): boolean {
  return puedeConsultarVehiculos(p, empresaId);
}

export function puedeCrearRelacionFlota(q: Quien, p: PerfilTc, empresaId: string): boolean {
  if (!q.esAdminAssist || !p) return false;
  return p.superadmin || (p.administrador && p.empresas.has(empresaId));
}

export function puedeValidarIntervenciones(q: Quien): boolean {
  return q.esAdminAssist;
}

export function puedeAutorizarEscrituras(p: PerfilTc): boolean {
  return !!p && p.superadmin;
}
