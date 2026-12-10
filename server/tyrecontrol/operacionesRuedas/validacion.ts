/**
 * Fase 2 · Unidad 5 — Validación de oficina de las operaciones de ruedas.
 *
 *   validar    PENDIENTE_VALIDAR → VALIDADA (estado_sync SIMULADA)
 *   rechazar   PENDIENTE_VALIDAR → RECHAZADA (motivo obligatorio, terminal)
 *   revalidar  VALIDADA en CONFLICTO → VALIDADA (SIMULADA), con la misma comprobación
 *
 * Quién: `puedeValidarEnAsistencia` (permisosRuedas.ts, D6). Lo decide el
 * router ANTES de entrar aquí; el token clásico y el administrador de Assist
 * sin el permiso no llegan.
 *
 * ── Validar es ATÓMICO (D9) ─────────────────────────────────────────────────
 *
 * En UNA transacción, con el vínculo del rol y la operación bloqueados (FOR
 * UPDATE, en ese orden, el mismo que el resto del servicio):
 *
 *   1. versión y transición (409 `version_obsoleta` / `transicion_no_permitida`);
 *   2. el vínculo sigue vigente y es del MISMO vehículo. Si no: la operación
 *      vuelve a revisión (BORRADOR, aviso `vehiculo_cambiado`, validación
 *      invalidada) y 409 `vehiculo_cambiado`. Una con el aviso ya puesto
 *      tampoco se valida: hay que recomprobar;
 *   3. bloqueos que no cambian nada (422 `no_validable`): destino del retirado
 *      por confirmar (D3), datos incompletos, fotos obligatorias ausentes
 *      (`asistencia_tc_evidencias` por `client_op_id`);
 *   4. se RELEE TC: posición, testigo de montaje y neumático. Si algo cambió,
 *      vuelta a revisión (BORRADOR, aviso `montaje_cambiado`) y 409
 *      `conflicto_tc`: no se valida y hay que recomprobar antes de reenviar;
 *   5. todo bien: VALIDADA con `estado_sync = SIMULADA` (lo que #915 prevé con
 *      las escrituras apagadas). Auditoría con lo comprobado.
 *
 * Lo que cambia estado en 2 y 4 se CONFIRMA (commit) y después se responde
 * 409: la operación no se queda en un estado que ya no es verdad.
 *
 * Dos validaciones a la vez: la segunda espera el cerrojo del vínculo y
 * encuentra la versión cambiada → 409. Solo una gana.
 *
 * ── Enganche para la cola (unidad 6) ────────────────────────────────────────
 *
 * Aquí NO se encola nada ni se escribe en TC. La unidad 6 recoge las
 * VALIDADA/SIMULADA cuando se enciendan las escrituras, o se apunta con
 * `alValidar(fn)`: `fn` se llama DENTRO de la transacción, después de dejar la
 * operación validada, con el mismo cliente; si lanza, no se valida nada.
 * Hoy no hay ningún oyente apuntado.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";
import { auditar, type FilaVinculo } from "../vinculoEmpresa.ts";
import {
  AVISO_VEHICULO_CAMBIADO, comprobarTestigo, esUuid, transicion, validarDatos,
  type ErrorCampo, type TipoOperacion,
} from "./dominio.ts";
import { aOperacion, ErrorOperacion, ruedaEnTc, type Autor, type Operacion } from "./servicio.ts";

type Ejecutor = Pick<PoolClient, "query">;

/** Aviso que deja la validación cuando TC ya no tiene lo que se vio. Lo limpia `recomprobar`. */
export const AVISO_MONTAJE_CAMBIADO = "montaje_cambiado";

const VINCULADO = ["VINCULADO_AUTO", "VINCULADO_OFICINA"];

/* ── Fotos obligatorias ──────────────────────────────────────────────────── */

/**
 * Fotos mínimas por tipo (diseño §6.3):
 *   reparación   antes y después;
 *   sustitución  antes, DOT del que sale, DOT/serie del que entra y después;
 *   desmontaje   antes y profundímetro.
 * `tc_km` (cuadro, D8) y `tc_dano` nunca son obligatorias.
 */
