/**
 * Historial de asistencias en carretera visto desde TyreControl.
 *
 * En la ficha de un vehículo de TC se enseñan las asistencias de Assist en las
 * que ese vehículo participó como tractora o remolque. Sale de los vínculos de
 * F1-1 (`asistencia_tc_vinculos`, ver vinculoEmpresa.ts): solo los CONFIRMADOS
 * (VINCULADO_AUTO, VINCULADO_OFICINA). Un pendiente o un descartado no dice
 * que el vehículo estuviera allí, así que no se enseña.
 *
 * ── Qué se enseña y qué no (decisión D3) ────────────────────────────────────
 *
 * Sí: número de asistencia, fecha, papel del vehículo (tractora o remolque),
 * estado de la asistencia, tipo de servicio, una ubicación RESUMIDA (solo la
 * localidad), el taller que la hizo y lo que se hizo (descripción de la avería
 * y trabajos).
 *
 * No: importes, facturación, cliente, solicitante, teléfonos, conductor,
 * técnico, dirección exacta ni coordenadas, ni el NOMBRE de un lugar conocido
 * (suele ser la campa de un cliente: «Campa Transportes X»; de él solo se usa
 * la localidad de su dirección), y nada del OTRO vehículo de la
 * asistencia (puede ser de otra empresa). La consulta ni siquiera los lee.
 *
 * Tampoco se enseña una asistencia cuyo vínculo es de OTRA empresa de TC que
 * la del vehículo hoy: si el vehículo cambió de dueño, lo de antes es del
 * dueño anterior.
 *
 * ── Quién lo ve ─────────────────────────────────────────────────────────────
 *
 * La misma regla que la ficha: quien puede consultar los vehículos de la
 * empresa del vehículo (`puedeConsultarVehiculos`), y si es un jefe de base,
 * solo si el vehículo es de su delegación (lo que en la base hace la regla
 * `cliente_por_delegacion`; el servidor la tiene que repetir porque no pasa
 * por RLS). Si no, 404: lo mismo que si el vehículo no existe.
 *
 * El enlace a la asistencia en Assist es aparte: solo si quien mira, además,
 * entra en el panel de Assist y esa asistencia está en su alcance (un taller
 * fijo solo ve las suyas).
 *
 * Llaves: `TC_HISTORIAL_ASISTENCIAS=1` y `TC_VINCULO_EMPRESA=1`. Apagadas (por
 * defecto, y en producción), la ruta responde 404 sin tocar la base.
 */

import db from "../db.ts";
import { vinculoEmpresaEncendido } from "./vinculoEmpresa.ts";

export function historialAsistenciasEncendido(env: Record<string, string | undefined> = process.env): boolean {
  return vinculoEmpresaEncendido(env) && String(env.TC_HISTORIAL_ASISTENCIAS ?? "").trim() === "1";
}

/** Índice para buscar por vehículo. Solo se crea con las dos llaves encendidas. */
export async function initHistorialAsistencias(): Promise<void> {
  await db.query(`CREATE INDEX IF NOT EXISTS idx_tc_vinculos_vehiculo
                    ON asistencia_tc_vinculos (tc_vehiculo_id) WHERE tc_vehiculo_id IS NOT NULL`);
}

export const ESTADOS_CONFIRMADOS = ["VINCULADO_AUTO", "VINCULADO_OFICINA"] as const;
export const POR_PAGINA_DEFECTO = 20;
export const POR_PAGINA_MAX = 50;

/** Página y tamaño de la petición, saneados. */
export function paginacion(q: { pagina?: unknown; porPagina?: unknown }): { pagina: number; porPagina: number } {
  const p = Math.floor(Number(q.pagina));
  const n = Math.floor(Number(q.porPagina));
  return {
    pagina: Number.isFinite(p) && p >= 1 ? Math.min(p, 10_000) : 1,
    porPagina: Number.isFinite(n) && n >= 1 ? Math.min(n, POR_PAGINA_MAX) : POR_PAGINA_DEFECTO,
  };
}

const PAISES = new Set(["espana", "españa", "spain", "es", "francia", "france", "portugal", "andorra"]);

/**
 * La localidad de una dirección, sin calle, número ni código postal.
 *
 * «Calle Mayor 3, 43001 Tarragona, España» → «Tarragona». «AP-7 km 245,
 * Vilafranca del Penedès, Barcelona» → «Vilafranca del Penedès, Barcelona».
 * Con una sola parte (sin comas) no se puede separar la calle de la
 * localidad: se devuelve null antes que enseñar la dirección exacta.
 */
export function ubicacionResumida(direccion: string | null | undefined): string | null {
  const partes = String(direccion ?? "")
    .split(",")
    .map((x) => x.replace(/\b\d{5}\b/g, "").replace(/\s+/g, " ").trim())
    .filter((x) => x && !PAISES.has(x.toLowerCase()) && !/^\d+[a-z]?$/i.test(x));
  if (partes.length < 2) return null;
  // La primera parte es la vía; de lo que queda, las dos últimas (localidad y provincia).
  const resto = partes.slice(1).filter((x) => !/^(c\/|calle|avda?\.?|avenida|plaza|pza\.?|ctra\.?|carretera|km\b|pol\.?|pg\.?|nave)\b/i.test(x));
  if (!resto.length) return null;
  const dos = resto.slice(-2);
  if (dos.length === 2 && dos[0].toLowerCase() === dos[1].toLowerCase()) dos.pop();
  return dos.join(", ").slice(0, 80);
}

