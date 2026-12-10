/**
 * Resolución de vehículos de TyreControl CON CONTEXTO y alcance.
 *
 * Es la única puerta para saber qué vehículo de TC corresponde a una matrícula
 * de Assist o de una OTF. La usan la ficha de la asistencia, el cierre (la
 * cola de sincronización) y las OTF, así que ven y escriben sobre el MISMO
 * vehículo: antes la ficha buscaba sin cliente y el cierre con cliente, y la
 * oficina podía marcar una rueda de un vehículo que al cerrar no aparecía.
 *
 * ── Las reglas ──────────────────────────────────────────────────────────────
 *
 *  1. Nunca se busca una matrícula suelta: siempre hay una asistencia o una OTF
 *     detrás, y de ella sale el cliente (y su empresa de TC por el mapeo).
 *  2. Cliente mapeado → solo se busca en SU empresa. Si no está ahí, no está.
 *  3. Cliente SIN mapeo → depende de quién pregunte:
 *       · personal interno (admin y supervisor del panel sin taller fijo,
 *         superadmin, y quien entra por las vías antiguas del panel) y
 *         procesos del sistema: se busca por coincidencia en todas las
 *         empresas, como hasta ahora. Es lo que hoy hace funcionar la ficha y
 *         el plano de las OTF (en producción, a 8/12/2026, no hay ningún
 *         cliente mapeado ni ninguna fila en `assist_panel_users`).
 *       · usuario con taller fijo: NUNCA. Ve lo de su cliente mapeado o nada.
 *     La llave `TC_RESOLUCION_ESTRICTA=true` corta la coincidencia para TODOS.
 *     Se entrega apagada; se enciende cuando los clientes estén mapeados.
 *  4. Para ESCRIBIR en TC hace falta siempre el mapeo, con llave o sin ella
 *     (`cierreAsistencia.ts`, y el montaje de las OTF).
 *  5. El alcance solo se calcula DETRÁS de `requireSupervisorRole`: quien llega
 *     aquí ya es admin o supervisor del panel. La única restricción adicional
 *     es el taller fijo. Restringir más (por ejemplo, a quien no tiene fila en
 *     `assist_panel_users`) quitaría la ficha y el plano a usuarios que hoy los
 *     usan: comprobado en producción el 8/12 (AUTH_MODE «dual», tabla vacía).
 */

import db from "../db.ts";
import { resolverVehiculo, resolverVehiculoDeCliente } from "./vehiculos.ts";
import type { Resolucion } from "./types.ts";

/** ¿Está cortada la búsqueda por coincidencia para todos? */
export function resolucionEstricta(): boolean {
  return String(process.env.TC_RESOLUCION_ESTRICTA ?? "").trim().toLowerCase() === "true";
}

/** Quién pregunta, a efectos de TyreControl. */
export type Alcance =
  | { tipo: "interno" }
  | { tipo: "taller"; tallerId: number }
  | { tipo: "sistema" }
  | { tipo: "ninguno" };

/** El usuario del panel tal y como lo describe `getAssistPanelUser`. */
export type UsuarioPanel = { esAdmin: boolean; tallerId: number | null } | null;

/**
 * Alcance de alguien que YA ha pasado `requireSupervisorRole`.
 *
 *  · Admin del panel (o superadmin) → interno.
 *  · Taller fijo y no admin → solo su taller y su cliente mapeado.
 *  · Cualquier otro supervisor (sin fila en `assist_panel_users`, o entrando
 *    por las vías antiguas del panel, sin sesión) → interno, como hasta hoy.
 *
 * `ninguno` no sale nunca de aquí: queda para quien llame sin haber pasado el
 * guarda, que no debe llegar a estas rutas.
 */
export function alcanceDePanel(u: UsuarioPanel): Alcance {
  if (u && !u.esAdmin && u.tallerId != null && Number.isFinite(Number(u.tallerId))) {
    return { tipo: "taller", tallerId: Number(u.tallerId) };
  }
  return { tipo: "interno" };
}

/** ¿Puede este alcance encontrar un vehículo fuera de la empresa mapeada? */
export function permiteCoincidencia(a: Alcance): boolean {
  if (resolucionEstricta()) return false;
  return a.tipo === "interno" || a.tipo === "sistema";
}

