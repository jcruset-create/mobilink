/**
 * Fase 2 · Unidad 1 — Servicio de operaciones de ruedas sobre Postgres.
 *
 * Crear (idempotente por `client_op_id`), editar con bloqueo optimista
 * (`version`), anular y enviar a validar. Cada transición humana deja rastro en
 * `app_auditoria` con su propia entidad (`roadside_assistance_tc_op`).
 *
 * Nada de aquí escribe en TyreControl ni en la cola (`integration_operations`):
 * solo la lee para detectar correlaciones ya usadas.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";
import { auditar, type FilaVinculo, type Rol } from "../vinculoEmpresa.ts";
import {
  columnasDeDatos, correlacionesAntiguas, correlacionOperacionAssist, esRol, esTipoOperacion, esUuid,
  normalizarCodigoPosicion, OPERACION_COLA, transicion, validarDatos, validarKm, validarProfundidad, validarSaliente,
  type Accion, type Actor, type Datos, type ErrorCampo, type Estado, type EstadoSync, type TipoOperacion,
} from "./dominio.ts";

type Ejecutor = Pick<PoolClient, "query">;

export class ErrorOperacion extends Error {
  constructor(public status: number, public codigo: string, public extra: Record<string, unknown> = {}) {
    super(codigo);
  }
}

export type Autor = { nombre: string; userId: string | null };

/** Lo que se devuelve de una operación. Sin nada de la empresa más allá de su id. */
export type Operacion = {
  id: number; assistanceId: number; vinculoId: number | null; rol: Rol;
  tcVehiculoId: string; tcEmpresaId: string; posicionId: string | null; codigoPosicion: string; tipo: TipoOperacion;
  montajeEsperado: string | null; neumaticoEsperado: string | null; saliente: Record<string, unknown> | null;
  profundidadMm: number | null; datos: Datos; procedenciaEntrante: string | null; destinoRetirado: string | null;
  km: { valor: number; origen: string; registradoAtMs: number | null } | null;
  observaciones: string | null; estado: Estado; estadoSync: EstadoSync | null; syncDetalle: string | null;
  aviso: string | null; correlationId: string; integrationOperationId: number | null; clientOpId: string;
  origen: string; creadoPor: string; enviadoValidarAtMs: number | null; validadoPor: string | null;
  validadoAtMs: number | null; motivoRechazo: string | null; anuladoPor: string | null; anuladoAtMs: number | null;
  motivoAnulacion: string | null; version: number; createdAtMs: number; updatedAtMs: number;
};

const n = (v: unknown) => (v == null ? null : Number(v));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fila cruda de pg
export function aOperacion(x: any): Operacion {
  return {
    id: Number(x.id), assistanceId: Number(x.assistance_id), vinculoId: n(x.vinculo_id), rol: x.rol,
    tcVehiculoId: x.tc_vehiculo_id, tcEmpresaId: x.tc_empresa_id, posicionId: x.posicion_id, codigoPosicion: x.codigo_posicion,
    tipo: x.tipo, montajeEsperado: x.montaje_esperado, neumaticoEsperado: x.neumatico_esperado, saliente: x.saliente,
    profundidadMm: n(x.profundidad_mm), datos: x.datos ?? {}, procedenciaEntrante: x.procedencia_entrante,
    destinoRetirado: x.destino_retirado,
    km: x.km == null ? null : { valor: Number(x.km), origen: x.km_origen, registradoAtMs: n(x.km_registrado_at_ms) },
    observaciones: x.observaciones, estado: x.estado, estadoSync: x.estado_sync, syncDetalle: x.sync_detalle, aviso: x.aviso,
    correlationId: x.correlation_id, integrationOperationId: n(x.integration_operation_id), clientOpId: x.client_op_id,
    origen: x.origen, creadoPor: x.creado_por, enviadoValidarAtMs: n(x.enviado_validar_at_ms), validadoPor: x.validado_por,
    validadoAtMs: n(x.validado_at_ms), motivoRechazo: x.motivo_rechazo, anuladoPor: x.anulado_por,
    anuladoAtMs: n(x.anulado_at_ms), motivoAnulacion: x.motivo_anulacion, version: Number(x.version),
    createdAtMs: Number(x.created_at_ms), updatedAtMs: Number(x.updated_at_ms),
  };
}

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