const corto = (t: unknown, max = 500): string | null => {
  const s = String(t ?? "").replace(/\s+\n/g, "\n").trim();
  if (!s) return null;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/** La fila tal como sale de la consulta: solo columnas permitidas. */
export type FilaHistorial = {
  assistance_id: number;
  rol: "tractora" | "remolque";
  estado_vinculo: string;
  matricula: string;
  created_at_ms: string | number;
  finished_at_ms: string | number | null;
  status: string | null;
  tipo: string | null;
  address: string | null;
  /** Dirección del lugar conocido (no su nombre). */
  lugar: string | null;
  taller: string | null;
  taller_id: number | null;
  descripcion_averia: string | null;
  trabajos: string | null;
};

export type AsistenciaHistorial = {
  asistenciaId: number;
  fechaMs: number;
  finalizadaMs: number | null;
  rol: "tractora" | "remolque";
  estadoVinculo: string;
  estado: string | null;
  tipoServicio: string | null;
  ubicacion: string | null;
  taller: string | null;
  descripcion: string | null;
  trabajos: string | null;
  /** Solo si quien mira puede abrirla en Assist. */
  enlaceAssist: string | null;
};

/** Lo que se devuelve de una fila. `verEnAssist` lo decide el router. */
export function presentarFila(f: FilaHistorial, verEnAssist: boolean): AsistenciaHistorial {
  return {
    asistenciaId: Number(f.assistance_id),
    fechaMs: Number(f.created_at_ms),
    finalizadaMs: f.finished_at_ms == null ? null : Number(f.finished_at_ms),
    rol: f.rol,
    estadoVinculo: f.estado_vinculo,
    estado: f.status ?? null,
    tipoServicio: f.tipo ?? null,
    ubicacion: ubicacionResumida(f.lugar) ?? ubicacionResumida(f.address),
    taller: f.taller ?? null,
    descripcion: corto(f.descripcion_averia),
    trabajos: corto(f.trabajos),
    enlaceAssist: verEnAssist ? `/vehiculo?plate=${encodeURIComponent(f.matricula)}` : null,
  };
}

/** El vehículo de TC con lo necesario para decidir el permiso. null si no existe. */
export async function vehiculoTc(id: string): Promise<{ id: string; empresaId: string | null; delegacionId: string | null } | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  // to_jsonb: `delegacion_id` llega con una migración; sin ella, es null.
  const v = (await db.query(
    `SELECT v.id, v.empresa_id, to_jsonb(v)->>'delegacion_id' AS delegacion_id FROM tc_vehiculos v WHERE v.id = $1`, [id])).rows[0];
  if (!v) return null;
  return { id: String(v.id), empresaId: v.empresa_id ? String(v.empresa_id) : null, delegacionId: v.delegacion_id ?? null };
}

/**
 * Si el usuario es jefe de base, su delegación ("" si no tiene: no ve nada).
 * null si no es jefe de base. Sin la columna `perfil_cliente` no hay jefes.
 */
export async function delegacionDeJefe(userId: string): Promise<string | null> {
  const u = (await db.query(
    `SELECT rol::text AS rol, es_superadmin, to_jsonb(u)->>'perfil_cliente' AS perfil, to_jsonb(u)->>'delegacion_id' AS delegacion
       FROM tc_usuarios u WHERE u.id = $1`, [userId])).rows[0];
  if (!u || u.rol !== "cliente" || u.es_superadmin === true || u.perfil !== "delegacion") return null;
  return u.delegacion ?? "";
}

/** Vínculos confirmados de un vehículo, de su empresa actual, más recientes primero. */
export async function leerHistorial(
  vehiculoId: string, empresaId: string, pagina: number, porPagina: number,
): Promise<{ total: number; filas: FilaHistorial[] }> {
  const estados = [...ESTADOS_CONFIRMADOS];
  const total = Number((await db.query(
    `SELECT count(*)::int AS n FROM asistencia_tc_vinculos
      WHERE tc_vehiculo_id = $1 AND tc_empresa_id = $2 AND estado = ANY($3)`,
    [vehiculoId, empresaId, estados])).rows[0]?.n ?? 0);
  if (!total) return { total, filas: [] };
  // Columnas una a una: nada de cliente, teléfonos, importes ni coordenadas.
  const filas = (await db.query(
    `SELECT v.assistance_id, v.rol, v.estado AS estado_vinculo, v.matricula,
            a."createdAtMs" AS created_at_ms, a."finishedAtMs" AS finished_at_ms, a.status, a.tipo,
            a.address, kp.direccion AS lugar, t.nombre AS taller, a."tallerId" AS taller_id,
            a."descripcionAveria" AS descripcion_averia, a."trabajosARealizar" AS trabajos
       FROM asistencia_tc_vinculos v
       JOIN roadside_assistances a ON a.id = v.assistance_id
       LEFT JOIN roadside_known_places kp ON kp.id = a."knownPlaceId"
       LEFT JOIN assist_talleres t ON t.id = a."tallerId"
      WHERE v.tc_vehiculo_id = $1 AND v.tc_empresa_id = $2 AND v.estado = ANY($3)
      ORDER BY a."createdAtMs" DESC, a.id DESC, v.rol
      LIMIT $4 OFFSET $5`,
    [vehiculoId, empresaId, estados, porPagina, (pagina - 1) * porPagina])).rows as FilaHistorial[];
  return { total, filas };
}

/**
 * El usuario, si entra al panel de TyreControl: activo y con `acceso_panel`
 * (o superadmin). La misma puerta que `requireTyreControlPanelUser`.
 */
export async function usuarioConPanelTc(userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  const u = (await db.query(
    `SELECT activo, es_superadmin, (to_jsonb(u)->>'acceso_panel')::boolean AS acceso_panel FROM tc_usuarios u WHERE u.id = $1`,
    [userId])).rows[0];
  if (!u || u.activo === false) return null;
  return u.acceso_panel === true || u.es_superadmin === true ? userId : null;
}
