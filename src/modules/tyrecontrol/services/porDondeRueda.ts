/**
 * Cliente de «Por dónde rueda»: km por tipo de vía de los vehículos marcados.
 * Los datos los calcula el servidor cada mañana; aquí solo se leen.
 */

import { authHeaders } from "./data";
import { supabase } from "./supabase";

const API = import.meta.env.PROD ? "" : "http://localhost:4000";
const RAIZ = `${API}/api/tyrecontrol/por-donde-rueda`;

export const TIPOS_VIA = ["autopista", "autovia", "nacional", "autonomica", "local", "urbana", "sin_via"] as const;
export type TipoVia = (typeof TIPOS_VIA)[number];

export const NOMBRE_TIPO: Record<TipoVia, string> = {
  autopista: "Autopista", autovia: "Autovía", nacional: "Nacional", autonomica: "Autonómica / comarcal",
  local: "Local / provincial", urbana: "Urbana", sin_via: "Sin vía (cocheras, GPS)",
};
/** Colores fijos por tipo: los mismos en la barra, la tabla y el mapa. */
export const COLOR_TIPO: Record<TipoVia, string> = {
  autopista: "#2563eb", autovia: "#0ea5e9", nacional: "#f59e0b", autonomica: "#10b981",
  local: "#a3a3a3", urbana: "#e11d48", sin_via: "#475569",
};

export interface Suma { km: number; segundos: number }
export type PorTipo = Record<TipoVia, Suma>;

export interface DiaAnalizado {
  fecha: string;
  estado: "ok" | "sin_puntos" | "error";
  puntos: number;
  km_puntos: number | null;
  km_resumen: number | null;
  km_sin_via: number | null;
  error: string | null;
}

export interface PorDondeRuedaVehiculo {
  vehiculoId: string;
  activo: boolean;
  puedeAdministrar: boolean;
  ultimosDias: DiaAnalizado[];
  meses: { mes: string; porTipo: PorTipo }[];
  total: PorTipo;
  carreteras: { tipo: TipoVia; ref: string; km: number; segundos: number }[];
}

export interface TramoMapa { tipo: TipoVia; ref: string | null; nombre: string | null; puntos: [number, number][] }
export interface AnalisisDia {
  estado: "ok" | "sin_puntos" | "error" | "mapa_pendiente";
  teselasCargadas?: number;
  teselasPendientes?: number;
  puntos: number;
  kmResumen: number | null;
  resumen: { kmPuntos: number; kmSinVia: number; filas: { tipo: TipoVia; ref: string; km: number; segundos: number }[] } | null;
  error: string | null;
  tramos: TramoMapa[];
}

export interface VehiculoFlotaVias {
  vehiculoId: string;
  matricula?: string | null;
  numero_unidad?: string | null;
  /** Para los litros por hora al ralentí de su tipo. */
  tipoVehiculoId?: string | null;
  activo: boolean;
  dias: number;
  km: number;
  porTipo: PorTipo | null;
  pctUrbana: number | null;
  /** El gasóleo del periodo (contador del aparato de Movertis) con su fiabilidad. */
  consumo?: ConsumoPeriodo | null;
  /** Horas de motor, en marcha y al ralentí del periodo (server/…/ralenti.ts). Solo los marcados. */
  ralenti?: RalentiPeriodo | null;
  /** Por qué no hay datos (null si los hay). */
  estado?: { tono: "info" | "aviso" | "error"; texto: string } | null;
}

/** Cómo va el trabajo de cada mañana. */
export interface TrabajoVias {
  ultimaVuelta: { at: string; resumen: string; esperandoMapa: boolean } | null;
  ventana: { desde: number; hasta: number };
  mapa: { teselas: number; ultimaCarga: string | null };
}

async function pedir<T>(ruta: string, opciones: RequestInit = {}): Promise<T> {
  const r = await fetch(`${RAIZ}${ruta}`, {
    ...opciones,
    headers: { "Content-Type": "application/json", ...(await authHeaders()), ...(opciones.headers ?? {}) },
  });
  const cuerpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((cuerpo as { error?: string })?.error ?? `Error ${r.status}`);
  return cuerpo as T;
}

export const porDondeRuedaVehiculo = (vehiculoId: string) =>
  pedir<PorDondeRuedaVehiculo>(`/vehiculo/${encodeURIComponent(vehiculoId)}`);