const auditarOp = (c: Ejecutor, op: { id: number; assistanceId: number; rol: Rol }, accion: string, autor: Autor,
  detalle: Record<string, unknown>) =>
  auditar(c, op.assistanceId, op.rol, accion, autor.nombre, detalle, esUuid(autor.userId) ? autor.userId : null,
    { tipo: "roadside_assistance_tc_op", id: String(op.id) });

/* ── Lectura ─────────────────────────────────────────────────────────────── */

export async function listarOperaciones(assistanceId: number, c: Ejecutor = db): Promise<Operacion[]> {
  const r = await c.query(`SELECT * FROM asistencia_tc_operaciones WHERE assistance_id = $1 ORDER BY id`, [assistanceId]);
  return r.rows.map(aOperacion);
}

export async function leerOperacion(assistanceId: number, opId: number, c: Ejecutor = db): Promise<Operacion | null> {
  if (!Number.isSafeInteger(opId)) return null;
  const r = await c.query(`SELECT * FROM asistencia_tc_operaciones WHERE id = $1 AND assistance_id = $2`, [opId, assistanceId]);
  return r.rows[0] ? aOperacion(r.rows[0]) : null;
}

/* ── Campos editables ────────────────────────────────────────────────────── */

type Cambios = {
  datos?: Datos; profundidadMm?: number | null; km?: { valor: number; origen: string } | null;
  observaciones?: string | null; saliente?: Record<string, unknown> | null;
  montajeEsperado?: string | null; neumaticoEsperado?: string | null; posicionId?: string | null;
};

const EDITABLES = ["datos", "profundidadMm", "km", "observaciones", "saliente", "montajeEsperado", "neumaticoEsperado", "posicionId"];
const INMUTABLES = ["rol", "codigoPosicion", "tipo", "clientOpId"];

/** Lee y valida los campos editables presentes en `b`. Solo los presentes. */
function leerCambios(b: Record<string, unknown>, tipo: TipoOperacion, completo: boolean): Cambios {
  const errores: ErrorCampo[] = [];
  const c: Cambios = {};
  const uuidONulo = (campo: keyof Cambios) => {
    if (!(campo in b)) return;
    const v = b[campo];
    if (v == null || v === "") (c as Record<string, unknown>)[campo] = null;
    else if (esUuid(v)) (c as Record<string, unknown>)[campo] = String(v).toLowerCase();
    else errores.push({ campo, codigo: "uuid" });
  };
  if ("datos" in b) {
    const v = validarDatos(tipo, b.datos, completo);
    if (v.ok) c.datos = v.valor; else errores.push(...v.errores);
  }
  if ("profundidadMm" in b) {
    const v = validarProfundidad(b.profundidadMm);
    if (v.ok) c.profundidadMm = v.valor; else errores.push(...v.errores);
  }
  if ("km" in b) {
    const v = validarKm(b.km);
    if (v.ok) c.km = v.valor; else errores.push(...v.errores);
  }
  if ("saliente" in b) {
    const v = validarSaliente(b.saliente);
    if (v.ok) c.saliente = v.valor; else errores.push(...v.errores);
  }
  if ("observaciones" in b) {
    const o = b.observaciones;
    if (o == null || o === "") c.observaciones = null;
    else if (typeof o !== "string" || o.length > 2000) errores.push({ campo: "observaciones", codigo: "largo" });
    else c.observaciones = o.trim() || null;
  }
  uuidONulo("montajeEsperado"); uuidONulo("neumaticoEsperado"); uuidONulo("posicionId");
  if (errores.length) throw new ErrorOperacion(422, "datos_invalidos", { errores });
  return c;
}

/* ── Crear ───────────────────────────────────────────────────────────────── */

export type EntradaCrear = Record<string, unknown>;

const VINCULADO = ["VINCULADO_AUTO", "VINCULADO_OFICINA"];