export const FOTOS_OBLIGATORIAS: Record<TipoOperacion, readonly string[]> = {
  REPARACION: ["tc_antes", "tc_despues"],
  SUSTITUCION: ["tc_antes", "tc_dot", "tc_serie", "tc_despues"],
  DESMONTAJE: ["tc_antes", "tc_profundimetro"],
};

export function fotosQueFaltan(tipo: TipoOperacion, presentes: Iterable<string>): string[] {
  const hay = new Set(presentes);
  return FOTOS_OBLIGATORIAS[tipo].filter((k) => !hay.has(k));
}

/** Clases de foto de la operación (de su rol y asistencia). Sin tabla de evidencias = ninguna. */
export async function clasesDeFoto(op: Pick<Operacion, "assistanceId" | "clientOpId" | "rol">, c: Ejecutor = db): Promise<string[]> {
  const r = await c.query(
    `SELECT DISTINCT kind FROM asistencia_tc_evidencias WHERE assistance_id = $1 AND client_op_id = $2 AND rol = $3`,
    [op.assistanceId, op.clientOpId, op.rol]).catch((e) => {
    if ((e as { code?: string })?.code === "42P01") return { rows: [] as { kind: string }[] };
    throw e;
  });
  return r.rows.map((x) => String(x.kind));
}

/* ── Bloqueos ────────────────────────────────────────────────────────────── */

export type Bloqueo = ErrorCampo & { faltan?: string[] };

/**
 * Lo que impide validar sin que haya cambiado nada en TC. Pura: la usan la
 * validación y el detalle de la bandeja (para enseñarlo antes de pulsar).
 */
export function bloqueosDeValidacion(op: Pick<Operacion, "tipo" | "datos" | "destinoPorConfirmar" | "aviso">, fotos: string[]): Bloqueo[] {
  const b: Bloqueo[] = [];
  if (op.aviso === AVISO_VEHICULO_CAMBIADO) b.push({ campo: "vehiculo", codigo: "vehiculo_cambiado" });
  if (op.aviso === AVISO_MONTAJE_CAMBIADO) b.push({ campo: "montajeEsperado", codigo: "montaje_cambiado" });
  if (op.destinoPorConfirmar) b.push({ campo: "datos.destinoRetirado", codigo: "destino_por_confirmar" });
  const d = validarDatos(op.tipo, op.datos, true);
  if (!d.ok) b.push(...d.errores);
  const faltan = fotosQueFaltan(op.tipo, fotos);
  if (faltan.length) b.push({ campo: "fotos", codigo: "fotos_obligatorias", faltan });
  return b;
}

/* ── Enganche de la cola ─────────────────────────────────────────────────── */

export type OyenteValidada = (op: Operacion, c: Ejecutor) => Promise<void>;
const oyentes: OyenteValidada[] = [];
/** Unidad 6: se llama dentro de la transacción de validar. Devuelve cómo quitarlo. */
export function alValidar(fn: OyenteValidada): () => void {
  oyentes.push(fn);
  return () => { const i = oyentes.indexOf(fn); if (i >= 0) oyentes.splice(i, 1); };
}

/* ── Transacción ─────────────────────────────────────────────────────────── */

async function enTransaccion<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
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

const auditarOp = (c: Ejecutor, op: Operacion, accion: string, autor: Autor, detalle: Record<string, unknown>) =>
  auditar(c, op.assistanceId, op.rol, accion, autor.nombre, detalle, esUuid(autor.userId) ? autor.userId : null,
    { tipo: "roadside_assistance_tc_op", id: String(op.id) });

/** Resultado que se confirma (commit) aunque la respuesta sea un 409. */
// Las propiedades opcionales «complementarias»: tsconfig.server.json no estrecha por booleano.
type Fin = { ok: true; operacion: Operacion; status?: undefined; error?: undefined; extra?: undefined } | { ok: false; status: number; error: string; extra: Record<string, unknown>; operacion: Operacion };