export type ResolucionContexto =
  | Resolucion
  /** El cliente no tiene empresa de TC y a quien pregunta no se le busca por coincidencia. */
  | { estado: "SIN_MAPEO"; motivo: string };

export const MOTIVO_SIN_MAPEO =
  "El cliente no tiene asignada una empresa de TyreControl (Clientes de facturación → TyreControl).";

/**
 * Matrícula + cliente + alcance → vehículo de TyreControl.
 *
 * `tenantId` es el del mapeo (el taller, o «assist» si no hay).
 */
export async function resolverEnContexto(p: {
  plate: unknown;
  clienteId: number | null | undefined;
  tenantId?: string | number | null;
  alcance: Alcance;
}): Promise<ResolucionContexto> {
  if (p.alcance.tipo === "ninguno") return { estado: "NOT_FOUND" };

  const tenant = p.tenantId == null || p.tenantId === "" ? null : String(p.tenantId);
  const { empresaDeCliente } = await import("./empresas.ts");
  const mapeo = await empresaDeCliente(p.clienteId ?? null, tenant);

  // Con mapeo activo manda el mapeo (y un mapeo a una empresa borrada da
  // MAPPING_ERROR, nunca otra empresa). Un mapeo desactivado cuenta como no
  // tener mapeo: `resolverVehiculoDeCliente` buscaría entonces en toda la base
  // sin mirar el alcance, así que ese caso se decide aquí abajo.
  if (mapeo?.activo) return resolverVehiculoDeCliente(p.plate, p.clienteId, tenant);

  if (!permiteCoincidencia(p.alcance)) return { estado: "SIN_MAPEO", motivo: MOTIVO_SIN_MAPEO };
  return resolverVehiculo(p.plate);
}

/* ── Asistencias ─────────────────────────────────────────────────────────── */

export type ContextoAsistencia = {
  assistanceId: number;
  plate: string | null;
  plateRemolque: string | null;
  clienteId: number | null;
  tallerId: number | null;
};

export async function contextoDeAsistencia(assistanceId: number): Promise<ContextoAsistencia | null> {
  if (!Number.isInteger(assistanceId) || assistanceId <= 0) return null;
  const r = await db.query(
    `SELECT id, plate, "plateRemolque", "clienteFacturacionId", "tallerId"
       FROM roadside_assistances WHERE id = $1`, [assistanceId]);
  const a = r.rows[0];
  if (!a) return null;
  return {
    assistanceId: Number(a.id),
    plate: a.plate || null,
    plateRemolque: a.plateRemolque || null,
    clienteId: a.clienteFacturacionId == null ? null : Number(a.clienteFacturacionId),
    tallerId: a.tallerId == null ? null : Number(a.tallerId),
  };
}

/** ¿Puede este alcance ver esa asistencia? Mismas reglas que el listado. */
export function puedeVerAsistencia(a: Alcance, ctx: ContextoAsistencia): boolean {
  if (a.tipo === "interno" || a.tipo === "sistema") return true;
  if (a.tipo === "taller") return ctx.tallerId != null && ctx.tallerId === a.tallerId;
  return false;
}

/**
 * El vehículo de TC de una asistencia. `plate` permite consultar la matrícula
 * que se está tecleando en el formulario antes de guardarla: el CONTEXTO
 * (cliente, taller, permisos) sigue siendo el de la asistencia.
 */
export async function resolverVehiculoDeAsistencia(
  ctx: ContextoAsistencia, alcance: Alcance, plate?: unknown,
): Promise<ResolucionContexto> {
  return resolverEnContexto({
    plate: plate ?? ctx.plate, clienteId: ctx.clienteId, tenantId: ctx.tallerId, alcance,
  });
}

/* ── OTF ─────────────────────────────────────────────────────────────────── */

export async function clienteDeOtf(otfId: number): Promise<{ existe: boolean; clienteId: number | null }> {
  if (!Number.isInteger(otfId) || otfId <= 0) return { existe: false, clienteId: null };
  const r = await db.query(`SELECT "clientId" FROM otf WHERE id = $1`, [otfId]);
  if (!r.rows.length) return { existe: false, clienteId: null };
  const c = r.rows[0].clientId;
  return { existe: true, clienteId: c == null ? null : Number(c) };
}
