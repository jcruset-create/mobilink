/**
 * Fase 2 · Unidad 1 — Servicio de operaciones de ruedas sobre Postgres.
 *
 * Crear (idempotente por `client_op_id`), editar con bloqueo optimista
 * (`version`), recomprobar, anular y enviar a validar. Cada transición humana
 * deja rastro en `app_auditoria` con su propia entidad (`roadside_assistance_tc_op`).
 *
 * La RUEDA la decide el servidor, nunca el cliente. Al crear, editar,
 * recomprobar y enviar a validar, dentro de la transacción y con el vínculo
 * del rol bloqueado:
 *   · el vínculo está vigente (VINCULADO_AUTO/OFICINA) y es de ese vehículo;
 *   · la posición existe en el plano REAL de ese vehículo en TC, con el código
 *     exacto (solo trim y mayúsculas: `E1IZQ` no es `E1_IZQ`) → si no, 422
 *     `posicion_inexistente`;
 *   · `posicionId`, `montajeEsperado` (testigo, D9) y `neumaticoEsperado` se
 *     leen de TC. El cliente no los manda; si los manda y no coinciden con TC,
 *     409 `montaje_cambiado`;
 *   · las tres operaciones exigen un neumático montado (testigo obligatorio):
 *     el diseño no contempla montar en una posición vacía → 422
 *     `sin_neumatico_montado`.
 * Nunca se guarda una operación que no pase todo eso.
 *
 * Orden de bloqueo, siempre el mismo para no cruzarse con `recalcular`
 * (asistencia → vínculo → operaciones): primero el vínculo, después la
 * operación.
 *
 * Nada de aquí escribe en TyreControl ni en la cola (`integration_operations`):
 * solo lee TC y la cola.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";
import { leerPlanoVehiculo } from "../planoVehiculo.ts";
import { posicionDelPlano } from "../ruedas.ts";
import { auditar, type CambioVehiculo, type FilaVinculo, type Rol } from "../vinculoEmpresa.ts";
import {
  AVISO_VEHICULO_CAMBIADO, choqueEnRueda, codigoPosicionExacto, columnasDeDatos, comprobarTestigo, correlacionesAntiguas,
  correlacionOperacionAssist, efectoCambioVehiculo, esRol, esTipoOperacion, esUuid, OPERACION_COLA, transicion,
  validarDatos, validarKm, validarProfundidad,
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
  /** D1: número de la operación en su rueda (asistencia, rol, posición). */
  secuencia: number;
  montajeEsperado: string | null; neumaticoEsperado: string | null; saliente: Record<string, unknown> | null;
  profundidadMm: number | null; datos: Datos; procedenciaEntrante: string | null; destinoRetirado: string | null;
  km: { valor: number; origen: string; registradoAtMs: number | null } | null;
  observaciones: string | null; estado: Estado; estadoSync: EstadoSync | null; syncDetalle: string | null;
  aviso: string | null; correlationId: string; integrationOperationId: number | null; clientOpId: string;
  origen: string; creadoPor: string; enviadoValidarAtMs: number | null; validadoPor: string | null;
  validadoAtMs: number | null; motivoRechazo: string | null; anuladoPor: string | null; anuladoAtMs: number | null;
  motivoAnulacion: string | null; version: number; createdAtMs: number; updatedAtMs: number;
  /** D4: ya aplicada en TC y el vínculo cambió de vehículo. La rectifica la unidad 6. */
  requiereRectificacion: boolean;
  /** D3: destino del retirado propuesto (conversión de Fase 0) que falta confirmar. */
  destinoPorConfirmar: boolean;
  /** D3: destino original de Fase 0 (o null si no viene de allí). */
  destinoOriginal: string | null;
};