/** Lo que ve la ruta: la operación validada, o un ErrorOperacion con la operación ya devuelta a revisión. */
function terminar(f: Fin): Operacion {
  if (f.ok) return f.operacion;
  throw new ErrorOperacion(f.status, f.error, { ...f.extra, operacion: f.operacion });
}

/** Devuelve a BORRADOR con aviso (validación invalidada). Nunca toca una ya enviada a TC. */
async function aRevision(c: Ejecutor, op: Operacion, aviso: string, autor: Autor, accion: string, detalle: Record<string, unknown>): Promise<Operacion> {
  const u = await c.query(
    `UPDATE asistencia_tc_operaciones SET estado = 'BORRADOR', aviso = $3, estado_sync = NULL, sync_detalle = NULL,
            validado_por = NULL, validado_user_id = NULL, validado_at_ms = NULL, enviado_validar_at_ms = NULL,
            version = version + 1, updated_at_ms = $4
      WHERE id = $1 AND version = $2 AND (estado_sync IS NULL OR estado_sync IN ('SIMULADA','CONFLICTO')) RETURNING *`,
    [op.id, op.version, aviso, Date.now()]);
  if (!u.rows.length) throw new ErrorOperacion(409, "version_obsoleta");
  const nueva = aOperacion(u.rows[0]);
  await auditarOp(c, nueva, "tc.rueda.a_revision", autor, {
    motivo: aviso, origen: accion, estadoAnterior: op.estado, syncAnterior: op.estadoSync, version: nueva.version, ...detalle,
  });
  return nueva;
}

/**
 * Validar (desde PENDIENTE_VALIDAR) o revalidar (desde VALIDADA en CONFLICTO).
 * `empresaComprobada`: la empresa sobre la que el router comprobó el permiso;
 * si la operación ya es de otra, la versión habrá cambiado (409).
 */