/**
 * Crea una operación en BORRADOR. Idempotente por `clientOpId`: si ya existe
 * en esta asistencia, devuelve la existente (`creada: false`) sin tocarla. Si
 * el id lo usa otra asistencia, 409 sin decir cuál.
 *
 * `rolVisible` lo decide quien llama (el router): un rol cuyo vínculo es de una
 * empresa fuera del ámbito y sin permiso no se puede usar.
 */
export async function crearOperacion(p: {
  assistanceId: number; autor: Autor; origen: "panel" | "apk"; cuerpo: EntradaCrear;
  rolVisible: (v: FilaVinculo) => boolean;
}): Promise<{ operacion: Operacion; creada: boolean }> {
  const b = p.cuerpo ?? {};
  const errores: ErrorCampo[] = [];
  const clientOpId = esUuid(b.clientOpId) ? String(b.clientOpId).toLowerCase() : null;
  if (!clientOpId) errores.push({ campo: "clientOpId", codigo: "uuid" });
  if (!esRol(b.rol)) errores.push({ campo: "rol", codigo: "valor_no_admitido" });
  if (!esTipoOperacion(b.tipo)) errores.push({ campo: "tipo", codigo: "valor_no_admitido" });
  const codigo = normalizarCodigoPosicion(b.codigoPosicion);
  if (!codigo) errores.push({ campo: "codigoPosicion", codigo: "formato" });
  for (const k of Object.keys(b)) {
    if (![...EDITABLES, ...INMUTABLES].includes(k)) errores.push({ campo: k, codigo: "campo_desconocido" });
  }
  if (errores.length) throw new ErrorOperacion(422, "datos_invalidos", { errores });
  const rol = b.rol as Rol, tipo = b.tipo as TipoOperacion;

  // Reenvío: antes de nada, sin bloquear.
  const previa = await porClientOpId(clientOpId!, p.assistanceId);
  if (previa) return { operacion: previa, creada: false };

  const cambios = leerCambios(b, tipo, false);
  const datos = cambios.datos ?? (validarDatos(tipo, {}, false) as { ok: true; valor: Datos }).valor;
  const { procedencia, destino } = columnasDeDatos(tipo, datos);
  const correlationId = correlacionOperacionAssist(p.assistanceId, tipo, rol, codigo!);

  try {
    return await enTransaccion(async (c) => {
      // El vínculo del rol, bloqueado para que no cambie de vehículo a mitad.
      const vin = (await c.query(
        `SELECT * FROM asistencia_tc_vinculos WHERE assistance_id = $1 AND rol = $2 FOR SHARE`, [p.assistanceId, rol])).rows[0] as FilaVinculo | undefined;
      if (!vin || !VINCULADO.includes(vin.estado) || !vin.tc_vehiculo_id || !vin.tc_empresa_id) {
        throw new ErrorOperacion(409, "rol_sin_vinculo");
      }
      if (!p.rolVisible(vin)) throw new ErrorOperacion(404, "rol_no_disponible");
      const ahora = Date.now();
      const ins = await c.query(
        `INSERT INTO asistencia_tc_operaciones
           (assistance_id, vinculo_id, rol, tc_vehiculo_id, tc_empresa_id, posicion_id, codigo_posicion, tipo,
            montaje_esperado, neumatico_esperado, saliente, profundidad_mm, datos, procedencia_entrante, destino_retirado,
            km, km_origen, km_registrado_at_ms, observaciones, correlation_id, client_op_id, origen, creado_por,
            creado_user_id, created_at_ms, updated_at_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$25)
         ON CONFLICT (client_op_id) DO NOTHING
         RETURNING *`,
        [p.assistanceId, vin.id, rol, vin.tc_vehiculo_id, vin.tc_empresa_id, cambios.posicionId ?? null, codigo, tipo,
         cambios.montajeEsperado ?? null, cambios.neumaticoEsperado ?? null,
         cambios.saliente ? JSON.stringify(cambios.saliente) : null, cambios.profundidadMm ?? null, JSON.stringify(datos),
         procedencia, destino, cambios.km?.valor ?? null, cambios.km?.origen ?? null, cambios.km ? ahora : null,
         cambios.observaciones ?? null, correlationId, clientOpId, p.origen, p.autor.nombre,
         esUuid(p.autor.userId) ? p.autor.userId : null, ahora],
      );
      if (!ins.rows.length) {
        // Otro POST con el mismo clientOpId ganó la carrera.
        const ya = await porClientOpId(clientOpId!, p.assistanceId, c);
        if (ya) return { operacion: ya, creada: false };
        throw new ErrorOperacion(409, "client_op_id_en_uso");
      }
      const op = aOperacion(ins.rows[0]);
      await auditarOp(c, op, "tc.rueda.creada", p.autor, {
        clientOpId, tipo, codigoPosicion: codigo, tcVehiculoId: op.tcVehiculoId, origen: p.origen,
      });
      return { operacion: op, creada: true };
    });
  } catch (e) {
    if ((e as { code?: string })?.code === "23505") {
      // Primero, ¿es un reenvío que perdió la carrera? Entonces es la misma operación.
      const ya = await porClientOpId(clientOpId!, p.assistanceId);
      if (ya) return { operacion: ya, creada: false };
      if ((e as { constraint?: string }).constraint === "uq_tc_op_rueda_viva") {
        const viva = (await db.query(
          `SELECT id FROM asistencia_tc_operaciones WHERE assistance_id = $1 AND rol = $2 AND codigo_posicion = $3 AND tipo = $4
             AND estado NOT IN ('RECHAZADA','ANULADA')`, [p.assistanceId, rol, codigo, tipo])).rows[0];
        throw new ErrorOperacion(409, "operacion_viva_en_rueda", { operacionId: viva ? Number(viva.id) : null });
      }
    }
    throw e;
  }
}