const n = (v: unknown) => (v == null ? null : Number(v));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fila cruda de pg
export function aOperacion(x: any): Operacion {
  return {
    id: Number(x.id), assistanceId: Number(x.assistance_id), vinculoId: n(x.vinculo_id), rol: x.rol,
    tcVehiculoId: x.tc_vehiculo_id, tcEmpresaId: x.tc_empresa_id, posicionId: x.posicion_id, codigoPosicion: x.codigo_posicion,
    secuencia: Number(x.secuencia), tipo: x.tipo, montajeEsperado: x.montaje_esperado, neumaticoEsperado: x.neumatico_esperado, saliente: x.saliente,
    profundidadMm: n(x.profundidad_mm), datos: x.datos ?? {}, procedenciaEntrante: x.procedencia_entrante,
    destinoRetirado: x.destino_retirado,
    km: x.km == null ? null : { valor: Number(x.km), origen: x.km_origen, registradoAtMs: n(x.km_registrado_at_ms) },
    observaciones: x.observaciones, estado: x.estado, estadoSync: x.estado_sync, syncDetalle: x.sync_detalle, aviso: x.aviso,
    correlationId: x.correlation_id, integrationOperationId: n(x.integration_operation_id), clientOpId: x.client_op_id,
    origen: x.origen, creadoPor: x.creado_por, enviadoValidarAtMs: n(x.enviado_validar_at_ms), validadoPor: x.validado_por,
    validadoAtMs: n(x.validado_at_ms), motivoRechazo: x.motivo_rechazo, anuladoPor: x.anulado_por,
    anuladoAtMs: n(x.anulado_at_ms), motivoAnulacion: x.motivo_anulacion, version: Number(x.version),
    createdAtMs: Number(x.created_at_ms), updatedAtMs: Number(x.updated_at_ms),
    requiereRectificacion: x.requiere_rectificacion === true, destinoPorConfirmar: x.destino_por_confirmar === true,
    destinoOriginal: x.fase0?.tcDestinoRetirado ?? null,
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

/* ── La rueda según TC ───────────────────────────────────────────────────── */

/** Lo que el SERVIDOR fija de la rueda leyendo TC. */
export type RuedaTc = {
  posicionId: string; codigo: string; montajeActualId: string | null; neumaticoId: string | null;
  saliente: Record<string, string | number> | null;
};

const texto80 = (v: unknown) => (v == null || v === "" ? undefined : String(v).slice(0, 80));

/**
 * La posición `codigo` en el plano REAL del vehículo, con su montaje. Lee TC
 * (solo lectura). TC caído → 503 sin guardar nada; vehículo que ya no está →
 * 409; código que no está tal cual en el plano → 422 `posicion_inexistente`.
 */
export async function ruedaEnTc(tcVehiculoId: string, codigo: string): Promise<RuedaTc> {
  let r: Awaited<ReturnType<typeof leerPlanoVehiculo>>;
  try {
    r = await leerPlanoVehiculo(tcVehiculoId, true);
  } catch (e) {
    console.error("[TC ruedas] leyendo el plano:", (e as Error)?.message);
    throw new ErrorOperacion(503, "tc_no_disponible");
  }
  if (!r.veh) throw new ErrorOperacion(409, "vehiculo_no_encontrado_en_tc");
  const p = posicionDelPlano(r.plano, codigo);
  if (!p || !p.posicionId) throw new ErrorOperacion(422, "posicion_inexistente", { codigoPosicion: codigo });
  const n = p.neumatico;
  const saliente = n ? Object.fromEntries(Object.entries({
    marca: texto80(n.marca), modelo: texto80(n.modelo), medida: texto80(n.medida), dot: texto80(n.dot),
    serie: texto80(n.serie), rfid: texto80(n.rfid), profActualMm: n.profActualMm ?? undefined,
    profRevisionMm: p.revision?.profMm ?? undefined,
  }).filter(([, v]) => v !== undefined)) as Record<string, string | number> : null;
  return { posicionId: p.posicionId, codigo: p.codigo, montajeActualId: p.montajeActualId, neumaticoId: p.neumaticoId, saliente };
}

/** Las tres operaciones trabajan sobre un neumático montado: sin él no hay testigo (D9) ni nada que reparar o quitar. */
function exigirMontado(rueda: RuedaTc): void {
  if (!rueda.montajeActualId || !rueda.neumaticoId) throw new ErrorOperacion(422, "sin_neumatico_montado", { codigoPosicion: rueda.codigo });
}

/** Campos que fija el servidor y que el cliente solo puede mandar como comprobación de lo que vio. */
const DEL_SERVIDOR = ["posicionId", "montajeEsperado", "neumaticoEsperado"] as const;

/**
 * Si el cliente manda lo que vio y no es lo que hay en TC (o lo guardado), 409
 * `montaje_cambiado`. Lo que manda no se guarda nunca.
 */
function cotejarConCliente(b: Record<string, unknown>, real: { posicionId: string | null; montajeEsperado: string | null; neumaticoEsperado: string | null }): void {
  const errores: ErrorCampo[] = [];
  for (const k of DEL_SERVIDOR) {
    if (!(k in b)) continue;
    const v = b[k];
    if (v != null && v !== "" && !esUuid(v)) { errores.push({ campo: k, codigo: "uuid" }); continue; }
    const visto = v == null || v === "" ? null : String(v).toLowerCase();
    if (visto !== (real[k] ? String(real[k]).toLowerCase() : null)) {
      throw new ErrorOperacion(409, "montaje_cambiado", { campo: k });
    }
  }
  if (errores.length) throw new ErrorOperacion(422, "datos_invalidos", { errores });
}

/** El vínculo vigente del rol, BLOQUEADO (primero siempre el vínculo). Si no hay, 409 `rol_sin_vinculo`. */
async function vinculoVigente(c: Ejecutor, assistanceId: number, rol: Rol): Promise<FilaVinculo & { tc_vehiculo_id: string; tc_empresa_id: string }> {
  const vin = (await c.query(
    `SELECT * FROM asistencia_tc_vinculos WHERE assistance_id = $1 AND rol = $2 FOR UPDATE`, [assistanceId, rol])).rows[0] as FilaVinculo | undefined;
  if (!vin || !VINCULADO.includes(vin.estado) || !vin.tc_vehiculo_id || !vin.tc_empresa_id) {
    throw new ErrorOperacion(409, "rol_sin_vinculo");
  }
  return vin as FilaVinculo & { tc_vehiculo_id: string; tc_empresa_id: string };
}

/** Las vivas de la rueda (sin contar `excepto`) y el siguiente número de secuencia. */
async function estadoDeRueda(c: Ejecutor, assistanceId: number, rol: Rol, codigo: string, excepto: number | null = null) {
  const r = await c.query(
    `SELECT id, tipo, estado, estado_sync, secuencia FROM asistencia_tc_operaciones
      WHERE assistance_id = $1 AND rol = $2 AND codigo_posicion = $3 ORDER BY secuencia`, [assistanceId, rol, codigo]);
  const vivas = r.rows
    .filter((x) => Number(x.id) !== excepto && x.estado !== "RECHAZADA" && x.estado !== "ANULADA"
      && !["ENVIADA", "CONFIRMADA"].includes(x.estado_sync))
    .map((x) => ({ id: Number(x.id), tipo: x.tipo as TipoOperacion }));
  const siguiente = r.rows.reduce((m, x) => Math.max(m, Number(x.secuencia) || 0), 0) + 1;
  return { vivas, siguiente };
}

/* ── Campos editables ────────────────────────────────────────────────────── */

type Cambios = {
  datos?: Datos; profundidadMm?: number | null; km?: { valor: number; origen: string } | null;
  observaciones?: string | null;
};

const EDITABLES = ["datos", "profundidadMm", "km", "observaciones"];
/** Solo en la edición: confirma el destino propuesto por la conversión de Fase 0 (D3). */
const CONFIRMAR_DESTINO = "confirmarDestino";
const INMUTABLES = ["rol", "codigoPosicion", "tipo", "clientOpId"];
/** Los fija el servidor leyendo TC y no se admiten ni como comprobación. */
const SOLO_SERVIDOR = ["saliente"];

/** Lee y valida los campos editables presentes en `b`. Solo los presentes. */
function leerCambios(b: Record<string, unknown>, tipo: TipoOperacion, completo: boolean): Cambios {
  const errores: ErrorCampo[] = [];
  const c: Cambios = {};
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
  if ("observaciones" in b) {
    const o = b.observaciones;
    if (o == null || o === "") c.observaciones = null;
    else if (typeof o !== "string" || o.length > 2000) errores.push({ campo: "observaciones", codigo: "largo" });
    else c.observaciones = o.trim() || null;
  }
  if (errores.length) throw new ErrorOperacion(422, "datos_invalidos", { errores });
  return c;
}

/** Campos que no se pueden mandar en este cuerpo. */
function camposNoAdmitidos(b: Record<string, unknown>, permitidos: string[], inmutables: string[]): ErrorCampo[] {
  const errores: ErrorCampo[] = [];
  for (const k of Object.keys(b)) {
    if (SOLO_SERVIDOR.includes(k)) errores.push({ campo: k, codigo: "lo_fija_el_servidor" });
    else if (inmutables.includes(k)) errores.push({ campo: k, codigo: "inmutable" });
    else if (!permitidos.includes(k)) errores.push({ campo: k, codigo: "campo_desconocido" });
  }
  return errores;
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
 * empresa fuera del ámbito y sin permiso no se puede usar (404).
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
  const codigo = codigoPosicionExacto(b.codigoPosicion);
  if (!codigo) errores.push({ campo: "codigoPosicion", codigo: "formato" });
  errores.push(...camposNoAdmitidos(b, [...EDITABLES, ...DEL_SERVIDOR, ...INMUTABLES], []));
  if (errores.length) throw new ErrorOperacion(422, "datos_invalidos", { errores });
  const rol = b.rol as Rol, tipo = b.tipo as TipoOperacion;

  // Reenvío: antes de nada, sin bloquear.
  const previa = await porClientOpId(clientOpId!, p.assistanceId);
  if (previa) return { operacion: previa, creada: false };

  const cambios = leerCambios(b, tipo, false);
  const datos = cambios.datos ?? (validarDatos(tipo, {}, false) as { ok: true; valor: Datos }).valor;
  const { procedencia, destino } = columnasDeDatos(tipo, datos);

  try {
    return await enTransaccion(async (c) => {
      // El vínculo del rol, bloqueado: no cambia de vehículo a mitad y las
      // creaciones del mismo rol van de una en una (secuencia sin huecos ni choques).
      const vin = await vinculoVigente(c, p.assistanceId, rol);
      // Un reenvío que esperaba el cerrojo: la operación ya la creó el primero.
      const yaCreada = await porClientOpId(clientOpId!, p.assistanceId, c);
      if (yaCreada) return { operacion: yaCreada, creada: false };
      if (!p.rolVisible(vin)) throw new ErrorOperacion(404, "rol_no_disponible");
      const rueda = await ruedaEnTc(vin.tc_vehiculo_id, codigo!);
      exigirMontado(rueda);
      cotejarConCliente(b, { posicionId: rueda.posicionId, montajeEsperado: rueda.montajeActualId, neumaticoEsperado: rueda.neumaticoId });
      const { vivas, siguiente } = await estadoDeRueda(c, p.assistanceId, rol, rueda.codigo);
      const choque = choqueEnRueda(tipo, vivas);
      if (choque) throw new ErrorOperacion(409, choque.codigo, { operacionId: choque.operacionId });
      const correlationId = correlacionOperacionAssist(p.assistanceId, tipo, rol, rueda.codigo, siguiente);
      const ahora = Date.now();
      const ins = await c.query(
        `INSERT INTO asistencia_tc_operaciones
           (assistance_id, vinculo_id, rol, tc_vehiculo_id, tc_empresa_id, posicion_id, codigo_posicion, tipo,
            montaje_esperado, neumatico_esperado, saliente, profundidad_mm, datos, procedencia_entrante, destino_retirado,
            km, km_origen, km_registrado_at_ms, observaciones, correlation_id, client_op_id, origen, creado_por,
            creado_user_id, created_at_ms, updated_at_ms, secuencia)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$25,$26)
         ON CONFLICT (client_op_id) DO NOTHING
         RETURNING *`,
        [p.assistanceId, vin.id, rol, vin.tc_vehiculo_id, vin.tc_empresa_id, rueda.posicionId, rueda.codigo, tipo,
         rueda.montajeActualId, rueda.neumaticoId,
         rueda.saliente ? JSON.stringify(rueda.saliente) : null, cambios.profundidadMm ?? null, JSON.stringify(datos),
         procedencia, destino, cambios.km?.valor ?? null, cambios.km?.origen ?? null, cambios.km ? ahora : null,
         cambios.observaciones ?? null, correlationId, clientOpId, p.origen, p.autor.nombre,
         esUuid(p.autor.userId) ? p.autor.userId : null, ahora, siguiente],
      );
      if (!ins.rows.length) {
        // Otro POST con el mismo clientOpId ganó la carrera.
        const ya = await porClientOpId(clientOpId!, p.assistanceId, c);
        if (ya) return { operacion: ya, creada: false };
        throw new ErrorOperacion(409, "client_op_id_en_uso");
      }
      const op = aOperacion(ins.rows[0]);
      await auditarOp(c, op, "tc.rueda.creada", p.autor, {
        clientOpId, tipo, codigoPosicion: op.codigoPosicion, secuencia: op.secuencia, tcVehiculoId: op.tcVehiculoId,
        posicionId: op.posicionId, montajeEsperado: op.montajeEsperado, origen: p.origen,
      });
      return { operacion: op, creada: true };
    });
  } catch (e) {
    if ((e as { code?: string })?.code === "23505") {
      // Primero, ¿es un reenvío que perdió la carrera? Entonces es la misma operación.
      const ya = await porClientOpId(clientOpId!, p.assistanceId);
      if (ya) return { operacion: ya, creada: false };
      // Red de seguridad: el índice de vivas por rueda y grupo (el bloqueo del vínculo ya lo evita).
      const { vivas } = await estadoDeRueda(db, p.assistanceId, rol, codigo!);
      const choque = choqueEnRueda(tipo, vivas);
      if (choque) throw new ErrorOperacion(409, choque.codigo, { operacionId: choque.operacionId });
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

/**
 * Para las acciones que leen TC: bloquea PRIMERO el vínculo del rol de la
 * operación y DESPUÉS la operación (mismo orden que `recalcular`), y comprueba
 * que el vínculo sigue siendo del vehículo de la operación.
 */
async function tomarConVinculo(c: Ejecutor, p: { assistanceId: number; opId: number; version: unknown; accion: Accion; actor: Actor;
  visible?: (op: Operacion) => boolean; mismoVehiculo: boolean }) {
  if (!Number.isSafeInteger(p.opId)) throw new ErrorOperacion(404, "operacion_no_encontrada");
  const rol = (await c.query(`SELECT rol FROM asistencia_tc_operaciones WHERE id = $1 AND assistance_id = $2`,
    [p.opId, p.assistanceId])).rows[0]?.rol as Rol | undefined;
  if (!rol) throw new ErrorOperacion(404, "operacion_no_encontrada");
  const vin = (await c.query(`SELECT * FROM asistencia_tc_vinculos WHERE assistance_id = $1 AND rol = $2 FOR UPDATE`,
    [p.assistanceId, rol])).rows[0] as FilaVinculo | undefined;
  const { op, t } = await tomar(c, p.assistanceId, p.opId, p.version, p.accion, p.actor);
  if (p.visible && !p.visible(op)) throw new ErrorOperacion(404, "operacion_no_encontrada");
  if (!vin || !VINCULADO.includes(vin.estado) || !vin.tc_vehiculo_id || !vin.tc_empresa_id) throw new ErrorOperacion(409, "rol_sin_vinculo");
  if (p.mismoVehiculo && (op.aviso === AVISO_VEHICULO_CAMBIADO || vin.tc_vehiculo_id !== op.tcVehiculoId)) {
    throw new ErrorOperacion(409, AVISO_VEHICULO_CAMBIADO);
  }
  return { op, t, vin: vin as FilaVinculo & { tc_vehiculo_id: string; tc_empresa_id: string } };
}

/** La rueda de la operación, releída de TC, sigue siendo la que se guardó (D9). Si no, 409 `montaje_cambiado`. */
async function testigoVigente(op: Operacion): Promise<RuedaTc> {
  const rueda = await ruedaEnTc(op.tcVehiculoId, op.codigoPosicion);
  if (rueda.posicionId !== op.posicionId) throw new ErrorOperacion(409, "montaje_cambiado", { campo: "posicionId" });
  const t = comprobarTestigo(op.montajeEsperado, rueda.montajeActualId);
  if (!t.ok) {
    const motivo = (t as { motivo: string }).motivo;
    throw new ErrorOperacion(409, motivo === "sin_testigo" ? "sin_testigo_de_montaje" : "montaje_cambiado", { campo: "montajeEsperado" });
  }
  if ((rueda.neumaticoId ?? null) !== (op.neumaticoEsperado ?? null)) throw new ErrorOperacion(409, "montaje_cambiado", { campo: "neumaticoEsperado" });
  return rueda;
}

export async function editarOperacion(p: {
  assistanceId: number; opId: number; autor: Autor; actor: Actor; cuerpo: Record<string, unknown>;
  /** Para comprobar que la operación sigue siendo de un rol visible (lo decide el router). */
  visible?: (op: Operacion) => boolean;
}): Promise<Operacion> {
  const b = p.cuerpo ?? {};
  const { version, ...resto } = b;
  const errores = camposNoAdmitidos(resto, [...EDITABLES, ...DEL_SERVIDOR, CONFIRMAR_DESTINO], INMUTABLES);
  if (CONFIRMAR_DESTINO in resto && resto[CONFIRMAR_DESTINO] !== true) errores.push({ campo: CONFIRMAR_DESTINO, codigo: "solo_true" });
  if (errores.length) throw new ErrorOperacion(422, "datos_invalidos", { errores });
  return enTransaccion(async (c) => {
    const { op } = await tomarConVinculo(c, { ...p, version, accion: "editar", mismoVehiculo: true });
    // En PENDIENTE_VALIDAR (la oficina) lo editado tiene que seguir completo.
    const cambios = leerCambios(resto, op.tipo, op.estado === "PENDIENTE_VALIDAR");
    // La rueda tiene que seguir existiendo y con el mismo neumático; lo que mande el cliente, igual que lo guardado.
    await testigoVigente(op);
    cotejarConCliente(resto, op);
    const sets: string[] = [];
    const vals: unknown[] = [];
    const poner = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length + 2}`); };
    if ("datos" in cambios) {
      const { procedencia, destino } = columnasDeDatos(op.tipo, cambios.datos!);
      poner("datos", JSON.stringify(cambios.datos)); poner("procedencia_entrante", procedencia); poner("destino_retirado", destino);
      // D3: elegir OTRO destino es decidirlo; dejar el propuesto pide confirmarlo expresamente.
      if (op.destinoPorConfirmar && destino !== op.destinoRetirado) poner("destino_por_confirmar", false);
    }
    if (resto[CONFIRMAR_DESTINO] === true && op.destinoPorConfirmar) {
      const destino = "datos" in cambios ? columnasDeDatos(op.tipo, cambios.datos!).destino : op.destinoRetirado;
      if (!destino) throw new ErrorOperacion(422, "datos_invalidos", { errores: [{ campo: "datos.destinoRetirado", codigo: "obligatorio" }] });
      if (!sets.some((x) => x.startsWith("destino_por_confirmar"))) poner("destino_por_confirmar", false);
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
    if (!sets.length) return op;
    poner("updated_at_ms", Date.now());
    const u = await c.query(
      `UPDATE asistencia_tc_operaciones SET ${sets.join(", ")}, version = version + 1
        WHERE id = $1 AND version = $2 RETURNING *`, [op.id, op.version, ...vals]);
    if (!u.rows.length) throw new ErrorOperacion(409, "version_obsoleta");
    const nueva = aOperacion(u.rows[0]);
    await auditarOp(c, nueva, "tc.rueda.editada", p.autor, {
      campos: [...Object.keys(cambios), ...(resto[CONFIRMAR_DESTINO] === true ? [CONFIRMAR_DESTINO] : [])], version: nueva.version,
      ...(op.destinoPorConfirmar && !nueva.destinoPorConfirmar ? { destinoConfirmado: nueva.destinoRetirado } : {}),
    });
    return nueva;
  });
}

/**
 * Vuelve a leer de TC vehículo, rueda y neumático de una operación en
 * BORRADOR y los fija de nuevo: es lo que exige una operación con el aviso
 * `vehiculo_cambiado` (D4) o cuyo montaje cambió en TC antes de enviarla.
 * Toma el vehículo ACTUAL del vínculo; si allí no existe la posición, 422 y la
 * operación se queda como estaba (habrá que anularla).
 */
export async function recomprobarOperacion(p: {
  assistanceId: number; opId: number; autor: Autor; actor: Actor; version: unknown;
  visible?: (op: Operacion) => boolean;
  /** El vínculo actual tiene que ser de un rol visible (empresa dentro del ámbito o con permiso). */
  rolVisible: (v: FilaVinculo) => boolean;
}): Promise<Operacion> {
  return enTransaccion(async (c) => {
    const { op, vin } = await tomarConVinculo(c, { ...p, accion: "recomprobar", mismoVehiculo: false });
    if (!p.rolVisible(vin)) throw new ErrorOperacion(404, "rol_no_disponible");
    const rueda = await ruedaEnTc(vin.tc_vehiculo_id, op.codigoPosicion);
    exigirMontado(rueda);
    const { vivas } = await estadoDeRueda(c, p.assistanceId, op.rol, op.codigoPosicion, op.id);
    const choque = choqueEnRueda(op.tipo, vivas);
    if (choque) throw new ErrorOperacion(409, choque.codigo, { operacionId: choque.operacionId });
    const ahora = Date.now();
    const avisoQueda = op.aviso === AVISO_VEHICULO_CAMBIADO || op.aviso === "montaje_cambiado" ? null : op.aviso;
    const u = await c.query(
      `UPDATE asistencia_tc_operaciones SET vinculo_id = $3, tc_vehiculo_id = $4, tc_empresa_id = $5, posicion_id = $6,
              montaje_esperado = $7, neumatico_esperado = $8, saliente = $9, aviso = $10,
              version = version + 1, updated_at_ms = $11
        WHERE id = $1 AND version = $2 RETURNING *`,
      [op.id, op.version, vin.id, vin.tc_vehiculo_id, vin.tc_empresa_id, rueda.posicionId, rueda.montajeActualId,
       rueda.neumaticoId, rueda.saliente ? JSON.stringify(rueda.saliente) : null, avisoQueda, ahora]);
    if (!u.rows.length) throw new ErrorOperacion(409, "version_obsoleta");
    const nueva = aOperacion(u.rows[0]);
    await auditarOp(c, nueva, "tc.rueda.recomprobada", p.autor, {
      version: nueva.version, avisoAnterior: op.aviso,
      tcVehiculoAnterior: op.tcVehiculoId, tcVehiculoId: nueva.tcVehiculoId,
      montajeAnterior: op.montajeEsperado, montajeEsperado: nueva.montajeEsperado,
    });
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

/**
 * BORRADOR → PENDIENTE_VALIDAR. Además de que esté completa: el vínculo sigue
 * siendo del mismo vehículo (si no, 409 `vehiculo_cambiado`), no queda un
 * destino propuesto sin confirmar (D3) y el testigo se vuelve a comprobar
 * contra TC (D9): si el montaje cambió, 409 `montaje_cambiado` y no se envía.
 */
export async function enviarAValidar(p: {
  assistanceId: number; opId: number; autor: Autor; actor: Actor; version: unknown;
  visible?: (op: Operacion) => boolean;
}): Promise<Operacion> {
  return enTransaccion(async (c) => {
    const { op, t } = await tomarConVinculo(c, { ...p, accion: "enviar_validar", mismoVehiculo: true });
    const errores: ErrorCampo[] = [];
    const d = validarDatos(op.tipo, op.datos, true);
    if (!d.ok) errores.push(...d.errores);
    if (op.destinoPorConfirmar) errores.push({ campo: "datos.destinoRetirado", codigo: "confirmar_destino" });
    for (const f of comprobacionesEnvio) errores.push(...(await f(op, c)));
    if (errores.length) throw new ErrorOperacion(422, "incompleta", { errores });
    await testigoVigente(op);
    const ahora = Date.now();
    const u = await c.query(
      `UPDATE asistencia_tc_operaciones SET estado = $3, enviado_validar_at_ms = $4, aviso = NULL,
              version = version + 1, updated_at_ms = $4
        WHERE id = $1 AND version = $2 RETURNING *`, [op.id, op.version, t.ok ? t.estado : op.estado, ahora]);
    const nueva = aOperacion(u.rows[0]);
    await auditarOp(c, nueva, "tc.rueda.enviada_validar", p.autor, { version: nueva.version, montajeEsperado: op.montajeEsperado });
    return nueva;
  });
}

/* ── D4 · el vínculo cambia de vehículo ──────────────────────────────────── */

/**
 * Oyente de `notificarCambioVehiculo` (vinculoEmpresa.ts), en la MISMA
 * transacción que el cambio del vínculo. Las operaciones abiertas del rol que
 * no son del vehículo nuevo vuelven a BORRADOR con el aviso
 * `vehiculo_cambiado` y la validación invalidada; las ya aplicadas en TC
 * (ENVIADA, CONFIRMADA) no se tocan: se marcan `requiere_rectificacion`. Todo
 * queda auditado. No escribe en TC ni en la cola.
 */
export async function revisarPorCambioDeVehiculo(c: Ejecutor, cambio: CambioVehiculo): Promise<void> {
  const r = await c.query(
    `SELECT * FROM asistencia_tc_operaciones
      WHERE assistance_id = $1 AND rol = $2 AND estado NOT IN ('RECHAZADA','ANULADA')
        AND tc_vehiculo_id IS DISTINCT FROM $3::uuid
      ORDER BY id FOR UPDATE`, [cambio.assistanceId, cambio.rol, cambio.nuevo]);
  const autor: Autor = { nombre: cambio.porQuien, userId: cambio.userId };
  for (const fila of r.rows) {
    const op = aOperacion(fila);
    const efecto = efectoCambioVehiculo(op);
    const ahora = Date.now();
    const detalle = { motivo: cambio.motivo, tcVehiculoOperacion: op.tcVehiculoId, tcVehiculoNuevo: cambio.nuevo };
    if (efecto === "rectificar") {
      await c.query(`UPDATE asistencia_tc_operaciones SET requiere_rectificacion = true, updated_at_ms = $2 WHERE id = $1`, [op.id, ahora]);
      await auditarOp(c, op, "tc.rueda.requiere_rectificacion", autor, { ...detalle, estadoSync: op.estadoSync });
    } else if (efecto === "a_revision") {
      await c.query(
        `UPDATE asistencia_tc_operaciones SET estado = 'BORRADOR', aviso = $2, estado_sync = NULL, sync_detalle = NULL,
                validado_por = NULL, validado_user_id = NULL, validado_at_ms = NULL, enviado_validar_at_ms = NULL,
                version = version + 1, updated_at_ms = $3
          WHERE id = $1`, [op.id, AVISO_VEHICULO_CAMBIADO, ahora]);
      await auditarOp(c, op, "tc.rueda.a_revision", autor, {
        ...detalle, estadoAnterior: op.estado, syncAnterior: op.estadoSync, validadoPorAnterior: op.validadoPor,
      });
    }
  }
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