export async function validarOperacion(p: {
  assistanceId: number; opId: number; version: unknown; autor: Autor; accion: "validar" | "revalidar";
  empresaComprobada: string;
}): Promise<Operacion> {
  if (!Number.isSafeInteger(p.opId)) throw new ErrorOperacion(404, "operacion_no_encontrada");
  const fin = await enTransaccion<Fin>(async (c) => {
    // 1. Cerrojos: vínculo del rol y después la operación.
    const rol = (await c.query(`SELECT rol FROM asistencia_tc_operaciones WHERE id = $1 AND assistance_id = $2`,
      [p.opId, p.assistanceId])).rows[0]?.rol;
    if (!rol) throw new ErrorOperacion(404, "operacion_no_encontrada");
    const vin = (await c.query(`SELECT * FROM asistencia_tc_vinculos WHERE assistance_id = $1 AND rol = $2 FOR UPDATE`,
      [p.assistanceId, rol])).rows[0] as FilaVinculo | undefined;
    const fila = (await c.query(`SELECT * FROM asistencia_tc_operaciones WHERE id = $1 AND assistance_id = $2 FOR UPDATE`,
      [p.opId, p.assistanceId])).rows[0];
    if (!fila) throw new ErrorOperacion(404, "operacion_no_encontrada");
    const op = aOperacion(fila);
    const v = Number(p.version);
    if (!Number.isInteger(v)) throw new ErrorOperacion(422, "falta_version");
    if (v !== op.version || op.tcEmpresaId !== p.empresaComprobada) {
      throw new ErrorOperacion(409, "version_obsoleta", { versionActual: op.version });
    }
    const t = transicion(op.estado, op.estadoSync, p.accion, "oficina");
    if (!t.ok) throw new ErrorOperacion(409, "transicion_no_permitida", { motivo: t.motivo, estado: op.estado });

    // 2. Vínculo vigente y del mismo vehículo.
    if (op.aviso === AVISO_VEHICULO_CAMBIADO) throw new ErrorOperacion(409, AVISO_VEHICULO_CAMBIADO);
    const vigente = !!vin && VINCULADO.includes(vin.estado) && !!vin.tc_vehiculo_id && !!vin.tc_empresa_id;
    if (!vigente || vin!.tc_vehiculo_id !== op.tcVehiculoId) {
      const nueva = await aRevision(c, op, AVISO_VEHICULO_CAMBIADO, p.autor, p.accion, {
        tcVehiculoOperacion: op.tcVehiculoId, tcVehiculoVinculo: vin?.tc_vehiculo_id ?? null, estadoVinculo: vin?.estado ?? null,
      });
      return { ok: false, status: 409, error: AVISO_VEHICULO_CAMBIADO, extra: {}, operacion: nueva };
    }

    // 3. Bloqueos sin cambio de estado.
    const bloqueos = bloqueosDeValidacion(op, await clasesDeFoto(op, c));
    if (bloqueos.length) throw new ErrorOperacion(422, "no_validable", { errores: bloqueos });

    // 4. TC, releído ahora, con la operación bloqueada.
    const rueda = await ruedaEnTc(op.tcVehiculoId, op.codigoPosicion);
    const testigo = comprobarTestigo(op.montajeEsperado, rueda.montajeActualId);
    const campo = rueda.posicionId !== op.posicionId ? "posicionId"
      : !testigo.ok ? "montajeEsperado"
      : (rueda.neumaticoId ?? null) !== (op.neumaticoEsperado ?? null) ? "neumaticoEsperado" : null;
    if (campo) {
      const motivo = !testigo.ok && (testigo as { motivo: string }).motivo === "sin_testigo" ? "sin_testigo" : "montaje_cambiado";
      const nueva = await aRevision(c, op, AVISO_MONTAJE_CAMBIADO, p.autor, p.accion, {
        campo, motivoConflicto: motivo,
        esperado: { posicionId: op.posicionId, montaje: op.montajeEsperado, neumatico: op.neumaticoEsperado },
        actual: { posicionId: rueda.posicionId, montaje: rueda.montajeActualId, neumatico: rueda.neumaticoId },
      });
      return { ok: false, status: 409, error: "conflicto_tc", extra: { motivo, campo }, operacion: nueva };
    }

    // 5. Validada. Nada se encola ni se escribe en TC (unidad 6).
    const ahora = Date.now();
    const u = await c.query(
      `UPDATE asistencia_tc_operaciones SET estado = 'VALIDADA', estado_sync = 'SIMULADA', sync_detalle = NULL, aviso = NULL,
              validado_por = $3, validado_user_id = $4, validado_at_ms = $5, motivo_rechazo = NULL,
              version = version + 1, updated_at_ms = $5
        WHERE id = $1 AND version = $2 RETURNING *`,
      [op.id, op.version, p.autor.nombre, esUuid(p.autor.userId) ? p.autor.userId : null, ahora]);
    if (!u.rows.length) throw new ErrorOperacion(409, "version_obsoleta");
    const nueva = aOperacion(u.rows[0]);
    await auditarOp(c, nueva, p.accion === "validar" ? "tc.rueda.validada" : "tc.rueda.revalidada", p.autor, {
      version: nueva.version, estadoAnterior: op.estado, syncAnterior: op.estadoSync,
      comprobado: { tcVehiculoId: op.tcVehiculoId, posicionId: rueda.posicionId, montaje: rueda.montajeActualId, neumatico: rueda.neumaticoId, atMs: ahora },
    });
    for (const fn of oyentes) await fn(nueva, c);
    return { ok: true, operacion: nueva };
  });
  return terminar(fin);
}