/** La operación de ese clientOpId en esa asistencia. En otra asistencia → 409 (sin decir cuál). */
async function porClientOpId(clientOpId: string, assistanceId: number, c: Ejecutor = db): Promise<Operacion | null> {
  const r = (await c.query(`SELECT * FROM asistencia_tc_operaciones WHERE client_op_id = $1`, [clientOpId])).rows[0];
  if (!r) return null;
  if (Number(r.assistance_id) !== assistanceId) throw new ErrorOperacion(409, "client_op_id_en_uso");
  return aOperacion(r);
}

/* ── Transiciones con bloqueo optimista ──────────────────────────────────── */

/**
 * Bloquea la fila, comprueba versión y transición. La versión se exige
 * siempre: sin ella no se sabe si quien edita vio lo último.
 */
async function tomar(c: Ejecutor, assistanceId: number, opId: number, version: unknown, accion: Accion, actor: Actor) {
  if (!Number.isSafeInteger(opId)) throw new ErrorOperacion(404, "operacion_no_encontrada");
  const r = (await c.query(
    `SELECT * FROM asistencia_tc_operaciones WHERE id = $1 AND assistance_id = $2 FOR UPDATE`, [opId, assistanceId])).rows[0];
  if (!r) throw new ErrorOperacion(404, "operacion_no_encontrada");
  const op = aOperacion(r);
  const v = Number(version);
  if (!Number.isInteger(v)) throw new ErrorOperacion(422, "falta_version");
  if (v !== op.version) throw new ErrorOperacion(409, "version_obsoleta", { versionActual: op.version });
  const t = transicion(op.estado, op.estadoSync, accion, actor);
  if (!t.ok) throw new ErrorOperacion(409, "transicion_no_permitida", { motivo: t.motivo, estado: op.estado });
  return { op, t };
}

