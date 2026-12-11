/**
 * Fase 2 · Unidad 6 — Qué se le mandaría a TyreControl por una operación de
 * ruedas VALIDADA. Puro: sin base de datos ni red.
 *
 * Reutiliza los contratos de Fase 0:
 *   · REPARACION  → `PlanReparacion` y `ejecutarReparacion` (reparacionServicio.ts):
 *                   incidencia + `tc_resolver_incidencia_parcial`, con su
 *                   búsqueda de evidencia. Solo en sitio: las tres operaciones
 *                   trabajan sobre un neumático MONTADO (unidad 1), y una
 *                   reparación que exige desmontar no se sincroniza.
 *   · SUSTITUCION desde el almacén de la empresa en TC → `tc_assist_sustituir_desde_almacen`
 *                   (envuelve `tc_sustituir_neumatico` con los argumentos de
 *                   `prepararSustitucion`).
 *   · SUSTITUCION con otra procedencia (D4) → `tc_sustituir_fuera_almacen_atomica`
 *                   (unidad 7, D3): desmontaje + alta o reutilización del
 *                   entrante (D2) + montaje en UNA transacción de TC. NO
 *                   descuenta stock de TC.
 *   · DESMONTAJE  → `tc_assist_desmontar_neumatico`.
 *
 * Las tres RPC son de `tyrecontrol_assist_escrituras_seguras_f2_7.sql`: llevan
 * la correlación (idempotentes: la segunda llamada devuelve lo ya aplicado) y
 * el testigo completo (montaje, vehículo, posición y neumático), que TC
 * comprueba con el montaje BLOQUEADO.
 *
 * Destino del retirado (D1 de la unidad 7) → estado + ubicación física +
 * destino previsto en TC (`retiradaTc`). Ver docs/tyrecontrol/f2-7-escrituras-seguras.md.
 */

import { admiteEnSitio, type ResultadoReparacion, type TipoReparacion } from "../reparacion.ts";
import type { PlanReparacion } from "../reparacionServicio.ts";
import { datosParaRpc, tieneIdentidad, type IdentidadEntrante } from "../sustitucion.ts";
import type { OperacionTc } from "../operaciones.ts";
import {
  kmParaEnvio, OPERACION_COLA,
  type DatosReparacion, type DatosRetirada, type DatosSustitucion, type ProcedenciaEntrante, type TipoOperacion,
} from "./dominio.ts";

/* ── Llaves ──────────────────────────────────────────────────────────────── */

type Env = Record<string, string | undefined>;
const verdadero = (v: unknown) => String(v ?? "").toLowerCase() === "true";

/**
 * `TC_RUEDAS_COLA=1`: la cola de las operaciones de ruedas existe (encolado,
 * worker, relectura). Exige además las llaves de la unidad 1.
 */
export function colaRuedasEncendida(env: Env = process.env): boolean {
  return String(env.TC_VINCULO_EMPRESA ?? "").trim() === "1"
    && String(env.TC_RUEDAS_OPERACIONES ?? "").trim() === "1"
    && String(env.TC_RUEDAS_COLA ?? "").trim() === "1";
}

/** Llave propia de cada tipo, además de `TYRE_CONTROL_WRITE_ENABLED`. Las de reparación y sustitución son las de Fase 0. */
export const LLAVE_TIPO: Record<TipoOperacion, string> = {
  REPARACION: "TYRE_CONTROL_REPAIR_SYNC_ENABLED",
  SUSTITUCION: "TYRE_CONTROL_REPLACEMENT_SYNC_ENABLED",
  DESMONTAJE: "TYRE_CONTROL_REMOVAL_SYNC_ENABLED",
};

/** ¿Se puede ENCOLAR y ENVIAR este tipo? Cola + escritura general + la del tipo. */
export function envioTipoActivo(tipo: TipoOperacion, env: Env = process.env): boolean {
  return colaRuedasEncendida(env) && verdadero(env.TYRE_CONTROL_WRITE_ENABLED) && verdadero(env[LLAVE_TIPO[tipo]]);
}