/** PENDIENTE_VALIDAR → RECHAZADA. Motivo obligatorio. Terminal: nunca irá a TC. */
export async function rechazarOperacion(p: {
  assistanceId: number; opId: number; version: unknown; autor: Autor; motivo: unknown; empresaComprobada: string;
}): Promise<Operacion> {
  const motivo = String(p.motivo ?? "").trim().slice(0, 500);
  if (!motivo) throw new ErrorOperacion(400, "falta_motivo");
  if (!Number.isSafeInteger(p.opId)) throw new ErrorOperacion(404, "operacion_no_encontrada");
  return enTransaccion(async (c) => {
    const fila = (await c.query(`SELECT * FROM asistencia_tc_operaciones WHERE id = $1 AND assistance_id = $2 FOR UPDATE`,
      [p.opId, p.assistanceId])).rows[0];
    if (!fila) throw new ErrorOperacion(404, "operacion_no_encontrada");
    const op = aOperacion(fila);
    const v = Number(p.version);
    if (!Number.isInteger(v)) throw new ErrorOperacion(422, "falta_version");
    if (v !== op.version || op.tcEmpresaId !== p.empresaComprobada) throw new ErrorOperacion(409, "version_obsoleta", { versionActual: op.version });
    const t = transicion(op.estado, op.estadoSync, "rechazar", "oficina");
    if (!t.ok) throw new ErrorOperacion(409, "transicion_no_permitida", { motivo: t.motivo, estado: op.estado });
    const ahora = Date.now();
    const u = await c.query(
      `UPDATE asistencia_tc_operaciones SET estado = 'RECHAZADA', motivo_rechazo = $3, validado_por = $4, validado_user_id = $5,
              validado_at_ms = $6, estado_sync = NULL, sync_detalle = NULL, version = version + 1, updated_at_ms = $6
        WHERE id = $1 AND version = $2 RETURNING *`,
      [op.id, op.version, motivo, p.autor.nombre, esUuid(p.autor.userId) ? p.autor.userId : null, ahora]);
    const nueva = aOperacion(u.rows[0]);
    await auditarOp(c, nueva, "tc.rueda.rechazada", p.autor, { motivo, version: nueva.version, estadoAnterior: op.estado });
    return nueva;
  });
}

/* ── Bandeja ─────────────────────────────────────────────────────────────── */

/** Filtros de la bandeja. CONFLICTO = validada cuya sincronización encontró la rueda cambiada. */
export const FILTROS_BANDEJA = ["PENDIENTE_VALIDAR", "CONFLICTO", "VALIDADA", "RECHAZADA"] as const;
export type FiltroBandeja = (typeof FILTROS_BANDEJA)[number];
export const esFiltroBandeja = (v: unknown): v is FiltroBandeja =>
  typeof v === "string" && (FILTROS_BANDEJA as readonly string[]).includes(v);

export function filtroDeOperacion(op: { estado: string; estadoSync: string | null }): FiltroBandeja | null {
  if (op.estado === "PENDIENTE_VALIDAR") return "PENDIENTE_VALIDAR";
  if (op.estado === "VALIDADA") return op.estadoSync === "CONFLICTO" ? "CONFLICTO" : "VALIDADA";
  if (op.estado === "RECHAZADA") return "RECHAZADA";
  return null;
}

/** Tope de filas candidatas que se miran para una página (las más antiguas primero en lo pendiente). */
export const TOPE_CANDIDATAS = 2000;

export type FilaCandidata = Operacion & {
  asistencia: {
    id: number; cliente: string | null; matricula: string | null; tecnico: string | null; tallerId: number | null;
    solicitanteClienteId: number | null; clienteFacturacionId: number | null; plate: string | null; plateRemolque: string | null;
  };
};

/**
 * Candidatas de la bandeja: las pendientes y en conflicto SIEMPRE (para los
 * contadores) y, si se piden, las validadas o rechazadas más recientes. El
 * filtro de permisos y ámbito lo hace quien llama: aquí no se decide nada.
 */