export async function editarOperacion(p: {
  assistanceId: number; opId: number; autor: Autor; actor: Actor; cuerpo: Record<string, unknown>;
  /** Para comprobar que la operación sigue siendo de un rol visible (lo decide el router). */
  visible?: (op: Operacion) => boolean;
}): Promise<Operacion> {
  const b = p.cuerpo ?? {};
  const { version, ...resto } = b;
  const errores: ErrorCampo[] = [];
  for (const k of Object.keys(resto)) {
    if (INMUTABLES.includes(k)) errores.push({ campo: k, codigo: "inmutable" });
    else if (!EDITABLES.includes(k)) errores.push({ campo: k, codigo: "campo_desconocido" });
  }
  if (errores.length) throw new ErrorOperacion(422, "datos_invalidos", { errores });
  return enTransaccion(async (c) => {
    const { op } = await tomar(c, p.assistanceId, p.opId, version, "editar", p.actor);
    if (p.visible && !p.visible(op)) throw new ErrorOperacion(404, "operacion_no_encontrada");
    // En PENDIENTE_VALIDAR (la oficina) lo editado tiene que seguir completo.
    const cambios = leerCambios(resto, op.tipo, op.estado === "PENDIENTE_VALIDAR");
    const sets: string[] = [];
    const vals: unknown[] = [];
    const poner = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length + 2}`); };
    if ("datos" in cambios) {
      const { procedencia, destino } = columnasDeDatos(op.tipo, cambios.datos!);
      poner("datos", JSON.stringify(cambios.datos)); poner("procedencia_entrante", procedencia); poner("destino_retirado", destino);
    }
    if ("profundidadMm" in cambios) poner("profundidad_mm", cambios.profundidadMm);
    if ("km" in cambios) {
      // D8: el instante del km solo cambia si cambia el km.
      const mismo = cambios.km && op.km && cambios.km.valor === op.km.valor && cambios.km.origen === op.km.origen;
      if (!mismo) {
        poner("km", cambios.km?.valor ?? null); poner("km_origen", cambios.km?.origen ?? null);
        poner("km_registrado_at_ms", cambios.km ? Date.now() : null);
      }
    }
    if ("observaciones" in cambios) poner("observaciones", cambios.observaciones);
    if ("saliente" in cambios) poner("saliente", cambios.saliente ? JSON.stringify(cambios.saliente) : null);
    if ("montajeEsperado" in cambios) poner("montaje_esperado", cambios.montajeEsperado);
    if ("neumaticoEsperado" in cambios) poner("neumatico_esperado", cambios.neumaticoEsperado);
    if ("posicionId" in cambios) poner("posicion_id", cambios.posicionId);
    if (!sets.length) return op;
    poner("updated_at_ms", Date.now());
    const u = await c.query(
      `UPDATE asistencia_tc_operaciones SET ${sets.join(", ")}, version = version + 1
        WHERE id = $1 AND version = $2 RETURNING *`, [op.id, op.version, ...vals]);
    if (!u.rows.length) throw new ErrorOperacion(409, "version_obsoleta");
    const nueva = aOperacion(u.rows[0]);
    await auditarOp(c, nueva, "tc.rueda.editada", p.autor, { campos: Object.keys(cambios), version: nueva.version });
    return nueva;
  });
}

export async function anularOperacion(p: {
  assistanceId: number; opId: number; autor: Autor; actor: Actor; version: unknown; motivo: unknown;
  visible?: (op: Operacion) => boolean;
}): Promise<Operacion> {
  const motivo = String(p.motivo ?? "").trim().slice(0, 300);
  if (!motivo) throw new ErrorOperacion(400, "falta_motivo");
  return enTransaccion(async (c) => {
    const { op, t } = await tomar(c, p.assistanceId, p.opId, p.version, "anular", p.actor);
    if (p.visible && !p.visible(op)) throw new ErrorOperacion(404, "operacion_no_encontrada");
    const ahora = Date.now();
    const u = await c.query(
      `UPDATE asistencia_tc_operaciones SET estado = $3, anulado_por = $4, anulado_at_ms = $5, motivo_anulacion = $6,
              estado_sync = NULL, sync_detalle = NULL, version = version + 1, updated_at_ms = $5
        WHERE id = $1 AND version = $2 RETURNING *`, [op.id, op.version, t.ok ? t.estado : op.estado, p.autor.nombre, ahora, motivo]);
    const nueva = aOperacion(u.rows[0]);
    await auditarOp(c, nueva, "tc.rueda.anulada", p.autor, { motivo, estadoAnterior: op.estado, syncAnterior: op.estadoSync });
    return nueva;
  });
}

/**
 * Punto de extensión de «enviar a validar»: comprobaciones que dependen de
 * otras unidades (fotos mínimas por tipo, unidad 2). Devuelven los errores
 * que impiden enviar; vacío = adelante. Hoy no hay ninguna registrada.
 */
export type ComprobacionEnvio = (op: Operacion, c: Ejecutor) => Promise<ErrorCampo[]>;
const comprobacionesEnvio: ComprobacionEnvio[] = [];
export function registrarComprobacionEnvio(fn: ComprobacionEnvio): () => void {
  comprobacionesEnvio.push(fn);
  return () => { const i = comprobacionesEnvio.indexOf(fn); if (i >= 0) comprobacionesEnvio.splice(i, 1); };
}

export async function enviarAValidar(p: {
  assistanceId: number; opId: number; autor: Autor; actor: Actor; version: unknown;
  visible?: (op: Operacion) => boolean;
}): Promise<Operacion> {
  return enTransaccion(async (c) => {
    const { op, t } = await tomar(c, p.assistanceId, p.opId, p.version, "enviar_validar", p.actor);
    if (p.visible && !p.visible(op)) throw new ErrorOperacion(404, "operacion_no_encontrada");
    const errores: ErrorCampo[] = [];
    const d = validarDatos(op.tipo, op.datos, true);
    if (!d.ok) errores.push(...d.errores);
    for (const f of comprobacionesEnvio) errores.push(...(await f(op, c)));
    if (errores.length) throw new ErrorOperacion(422, "incompleta", { errores });
    // Sin testigo no se podrá saber si la rueda cambió (D9): se avisa, la oficina decide.
    const aviso = op.montajeEsperado ? op.aviso : "sin_testigo_de_montaje";
    const ahora = Date.now();
    const u = await c.query(
      `UPDATE asistencia_tc_operaciones SET estado = $3, enviado_validar_at_ms = $4, aviso = $5,
              version = version + 1, updated_at_ms = $4
        WHERE id = $1 AND version = $2 RETURNING *`, [op.id, op.version, t.ok ? t.estado : op.estado, ahora, aviso]);
    const nueva = aOperacion(u.rows[0]);
    await auditarOp(c, nueva, "tc.rueda.enviada_validar", p.autor, { version: nueva.version, aviso });
    return nueva;
  });
}

/* ── Correlaciones ya usadas en la cola (D1) ─────────────────────────────── */

/**
 * Operaciones de la cola (no canceladas) que ya describen este hecho: con la
 * correlación nueva (con rol) o con la antigua sin rol de Fase 0. Solo lee.
 * La usará el encolado (unidad 6) antes de meter nada.
 */
export async function correlacionesEnCola(op: Pick<Operacion, "assistanceId" | "tipo" | "rol" | "codigoPosicion" | "neumaticoEsperado" | "correlationId">,
  c: Ejecutor = db): Promise<{ id: number; operationType: string; correlationId: string; status: string; formato: "nuevo" | "antiguo" }[]> {
  const antiguas = correlacionesAntiguas({
    identidad: `assist:${op.assistanceId}`, tipo: op.tipo, rol: op.rol, codigo: op.codigoPosicion, neumaticoId: op.neumaticoEsperado,
  });
  const pares = [{ operationType: OPERACION_COLA[op.tipo], correlationId: op.correlationId }, ...antiguas];
  const r = await c.query(
    `SELECT id, operation_type, correlation_id, status FROM integration_operations
      WHERE status <> 'CANCELLED' AND (operation_type, correlation_id) IN (SELECT * FROM unnest($1::text[], $2::text[]))
      ORDER BY id`,
    [pares.map((x) => x.operationType), pares.map((x) => x.correlationId)]);
  return r.rows.map((x) => ({
    id: Number(x.id), operationType: x.operation_type, correlationId: x.correlation_id, status: x.status,
    formato: x.correlation_id === op.correlationId ? "nuevo" : "antiguo",
  }));
}