export const analizarDiaVias = (vehiculoId: string, fecha: string) =>
  pedir<AnalisisDia>(`/vehiculo/${encodeURIComponent(vehiculoId)}/analizar`, { method: "POST", body: JSON.stringify({ fecha }) });

export interface TramoRalenti {
  desde: string; hasta: string; fechaDesde: string; fechaHasta: string;
  horasMotor: number | null; horasMarcha: number | null; horasRalenti: number | null;
  km: number | null; litros: number | null;
  estado: "ok" | "sin_gps" | "no_fiable"; motivo: string | null;
}
export interface RalentiPeriodo {
  horasMotor: number; horasMarcha: number; horasRalenti: number; pctRalenti: number | null;
  fiabilidad: "alta" | "media" | "no_fiable" | "sin_horas_motor" | "sin_datos";
  tramosOk: number; tramosMalos: number; tramos: TramoRalenti[];
}

/** A qué horas y qué días rueda la flota marcada, y por qué carreteras (server/…/patronUso.ts). */
export interface PatronUso {
  porHora: number[];
  porDiaSemana: number[];
  carreteras: { ref: string; tipo: TipoVia; km: number }[];
}

/** Ajustes del gasto en ralentí de la empresa (tc_ralenti_config). */
export interface RalentiConfig {
  precioLitro: number;
  litrosHoraDefecto: number;
  /** tipo_vehiculo_id → L/h. */
  litrosHoraTipo: Record<string, number>;
  tamanoTanda: number;
  tandasPausadas: boolean;
}
/** Un vehículo que espera su tanda para entrar en «Por dónde ruedan». */
export interface ColaRalenti { vehiculoId: string; tanda: number; entraEl: string; matricula: string | null; numero_unidad: string | null }
export interface EstadoTandasRalenti {
  config: RalentiConfig;
  tipos: { id: string; nombre: string; vehiculos: number }[];
  marcadosEnPorDonde: number;
  tandas: { tanda: number; entraEl: string; vehiculos: number; marcados: number }[];
  puedeAdministrar?: boolean;
}

export const estadoTandasRalenti = (empresaId: string) =>
  pedir<EstadoTandasRalenti>(`/ralenti/tandas?${new URLSearchParams({ empresaId })}`);
export const planificarTandasRalenti = (empresaId: string) =>
  pedir<EstadoTandasRalenti & { nuevos: number }>("/ralenti/tandas/planificar", { method: "POST", body: JSON.stringify({ empresaId }) });
export const guardarConfigRalenti = (empresaId: string, cambios: Partial<RalentiConfig>) =>
  pedir<EstadoTandasRalenti>("/ralenti/config", { method: "POST", body: JSON.stringify({ empresaId, ...cambios }) });

export interface RalentiVehiculo {
  litrosHora: number; precioLitro: number; marcado: boolean;
  tanda: { tanda: number; entraEl: string; marcado: boolean } | null;
  ralenti: (Omit<RalentiPeriodo, "tramos"> & { litros: number; euros: number }) | null;
}
export const ralentiVehiculo = (vehiculoId: string, p: { desde: string; hasta: string }) =>
  pedir<RalentiVehiculo>(`/vehiculo/${encodeURIComponent(vehiculoId)}/ralenti?${new URLSearchParams(p)}`);

