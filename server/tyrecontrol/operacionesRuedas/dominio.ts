/**
 * Fase 2 · Unidad 1 — Dominio puro de las operaciones de neumáticos dentro de
 * una asistencia (`asistencia_tc_operaciones`). Sin base de datos ni red.
 *
 * Decisiones que aplica (ver decisiones definitivas del 10/12/2026):
 *
 *   D1  Identidad: cada operación es (asistencia, ROL, POSICIÓN, SECUENCIA) y
 *       tiene su `client_op_id`. Sobre una misma rueda caben varias
 *       operaciones SUCESIVAS, numeradas por (asistencia, rol, posición). La
 *       correlación nueva lleva rol y secuencia:
 *       `assist:<id>:tc:<repair|replace|remove>:<rol>:<codigo>:<secuencia>`.
 *       La antigua de la cola (`outbox.ts`, sin rol) solo existió para la
 *       tractora y se sigue reconociendo para no duplicar lo que la «marca»
 *       de Fase 0 hubiera encolado. A la vez, en una rueda, solo una viva por
 *       grupo: la reparación por un lado; sustitución y desmontaje, que las
 *       dos retiran el neumático, son excluyentes entre sí.
 *   D4  Procedencia del neumático que ENTRA (cuatro, con sus datos).
 *   D5  Destino real del que SALE (seis). Nunca se da por hecha una entrada
 *       en almacén: `almacen_cliente` exige confirmación expresa.
 *   D8  Kilometraje opcional, manual o leído de la foto del cuadro. Nunca se
 *       inventa y se guarda de dónde salió.
 *   D9  Testigo de cambio (`montaje_esperado`): si el montaje de TC ya no es
 *       el que se vio, CONFLICTO y nueva validación.
 *   D10 Estado de validación y estado de sincronización, separados.
 */

import { RESULTADOS_REPARACION, TIPOS_REPARACION } from "../reparacion.ts";
import { MOTIVOS_DESMONTAJE, CONDICIONES } from "../sustitucion.ts";
import { createHash } from "node:crypto";
import { codigoPosicionLimpio } from "../ruedas.ts";
import type { Rol } from "../vinculoEmpresa.ts";

/* ── Vocabulario ─────────────────────────────────────────────────────────── */

export const ROLES_OP = ["tractora", "remolque"] as const satisfies readonly Rol[];

export const TIPOS_OPERACION = ["REPARACION", "SUSTITUCION", "DESMONTAJE"] as const;
export type TipoOperacion = (typeof TIPOS_OPERACION)[number];

/** Estado de VALIDACIÓN (lo humano). */
export const ESTADOS = ["BORRADOR", "PENDIENTE_VALIDAR", "VALIDADA", "RECHAZADA", "ANULADA"] as const;
export type Estado = (typeof ESTADOS)[number];

/**
 * Estado de SINCRONIZACIÓN con TC (D10). Solo existe una vez VALIDADA.
 *   SIMULADA    validada con las escrituras apagadas: hay simulacro, no se envió.
 *   PENDIENTE   en la cola (esperando, en curso o aparcada sin intentos).
 *   ENVIADA     TC aceptó la llamada. Enviada ≠ registrada.
 *   CONFIRMADA  la relectura de TC lo confirma.
 *   ERROR       falló (reintentando, revisión manual o rechazo de TC).
 *   CONFLICTO   la rueda cambió en TC (D9): hay que volver a validar.
 */
export const ESTADOS_SYNC = ["SIMULADA", "PENDIENTE", "ENVIADA", "CONFIRMADA", "ERROR", "CONFLICTO"] as const;
export type EstadoSync = (typeof ESTADOS_SYNC)[number];

/** Detalle del estado de sincronización, para los chips (§7.6 del diseño). */
export const DETALLES_SYNC = [
  "EN_COLA", "ENVIANDO", "REINTENTO", "REVISION_MANUAL", "RECHAZADA_TC", "MONTAJE_CAMBIADO", "CANCELADA",
  // Unidad 6: la puerta del conector y la relectura (D10).
  "EMPRESA_NO_AUTORIZADA", "ENTORNO_NO_PERMITIDO", "NO_REGISTRADA", "PARCIAL",
  // Unidad 7 (D2): la identidad del neumático que entra no cuadra en TC; nada escrito, lo revisa la oficina.
  "REVISION_IDENTIDAD",
] as const;
export type DetalleSync = (typeof DETALLES_SYNC)[number];

/** D4 · de dónde sale el neumático que se monta. */
export const PROCEDENCIAS_ENTRANTE = ["almacen_empresa_tc", "stock_taller", "aportado_cliente", "proveedor_externo"] as const;
export type ProcedenciaEntrante = (typeof PROCEDENCIAS_ENTRANTE)[number];

/** D5 · a dónde va de verdad el neumático que se quita. */
export const DESTINOS_RETIRADO_F2 = [
  "almacen_cliente", "recogido_taller", "entregado_cliente", "reciclaje_desecho", "recauchutado", "pendiente",
] as const;
export type DestinoRetiradoF2 = (typeof DESTINOS_RETIRADO_F2)[number];

/** D8 · de dónde sale el kilometraje. Nunca hay un origen «calculado». */
export const ORIGENES_KM = ["manual", "foto_cuadro"] as const;
export type OrigenKm = (typeof ORIGENES_KM)[number];

export const ORIGENES = ["apk", "panel", "fase0"] as const;
export type Origen = (typeof ORIGENES)[number];

