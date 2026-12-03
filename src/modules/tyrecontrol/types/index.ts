import { etiquetaLlanta, pasosDeLlanta } from "../utils/llanta";

export type Rol = "administrador" | "operador" | "cliente";

export interface Empresa {
  id: string;
  nombre: string;
  cif?: string | null;
  codigo_cliente?: string | null;
  telefono?: string | null;
  email?: string | null;
  direccion?: string | null;
  ciudad?: string | null;
  provincia?: string | null;
  codigo_postal?: string | null;
  pais?: string | null;
  activo: boolean;
  cliente_almacen_id?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface ClienteAlmacen {
  id: string;
  empresa_id_almacen: string;
  codigo: string | null;
  nombre: string;
  nif: string | null;
  telefono: string | null;
  email: string | null;
  activo: boolean;
}

export interface ProductoAlmacen {
  id: string;
  empresa_id_almacen: string;
  marca: string;
  modelo: string | null;
  medida: string;
  dot: string | null;
  activo: boolean;
}

export interface Delegacion {
  id: string;
  empresa_id: string;
  nombre: string;
  direccion?: string | null;
  ciudad?: string | null;
  provincia?: string | null;
  codigo_postal?: string | null;
  pais?: string | null;
  responsable?: string | null;
  telefono?: string | null;
  email?: string | null;
  activo: boolean;
  // Geo-zona de la base (Webfleet "vehículos en base")
  base_lat?: number | null;
  base_lng?: number | null;
  base_radio_m?: number | null;
  zona_externa_nombre?: string | null;
  base_genera_avisos?: boolean;
  created_at?: string;
  updated_at?: string;
  empresa?: Empresa | null;
}

/// Presión en bar para mostrar: SIEMPRE con un solo decimal (evita la
/// basura de coma flotante tipo "4.3712778399999996").
export function presionTxt(v: number | string | null | undefined): string {
  if (v == null || v === "") return "—";
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(1) : "—";
}

export interface Perfil {
  id: string;
  empresa_id: string;
  delegacion_id?: string | null;
  /** Solo en el rol cliente. Vacío equivale a «flota». */
  perfil_cliente?: PerfilCliente | null;
  nombre: string;
  email: string;
  rol: Rol;
  activo: boolean;
  acceso_apk: boolean;
  acceso_panel: boolean;
  es_superadmin: boolean;
  // true → sus empresas visibles se gestionan a mano desde la ficha
  // (el login del operario y el trigger de empresas nuevas no las tocan).
  empresas_manual?: boolean;
  created_at?: string;
  empresa?: Empresa | null;
  delegacion?: Delegacion | null;
}

export interface PermisoCliente {
  id: string;
  usuario_id: string;
  pantalla: string;
  puede_ver: boolean;
  puede_exportar: boolean;
}

export const ROL_LABELS: Record<Rol, string> = {
  administrador: "Administrador",
  operador: "Operador",
  cliente: "Cliente",
};

/**
 * Cómo es un usuario de cliente por dentro. No es un rol nuevo: los tres son
 * de solo consulta. Cambia cuánto ven.
 */
export type PerfilCliente = "flota" | "delegacion" | "director";

export const PERFIL_CLIENTE_LABELS: Record<PerfilCliente, string> = {
  flota: "Responsable de flota",
  delegacion: "Jefe de base",
  director: "Director",
};

export const PERFIL_CLIENTE_AYUDA: Record<PerfilCliente, string> = {
  flota: "Ve toda su empresa: vehículos, neumáticos, trabajos e informes.",
  delegacion: "Ve solo los vehículos de su delegación y lo que cuelga de ellos.",
  director: "Ve solo los informes, de toda su empresa.",
};

/** El perfil de un usuario, con «flota» cuando no tiene ninguno puesto. */
export function perfilClienteDe(p: { rol: Rol; es_superadmin?: boolean; perfil_cliente?: PerfilCliente | null } | null | undefined): PerfilCliente | null {
  if (!p || p.rol !== "cliente" || p.es_superadmin) return null;
  return p.perfil_cliente ?? "flota";
}

export type EmpresaInput = Omit<Empresa, "id" | "created_at" | "updated_at">;
export type DelegacionInput = Omit<Delegacion, "id" | "created_at" | "updated_at" | "empresa">;

export interface TipoVehiculo {
  id: string;
  nombre: string;
  descripcion?: string | null;
  numero_ejes: number;
  numero_ruedas: number;
  activo: boolean;
  imagen_chasis_url?: string | null;
  imagen_chasis_cambio_url?: string | null; // versión con ejes separados: solo la pantalla de cambio (APK)
  configuracion_ejes?: string | null;
  revision_intervalo_dias?: number | null; // periodicidad de revisión por defecto del tipo
  revision_intervalo_km?: number | null;
}

export interface PosicionVehiculo {
  id: string;
  tipo_vehiculo_id: string;
  codigo_posicion: string;
  nombre?: string | null;
  eje?: number | null;
  lado?: string | null;
  interior_exterior?: string | null;
  orden_visual: number;
  orden_revision?: number | null; // orden de revisión en la tablet (null = recorrido por defecto)
  activo: boolean;
  pos_x?: number | null;
  pos_y?: number | null;
  pos_w?: number | null;
  pos_h?: number | null;
}

/**
 * De qué clase de fuente salió un kilometraje.
 *
 * `telematica` es genérico a propósito: de QUÉ proveedor y de qué cuenta vino
 * queda escrito en `integration_mappings`, que es su sitio. Con un valor por
 * proveedor este catálogo acabaría contando dos cosas distintas y habría que
 * ampliarlo cada vez que se enchufa uno nuevo.
 */
// `sin_acceso`: el técnico declaró en el parte que no podía leer el
// cuentakilómetros. La revisión se guarda sin kilómetros, que es la verdad;
// distinto de un 'manual' vacío, que sería «se le olvidó».
export type OrigenKm = "manual" | "webfleet" | "importacion_excel" | "telematica" | "sin_acceso";

// ── Webfleet: vehículos en base ─────────────────────────────────
export type EstadoWebfleet = "en_base" | "otra_base" | "en_ruta" | "sin_conexion" | "sin_dispositivo";

export const ESTADO_WEBFLEET_LABELS: Record<EstadoWebfleet, string> = {
  en_base: "En base",
  otra_base: "Otra base",
  en_ruta: "En ruta",
  sin_conexion: "Sin conexión",
  sin_dispositivo: "Sin Webfleet",
};

// Clases de badge (tema slate), coherentes con el resto de la app.
export const ESTADO_WEBFLEET_BADGE: Record<EstadoWebfleet, string> = {
  en_base: "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30",
  otra_base: "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30",
  en_ruta: "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30",
  sin_conexion: "bg-slate-500/15 text-slate-300 ring-1 ring-slate-500/30",
  sin_dispositivo: "bg-slate-700/40 text-slate-400 ring-1 ring-slate-600/40",
};

export const ESTADO_WEBFLEET_PUNTO: Record<EstadoWebfleet, string> = {
  en_base: "🟢", otra_base: "🔵", en_ruta: "🟠", sin_conexion: "⚪", sin_dispositivo: "⚫",
};

export interface VehiculoWebfleetEstado {
  vehiculo_id: string;
  empresa_id: string;
  estado: EstadoWebfleet;
  delegacion_id?: string | null;
  lat?: number | null;
  lng?: number | null;
  postext?: string | null;
  velocidad_kmh?: number | null;
  odometro_km?: number | null;
  pos_time?: string | null;
  entrada_base_at?: string | null;
  updated_at?: string | null;
  delegacion?: { id: string; nombre: string } | null; // base detectada
}

/**
 * Presencia en bases, calculada por el Hub desde el proveedor del cliente.
 *
 * Convive con `VehiculoWebfleetEstado`, que es lo mismo pero solo para los
 * clientes de Webfleet y con otros estados. Ver la cabecera de la migración
 * `tyrecontrol_presencia_bases.sql` para por qué son dos tablas y no una.
 */
export interface PresenciaEnBase {
  vehiculo_id: string;
  estado: "IN_BASE" | "OUTSIDE_BASES" | "STALE_POSITION" | "NO_POSITION" | "INVALID_POSITION";
  delegacion_id?: string | null;
  /** Si la base detectada es la delegación asignada al vehículo. */
  es_su_base?: boolean | null;
  posicion_at?: string | null;
  entrada_base_at?: string | null;
  /** Última coordenada conocida, para poder llevarla a un mapa. */
  lat?: number | null;
  lng?: number | null;
  velocidad_kmh?: number | null;
  delegacion?: { id: string; nombre: string } | null;
}

export interface WebfleetSyncConfig {
  id: number;
  intervalo_min: number;
  min_tiempo_base_min: number;
  antiguedad_max_pos_min: number;
  alertas_activas: boolean;
}

// ── Estado de revisión (periodicidad) ───────────────────────────
export type EstadoPeriodicidad = "sin_revision" | "vencida" | "proxima" | "al_dia";

export const ESTADO_PERIODICIDAD_LABELS: Record<EstadoPeriodicidad, string> = {
  sin_revision: "Sin revisión", vencida: "Vencida", proxima: "Próxima", al_dia: "Al día",
};

export interface RevisionEstado {
  vehiculo_id: string;
  ultima_revision?: string | null;
  intervalo_dias?: number | null;
  proxima_revision?: string | null;
  dias_vencido?: number | null;
  estado: EstadoPeriodicidad;
  /** Nombre del técnico que firmó la última revisión, si la hizo una persona. */
  ultima_revision_por?: string | null;
  /** Cómo se hizo: una persona («tecnico») o una importación automática. */
  ultima_revision_origen?: "tecnico" | "checkpoint" | null;
}

export interface RevisionFlag {
  vehiculo_id: string;
  empresa_id: string;
  pospuesta_hasta?: string | null;
  no_disponible: boolean;
  motivo?: string | null;
}

export interface WebfleetAlerta {
  id: string;
  empresa_id: string;
  vehiculo_id: string;
  delegacion_id?: string | null;
  entrada_base_at?: string | null;
  mensaje: string;
  leida: boolean;
  created_at?: string | null;
}

/**
 * Un aviso de presión del sensor de Goodyear.
 *
 * NO es una revisión: nadie ha ido al vehículo. Llega por correo y vive en su
 * propia tabla, `tc_alertas_presion`. Una fila por RUEDA mientras siga
 * abierta, no una por correo: `avisos` cuenta cuántas veces ha avisado la
 * misma, que es lo que distingue una presión baja de una fuga.
 */
export interface AlertaPresion {
  id: string;
  empresa_id: string;
  vehiculo_id: string;
  posicion_id: string;
  neumatico_id?: string | null;
  tipo: "presion_baja" | "desinflado";
  severidad: "alta" | "media";
  presion_recomendada_bar?: number | null;
  /** Nula en los avisos de «desinflado»: el correo pone `!!!`, no un número. */
  presion_bar?: number | null;
  /** El que dice el correo, con su signo. No se recalcula desde los bares. */
  desviacion_pct?: number | null;
  umbral_pct?: number | null;
  medido_at: string;
  estado: "abierta" | "resuelta" | "descartada";
  avisos: number;
  primer_aviso_at: string;
  ultimo_aviso_at: string;
  resuelta_at?: string | null;
  nota?: string | null;
  posicion?: { codigo_posicion?: string | null; nombre?: string | null } | null;
  /** Solo cuando se pide para la campana, que necesita decir de qué vehículo. */
  vehiculo?: { matricula?: string | null } | null;
  neumatico?: { codigo_interno?: string | null; numero_serie?: string | null } | null;
}

// ── Planificación de revisiones periódicas (mantenimiento) ──────
export type EstadoPlan =
  | "correcta" | "proxima" | "vence_hoy" | "atrasada" | "planificada"
  | "en_curso" | "realizada" | "cancelada" | "no_aplicable" | "vehiculo_no_disponible";

export const ESTADO_PLAN_LABELS: Record<EstadoPlan, string> = {
  correcta: "Correcta", proxima: "Próxima", vence_hoy: "Vence hoy", atrasada: "Atrasada",
  planificada: "Planificada", en_curso: "En curso", realizada: "Realizada",
  cancelada: "Cancelada", no_aplicable: "No aplicable", vehiculo_no_disponible: "No disponible",
};

// Badge (tema slate) con color + se acompaña de texto/icono (no solo color).
export const ESTADO_PLAN_BADGE: Record<EstadoPlan, string> = {
  correcta: "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30",
  proxima: "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30",
  vence_hoy: "bg-orange-500/20 text-orange-300 ring-1 ring-orange-500/40",
  atrasada: "bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30",
  planificada: "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30",
  en_curso: "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30",
  realizada: "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30",
  cancelada: "bg-slate-500/15 text-slate-400 ring-1 ring-slate-500/30",
  no_aplicable: "bg-slate-700/40 text-slate-400 ring-1 ring-slate-600/40",
  vehiculo_no_disponible: "bg-slate-500/15 text-slate-400 ring-1 ring-slate-500/30",
};

export const ESTADO_PLAN_ICONO: Record<EstadoPlan, string> = {
  correcta: "✅", proxima: "🟡", vence_hoy: "🟠", atrasada: "🔴", planificada: "🔵",
  en_curso: "🔧", realizada: "✔️", cancelada: "⛔", no_aplicable: "⚫", vehiculo_no_disponible: "🚫",
};

export type PrioridadPlan = "critica" | "alta" | "media" | "baja" | "sin";
export const PRIORIDAD_PLAN_LABELS: Record<PrioridadPlan, string> = {
  critica: "Crítica", alta: "Alta", media: "Media", baja: "Baja", sin: "—",
};

export interface OperacionMantenimiento {
  id: string; nombre: string; descripcion?: string | null; orden: number; activo: boolean;
}

export interface PlanMantenimiento {
  id: string;
  empresa_id: string;
  vehiculo_id: string;
  operacion_id: string;
  nombre?: string | null;
  descripcion?: string | null;
  frecuencia_dias?: number | null;
  frecuencia_meses?: number | null;
  frecuencia_km?: number | null;
  frecuencia_horas?: number | null;
  fecha_fija?: string | null;
  ultima_fecha?: string | null;
  ultima_km?: number | null;
  ultima_horas?: number | null;
  proxima_fecha?: string | null;
  proxima_km?: number | null;
  proxima_horas?: number | null;
  ajuste_manual?: boolean;
  margen_aviso_dias?: number;
  prioridad_manual?: PrioridadPlan | null;
  estado_manual?: EstadoPlan | null;
  delegacion_id?: string | null;
  tecnico_id?: string | null;
  observaciones?: string | null;
  activo?: boolean;
  operacion?: OperacionMantenimiento | null;
}

export type PlanMantenimientoInput = Omit<PlanMantenimiento, "id" | "operacion">;

export interface PlanEstado {
  plan_id: string;
  vehiculo_id: string;
  empresa_id: string;
  operacion_id: string;
  proxima_fecha_efec?: string | null;
  proxima_km_efec?: number | null;
  dias_restantes?: number | null;
  km_restantes?: number | null;
  estado: EstadoPlan;
  prioridad: PrioridadPlan;
}

export interface MantenimientoRealizada {
  id: string;
  empresa_id: string;
  vehiculo_id: string;
  plan_id?: string | null;
  operacion_id?: string | null;
  fecha: string;
  tecnico_id?: string | null;
  km?: number | null;
  horas?: number | null;
  resultado?: string | null;
  observaciones?: string | null;
  created_at?: string | null;
  operacion?: OperacionMantenimiento | null;
}

export interface PlantillaItem {
  id?: string;
  plantilla_id?: string;
  operacion_id: string;
  nombre?: string | null;
  frecuencia_dias?: number | null;
  frecuencia_meses?: number | null;
  frecuencia_km?: number | null;
  frecuencia_horas?: number | null;
  margen_aviso_dias?: number;
  tiempo_estimado_min?: number | null;
  orden?: number;
  operacion?: OperacionMantenimiento | null;
}

export interface PlantillaMantenimiento {
  id: string;
  nombre: string;
  descripcion?: string | null;
  tipo_vehiculo_id?: string | null;
  activo: boolean;
  items?: PlantillaItem[];
}

export type EstadoLote = "borrador" | "planificado" | "confirmado" | "en_curso" | "finalizado" | "parcial" | "cancelado";
export const ESTADO_LOTE_LABELS: Record<EstadoLote, string> = {
  borrador: "Borrador", planificado: "Planificado", confirmado: "Confirmado", en_curso: "En curso",
  finalizado: "Finalizado", parcial: "Parcial", cancelado: "Cancelado",
};
export const ESTADO_LOTE_BADGE: Record<EstadoLote, string> = {
  borrador: "bg-slate-500/15 text-slate-300 ring-1 ring-slate-500/30",
  planificado: "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30",
  confirmado: "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30",
  en_curso: "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30",
  finalizado: "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30",
  parcial: "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30",
  cancelado: "bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30",
};

export interface LoteRevision {
  id: string;
  empresa_id: string;
  delegacion_id?: string | null;
  fecha_prevista?: string | null;
  hora_prevista?: string | null;
  estado: EstadoLote;
  tecnico_id?: string | null;
  tiempo_estimado_min?: number | null;
  observaciones?: string | null;
  empresa?: Empresa | null;
  delegacion?: Delegacion | null;
}

export interface LoteVehiculo {
  lote_id: string;
  vehiculo_id: string;
  plan_id?: string | null;
  orden: number;
  estado: "pendiente" | "realizada" | "no_disponible";
  vehiculo?: Vehiculo | null;
}

export interface Vehiculo {
  id: string;
  empresa_id: string;
  delegacion_id?: string | null;
  tipo_vehiculo_id?: string | null;
  matricula: string;
  numero_unidad?: string | null;
  marca?: string | null;
  modelo?: string | null;
  bastidor?: string | null;
  fecha_matriculacion?: string | null;
  webfleet_vehicle_id?: string | null;
  km_actual: number;
  origen_km: OrigenKm;
  activo: boolean;
  // Configuración de neumáticos (fase 30)
  config_ejes_id?: string | null;
  medida_id?: string | null;
  tipo_llanta_id?: string | null;
  medidas_por_eje?: boolean;
  /** Lleva sensores de presión (TPMS). null = sin informar. Con medidas por eje manda el de cada eje. */
  sensor_presion?: boolean | null;
  revision_intervalo_dias?: number | null; // override de periodicidad por vehículo
  revision_intervalo_km?: number | null;
  // Nació en la tablet con lo mínimo (tc_alta_vehiculo_desde_parte) y le
  // faltan marca, modelo o delegación. Un administrador lo completa.
  pendiente_validar?: boolean;
  // Del alta desde «Nueva revisión» en la tablet: la foto de la matrícula
  // (bucket tc-revisiones-fotos) y si se tecleó porque la foto no se leía.
  foto_matricula_path?: string | null;
  matricula_tecleada?: boolean;
  /**
   * Si entra en el mantenimiento integral.
   *
   * En `false` el vehículo sigue ACTIVO y sigue en la telemática, pero no
   * cuenta para revisiones ni para informes: son matrículas que circulan y a
   * las que nadie revisa las gomas. No confundir con `activo` —dado de baja—
   * ni con `pendiente_validar` —le faltan datos administrativos—: las tres
   * son independientes.
   *
   * Solo se cambia por `tc_vehiculo_seguimiento`, nunca escribiendo la
   * columna: el motivo es obligatorio al quitarlo y eso lo exige la base.
   */
  en_seguimiento?: boolean;
  /** Por qué se dejó sin seguimiento. Null cuando lo tiene. */
  seguimiento_motivo?: string | null;
  seguimiento_cambiado_en?: string | null;
  seguimiento_cambiado_por?: string | null;
  creado_por?: string | null;
  creado_desde?: "panel" | "tablet" | "importacion" | null;
  // Los datos de la ficha técnica NO viven aquí: cada código de la tarjeta
  // (A.1, F.1.1, P.2, V.9…) es una fila de tc_vehiculo_atributos_tecnicos
  // enlazada al maestro tc_cat_campos_ficha_tecnica, y solo existe si trae
  // dato real. Matrícula, marca, modelo, bastidor y fecha de matriculación
  // se quedan arriba porque son la identidad operativa del vehículo, no un
  // dato de ficha.
  created_at?: string;
  updated_at?: string;
  empresa?: Empresa | null;
  delegacion?: Delegacion | null;
  tipo?: TipoVehiculo | null;
  config_ejes?: ConfigEjes | null;
}

export type VehiculoInput = Omit<Vehiculo, "id" | "created_at" | "updated_at" | "empresa" | "delegacion" | "tipo" | "config_ejes">;

// Umbrales de profundidad por empresa (mínimo legal, aviso, tolerancia presión).
export interface UmbralesEmpresa {
  empresa_id: string;
  profundidad_minima_mm: number;
  profundidad_aviso_mm: number;
  presion_tolerancia_bar: number;
  /** La APK pide las dos bandas (interior y exterior) de cada rueda. */
  medicion_doble?: boolean;
  /** Diferencia entre bandas (mm) a partir de la cual se avisa de desgaste
   *  irregular. null = sin aviso. */
  desgaste_irregular_delta_mm?: number | null;
}

// Modo de identificación de neumáticos de una empresa.
//   generico     → nada se identifica (comportamiento histórico)
//   identificado → todo lleva número de serie o RFID
//   mixto        → solo las medidas con excepción
export type ModoIdentificacion = "generico" | "identificado" | "mixto";

export const MODO_IDENTIFICACION_LABELS: Record<ModoIdentificacion, string> = {
  generico: "Genérico",
  identificado: "Todo identificado",
  mixto: "Mixto",
};

export interface ConfigIdentificacion {
  empresa_id: string;
  modo: ModoIdentificacion;
  // Cuando la política resuelve "identificable" y no llega ni RFID ni serie:
  // true bloquea el montaje, false lo deja pasar como genérico.
  exigir_identidad: boolean;
}

// Una goma concreta en el almacén: identidad, milímetros y de dónde viene.
export interface UsadoEnAlmacen {
  neumatico_id: string;
  numero_interno: string | null;
  numero_serie: string | null;
  rfid_epc: string | null;
  dot: string | null;
  marca: string | null;
  modelo: string | null;
  medida: string | null;
  profundidad_actual_mm: number | null;
  profundidad_actualizada_en: string | null;
  reesculturado: boolean;
  estado: string;
  origen: string | null;
  fecha_desmontaje: string | null;
  matricula_anterior: string | null;
  km_acumulados: number | null;
}

// Cuántas gomas hay según cada mundo. Si no cuadran, es el doble conteo.
export interface ResumenAlmacenUsados {
  fichas: number;
  con_identidad: number;
  reesculturadas: number;
  unidades_stock: number;
}

// Neumático al que le falta identidad y cuya medida sí debería llevarla.
export interface PendienteIdentificar {
  neumatico_id: string;
  numero_interno: string | null;
  marca: string | null;
  medida: string | null;
  profundidad_actual_mm: number | null;
  estado: string;
  matricula: string | null;
  codigo_posicion: string | null;
}

// Excepción por medida del modo mixto.
export interface IdentificacionMedida {
  empresa_id: string;
  medida: string;
  identificable: boolean;
}

// Override de umbrales para una medida concreta dentro de una empresa.
export interface UmbralMedida {
  empresa_id: string;
  medida: string;
  profundidad_minima_mm: number;
  profundidad_aviso_mm: number;
}

// Configuración de ejes (catálogo editable): "2x2x2", "2x4"…
// imagen_chasis_url: imagen del plano que heredan todos los vehículos con
// esta configuración (la del tipo de vehículo, si existe, tiene prioridad).
export interface ConfigEjes {
  id: string; nombre: string; descripcion?: string | null; orden: number; activo: boolean;
  imagen_chasis_url?: string | null;
}

// Tipo de llanta (catálogo editable): material + medida + detalle
export interface TipoLlanta {
  id: string; material: string; medida: string; orden: number; activo: boolean;
  agujeros?: number | null;
  centrado?: "centrada" | "desplazada" | null;
  tapacubo?: boolean;
}

// Etiqueta legible de una llanta: «Hierro · sin tapacubo · 11.75x22.5 · desplazada · 10 aguj.».
// Las reglas (tapacubo solo en hierro, offset solo en 11.75x22.5) viven en utils/llanta.ts.
export function tipoLlantaLabel(l: TipoLlanta): string {
  return etiquetaLlanta(pasosDeLlanta(l), l.medida);
}

// Desglose por eje de un vehículo (cuando medidas_por_eje = true)
export interface VehiculoEje {
  eje: number; ruedas: number | null; medida_id: string | null; tipo_llanta_id: string | null;
  /** Sensores de presión en este eje. null = sin informar. */
  sensor_presion?: boolean | null;
}

export const ORIGEN_KM_LABELS: Record<OrigenKm, string> = {
  manual: "Manual",
  webfleet: "Webfleet",
  importacion_excel: "Importación Excel",
  telematica: "Telemática",
  sin_acceso: "Sin acceso al cuentakilómetros",
};

export type EstadoNeumatico = "almacen" | "reservado" | "montado" | "reparacion" | "descartado" | "pendiente_reciclaje";
export type MotivoDesmontaje = "desgaste" | "pinchazo" | "rotura" | "preventivo" | "rotacion" | "reparacion" | "descarte";
export type DestinoDesmontaje = "almacen" | "reparacion" | "descartado" | "pendiente_reciclaje";

export const ESTADO_NEUMATICO_LABELS: Record<EstadoNeumatico, string> = {
  almacen: "En almacén", reservado: "Reservado", montado: "Montado", reparacion: "Reparación", descartado: "Descartado",
  pendiente_reciclaje: "Papelera (reciclaje)",
};
export const MOTIVO_DESMONTAJE_LABELS: Record<MotivoDesmontaje, string> = {
  desgaste: "Desgaste", pinchazo: "Pinchazo", rotura: "Rotura", preventivo: "Preventivo",
  rotacion: "Rotación", reparacion: "Reparación", descarte: "Descarte",
};

export interface Neumatico {
  id: string;
  empresa_id: string;
  reesculturado?: boolean | null;
  /** Banda nueva sobre carcasa usada. La marca recauchutadora (Insa) la marca sola. */
  recauchutado?: boolean | null;
  girado_en_llanta?: boolean | null;
  numero_interno?: string | null;
  control_individual?: boolean;
  creado_automaticamente?: boolean;
  origen?: string | null;
  ficha_generica_id?: string | null;
  vehiculo_id?: string | null;
  posicion_id?: string | null;
  codigo_interno?: string | null;
  numero_serie?: string | null;
  dot?: string | null;
  marca?: string | null;
  modelo?: string | null;
  medida?: string | null;
  indice_carga?: string | null;
  indice_velocidad?: string | null;
  rfid_epc?: string | null;
  estado: EstadoNeumatico;
  fecha_compra?: string | null;
  coste_compra?: number | null;
  proveedor?: string | null;
  profundidad_actual_mm?: number | null;
  almacen_producto_id?: string | null;
  almacen_lote_id?: string | null;
  almacen_ubicacion_id?: string | null;
  almacen_movimiento_id?: string | null;
  referencia_almacen?: string | null;
  sincronizado_almacen?: boolean;
  activo: boolean;
  created_at?: string;
  updated_at?: string;
  empresa?: Empresa | null;
  producto_almacen?: { referencia?: { presion_maxima_bar?: number | null; profundidad_dibujo_mm?: number | null } | null } | null;
}

export type NeumaticoInput = Omit<Neumatico, "id" | "created_at" | "updated_at" | "empresa" | "sincronizado_almacen"
  | "almacen_lote_id" | "almacen_ubicacion_id" | "almacen_movimiento_id">;

export interface MontajeActual {
  id: string;
  empresa_id: string;
  vehiculo_id: string;
  neumatico_id: string;
  posicion_id: string;
  fecha_montaje: string;
  km_montaje?: number | null;
  observaciones?: string | null;
  neumatico?: Neumatico | null;
  posicion?: PosicionVehiculo | null;
}

export interface HistorialMontaje {
  id: string;
  empresa_id: string;
  vehiculo_id?: string | null;
  neumatico_id?: string | null;
  posicion_id?: string | null;
  fecha_montaje?: string | null;
  km_montaje?: number | null;
  fecha_desmontaje?: string | null;
  km_desmontaje?: number | null;
  motivo_desmontaje?: string | null;
  observaciones?: string | null;
}

// ── Fase 8: Operaciones de neumáticos ──────────────────────────
export type TipoOperacion =
  | "montaje" | "desmontaje" | "sustitucion" | "rotacion" | "reparacion"
  | "descarte" | "entrada_almacen" | "salida_almacen" | "revision_vehiculo"
  | "cambio_posicion" | "intercambio" | "retirada_stock" | "retirada_definitiva"
  | "correccion_posicion" | "correccion_montado";

export type MotivoOperacion =
  | "desgaste" | "pinchazo" | "rotura" | "preventivo" | "desgaste_irregular"
  | "cambio_estacional" | "reparacion" | "fin_vida" | "error_montaje" | "otro";

export type DestinoOperacion = "vehiculo" | "almacen" | "reparacion" | "descarte";

export const TIPO_OPERACION_LABELS: Record<TipoOperacion, string> = {
  montaje: "Montaje", desmontaje: "Desmontaje", sustitucion: "Sustitución", rotacion: "Rotación",
  reparacion: "Reparación", descarte: "Descarte", entrada_almacen: "Entrada a almacén",
  salida_almacen: "Salida de almacén", revision_vehiculo: "Revisión de vehículo",
  cambio_posicion: "Cambio de posición", intercambio: "Intercambio",
  retirada_stock: "Retirada a stock", retirada_definitiva: "Retirada definitiva",
  correccion_posicion: "Corrección de posición", correccion_montado: "Corrección de montado",
};

export const MOTIVO_OPERACION_LABELS: Record<MotivoOperacion, string> = {
  desgaste: "Desgaste", pinchazo: "Pinchazo", rotura: "Rotura", preventivo: "Preventivo",
  desgaste_irregular: "Desgaste irregular", cambio_estacional: "Cambio estacional",
  reparacion: "Reparación", fin_vida: "Fin de vida", error_montaje: "Error de montaje", otro: "Otro",
};

export interface OperacionNeumatico {
  id: string;
  empresa_id: string;
  vehiculo_id?: string | null;
  neumatico_id?: string | null;
  tipo_operacion: TipoOperacion;
  posicion_origen_id?: string | null;
  posicion_destino_id?: string | null;
  montaje_origen_id?: string | null;
  montaje_destino_id?: string | null;
  km_vehiculo?: number | null;
  fecha_operacion: string;
  motivo?: MotivoOperacion | null;
  estado_anterior?: string | null;
  estado_nuevo?: string | null;
  destino?: DestinoOperacion | null;
  coste_material?: number | null;
  coste_mano_obra?: number | null;
  almacen_movimiento_id?: string | null;
  tecnico_id?: string | null;
  observaciones?: string | null;
  /** Intervención (parte de trabajo) a la que pertenece. Las operaciones de
   *  una misma sesión de Cambios comparten la suya y salen bajo un solo número. */
  intervencion_id?: string | null;
  created_at?: string;
  // Ciclo de vida (módulo Operaciones)
  numero_operacion?: number | null;
  status?: EstadoOperacion;
  prioridad?: PrioridadOperacion;
  fecha_prevista?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  cancelled_at?: string | null;
  source?: SourceOperacion;
  is_correccion?: boolean;
  is_anulada?: boolean;
  operacion_anulada_id?: string | null;
  /** Operación planificada que esta fila ejecuta (vínculo de la fase 2).
   *  Varias filas de ejecución pueden apuntar al mismo plan: una sustitución
   *  son dos. La columna solo existe con la migración de fase 2 aplicada. */
  operacion_prevista_id?: string | null;
  delegacion_id?: string | null;
  incidencia_id?: string | null;
  proveedor?: string | null;
  coste?: number | null;
  created_by?: string | null;
  assigned_by?: string | null;
  /** Histórico de albaranes importado (ver shared/historicoAlbaran.ts): el
   *  vínculo con el lote es EL criterio; el resto son los datos que no tienen
   *  ficha de neumático de la que salir. */
  importacion_lote_id?: string | null;
  origen_sistema?: string | null;
  origen_linea?: string | null;
  grupo_origen?: string | null;
  condicion?: "nueva" | "usada" | "recauchutada" | null;
  marca_txt?: string | null;
  modelo_txt?: string | null;
  medida_txt?: string | null;
  posicion_fuente?: "indicada" | "deducida" | "desconocida" | null;
  /** Une la entrada y la salida de una sustitución histórica. */
  grupo_sustitucion?: string | null;
  /** Solo en la fila de salida: si consta quién se retiró. */
  identidad_retirado?: "respaldada" | "reconstruida" | "desconocida" | null;
  empresa?: Empresa | null;
  vehiculo?: Vehiculo | null;
  neumatico?: Neumatico | null;
  tecnico?: Perfil | null;
  posicion_origen?: PosicionVehiculo | null;
  posicion_destino?: PosicionVehiculo | null;
  delegacion?: Delegacion | null;
}

// ── Módulo Operaciones de neumáticos ────────────────────────────
export type EstadoOperacion =
  | "borrador" | "pendiente" | "planificada" | "asignada" | "en_proceso"
  | "pausada" | "completada" | "cancelada" | "no_realizada" | "anulada";
export const ESTADO_OPERACION_LABELS: Record<EstadoOperacion, string> = {
  borrador: "Borrador", pendiente: "Pendiente", planificada: "Planificada", asignada: "Asignada",
  en_proceso: "En proceso", pausada: "Pausada", completada: "Completada", cancelada: "Cancelada",
  no_realizada: "No realizada", anulada: "Anulada",
};
export const ESTADO_OPERACION_BADGE: Record<EstadoOperacion, string> = {
  borrador: "bg-slate-500/15 text-slate-300 ring-1 ring-slate-500/30",
  pendiente: "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30",
  planificada: "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30",
  asignada: "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30",
  en_proceso: "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30",
  pausada: "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30",
  completada: "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30",
  cancelada: "bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30",
  no_realizada: "bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30",
  anulada: "bg-slate-500/15 text-slate-400 ring-1 ring-slate-500/30",
};
export type PrioridadOperacion = "baja" | "normal" | "alta" | "urgente";
export const PRIORIDAD_OPERACION_LABELS: Record<PrioridadOperacion, string> = {
  baja: "Baja", normal: "Normal", alta: "Alta", urgente: "Urgente",
};
export type SourceOperacion = "desktop_web" | "mobile_app" | "import" | "api" | "system";

export interface CatTipoOperacion { codigo: string; nombre: string; orden: number; es_fisica: boolean; activo: boolean; }
export interface CatMotivo { id: string; codigo: string; nombre: string; tipo_operacion?: string | null; orden: number; activo: boolean; }
export interface CatDestino { codigo: string; nombre: string; estado_resultante?: string | null; orden: number; activo: boolean; }
export interface CatTipoReparacion { codigo: string; nombre: string; orden: number; activo: boolean; }
export interface CatResultadoReparacion { codigo: string; nombre: string; orden: number; activo: boolean; }

export interface OperacionMovimiento {
  id: string;
  operacion_id: string;
  neumatico_id?: string | null;
  movimiento_tipo: string;
  origen_vehiculo_id?: string | null;
  origen_posicion_id?: string | null;
  destino_vehiculo_id?: string | null;
  destino_posicion_id?: string | null;
  origen_ubicacion?: string | null;
  destino_ubicacion?: string | null;
  estado_anterior?: string | null;
  estado_nuevo?: string | null;
  profundidad_anterior?: number | null;
  profundidad_final?: number | null;
  orden: number;
  neumatico?: Neumatico | null;
}

export interface OperacionAdjunto {
  id: string;
  operacion_id: string;
  file_url: string;
  storage_path?: string | null;
  file_type?: string | null;
  descripcion?: string | null;
  created_at?: string | null;
}

export interface ReservaNeumatico {
  id: string;
  neumatico_id: string;
  operacion_id?: string | null;
  vehiculo_id?: string | null;
  posicion_id?: string | null;
  empresa_id: string;
  delegacion_id?: string | null;
  fecha_prevista?: string | null;
  status: "activa" | "liberada" | "consumida";
  reservado_at?: string | null;
  neumatico?: Neumatico | null;
}

export interface FichaGenerica {
  id: string;
  almacen_producto_id?: string | null;
  referencia_almacen?: string | null;
  marca: string;
  modelo?: string | null;
  medida: string;
  indice_carga?: string | null;
  codigo_velocidad?: string | null;
  descripcion?: string | null;
  activo: boolean;
}

export type EstadoRevision = "borrador" | "completada" | "enviada" | "anulada";

export interface RevisionVehiculo {
  id: string;
  empresa_id: string;
  vehiculo_id: string;
  km_vehiculo?: number | null;
  origen_km?: string | null;
  /**
   * Cuándo leyó el proveedor ese odómetro. Null: no se sabe —kilometraje a
   * mano, o revisiones anteriores a que esto se registrara—.
   *
   * Es lo que distingue un 512.480 km leído tres minutos antes de la revisión
   * del mismo 512.480 leído ocho horas antes: el mismo número, distinto valor.
   */
  km_capturado_at?: string | null;
  /** Minutos entre la lectura y la revisión, CON signo (negativo = anterior). */
  km_desfase_min?: number | null;
  fecha_revision: string;
  created_at?: string | null;
  tecnico_id?: string | null;
  tecnico_nombre?: string | null; // resuelto en listarRevisiones (best-effort)
  estado_revision: EstadoRevision;
  observaciones?: string | null;
  vehiculo?: Vehiculo | null;
}

export interface RevisionDetalle {
  id: string;
  revision_id: string;
  empresa_id: string;
  vehiculo_id: string;
  neumatico_id?: string | null;
  posicion_id: string;
  /** La profundidad OFICIAL: con medición doble, la menor de las dos bandas
   *  (lo garantiza un trigger en la BD). Es lo que leen todos los informes. */
  profundidad_mm?: number | null;
  /** Medición doble: banda interior y exterior de la rodadura. Solo en
   *  revisiones medidas así; la ficha de la revisión las enseña. */
  profundidad_int_mm?: number | null;
  profundidad_ext_mm?: number | null;
  presion_bar?: number | null;
  temperatura?: number | null;
  metodo_profundidad?: "manual" | "bluetooth" | "importacion_excel" | null;
  metodo_presion?: "manual" | "bluetooth" | "importacion_excel" | null;
  estado_visual?: string | null;
  observaciones?: string | null;
  foto_url?: string | null;
  no_accesible: boolean;
  neumatico_ausente: boolean;
  alerta_generada: boolean;
  neumatico?: Neumatico | null;
  posicion?: PosicionVehiculo | null;
}

export interface AutorizacionOperacion {
  id: string;
  empresa_id: string;
  operacion_id?: string | null;
  tipo_autorizacion: "montaje_fuera_almacen" | "montaje_sin_dot" | "montaje_sin_rfid" | "correccion_manual" | "anulacion_operacion";
  solicitado_por: string;
  autorizado_por?: string | null;
  motivo: string;
  estado: "pendiente" | "aprobada" | "rechazada";
  fecha_solicitud: string;
  fecha_autorizacion?: string | null;
  operacion?: OperacionNeumatico | null;
}

// ── Catálogos de marca / modelo / medida de neumático ──────────
export interface Fabricante {
  id: string; nombre: string; activo: boolean;
  pais_origen?: string | null; anio_fundacion?: number | null; web?: string | null;
  logo_url?: string | null; descripcion?: string | null; grupo_empresarial?: string | null;
  observaciones?: string | null;
}

export type SegmentoMarca = "premium" | "quality" | "budget" | "industrial" | "otr" | "agricola" | "carretillas_elevadoras";
export type TipoPrincipalMarca = "camion" | "autobus" | "turismo" | "furgoneta" | "agricola" | "otr" | "industrial" | "carretillas_elevadoras" | "multisegmento";

export const SEGMENTO_LABELS: Record<SegmentoMarca, string> = {
  premium: "Premium", quality: "Quality", budget: "Budget", industrial: "Industrial",
  otr: "OTR", agricola: "Agrícola", carretillas_elevadoras: "Carretillas elevadoras",
};

export interface MarcaNeumatico {
  id: string; nombre: string; activo: boolean; logo_url?: string | null;
  fabricante_id?: string | null; pais_origen?: string | null;
  segmento?: SegmentoMarca | null; tipo_principal?: TipoPrincipalMarca | null; observaciones?: string | null;
  /// Marca de recauchutado (p. ej. INSA): sus neumáticos salen marcados como
  /// recauchutados en la ficha del vehículo y en la pantalla de cambios.
  es_recauchutado?: boolean | null;
}

/// Marca de vehículo (catálogo con logo). `tipo_ids` son los tipos de
/// vehículo en los que aparece: una misma marca sirve para varios.
export interface MarcaVehiculo {
  id: string; nombre: string; activo: boolean;
  logo_url?: string | null; pais_origen?: string | null; orden?: number;
  tipo_ids: string[];
}

export interface MarcaContadores { id: string; num_modelos: number; num_neumaticos: number; num_vehiculos: number; }

export interface TyreSize {
  id: string;
  medida_id?: string | null;
  referencia_completa: string;
  medida: string;
  ancho: number;
  perfil?: number | null;
  diametro_llanta: number;
  indice_carga_simple: string;
  indice_carga_doble?: string | null;
  codigo_velocidad: string;
  activo: boolean;
}
export type TyreSizeInput = Omit<TyreSize, "id" | "referencia_completa" | "medida_id" | "medida">;
export type EjeRecomendado = "direccion" | "traccion" | "remolque" | "mixto";

export interface ModeloNeumatico {
  id: string; marca_id: string | null; nombre: string; activo: boolean;
  gama?: string | null; eje_recomendado?: EjeRecomendado | null; aplicacion?: string | null;
  tipo_vehiculo?: string | null; m_s?: boolean | null; tres_pmsf?: boolean | null;
  reesculturable?: boolean | null; recauchutable?: boolean | null; foto_modelo_url?: string | null;
}

export interface ReferenciaNeumatico {
  id: string; modelo_id: string; tyre_size_id: string; referencia_completa: string; activo: boolean;
  profundidad_dibujo_mm?: number | null; llanta_recomendada?: string | null; diametro_exterior_mm?: number | null;
  revoluciones_km?: number | null; carga_maxima_kg?: number | null; presion_maxima_bar?: number | null; peso_kg?: number | null;
  ply?: number | null; ancho_seccion_mm?: number | null; anchura_rodadura_mm?: number | null; radio_carga_mm?: number | null;
  etiqueta_rr?: string | null; etiqueta_grip_humedo?: string | null; etiqueta_ruido_db?: number | null; etiqueta_ruido_clase?: string | null;
  /** La creó un técnico desde una revisión y nadie la ha repasado aún. */
  pendiente_validar?: boolean;
  creado_por?: string | null;
  modelo?: ModeloNeumatico & { marca?: MarcaNeumatico | null } | null;
  tyre_size?: TyreSize | null;
}
export interface MedidaNeumatico {
  id: string; valor: string; activo: boolean;
  ancho?: number | null; perfil?: number | null; diametro?: number | null;
  construccion?: "radial" | "diagonal" | "otros" | null;
  aplicacion?: string | null; notas?: string | null;
  categoria?: string | null; // turismo | 4x4 | furgoneta | camion | otros
}

// Categorías de neumático para umbrales por tipo de vehículo.
export const CATEGORIAS_NEUMATICO = ["turismo", "4x4", "furgoneta", "camion", "otros"] as const;
export type CategoriaNeumatico = (typeof CATEGORIAS_NEUMATICO)[number];
export const CATEGORIA_NEUMATICO_LABELS: Record<CategoriaNeumatico, string> = {
  turismo: "Turismo", "4x4": "4x4", furgoneta: "Furgoneta", camion: "Camión", otros: "Otros",
};

// Configuración de Webfleet de un cliente, TAL COMO LA VE EL PANEL: sin
// secretos. `password` y `apikey` existen en la tabla pero no se leen nunca
// desde el navegador; se escriben con WebfleetConfigPatch (services/data.ts).
export interface WebfleetConfig {
  empresa_id: string;
  account: string | null;
  username: string | null;
  base_url: string | null;
  activo: boolean;
}

// Precios de referencia por medida (para calcular ahorros).
export interface PrecioMedida {
  empresa_id: string;
  medida: string;
  precio_nuevo: number | null;
  precio_recauchutado: number | null;
}

// Override de umbrales para una categoría dentro de una empresa.
export interface UmbralCategoria {
  empresa_id: string;
  categoria: string;
  profundidad_minima_mm: number;
  profundidad_aviso_mm: number;
}
/** `kg`: la carga máxima del índice (tabla ETRTO). Null hasta pegar la migración del catálogo. */
export interface IndiceCarga { id: string; valor: string; activo: boolean; kg?: number | null; }
/** `km_h`: la velocidad máxima del código. Null hasta pegar la migración del catálogo. */
export interface IndiceVelocidad { id: string; valor: string; activo: boolean; km_h?: number | null; }
export interface MotivoFueraAlmacen { id: string; motivo: string; activo: boolean; }

export type GravedadIncidencia = "leve" | "importante" | "critica";
export interface TipoIncidencia {
  id: string;
  clave: string;
  etiqueta: string;
  icono: string | null;
  gravedad_sugerida: GravedadIncidencia;
  operacion_sugerida: string | null;
  orden: number;
  activo: boolean;
  es_sistema: boolean;
}
export type TipoIncidenciaInput = {
  clave: string;
  etiqueta: string;
  icono: string | null;
  gravedad_sugerida: GravedadIncidencia;
  operacion_sugerida: string | null;
  orden: number;
};
export interface MotivoPendiente {
  id: string;
  clave: string;
  etiqueta: string;
  orden: number;
  activo: boolean;
  es_sistema: boolean;
}
export type MotivoPendienteInput = { clave: string; etiqueta: string; orden: number };
