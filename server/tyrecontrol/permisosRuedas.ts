/**
 * Fase 2 · F2-2 — Permiso «validador de neumáticos» (decisión D6) y la
 * autorización sobre la empresa de TyreControl del vehículo.
 *
 * ── Qué decide ──────────────────────────────────────────────────────────────
 *
 * Validar una operación de rueda exige TRES cosas a la vez:
 *
 *   1. Ver la asistencia (`puedeVerAsistencia`, el mismo guarda del panel).
 *   2. El permiso específico «validador de neumáticos». No lo da ser
 *      administrador de Assist, ni superadministrador de TC: se asigna a
 *      propósito, persona a persona o por perfil.
 *   3. Autorización sobre la empresa de TC del vehículo: que esté dentro del
 *      ámbito de clientes de la asistencia (el vínculo), o que quien valida
 *      pueda consultar esa empresa en TC (`puedeConsultarVehiculos`).
 *
 * Ser administrador de Assist sin el permiso no valida. Tener el permiso sin
 * permiso en TC no valida una empresa de fuera del ámbito.
 *
 * ── Dónde se asigna (sin cuentas nuevas) ────────────────────────────────────
 *
 * Se reutilizan los dos sitios que ya existen para dar permisos a un usuario
 * del panel; basta con uno de los dos:
 *
 *   · Perfil de acceso del módulo Assist (`app_usuario_modulos`, módulo
 *     `assist`): el rol `validador_neumaticos` («Usuario + validador de
 *     neumáticos»), que se elige en el editor de accesos de siempre.
 *   · Configuración del usuario en el panel de Assist (`assist_panel_users`,
 *     la misma fila que guarda el taller fijo y si es admin):
 *     `"validadorNeumaticos" = true`.
 *
 * No se usa una pantalla (`pantallas`) porque allí `null` significa «todas»:
 * añadir la pantalla convertiría en validador a todo el que hoy tiene Assist.
 */

import type { PoolClient } from "pg";

import db from "../db.ts";
import { alcanceDePanel, contextoDeAsistencia, puedeVerAsistencia, type UsuarioPanel } from "./contextoVehiculo.ts";
import { perfilTc, puedeConsultarVehiculos, type PerfilTc } from "./permisosVinculo.ts";
import { ambitoDeClientes } from "./vinculoEmpresa.ts";

/** El rol del módulo Assist que da el permiso. */
export const ROL_VALIDADOR_NEUMATICOS = "validador_neumaticos";

type Consulta = Pick<PoolClient, "query">;

/**
 * Autorización sobre la empresa de TC de un vehículo, a efectos de Assist.
 *
 * `empresaId` null = el vehículo no está vinculado a ninguna empresa de TC:
 * no hay datos de TC que proteger y vale con lo demás.
 */
export function autorizadoEnEmpresa(p: PerfilTc, empresaId: string | null, dentroDeAmbito: boolean): boolean {
  if (empresaId == null) return true;
  return dentroDeAmbito || puedeConsultarVehiculos(p, empresaId);
}

export type EntradaValidar = {
  /** Quien valida ve la asistencia (`puedeVerAsistencia`). */
  veAsistencia: boolean;
  /** Tiene el permiso específico «validador de neumáticos». */
  esValidador: boolean;
  perfil: PerfilTc;
  /** Empresa de TC del vehículo de la operación. */
  empresaId: string | null;
  /** Esa empresa está en el ámbito de clientes de la asistencia. */
  dentroDeAmbito: boolean;
};

/**
 * La regla de D6, pura. Sin empresa de TC no hay nada que validar contra TC:
 * una operación siempre lleva la empresa del vínculo, así que eso es un dato
 * incompleto y se niega.
 */
export function puedeValidarRuedas(e: EntradaValidar): boolean {
  if (!e.veAsistencia || !e.esValidador) return false;
  if (!e.empresaId) return false;
  return autorizadoEnEmpresa(e.perfil, e.empresaId, e.dentroDeAmbito);
}

/**
 * ¿Tiene el usuario el permiso «validador de neumáticos»?
 *
 * Tolerante con bases donde aún no está la columna o la tabla de módulos: eso
 * es «no tiene el permiso», nunca un error que tumbe la petición.
 */