/** Tipos de cola (`TC_TYRE_*`) cuyo envío está encendido ahora. */
export function tiposColaActivos(env: Env = process.env): string[] {
  return (Object.keys(LLAVE_TIPO) as TipoOperacion[]).filter((t) => envioTipoActivo(t, env)).map((t) => OPERACION_COLA[t]);
}

/* ── D1 · destino del retirado → estado + ubicación + destino previsto ───── */

export type EstadoRetiradoTc = "almacen" | "desmontado" | "pendiente_recauchutado" | "en_recauchutado" | "pendiente_reciclaje" | "descartado";
export type UbicacionTc = "almacen_empresa" | "taller" | "cliente" | "recauchutador" | "gestor_residuos" | "transito" | "sin_determinar";
export type DestinoPrevistoTc = "almacen" | "recauchutado" | "reciclaje";
export type RetiradaTc = {
  estado: EstadoRetiradoTc; ubicacion: UbicacionTc; destinoPrevisto: DestinoPrevistoTc | null;
  /** ¿Cambia el stock de TC? Solo la entrada confirmada en almacén (+1 usado, contado por ficha). */
  tocaStock: boolean;
};

/**
 * La equivalencia EXACTA de D1. Las mismas nueve combinaciones son las únicas
 * que admite `tc_assist_validar_retirada` en TC: lo que no esté aquí, TC lo
 * rechaza (`RETIRADA_NO_VALIDA`). `desmontado` es el único estado nuevo.
 */
export function retiradaTc(r: Pick<DatosRetirada, "destinoRetirado" | "confirmaAlmacenCliente" | "confirmaDestino">): RetiradaTc | null {
  const conf = r.confirmaDestino === true;
  switch (r.destinoRetirado) {
    case "almacen_cliente":
      return r.confirmaAlmacenCliente === true
        ? { estado: "almacen", ubicacion: "almacen_empresa", destinoPrevisto: null, tocaStock: true }
        : { estado: "desmontado", ubicacion: "transito", destinoPrevisto: "almacen", tocaStock: false };
    case "recauchutado":
      return conf
        ? { estado: "en_recauchutado", ubicacion: "recauchutador", destinoPrevisto: "recauchutado", tocaStock: false }
        : { estado: "pendiente_recauchutado", ubicacion: "taller", destinoPrevisto: "recauchutado", tocaStock: false };
    case "recogido_taller": return { estado: "desmontado", ubicacion: "taller", destinoPrevisto: null, tocaStock: false };
    case "entregado_cliente": return { estado: "desmontado", ubicacion: "cliente", destinoPrevisto: null, tocaStock: false };
    case "reciclaje_desecho":
      return conf
        ? { estado: "descartado", ubicacion: "gestor_residuos", destinoPrevisto: null, tocaStock: false }
        : { estado: "pendiente_reciclaje", ubicacion: "taller", destinoPrevisto: "reciclaje", tocaStock: false };
    case "pendiente": return { estado: "desmontado", ubicacion: "sin_determinar", destinoPrevisto: null, tocaStock: false };
    default: return null;
  }
}

/* ── La llamada ──────────────────────────────────────────────────────────── */

export type PasoTc = { operacion: OperacionTc; rpc: string; argumentos: Record<string, unknown> };

export type Envio =
  | { ok: true; via: "rpc"; pasos: PasoTc[]; avisos: string[]; plan?: undefined }
  | { ok: true; via: "reparacion_fase0"; plan: PlanReparacion; avisos: string[]; pasos?: undefined }
  | { ok: false; codigo: string; motivo: string };

/** Lo de la operación que hace falta para construir el envío. */
export type OpParaEnvio = {
  id: number; assistanceId: number; correlationId: string; tipo: TipoOperacion; tcVehiculoId: string; tcEmpresaId: string;
  posicionId: string | null; codigoPosicion: string; montajeEsperado: string | null; neumaticoEsperado: string | null;
  datos: unknown; observaciones: string | null; destinoPorConfirmar: boolean;
  km: { valor: number; origen: string; registradoAtMs: number | null } | null; createdAtMs: number;
};

/** Lo leído de TC justo antes de enviar (D8: no pisar un km más reciente de TC). */
export type LecturaParaEnvio = { kmTc: { km: number; atMs: number } | null };