export async function candidatasBandeja(filtro: FiltroBandeja, c: Ejecutor = db): Promise<FilaCandidata[]> {
  const extra = filtro === "VALIDADA" ? `OR (o.estado = 'VALIDADA' AND o.estado_sync IS DISTINCT FROM 'CONFLICTO')`
    : filtro === "RECHAZADA" ? `OR o.estado = 'RECHAZADA'` : "";
  const r = await c.query(
    `SELECT o.*, a."customerName" AS a_cliente, a.plate AS a_plate, a."plateRemolque" AS a_plate_remolque,
            a."assignedTechName" AS a_tecnico, a."tallerId" AS a_taller, a."solicitanteClienteId" AS a_solicitante,
            a."clienteFacturacionId" AS a_facturacion
       FROM asistencia_tc_operaciones o JOIN roadside_assistances a ON a.id = o.assistance_id
      WHERE o.estado = 'PENDIENTE_VALIDAR' OR (o.estado = 'VALIDADA' AND o.estado_sync = 'CONFLICTO') ${extra}
      ORDER BY (o.estado IN ('PENDIENTE_VALIDAR') OR o.estado_sync = 'CONFLICTO') DESC,
               CASE WHEN o.estado IN ('VALIDADA','RECHAZADA') AND o.estado_sync IS DISTINCT FROM 'CONFLICTO' THEN -o.updated_at_ms
                    ELSE COALESCE(o.enviado_validar_at_ms, o.updated_at_ms) END, o.id
      LIMIT ${TOPE_CANDIDATAS}`);
  const num = (v: unknown) => (v == null ? null : Number(v));
  return r.rows.map((x) => ({
    ...aOperacion(x),
    asistencia: {
      id: Number(x.assistance_id), cliente: x.a_cliente ?? null, tecnico: x.a_tecnico ?? null, tallerId: num(x.a_taller),
      solicitanteClienteId: num(x.a_solicitante), clienteFacturacionId: num(x.a_facturacion),
      plate: x.a_plate ?? null, plateRemolque: x.a_plate_remolque ?? null,
      matricula: (x.rol === "remolque" ? x.a_plate_remolque : x.a_plate) ?? null,
    },
  }));
}

/** Clases de foto por client_op_id, para una página de la bandeja. */
export async function fotosPorOperacion(ops: Pick<Operacion, "assistanceId" | "clientOpId" | "rol">[], c: Ejecutor = db): Promise<Map<string, string[]>> {
  const m = new Map<string, string[]>();
  if (!ops.length) return m;
  const r = await c.query(
    `SELECT client_op_id::text AS op, assistance_id, rol, array_agg(DISTINCT kind) AS kinds FROM asistencia_tc_evidencias
      WHERE client_op_id = ANY($1::uuid[]) GROUP BY client_op_id, assistance_id, rol`, [ops.map((o) => o.clientOpId)])
    .catch((e) => { if ((e as { code?: string })?.code === "42P01") return { rows: [] }; throw e; });
  for (const f of r.rows) {
    const op = ops.find((o) => o.clientOpId === f.op && o.assistanceId === Number(f.assistance_id) && o.rol === f.rol);
    if (op) m.set(op.clientOpId, f.kinds ?? []);
  }
  return m;
}

/* ── Historial ───────────────────────────────────────────────────────────── */

export type Paso = { accion: string; porQuien: string | null; atMs: number; detalle: Record<string, unknown> };

/** Auditoría de una operación (`app_auditoria`, entidad `roadside_assistance_tc_op`), de la más antigua a la última. */
export async function historialOperacion(opId: number, c: Ejecutor = db): Promise<Paso[]> {
  const r = await c.query(
    `SELECT accion, detalle, created_at FROM app_auditoria WHERE entidad = 'roadside_assistance_tc_op' AND entidad_id = $1
      ORDER BY created_at, id LIMIT 200`, [String(opId)]);
  return r.rows.map((x) => {
    const detalle = { ...((x.detalle ?? {}) as Record<string, unknown>) };
    const porQuien = detalle.porQuien;
    delete detalle.porQuien; delete detalle.assistanceId; delete detalle.rol;
    return { accion: x.accion, porQuien: porQuien == null ? null : String(porQuien), atMs: new Date(x.created_at).getTime(), detalle };
  });
}