export type Actor = "tecnico" | "oficina" | "sistema";

const incluye = <T extends string>(lista: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (lista as readonly string[]).includes(v);

export const esRol = (v: unknown): v is Rol => incluye(ROLES_OP, v);
export const esTipoOperacion = (v: unknown): v is TipoOperacion => incluye(TIPOS_OPERACION, v);
export const esProcedencia = (v: unknown): v is ProcedenciaEntrante => incluye(PROCEDENCIAS_ENTRANTE, v);
export const esDestinoF2 = (v: unknown): v is DestinoRetiradoF2 => incluye(DESTINOS_RETIRADO_F2, v);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const esUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** `E2_IZQ_EXT`. Mayúsculas, dígitos y guion bajo; nada que rompa la correlación. */
const CODIGO = /^[A-Z0-9][A-Z0-9_]{0,39}$/;

/**
 * Normalización TOLERANTE (espacios y guiones a `_`). SOLO para reconocer
 * referencias del formato antiguo de la cola, que Fase 0 escribía así. Nunca
 * para decidir en qué rueda se opera: para eso, `codigoPosicionExacto`.
 */
export function normalizarCodigoPosicion(v: unknown): string | null {
  const s = String(v ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
  return CODIGO.test(s) ? s : null;
}

/**
 * El código tal como lo manda el cliente, solo con trim y mayúsculas (la
 * misma regla que `posicionDelPlano`). `E1IZQ` sigue siendo `E1IZQ`: si no
 * existe en el plano, la operación no se crea.
 */
export function codigoPosicionExacto(v: unknown): string | null {
  const s = codigoPosicionLimpio(v);
  return CODIGO.test(s) ? s : null;
}

/* ── Validación de `datos` por tipo ──────────────────────────────────────── */

export type ErrorCampo = { campo: string; codigo: string };
// Las propiedades opcionales «complementarias» permiten leerlas sin estrechar
// (tsconfig.server.json no tiene strictNullChecks y no estrecha por booleano).
export type Resultado<T> = { ok: true; valor: T; errores?: undefined } | { ok: false; errores: ErrorCampo[]; valor?: undefined };

export type Identidad = {
  rfidEpc?: string; numeroSerie?: string; dot?: string; indiceCarga?: string; indiceVelocidad?: string;
};
export type Entrante = {
  procedencia?: ProcedenciaEntrante;
  /** Solo `almacen_empresa_tc`: producto del almacén de LA EMPRESA del vehículo. */
  productoAlmacenId?: string;
  condicion?: (typeof CONDICIONES)[number];
  marca?: string; modelo?: string; medida?: string;
  /** `proveedor_externo`: a quién se compró. */
  proveedor?: string;
  /** Albarán, factura o referencia interna del taller. */
  documento?: string;
  identidad?: Identidad;
  profundidadInicialMm?: number;
};
export type DatosReparacion = { tipoReparacion?: string; resultado?: string };
/**
 * `confirmaDestino` (unidad 7, D1): el destino ya se ha CUMPLIDO, no solo
 * decidido. Recauchutado: entregado al recauchutador (si no, pendiente de
 * envío). Reciclaje/desecho: entregado al gestor y baja confirmada (si no,
 * pendiente de reciclaje). En los demás destinos no cambia nada.
 */
export type DatosRetirada = {
  motivoDesmontaje?: string; destinoRetirado?: DestinoRetiradoF2; confirmaAlmacenCliente?: boolean; confirmaDestino?: boolean;
};
export type DatosSustitucion = DatosRetirada & { entrante?: Entrante };
export type Datos = DatosReparacion | DatosSustitucion | DatosRetirada;

/** Lo que pide cada procedencia para poder enviarse a validar (D4). */
const OBLIGATORIOS_ENTRANTE: Record<ProcedenciaEntrante, (keyof Entrante)[]> = {
  almacen_empresa_tc: ["productoAlmacenId", "condicion"],
  stock_taller: ["marca", "medida", "condicion"],
  aportado_cliente: ["marca", "medida", "condicion"],
  proveedor_externo: ["proveedor", "marca", "medida", "condicion"],
};
/** Lo que NO tiene sentido en una procedencia: se rechaza en vez de guardarse a medias. */
const PROHIBIDOS_ENTRANTE: Record<ProcedenciaEntrante, (keyof Entrante)[]> = {
  almacen_empresa_tc: ["proveedor"],
  stock_taller: ["productoAlmacenId", "proveedor"],
  aportado_cliente: ["productoAlmacenId", "proveedor"],
  proveedor_externo: ["productoAlmacenId"],
};

/** ¿Este entrante descuenta stock de TC? Solo si sale del almacén de la empresa (D4). */
export function descuentaStockTc(p: ProcedenciaEntrante | undefined | null): boolean {
  return p === "almacen_empresa_tc";
}
/** RPC de TC que corresponderá al montaje del entrante (D4): el resto, fuera de almacén. */
export function rpcDelEntrante(p: ProcedenciaEntrante): "tc_sustituir_neumatico" | "tc_montar_fuera_almacen" {
  return p === "almacen_empresa_tc" ? "tc_sustituir_neumatico" : "tc_montar_fuera_almacen";
}

type Lector = { errores: ErrorCampo[] };
const texto = (l: Lector, campo: string, v: unknown, max = 120): string | undefined => {
  if (v == null || v === "") return undefined;
  if (typeof v !== "string") { l.errores.push({ campo, codigo: "tipo" }); return undefined; }
  const s = v.trim();
  if (!s) return undefined;
  if (s.length > max) { l.errores.push({ campo, codigo: "largo" }); return undefined; }
  return s;
};
const deLista = <T extends string>(l: Lector, campo: string, v: unknown, lista: readonly T[]): T | undefined => {
  if (v == null || v === "") return undefined;
  if (!incluye(lista, v)) { l.errores.push({ campo, codigo: "valor_no_admitido" }); return undefined; }
  return v;
};
const numero = (l: Lector, campo: string, v: unknown, min: number, max: number, decimales = 1): number | undefined => {
  if (v == null || v === "") return undefined;
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(",", ".")) : NaN;
  if (!Number.isFinite(n) || n < min || n > max) { l.errores.push({ campo, codigo: "fuera_de_rango" }); return undefined; }
  const f = 10 ** decimales;
  return Math.round(n * f) / f;
};
const objeto = (l: Lector, campo: string, v: unknown, permitidas: string[]): Record<string, unknown> | undefined => {
  if (v == null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) { l.errores.push({ campo, codigo: "tipo" }); return undefined; }
  for (const k of Object.keys(v)) if (!permitidas.includes(k)) l.errores.push({ campo: `${campo}.${k}`, codigo: "campo_desconocido" });
  return v as Record<string, unknown>;
};
const falta = (l: Lector, campo: string, v: unknown) => { if (v == null || v === "") l.errores.push({ campo, codigo: "obligatorio" }); };

const limpiar = <T extends Record<string, unknown>>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

function leerRetirada(l: Lector, d: Record<string, unknown>, completo: boolean): DatosRetirada {
  const r: DatosRetirada = limpiar({
    motivoDesmontaje: deLista(l, "datos.motivoDesmontaje", d.motivoDesmontaje, MOTIVOS_DESMONTAJE),
    destinoRetirado: deLista(l, "datos.destinoRetirado", d.destinoRetirado, DESTINOS_RETIRADO_F2),
    confirmaAlmacenCliente: d.confirmaAlmacenCliente == null ? undefined
      : d.confirmaAlmacenCliente === true ? true : d.confirmaAlmacenCliente === false ? false
      : (l.errores.push({ campo: "datos.confirmaAlmacenCliente", codigo: "tipo" }), undefined),
    confirmaDestino: d.confirmaDestino == null ? undefined
      : d.confirmaDestino === true ? true : d.confirmaDestino === false ? false
      : (l.errores.push({ campo: "datos.confirmaDestino", codigo: "tipo" }), undefined),
  });
  if (completo) {
    falta(l, "datos.motivoDesmontaje", r.motivoDesmontaje);
    falta(l, "datos.destinoRetirado", r.destinoRetirado);
    // D5: entrar en el almacén del cliente solo con confirmación expresa.
    if (r.destinoRetirado === "almacen_cliente" && r.confirmaAlmacenCliente !== true) {
      l.errores.push({ campo: "datos.confirmaAlmacenCliente", codigo: "confirmar_almacen" });
    }
  }
  return r;
}

function leerEntrante(l: Lector, v: unknown, completo: boolean): Entrante | undefined {
  const e = objeto(l, "datos.entrante", v, [
    "procedencia", "productoAlmacenId", "condicion", "marca", "modelo", "medida", "proveedor", "documento",
    "identidad", "profundidadInicialMm",
  ]);
  if (!e) { if (completo) falta(l, "datos.entrante", undefined); return undefined; }
  const id = objeto(l, "datos.entrante.identidad", e.identidad, ["rfidEpc", "numeroSerie", "dot", "indiceCarga", "indiceVelocidad"]);
  const identidad = id ? limpiar({
    rfidEpc: texto(l, "datos.entrante.identidad.rfidEpc", id.rfidEpc, 64),
    numeroSerie: texto(l, "datos.entrante.identidad.numeroSerie", id.numeroSerie, 64),
    dot: texto(l, "datos.entrante.identidad.dot", id.dot, 32),
    indiceCarga: texto(l, "datos.entrante.identidad.indiceCarga", id.indiceCarga, 16),
    indiceVelocidad: texto(l, "datos.entrante.identidad.indiceVelocidad", id.indiceVelocidad, 8),
  }) : undefined;
  const r: Entrante = limpiar({
    procedencia: deLista(l, "datos.entrante.procedencia", e.procedencia, PROCEDENCIAS_ENTRANTE),
    productoAlmacenId: texto(l, "datos.entrante.productoAlmacenId", e.productoAlmacenId, 64),
    condicion: deLista(l, "datos.entrante.condicion", e.condicion, CONDICIONES),
    marca: texto(l, "datos.entrante.marca", e.marca, 60),
    modelo: texto(l, "datos.entrante.modelo", e.modelo, 80),
    medida: texto(l, "datos.entrante.medida", e.medida, 40),
    proveedor: texto(l, "datos.entrante.proveedor", e.proveedor, 120),
    documento: texto(l, "datos.entrante.documento", e.documento, 80),
    identidad: identidad && Object.keys(identidad).length ? identidad : undefined,
    profundidadInicialMm: numero(l, "datos.entrante.profundidadInicialMm", e.profundidadInicialMm, 0, 30),
  });
  if (r.procedencia) {
    for (const k of PROHIBIDOS_ENTRANTE[r.procedencia]) {
      if (r[k] != null) l.errores.push({ campo: `datos.entrante.${k}`, codigo: "no_aplica_a_la_procedencia" });
    }
    if (completo) for (const k of OBLIGATORIOS_ENTRANTE[r.procedencia]) falta(l, `datos.entrante.${k}`, r[k]);
  } else if (completo) {
    falta(l, "datos.entrante.procedencia", undefined);
  }
  return r;
}

/**
 * Valida `datos` de un tipo. `completo = false` (borrador): solo comprueba que
 * lo que viene es correcto; `completo = true` (enviar a validar): además, que
 * no falte nada. Un campo desconocido es siempre un error: no se guarda basura
 * que luego nadie sabría leer.
 */
export function validarDatos(tipo: TipoOperacion, datos: unknown, completo: boolean): Resultado<Datos> {
  const l: Lector = { errores: [] };
  const permitidas = tipo === "REPARACION" ? ["tipoReparacion", "resultado"]
    : tipo === "SUSTITUCION" ? ["motivoDesmontaje", "destinoRetirado", "confirmaAlmacenCliente", "confirmaDestino", "entrante"]
    : ["motivoDesmontaje", "destinoRetirado", "confirmaAlmacenCliente", "confirmaDestino"];
  const d = objeto(l, "datos", datos ?? {}, permitidas) ?? {};
  let valor: Datos;
  if (tipo === "REPARACION") {
    valor = limpiar({
      tipoReparacion: deLista(l, "datos.tipoReparacion", d.tipoReparacion, TIPOS_REPARACION),
      resultado: deLista(l, "datos.resultado", d.resultado, RESULTADOS_REPARACION),
    });
    if (completo) { falta(l, "datos.tipoReparacion", (valor as DatosReparacion).tipoReparacion); falta(l, "datos.resultado", (valor as DatosReparacion).resultado); }
  } else if (tipo === "SUSTITUCION") {
    valor = limpiar({ ...leerRetirada(l, d, completo), entrante: leerEntrante(l, d.entrante, completo) });
  } else {
    valor = leerRetirada(l, d, completo);
  }
  return l.errores.length ? { ok: false, errores: l.errores } : { ok: true, valor };
}

/** Columnas desnormalizadas de `datos` (para filtrar sin abrir el JSON). */
export function columnasDeDatos(tipo: TipoOperacion, d: Datos): { procedencia: ProcedenciaEntrante | null; destino: DestinoRetiradoF2 | null } {
  return {
    procedencia: tipo === "SUSTITUCION" ? (d as DatosSustitucion).entrante?.procedencia ?? null : null,
    destino: tipo === "REPARACION" ? null : (d as DatosRetirada).destinoRetirado ?? null,
  };
}

/* ── Campos comunes (fuera de `datos`) ───────────────────────────────────── */

export type Km = { valor: number; origen: OrigenKm };

/**
 * D8: kilometraje opcional. Entero, positivo y con su origen; nada de
 * «aproximado» ni de rellenar con lo de TC. `null` = sin dato (válido).
 */
export function validarKm(v: unknown): Resultado<Km | null> {
  if (v == null) return { ok: true, valor: null };
  const l: Lector = { errores: [] };
  const o = objeto(l, "km", v, ["valor", "origen"]);
  if (!o) return { ok: false, errores: l.errores };
  const valor = numero(l, "km.valor", o.valor, 0, 9_999_999, 0);
  const origen = deLista(l, "km.origen", o.origen, ORIGENES_KM);
  falta(l, "km.valor", valor); falta(l, "km.origen", origen);
  return l.errores.length ? { ok: false, errores: l.errores } : { ok: true, valor: { valor: valor!, origen: origen! } };
}

/**
 * D8: ¿se puede mandar este km a TC? Nunca si TC tiene uno MÁS RECIENTE, ni
 * uno mayor (el odómetro no baja). Sin km de Assist, nada: no se inventa.
 * Vive en `shared/hojaRuedas.ts` para que la hoja del panel avise con la
 * MISMA regla; aquí se reexporta.
 */
export { kmParaEnvio } from "../../../shared/hojaRuedas.ts";

/** Foto del neumático que sale tal como estaba en TC al preparar. */
export const CAMPOS_SALIENTE = ["marca", "modelo", "medida", "dot", "serie", "rfid", "profActualMm", "profRevisionMm"] as const;
export function validarSaliente(v: unknown): Resultado<Record<string, string | number> | null> {
  if (v == null) return { ok: true, valor: null };
  const l: Lector = { errores: [] };
  const o = objeto(l, "saliente", v, [...CAMPOS_SALIENTE]);
  if (!o) return { ok: false, errores: l.errores };
  const r: Record<string, string | number> = {};
  for (const k of CAMPOS_SALIENTE) {
    const x = k.startsWith("prof") ? numero(l, `saliente.${k}`, o[k], 0, 40) : texto(l, `saliente.${k}`, o[k], 80);
    if (x !== undefined) r[k] = x;
  }
  return l.errores.length ? { ok: false, errores: l.errores } : { ok: true, valor: r };
}

export const validarProfundidad = (v: unknown): Resultado<number | null> => {
  const l: Lector = { errores: [] };
  const n = numero(l, "profundidadMm", v, 0, 30);
  return l.errores.length ? { ok: false, errores: l.errores } : { ok: true, valor: n ?? null };
};

/* ── Máquina de estados ──────────────────────────────────────────────────── */

export type Accion = "editar" | "recomprobar" | "enviar_validar" | "devolver" | "validar" | "rechazar" | "anular" | "revalidar";

export type Transicion = { ok: true; estado: Estado; limpiaSync: boolean; motivo?: undefined } | { ok: false; motivo: string; estado?: undefined };

/** Sincronización en la que una operación validada aún se puede anular: nada ha salido hacia TC. */
const SYNC_ANULABLE: (EstadoSync | null)[] = [null, "SIMULADA", "CONFLICTO"];

/**
 * Transición de validación. Pura y completa: lo que no está aquí, no se puede.
 *
 *   BORRADOR ─enviar_validar→ PENDIENTE_VALIDAR ─validar→ VALIDADA
 *      │                        │  ├─devolver→ BORRADOR
 *      └─anular→ ANULADA        │  └─rechazar→ RECHAZADA (terminal)
 *                               └─anular (oficina)→ ANULADA
 *   VALIDADA ─revalidar (solo en CONFLICTO)→ PENDIENTE_VALIDAR
 *   VALIDADA ─anular (oficina, nada enviado)→ ANULADA
 *   BORRADOR ─recomprobar→ BORRADOR (vuelve a leer vehículo, rueda y neumático de TC)
 *
 * El técnico solo toca BORRADOR. VALIDADA es inmutable: corregir = anular + crear.
 */
export function transicion(estado: Estado, sync: EstadoSync | null, accion: Accion, actor: Actor): Transicion {
  const no = (motivo: string): Transicion => ({ ok: false, motivo });
  const si = (e: Estado, limpiaSync = false): Transicion => ({ ok: true, estado: e, limpiaSync });
  const oficina = actor === "oficina" || actor === "sistema";
  if (estado === "RECHAZADA" || estado === "ANULADA") return no("estado_terminal");
  switch (accion) {
    case "editar":
      if (estado === "BORRADOR") return si(estado);
      if (estado === "PENDIENTE_VALIDAR" && oficina) return si(estado);
      return no(estado === "VALIDADA" ? "validada_inmutable" : "solo_oficina");
    case "recomprobar":
      return estado === "BORRADOR" ? si(estado) : no("no_es_borrador");
    case "enviar_validar":
      return estado === "BORRADOR" ? si("PENDIENTE_VALIDAR") : no("no_es_borrador");
    case "devolver":
    case "validar":
    case "rechazar":
      if (!oficina) return no("solo_oficina");
      if (estado !== "PENDIENTE_VALIDAR") return no("no_pendiente");
      return si(accion === "devolver" ? "BORRADOR" : accion === "validar" ? "VALIDADA" : "RECHAZADA");
    case "anular":
      if (estado === "BORRADOR") return si("ANULADA");
      if (!oficina) return no("solo_oficina");
      if (estado === "PENDIENTE_VALIDAR") return si("ANULADA");
      return SYNC_ANULABLE.includes(sync) ? si("ANULADA") : no("ya_enviada_a_tc");
    case "revalidar":
      if (!oficina) return no("solo_oficina");
      return estado === "VALIDADA" && sync === "CONFLICTO" ? si("PENDIENTE_VALIDAR", true) : no("sin_conflicto");
  }
}

/**
 * Transiciones del estado de sincronización. `null` = aún no validada.
 * CONFIRMADA es final; de CONFLICTO solo se sale volviendo a validar.
 */
const SYNC_PERMITIDAS: Record<string, (EstadoSync)[]> = {
  null: ["SIMULADA", "PENDIENTE"],
  SIMULADA: ["SIMULADA", "PENDIENTE", "CONFLICTO"],
  PENDIENTE: ["PENDIENTE", "ENVIADA", "ERROR", "CONFLICTO"],
  ERROR: ["ERROR", "PENDIENTE", "ENVIADA", "CONFLICTO"],
  // ERROR: la relectura no encuentra en TC lo que se envió (D10: enviada ≠ registrada).
  ENVIADA: ["CONFIRMADA", "CONFLICTO", "ERROR"],
  CONFIRMADA: [],
  CONFLICTO: [],
};
export function transicionSyncPermitida(desde: EstadoSync | null, hacia: EstadoSync): boolean {
  return (SYNC_PERMITIDAS[String(desde)] ?? []).includes(hacia);
}

/* ── D1 · operaciones vivas y compatibles en una misma rueda ─────────────── */

/**
 * Sincronización con la que la operación ya está APLICADA en TC: deja de
 * contar como viva y en la misma rueda puede venir la siguiente.
 */
export const SYNC_APLICADA: EstadoSync[] = ["ENVIADA", "CONFIRMADA"];

/** ¿Sigue viva (ni terminal ni aplicada en TC)? La misma regla que el índice `uq_tc_op_rueda_viva_grupo`. */
export function esViva(op: { estado: Estado; estadoSync: EstadoSync | null }): boolean {
  if (op.estado === "RECHAZADA" || op.estado === "ANULADA") return false;
  return !(op.estadoSync && SYNC_APLICADA.includes(op.estadoSync));
}

/**
 * Grupo de incompatibilidad: en una rueda solo puede haber UNA viva por grupo.
 * Sustitución y desmontaje retiran los dos el neumático: o una o la otra.
 * La reparación va aparte (reparar y, si no se puede, sustituir: dos filas).
 */
export type GrupoRueda = "REPARACION" | "RETIRADA";
export const grupoDeTipo = (t: TipoOperacion): GrupoRueda => (t === "REPARACION" ? "REPARACION" : "RETIRADA");

/** El choque con las vivas de la rueda, si lo hay: la misma (`operacion_viva_en_rueda`) u otra del grupo (`operacion_incompatible_en_rueda`). */
export function choqueEnRueda(tipo: TipoOperacion, vivas: { id: number; tipo: TipoOperacion }[]):
  { codigo: "operacion_viva_en_rueda" | "operacion_incompatible_en_rueda"; operacionId: number } | null {
  const mismo = vivas.find((v) => v.tipo === tipo);
  if (mismo) return { codigo: "operacion_viva_en_rueda", operacionId: mismo.id };
  const otro = vivas.find((v) => grupoDeTipo(v.tipo) === grupoDeTipo(tipo));
  return otro ? { codigo: "operacion_incompatible_en_rueda", operacionId: otro.id } : null;
}

/**
 * D4 · qué le pasa a una operación cuando el vínculo de su rol cambia de
 * vehículo (o se queda sin él):
 *   · terminal (rechazada, anulada): nada;
 *   · ya aplicada en TC (ENVIADA, CONFIRMADA): NO se toca; se marca que
 *     requiere rectificación (la gestiona la unidad 6);
 *   · el resto (borrador, pendiente de validar, validada sin enviar, en la
 *     cola, con error o conflicto): vuelve a BORRADOR con el aviso
 *     `vehiculo_cambiado`, se invalida la validación y no se puede enviar a
 *     validar (ni, por tanto, sincronizar) hasta recomprobar vehículo, rueda y
 *     neumático.
 */
export function efectoCambioVehiculo(op: { estado: Estado; estadoSync: EstadoSync | null; requiereRectificacion?: boolean }):
  "nada" | "rectificar" | "a_revision" {
  if (op.estado === "RECHAZADA" || op.estado === "ANULADA") return "nada";
  if (op.estadoSync && SYNC_APLICADA.includes(op.estadoSync)) return op.requiereRectificacion ? "nada" : "rectificar";
  return "a_revision";
}

/** Aviso que bloquea el envío a validar hasta recomprobar. */
export const AVISO_VEHICULO_CAMBIADO = "vehiculo_cambiado";

/* ── Cola → estado de sincronización ─────────────────────────────────────── */

/** Códigos de la cola que significan «la rueda ya no es la que se validó» (D9). */
const CODIGOS_CONFLICTO = ["tc_conflict", "tc_montaje_cambiado"];
/**
 * Unidad 7 (D2): TC rechazó la operación porque la identidad del neumático que
 * entra no cuadra (otra empresa, montado en otro vehículo, serie/RFID de otra
 * goma…). No se escribió nada. Es CONFLICTO: la oficina lo revisa y, si
 * procede, vuelve a validar (la misma fila de la cola vuelve a empezar).
 */
export const CODIGO_REVISION_IDENTIDAD = "tc_identidad_revision";

/**
 * `integration_operations.status` → estado de sincronización de la operación.
 * Lo usa la cola al cerrar (unidad 6). CONFIRMADA nunca sale de aquí: solo la
 * pone la relectura de TC.
 */
export function estadoSyncDeCola(status: string, retryCount: number, errorCode?: string | null):
  { estado: EstadoSync | null; detalle: DetalleSync | null } {
  switch (status) {
    case "RECEIVED": case "VALIDATING": return { estado: "PENDIENTE", detalle: "EN_COLA" };
    case "PROCESSING": return { estado: "PENDIENTE", detalle: "ENVIANDO" };
    // Aparcada sin intentos (llave apagada, empresa fuera): espera, no ha fallado.
    case "RETRY_PENDING": return retryCount > 0 ? { estado: "ERROR", detalle: "REINTENTO" } : { estado: "PENDIENTE", detalle: "EN_COLA" };
    case "COMPLETED": return { estado: "ENVIADA", detalle: null };
    case "MANUAL_REVIEW": return { estado: "ERROR", detalle: "REVISION_MANUAL" };
    case "FAILED":
      if (errorCode === CODIGO_REVISION_IDENTIDAD) return { estado: "CONFLICTO", detalle: "REVISION_IDENTIDAD" };
      if (CODIGOS_CONFLICTO.includes(String(errorCode ?? ""))) return { estado: "CONFLICTO", detalle: "MONTAJE_CAMBIADO" };
      if (errorCode === "empresa_no_autorizada") return { estado: "ERROR", detalle: "EMPRESA_NO_AUTORIZADA" };
      if (errorCode === "tc_entorno_produccion" || errorCode === "tc_entorno_desconocido") return { estado: "ERROR", detalle: "ENTORNO_NO_PERMITIDO" };
      return { estado: "ERROR", detalle: "RECHAZADA_TC" };
    case "CANCELLED": return { estado: null, detalle: "CANCELADA" };
    default: return { estado: "ERROR", detalle: "REVISION_MANUAL" };
  }
}

/* ── Testigo de cambio (D9) ──────────────────────────────────────────────── */

/**
 * ¿Sigue montado lo que se vio? Sin testigo guardado no se puede afirmar que
 * no cambió: eso también es conflicto (se valida de nuevo con lo que hay).
 */
export function comprobarTestigo(esperado: string | null, actual: string | null):
  { ok: true } | { ok: false; motivo: "sin_testigo" | "montaje_cambiado" } {
  if (!esperado) return { ok: false, motivo: "sin_testigo" };
  return esperado === actual ? { ok: true } : { ok: false, motivo: "montaje_cambiado" };
}

/* ── Correlación (D1) ────────────────────────────────────────────────────── */

export const SUFIJO_TIPO: Record<TipoOperacion, "repair" | "replace" | "remove"> = {
  REPARACION: "repair", SUSTITUCION: "replace", DESMONTAJE: "remove",
};
export const OPERACION_COLA: Record<TipoOperacion, "TC_TYRE_REPAIR" | "TC_TYRE_REPLACE" | "TC_TYRE_REMOVE"> = {
  REPARACION: "TC_TYRE_REPAIR", SUSTITUCION: "TC_TYRE_REPLACE", DESMONTAJE: "TC_TYRE_REMOVE",
};

/**
 * `assist:1234:tc:replace:remolque:E2_IZQ_EXT:2`. `identidad` ya resuelta
 * (Assist o Central). El código va TAL CUAL (ya comprobado contra el plano) y
 * la secuencia distingue operaciones sucesivas sobre la misma rueda.
 */
export function correlacionOperacion(identidad: string, tipo: TipoOperacion, rol: Rol, codigo: string, secuencia: number): string {
  if (!CODIGO.test(String(codigo))) throw new Error("Código de posición no válido");
  if (!esRol(rol)) throw new Error("Rol no válido");
  if (!esTipoOperacion(tipo)) throw new Error("Tipo no válido");
  if (!Number.isSafeInteger(secuencia) || secuencia < 1) throw new Error("Secuencia no válida");
  if (!/^(assist|central):[^:]+$/.test(identidad)) throw new Error("Identidad no válida");
  return `${identidad}:tc:${SUFIJO_TIPO[tipo]}:${rol}:${codigo}:${secuencia}`;
}

/** Misma regla que `identidadAssist` (identidadIntervencion.ts), sin importar la base: el dominio es puro. */
export function identidadAssistPura(assistanceId: number | string): string {
  const id = String(assistanceId).trim();
  if (!/^\d+$/.test(id)) throw new Error(`Id de asistencia no válido: ${id}`);
  return `assist:${id}`;
}

export const correlacionOperacionAssist = (assistanceId: number | string, tipo: TipoOperacion, rol: Rol, codigo: string, secuencia: number) =>
  correlacionOperacion(identidadAssistPura(assistanceId), tipo, rol, codigo, secuencia);

/**
 * Correlaciones del formato ANTERIOR que describen el mismo hecho, para no
 * duplicarlo. Fase 0 solo marcaba la tractora:
 *   reparación   `assist:<id>:tc:repair:<codigo o neumático>` (outbox.ts)
 *   sustitución  `assist:<id>:tc:sustitucion` (sustitucionServicio.ts)
 * El remolque no tiene formato antiguo: no hay nada que comprobar.
 */
export function correlacionesAntiguas(p: {
  identidad: string; tipo: TipoOperacion; rol: Rol; codigo: string; neumaticoId?: string | null;
}): { operationType: string; correlationId: string }[] {
  if (p.rol !== "tractora") return [];
  if (p.tipo === "REPARACION") {
    const refs = [normalizarCodigoPosicion(p.codigo), p.codigo?.trim(), p.neumaticoId?.trim()]
      .filter((x): x is string => !!x);
    return [...new Set(refs)].map((r) => ({ operationType: "TC_TYRE_REPAIR", correlationId: `${p.identidad}:tc:repair:${r}` }));
  }
  if (p.tipo === "SUSTITUCION") {
    return ["TC_TYRE_REPLACE", "TC_TYRE_REPAIR"].map((t) => ({ operationType: t, correlationId: `${p.identidad}:tc:sustitucion` }));
  }
  return [];
}

export type CorrelacionLeida =
  /** `secuencia` null: formato nuevo sin secuencia (solo existió en staging antes de D1). */
  | { formato: "nuevo"; identidad: string; tipo: TipoOperacion; rol: Rol; codigo: string; secuencia: number | null }
  | { formato: "antiguo"; identidad: string; sufijo: string; ref: string | null }
  | null;

/** Interpreta una correlación de la cola: nueva (con rol), antigua (sin rol) o ajena. */
export function leerCorrelacion(s: string): CorrelacionLeida {
  const m = /^((?:assist|central):[^:]+):tc:(.+)$/.exec(String(s ?? ""));
  if (!m) return null;
  const partes = m[2].split(":");
  const tipo = (Object.keys(SUFIJO_TIPO) as TipoOperacion[]).find((t) => SUFIJO_TIPO[t] === partes[0]);
  const secuencia = partes.length === 4 && /^[1-9]\d{0,8}$/.test(partes[3]) ? Number(partes[3]) : null;
  if (tipo && (partes.length === 3 || secuencia != null) && esRol(partes[1]) && CODIGO.test(partes[2])) {
    return { formato: "nuevo", identidad: m[1], tipo, rol: partes[1], codigo: partes[2], secuencia };
  }
  return { formato: "antiguo", identidad: m[1], sufijo: partes[0], ref: partes.length > 1 ? partes.slice(1).join(":") : null };
}

/* ── Conversión de la «marca» de Fase 0 (D7) ─────────────────────────────── */

/** `client_op_id` determinista de la marca de una asistencia: convertir dos veces da el mismo. */
export function clientOpIdFase0(assistanceId: number): string {
  const h = createHash("sha256").update(`assist-tc-fase0:${assistanceId}`).digest("hex");
  // Forma de UUID v4 (variante RFC 4122) para que nadie lo tome por otra cosa.
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export type MarcaFase0 = {
  tcOperacion: string | null; tcTipoReparacion: string | null; tcResultadoReparacion: string | null;
  tcPosicionCodigo: string | null; tcNeumaticoId: string | null; tcProductoAlmacenId: string | null;
  tcCondicion: string | null; tcDestinoRetirado: string | null; tcMotivoDesmontaje: string | null;
  tcRfidEntrante: string | null; tcSerieEntrante: string | null; tcDotEntrante: string | null;
};

const TIPO_FASE0: Record<string, TipoOperacion> = {
  reparacion_neumatico: "REPARACION", sustitucion_neumatico: "SUSTITUCION", desmontaje_neumatico: "DESMONTAJE",
};
/**
 * Destino antiguo (estado de `tc_neumaticos`) → destino real (D5). `almacen`
 * pasa a almacén del cliente SIN confirmar (lo pide `confirmaAlmacenCliente`
 * al enviar); `reparacion` no dice quién se lo lleva: pendiente; `descartado`
 * pasa a reciclaje o desecho solo PROPUESTO: hay que confirmarlo antes de
 * enviar a validar (`destinoPorConfirmar`). El valor original se conserva
 * siempre (`destinoOriginal` y la copia literal en `fase0`).
 */
const DESTINO_FASE0: Record<string, DestinoRetiradoF2> = {
  almacen: "almacen_cliente", reparacion: "pendiente", descartado: "reciclaje_desecho",
};
/** Destinos antiguos cuya traducción es solo una propuesta que una persona tiene que confirmar. */
const DESTINO_FASE0_POR_CONFIRMAR = new Set(["descartado"]);

export type Conversion =
  | {
      convertible: true; tipo: TipoOperacion; codigo: string; neumaticoEsperado: string | null; datos: Datos;
      /** D3: el destino tal como lo guardó Fase 0 (o null). */
      destinoOriginal: string | null;
      /** D3: el destino traducido es una propuesta; bloquea el envío a validar hasta confirmarlo. */
      destinoPorConfirmar: boolean;
      motivo?: undefined;
    }
  | { convertible: false; motivo: "sin_marca" | "operacion_no_soportada" | "sin_posicion"; tipo?: undefined; codigo?: undefined; neumaticoEsperado?: undefined; datos?: undefined; destinoOriginal?: undefined; destinoPorConfirmar?: undefined };

/** Pura: qué fila BORRADOR saldría de una marca de Fase 0. Lo que no encaja se deja fuera, no se adivina. */
export function convertirMarca(m: MarcaFase0): Conversion {
  if (!m.tcOperacion) return { convertible: false, motivo: "sin_marca" };
  const tipo = TIPO_FASE0[m.tcOperacion];
  if (!tipo) return { convertible: false, motivo: "operacion_no_soportada" };
  // El código de Fase 0 se eligió en el plano de TC: tal cual, sin «arreglarlo».
  const codigo = codigoPosicionExacto(m.tcPosicionCodigo);
  if (!codigo) return { convertible: false, motivo: "sin_posicion" };
  const neumaticoEsperado = esUuid(m.tcNeumaticoId) ? m.tcNeumaticoId : null;
  const enLista = <T extends string>(lista: readonly T[], v: string | null) => (incluye(lista, v) ? v : undefined);
  let datos: Datos;
  if (tipo === "REPARACION") {
    datos = limpiar({ tipoReparacion: enLista(TIPOS_REPARACION, m.tcTipoReparacion), resultado: enLista(RESULTADOS_REPARACION, m.tcResultadoReparacion) });
  } else {
    const retirada = limpiar({
      motivoDesmontaje: enLista(MOTIVOS_DESMONTAJE, m.tcMotivoDesmontaje),
      destinoRetirado: m.tcDestinoRetirado ? DESTINO_FASE0[m.tcDestinoRetirado] : undefined,
    }) as DatosRetirada;
    if (tipo === "SUSTITUCION") {
      const identidad = limpiar({ rfidEpc: m.tcRfidEntrante?.trim() || undefined, numeroSerie: m.tcSerieEntrante?.trim() || undefined, dot: m.tcDotEntrante?.trim() || undefined });
      const entrante: Entrante = limpiar({
        // Fase 0 solo sabía montar desde el almacén de la empresa en TC.
        procedencia: m.tcProductoAlmacenId ? "almacen_empresa_tc" as const : undefined,
        productoAlmacenId: m.tcProductoAlmacenId?.trim() || undefined,
        condicion: enLista(CONDICIONES, m.tcCondicion),
        identidad: Object.keys(identidad).length ? identidad : undefined,
      });
      datos = limpiar({ ...retirada, entrante: Object.keys(entrante).length ? entrante : undefined });
    } else {
      datos = retirada;
    }
  }
  // Lo convertido tiene que pasar la validación de borrador; si no, no se convierte a medias.
  const v = validarDatos(tipo, datos, false);
  if (!v.ok) throw new Error(`Conversión de Fase 0 inválida: ${JSON.stringify(v.errores)}`);
  const destinoOriginal = tipo === "REPARACION" ? null : m.tcDestinoRetirado?.trim() || null;
  const destinoPorConfirmar = destinoOriginal != null && DESTINO_FASE0_POR_CONFIRMAR.has(destinoOriginal)
    && (v.valor as DatosRetirada).destinoRetirado != null;
  return { convertible: true, tipo, codigo, neumaticoEsperado, datos: v.valor, destinoOriginal, destinoPorConfirmar };
}