/** Litros por hora al ralentí de un vehículo: los de su tipo, o los de por defecto. */
export const litrosHoraDe = (tipoId: string | null | undefined, c: RalentiConfig) => {
  const v = tipoId ? Number(c.litrosHoraTipo[tipoId]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : c.litrosHoraDefecto;
};

export const porDondeRuedanFlota = (p: { empresaId?: string; desde: string; hasta: string }) =>
  pedir<{
    empresaId: string; desde: string; hasta: string; litrosHoraRalenti?: number; patron?: PatronUso;
    vehiculos: VehiculoFlotaVias[]; trabajo?: TrabajoVias; ralentiConfig?: RalentiConfig; colaRalenti?: ColaRalenti[];
  }>(
    `/flota?${new URLSearchParams({ ...(p.empresaId ? { empresaId: p.empresaId } : {}), desde: p.desde, hasta: p.hasta })}`,
  );

export interface ConsumoPeriodo {
  /** L/100 km del periodo; null si no hay cifra que se pueda dar. */
  l100: number | null;
  km: number | null;
  litros: number | null;
  /** L/100 km de toda la vida del contador, solo de referencia. */
  vida: number | null;
  fiabilidad: "alta" | "media" | "no_fiable" | null;
  motivo: string | null;
}

export interface DiaConsumo {
  fecha: string; km: number | null; litros: number | null; l100: number | null; aviso: string | null;
  /** Horas que cubre el tramo: más de 36 es que faltó alguna lectura y junta varios días. */
  horas?: number;
}
export interface ConsumoVehiculo {
  desde: string; hasta: string; primeraFoto: string | null;
  dias: DiaConsumo[];
  total: { tramos: number; conAviso: number; litros: number | null; km: number | null; l100: number | null };
}

/** El gasóleo día a día de un vehículo (las fotos diarias del contador del aparato). */
export const consumoVehiculo = (vehiculoId: string, p: { desde: string; hasta: string }) =>
  pedir<ConsumoVehiculo>(`/vehiculo/${encodeURIComponent(vehiculoId)}/consumo?${new URLSearchParams(p)}`);

export interface VehiculoConsumo {
  id: string; matricula: string | null; unidad: string | null; tipo: string | null; base: string | null;
  /** Configuración de ejes (tc_config_ejes.nombre). */
  config?: string | null;
  consumo: ConsumoPeriodo;
  dias: number;
  semanas: Record<string, { litros: number; km: number }>;
}
export interface ContadorProblema {
  id: string; matricula: string | null; unidad: string | null; tipo: string | null; base: string | null;
  motivo: string; litros: number | null; km: number | null; daria: number | null;
}
export interface InformeConsumos {
  empresaId: string; desde: string; hasta: string; vehiculosActivos: number | null;
  primeraLectura: string | null; diasPeriodo: number; diasCubiertos: number;
  vehiculos: VehiculoConsumo[]; contadores: ContadorProblema[];
}

/** Informes → Consumos. Solo administradores. */
export const informeConsumos = (p: { empresaId: string; desde: string; hasta: string }) =>
  pedir<InformeConsumos>(`/informe-consumos?${new URLSearchParams(p)}`);

export interface PresionConsumo {
  empresaId: string; desde: string; hasta: string;
  tramos: number; vehiculos: number; sinObjetivo: number; sinPresion: number;
  estado: "faltan_datos" | "sin_efecto" | "efecto";
  veredicto: string;
  pendiente: { porPunto: number; ic95: [number, number]; n: number; vehiculos: number } | null;
  grupos: Array<{ grupo: string; nombre: string; tramos: number; vehiculos: number; km: number; litros: number; l100: number | null; vsSusDiasBuenos: number | null }>;
  puntos: Array<{ vehiculoId: string; fecha: string; km: number; litros: number; l100: number; desv: number; grupo: string }>;
  porVehiculo: Array<{
    vehiculoId: string; matricula?: string | null; unidad?: string | null; base?: string | null;
    tramos: number; tramosBajos: number; desvMedia: number; l100Buenos: number | null; l100Bajos: number | null; litrosExtra: number | null;
  }>;
}

/** Informes → Consumos → «Presión y consumo». Solo administradores. */
export const presionConsumo = (p: { empresaId: string; desde: string; hasta: string }) =>
  pedir<PresionConsumo>(`/presion-consumo?${new URLSearchParams(p)}`);

/** La casilla de la ficha. La base comprueba que sea administrador. */
export async function activarAnalisisVias(vehiculoId: string, activo: boolean): Promise<void> {
  const { error } = await supabase.rpc("tc_analisis_vias_activar", { p_vehiculo: vehiculoId, p_activo: activo });
  if (error) throw new Error(error.message);
}

/** km/h medios de una suma; null si no hay tiempo. */
export const velocidadMedia = (s: Suma) => (s.segundos > 60 ? Math.round(s.km / (s.segundos / 3600)) : null);
export const kmDe = (p: PorTipo) => TIPOS_VIA.reduce((s, t) => s + p[t].km, 0);

/** La carga de una vez del mapa de carreteras de una región (sin Overpass). */
export interface EstadoCargaMapa {
  region: string;
  fase: "descargando" | "leyendo vías" | "leyendo nodos" | "guardando vías" | "guardando teselas" | "hecho" | "error";
  detalle: string;
  inicio: string;
  fin: string | null;
  vias: number;
  teselas: number;
  error: string | null;
}

export const estadoMapaRegion = () =>
  pedir<{ estado: EstadoCargaMapa | null; regiones: { clave: string; nombre: string }[] }>("/mapa/region");

export const cargarMapaRegion = (region: string) =>
  pedir<EstadoCargaMapa>("/mapa/region", { method: "POST", body: JSON.stringify({ region }) });