export async function esValidadorNeumaticos(userId: string | null | undefined, c: Consulta = db): Promise<boolean> {
  if (!userId) return false;
  const perfil = await c.query(
    `SELECT 1 FROM app_usuario_modulos WHERE user_id::text = $1 AND modulo = 'assist' AND rol = $2 LIMIT 1`,
    [userId, ROL_VALIDADOR_NEUMATICOS]).catch(() => null);
  if (perfil?.rows.length) return true;
  const usuario = await c.query(
    `SELECT 1 FROM assist_panel_users WHERE "userId" = $1 AND "validadorNeumaticos" IS TRUE LIMIT 1`,
    [userId]).catch(() => null);
  return !!usuario?.rows.length;
}

/** ¿Está la empresa en el ámbito de clientes de la asistencia? */
export async function empresaDentroDeAmbito(assistanceId: number, empresaId: string, c: Consulta = db): Promise<boolean> {
  const a = (await c.query(
    `SELECT "solicitanteClienteId", "clienteFacturacionId" FROM roadside_assistances WHERE id = $1`, [assistanceId])).rows[0];
  if (!a) return false;
  const ambito = await ambitoDeClientes(
    a.solicitanteClienteId == null ? null : Number(a.solicitanteClienteId),
    a.clienteFacturacionId == null ? null : Number(a.clienteFacturacionId), c);
  return ambito.has(empresaId);
}

export type UsuarioValidador = (UsuarioPanel & { userId?: string | null }) | null;

/**
 * La regla completa contra la base, para las rutas de validación: reúne los
 * datos y decide con `puedeValidarRuedas`. Quien entra con el token clásico
 * (sin usuario) nunca valida: no tiene ni permiso específico ni identidad en TC.
 */
export async function puedeValidarEnAsistencia(
  usuario: UsuarioValidador, assistanceId: number, empresaId: string | null,
): Promise<boolean> {
  const ctx = await contextoDeAsistencia(assistanceId);
  const veAsistencia = !!ctx && puedeVerAsistencia(alcanceDePanel(usuario), ctx);
  if (!veAsistencia) return false;
  const userId = usuario?.userId ?? null;
  const esValidador = await esValidadorNeumaticos(userId);
  if (!esValidador || !empresaId) return false;
  const [perfil, dentroDeAmbito] = await Promise.all([perfilTc(userId), empresaDentroDeAmbito(assistanceId, empresaId)]);
  return puedeValidarRuedas({ veAsistencia, esValidador, perfil, empresaId, dentroDeAmbito });
}

/** DDL del permiso por usuario. Idempotente; la migración versionada hace lo mismo. */
export async function initPermisosRuedas(c: Consulta = db): Promise<void> {
  await c.query(`ALTER TABLE assist_panel_users ADD COLUMN IF NOT EXISTS "validadorNeumaticos" BOOLEAN NOT NULL DEFAULT false`);
}

/**
 * Concede o quita el permiso por usuario (`assist_panel_users`) y lo deja en
 * `app_auditoria`. La fila del usuario ya existe: la acaba de guardar la ruta
 * de siempre del panel. Devuelve false si no hay fila que cambiar.
 */
export async function asignarValidadorNeumaticos(
  userId: string, valor: boolean, porQuien: { nombre: string; userId: string | null }, c: Consulta = db,
): Promise<boolean> {
  // Solo cambia (y se audita) si el valor es distinto: repetirlo no ensucia la auditoría.
  const cambio = await c.query(
    `UPDATE assist_panel_users SET "validadorNeumaticos" = $2
      WHERE "userId" = $1 AND "validadorNeumaticos" IS DISTINCT FROM $2 RETURNING 1`, [userId, valor]);
  if (!cambio.rows.length) {
    return (await c.query(`SELECT 1 FROM assist_panel_users WHERE "userId" = $1`, [userId])).rows.length > 0;
  }
  await c.query(
    `INSERT INTO app_auditoria (empresa_id, user_id, accion, entidad, entidad_id, detalle) VALUES ($1, $2, $3, 'assist_panel_users', $4, $5)`,
    [process.env.DEFAULT_EMPRESA_ID || "00000000-0000-4000-a000-000000000001", porQuien.userId,
      valor ? "tc.validador.concedido" : "tc.validador.retirado", userId, JSON.stringify({ porQuien: porQuien.nombre })],
  ).catch((e) => console.error("[TC permisos] auditoría del validador:", (e as Error)?.message));
  return true;
}