const recorte = (s: string | null | undefined, n = 300) => (s == null ? null : String(s).slice(0, n));

/** Observación que acompaña a la escritura: de dónde viene, sin datos de nadie. */
function obsDe(op: OpParaEnvio): string {
  const base = `Assist · asistencia ${op.assistanceId} · operación ${op.id}`;
  return op.observaciones ? `${base} · ${recorte(op.observaciones, 250)}` : base;
}

const PROCEDENCIA_TEXTO: Record<ProcedenciaEntrante, string> = {
  almacen_empresa_tc: "almacén de la empresa",
  stock_taller: "stock del taller de asistencia",
  aportado_cliente: "aportado por el cliente",
  proveedor_externo: "proveedor externo",
};

/**
 * El envío de la operación. Nunca lanza: lo que no se puede mandar vuelve
 * con su código. La comprobación de estado, testigo y rueda en vuelo la hace
 * la cola con la operación bloqueada; aquí solo se construye.
 */
export function construirEnvio(op: OpParaEnvio, lectura: LecturaParaEnvio = { kmTc: null }): Envio {
  const no = (codigo: string, motivo: string): Envio => ({ ok: false, codigo, motivo });
  if (!op.montajeEsperado || !op.neumaticoEsperado) return no("sin_testigo", "La operación no tiene testigo de montaje (D9).");
  if (op.destinoPorConfirmar) return no("destino_por_confirmar", "El destino del neumático retirado está sin confirmar (D3).");
  const avisos: string[] = [];
  const km = kmParaEnvio(op.km ? { km: op.km.valor, atMs: op.km.registradoAtMs ?? op.createdAtMs } : null, lectura.kmTc);
  if (km.motivo !== "ok") avisos.push(`Kilometraje no enviado: ${km.motivo}`);

  if (op.tipo === "REPARACION") {
    const d = (op.datos ?? {}) as DatosReparacion;
    if (!d.tipoReparacion || !d.resultado) return no("incompleta", "Faltan el tipo o el resultado de la reparación.");
    if (!admiteEnSitio(d.tipoReparacion as TipoReparacion)) {
      return no("reparacion_exige_desmontar", "Esa reparación exige desmontar la rueda y eso no se sincroniza.");
    }
    const plan: PlanReparacion = {
      tcVehicleId: op.tcVehiculoId, tcEmpresaId: op.tcEmpresaId, posicionCodigo: op.codigoPosicion,
      neumaticoId: op.neumaticoEsperado, tipo: d.tipoReparacion as TipoReparacion, resultado: d.resultado as ResultadoReparacion,
      observaciones: obsDe(op), montajeEsperado: op.montajeEsperado, neumaticoEsperado: op.neumaticoEsperado,
    };
    return { ok: true, via: "reparacion_fase0", plan, avisos };
  }

  const r = (op.datos ?? {}) as DatosRetirada;
  if (!r.motivoDesmontaje || !r.destinoRetirado) return no("incompleta", "Faltan el motivo o el destino del neumático retirado.");
  const ret = retiradaTc(r);
  if (!ret) return no("destino_desconocido", `Destino «${r.destinoRetirado}» desconocido.`);
  if (!op.posicionId) return no("sin_posicion", "La operación no tiene la posición de TC.");
  if (!op.correlationId) return no("sin_correlacion", "La operación no tiene correlación.");
  // Testigo completo: TC lo comprueba con el montaje bloqueado (D9) y la correlación hace la llamada idempotente.
  const testigo = {
    p_correlacion: op.correlationId, p_montaje: op.montajeEsperado, p_vehiculo: op.tcVehiculoId,
    p_posicion: op.posicionId, p_neumatico: op.neumaticoEsperado,
  };
  if (op.tipo === "DESMONTAJE") {
    return { ok: true, via: "rpc", avisos, pasos: [{
      operacion: "TC_TYRE_REMOVE", rpc: "tc_assist_desmontar_neumatico",
      argumentos: { ...testigo, p_km: km.km, p_motivo: r.motivoDesmontaje, p_estado: ret.estado, p_ubicacion: ret.ubicacion,
        p_destino_previsto: ret.destinoPrevisto, p_obs: obsDe(op) },
    }] };
  }
  const retirado = { p_estado_retirado: ret.estado, p_ubicacion_retirado: ret.ubicacion, p_destino_previsto_retirado: ret.destinoPrevisto };

  const e = (op.datos as DatosSustitucion).entrante;
  if (!e?.procedencia || !e.condicion) return no("incompleta", "Faltan la procedencia o la condición del neumático que entra.");
  const identidad: IdentidadEntrante = {
    rfidEpc: e.identidad?.rfidEpc, numeroSerie: e.identidad?.numeroSerie, dot: e.identidad?.dot,
    indiceCarga: e.identidad?.indiceCarga, indiceVelocidad: e.identidad?.indiceVelocidad,
  };
  if (e.procedencia === "almacen_empresa_tc") {
    if (!e.productoAlmacenId) return no("incompleta", "Falta el producto del almacén.");
    // Los argumentos de `prepararSustitucion` (sustitucionServicio.ts), más testigo, correlación y D1.
    return {
      ok: true, via: "rpc", avisos, pasos: [{
        operacion: "TC_TYRE_REPLACE", rpc: "tc_assist_sustituir_desde_almacen",
        argumentos: {
          ...testigo, p_producto_almacen: e.productoAlmacenId,
          p_control_individual: tieneIdentidad(identidad) ? true : null, p_datos: datosParaRpc(identidad),
          p_motivo_desmontaje: r.motivoDesmontaje, ...retirado, p_km: km.km, p_obs: obsDe(op),
          p_forzar_medida: false, p_condicion: e.condicion,
        },
      }],
    };
  }
  // Fuera de almacén (D3/D4): UNA transacción en TC y sin tocar el stock. La
  // identidad del entrante (D2) la resuelve TC dentro de esa transacción.
  const datos: Record<string, string> = { ...datosParaRpc(identidad) };
  for (const [k, v] of [["marca", e.marca], ["modelo", e.modelo], ["medida", e.medida]] as const) if (v) datos[k] = v;
  if (e.profundidadInicialMm != null) datos.profundidad_actual_mm = String(e.profundidadInicialMm);
  const motivo = [`Assist · ${PROCEDENCIA_TEXTO[e.procedencia]}`, e.proveedor ? `proveedor ${recorte(e.proveedor, 80)}` : null,
    e.documento ? `doc. ${recorte(e.documento, 60)}` : null, `condición ${e.condicion}`].filter(Boolean).join(" · ");
  return {
    ok: true, via: "rpc", avisos, pasos: [{
      operacion: "TC_TYRE_REPLACE", rpc: "tc_sustituir_fuera_almacen_atomica",
      argumentos: {
        ...testigo, p_entrante: datos, p_motivo: motivo, p_km: km.km, p_motivo_desmontaje: r.motivoDesmontaje,
        ...retirado, p_control_individual: tieneIdentidad(identidad), p_obs: obsDe(op),
      },
    }],
  };
}

/**
 * Resumen de una respuesta para el historial: código y poco más. Nunca los
 * argumentos (llevan identidad del neumático y observaciones) ni el token.
 */
export function resumenRespuesta(r: { ok: boolean; codigo?: string; mensaje?: string; datos?: unknown } | null | undefined):
  Record<string, unknown> | null {
  if (!r) return null;
  if (r.ok) {
    const uuid = (v: unknown) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
    // Las RPC de la unidad 7 devuelven la aplicación: solo ids y banderas, nunca la identidad del neumático.
    if (r.datos && typeof r.datos === "object") {
      const a = r.datos as Record<string, unknown>;
      const id = uuid(a.neumatico_entrante_id) ?? uuid(a.neumatico_saliente_id);
      return { ok: true, ...(id ? { idTc: id } : {}), yaAplicada: a.ya_aplicada === true,
        ...(typeof a.entrante_reutilizado === "boolean" ? { entranteReutilizado: a.entrante_reutilizado } : {}) };
    }
    const id = uuid(r.datos);
    return { ok: true, ...(id ? { idTc: id } : {}) };
  }
  return { ok: false, codigo: r.codigo ?? "tc_error", mensaje: recorte(r.mensaje ?? null, 160) };
}
