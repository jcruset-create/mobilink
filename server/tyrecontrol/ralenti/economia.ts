/**
 * Ralentí y eficiencia energética: los euros, los litros y el CO₂.
 *
 * El ralentí ya se mide (`porDondeRueda/ralenti.ts`: horas de motor del
 * aparato menos tiempo en marcha del GPS). Esto NO vuelve a medirlo: coge
 * esos tramos y les pone coste, y resume la flota.
 *
 * ── Qué es real y qué es estimado ───────────────────────────────────────────
 *
 * REAL, del contador del aparato de Movertis:
 *   · las horas de motor, los kilómetros y los litros TOTALES de cada tramo.
 *
 * MEDIDO POR NOSOTROS, con su fiabilidad:
 *   · las horas al ralentí (motor − marcha). Solo de los vehículos con el GPS
 *     analizado; del resto no se dice nada.
 *
 * ESTIMADO, y marcado como tal en todas partes:
 *   · los litros AL RALENTÍ = horas al ralentí × litros por hora. Movertis no
 *     da el consumo en ralentí; los litros por hora son un parámetro de la
 *     empresa, no un dato del vehículo.
 *   · el coste y el CO₂, que salen de esos litros.
 *
 * ── El precio no se aplica hacia atrás ──────────────────────────────────────
 *
 * Cada tramo (de la foto de las 04:00 de un día a la del siguiente) se apunta
 * al día en que EMPIEZA, que es el que se trabajó, y se valora con el precio
 * vigente ese día. Subir el
 * precio hoy no cambia lo que costó la semana pasada.
 *
 * ── El indicio para los que no tienen GPS analizado ─────────────────────────
 *
 * Del resto de la flota no hay tiempo en marcha, así que no hay ralentí. Lo
 * que sí hay, real, es cuántos kilómetros hace por cada hora de motor. Un
 * autobús que anda 8 km por hora de motor pasa mucho más rato parado con el
 * motor en marcha que uno que anda 30. NO es una medida del ralentí —el
 * tráfico urbano también lo baja— y por eso se enseña aparte y con otro
 * nombre: sirve para saber a cuál mirar primero.
 */

import { ralentiPeriodo, tramosRalenti, type DiaGps, type FiabilidadRalenti, type TramoRalenti } from "../porDondeRueda/ralenti.ts";
import type { FilaLectura } from "../porDondeRueda/consumo.ts";

export interface ConfigRalenti {
  litrosHora: number;
  litrosHoraClima: number;
  kgCo2Litro: number;
  objetivoPct: number | null;
  velocidadMaxKmh: number;
  minDeteccionS: number;
  alerta1Min: number;
  alerta2Min: number;
  prolongadoMin: number;
  criticoMin: number;
}

/** Estimaciones de partida. No son cifras de ningún fabricante. */
export const CONFIG_POR_DEFECTO: ConfigRalenti = {
  litrosHora: 3.5, litrosHoraClima: 5, kgCo2Litro: 2.68, objetivoPct: null,
  velocidadMaxKmh: 1, minDeteccionS: 60, alerta1Min: 5, alerta2Min: 10, prolongadoMin: 15, criticoMin: 30,
};
/** Precio del gasóleo si la empresa no ha puesto ninguno. */
export const PRECIO_POR_DEFECTO = 1.4;

export interface PrecioGasoleo { desde: string; eurLitro: number }

/**
 * El precio vigente un día: el último que empieza ese día o antes. Si el día
 * es anterior a todos, vale el más antiguo (mejor que inventar otro); sin
 * ninguno, el de por defecto.
 */
export function precioEn(fecha: string, precios: readonly PrecioGasoleo[]): { eurLitro: number; porDefecto: boolean } {
  if (!precios.length) return { eurLitro: PRECIO_POR_DEFECTO, porDefecto: true };
  const orden = [...precios].sort((a, b) => a.desde.localeCompare(b.desde));
  let vigente = orden[0];
  for (const p of orden) if (p.desde <= fecha) vigente = p;
  return { eurLitro: vigente.eurLitro, porDefecto: false };
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const HORA_MS = 3_600_000;
/** Menos horas de motor que esto no dan para un «km por hora de motor» que diga algo. */
export const HORAS_MIN_INDICIO = 5;

export interface VehiculoDeFlota {
  id: string;
  matricula: string | null;
  numeroUnidad: string | null;
  tipoVehiculoId: string | null;
}

export interface RalentiVehiculo {
  vehiculoId: string;
  matricula: string | null;
  numeroUnidad: string | null;
  /** Tiene el GPS analizado: de él SÍ se puede medir el ralentí. */
  conGps: boolean;
  // ── Real, del contador ──
  horasMotor: number;
  km: number | null;
  litros: number | null;
  /** Km por hora de motor. Indicio, no medida. Null si no hay horas bastantes. */
  kmPorHoraMotor: number | null;
  // ── Medido ──
  horasMarcha: number | null;
  horasRalenti: number | null;
  pctRalenti: number | null;
  fiabilidad: FiabilidadRalenti | null;
  tramosOk: number;
  tramosMalos: number;
  // ── Estimado ──
  litrosHora: number;
  litrosRalenti: number | null;
  costeRalenti: number | null;
  kgCo2Ralenti: number | null;
}

export interface DiaRalenti {
  fecha: string;
  horasMotor: number;
  horasRalenti: number;
  litrosRalenti: number;
  costeRalenti: number;
}

export interface TotalesRalenti {
  vehiculos: number;
  /** Con horas de motor en el periodo. */
  conHorasMotor: number;
  /** Con ralentí medido (GPS analizado y algún tramo bueno). */
  conRalentiMedido: number;
  horasMotorFlota: number;
  litrosFlota: number;
  kmFlota: number;
  // De los que tienen ralentí medido:
  horasMotorMedidos: number;
  horasMarcha: number;
  horasRalenti: number;
  pctRalenti: number | null;
  litrosRalenti: number;
  costeRalenti: number;
  kgCo2Ralenti: number;
}

export interface ResumenRalenti {
  desde: string;
  hasta: string;
  totales: TotalesRalenti;
  /** El periodo anterior, de la misma duración. Null si no se ha pedido. */
  anterior: TotalesRalenti | null;
  vehiculos: RalentiVehiculo[];
  dias: DiaRalenti[];
  /** Algún tramo se ha valorado con el precio por defecto. */
  precioPorDefecto: boolean;
}

/** El día siguiente (la foto del día siguiente cierra el último día). */
export const diaSiguiente = (f: string) => new Date(Date.parse(`${f}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** `f` menos `n` días. */
export const diasAtras = (f: string, n: number) => new Date(Date.parse(`${f}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
/** Días que abarca [desde, hasta], los dos incluidos. */
export const diasDelPeriodo = (desde: string, hasta: string) =>
  Math.max(1, Math.round((Date.parse(`${hasta}T12:00:00Z`) - Date.parse(`${desde}T12:00:00Z`)) / 86_400_000) + 1);

/** ¿Es creíble la resta de horas de motor de este tramo? No puede haber más horas de motor que horas de reloj. */
function motorCreible(t: TramoRalenti): boolean {
  if (t.horasMotor == null || t.horasMotor < 0) return false;
  const reloj = (Date.parse(t.hasta) - Date.parse(t.desde)) / HORA_MS;
  return t.horasMotor <= reloj + 0.25;
}

export interface EntradaResumen {
  vehiculos: readonly VehiculoDeFlota[];
  lecturasPor: ReadonlyMap<string, FilaLectura[]>;
  gpsPor: ReadonlyMap<string, DiaGps[]>;
  /** Vehículos con el GPS analizado. */
  conGps: ReadonlySet<string>;
  desde: string;
  hasta: string;
  config: ConfigRalenti;
  litrosPorTipo: ReadonlyMap<string, number>;
  precios: readonly PrecioGasoleo[];
  zona?: string;
}

function unPeriodo(e: EntradaResumen): Omit<ResumenRalenti, "anterior"> {
  const cierre = diaSiguiente(e.hasta);
  const porDia = new Map<string, DiaRalenti>();
  const dia = (f: string) => {
    let d = porDia.get(f);
    if (!d) { d = { fecha: f, horasMotor: 0, horasRalenti: 0, litrosRalenti: 0, costeRalenti: 0 }; porDia.set(f, d); }
    return d;
  };
  let precioPorDefecto = false;

  const vehiculos: RalentiVehiculo[] = e.vehiculos.map((v) => {
    const lecturas = e.lecturasPor.get(v.id) ?? [];
    const conGps = e.conGps.has(v.id);
    const gps = conGps ? (e.gpsPor.get(v.id) ?? []) : [];
    const litrosHora = (v.tipoVehiculoId && e.litrosPorTipo.get(v.tipoVehiculoId)) || e.config.litrosHora;
    const enPeriodo = (t: TramoRalenti) => t.fechaDesde >= e.desde && t.fechaHasta <= cierre;

    // Lo REAL: todos los tramos creíbles, tenga o no GPS.
    const tramos = tramosRalenti(lecturas, gps, e.zona).filter(enPeriodo);
    const creibles = tramos.filter(motorCreible);
    const horasMotor = r2(creibles.reduce((s, t) => s + (t.horasMotor ?? 0), 0));
    const conKm = creibles.filter((t) => t.km != null);
    const conLitros = creibles.filter((t) => t.litros != null);
    const km = conKm.length ? r2(conKm.reduce((s, t) => s + t.km!, 0)) : null;
    const litros = conLitros.length ? r2(conLitros.reduce((s, t) => s + t.litros!, 0)) : null;
    // El indicio solo con tramos que tienen las DOS cosas: mezclar horas de
    // unos días con km de otros da una velocidad que no es de nadie.
    const paraIndicio = creibles.filter((t) => t.km != null);
    const hInd = paraIndicio.reduce((s, t) => s + (t.horasMotor ?? 0), 0);
    const kmInd = paraIndicio.reduce((s, t) => s + t.km!, 0);
    for (const t of creibles) dia(t.fechaDesde).horasMotor += t.horasMotor ?? 0;

    const base: RalentiVehiculo = {
      vehiculoId: v.id, matricula: v.matricula, numeroUnidad: v.numeroUnidad, conGps,
      horasMotor, km, litros,
      kmPorHoraMotor: hInd >= HORAS_MIN_INDICIO ? Math.round((kmInd / hInd) * 10) / 10 : null,
      horasMarcha: null, horasRalenti: null, pctRalenti: null, fiabilidad: null, tramosOk: 0, tramosMalos: 0,
      litrosHora, litrosRalenti: null, costeRalenti: null, kgCo2Ralenti: null,
    };
    if (!conGps) return base;

    // Lo MEDIDO: el cálculo de siempre, sin tocarlo.
    const r = ralentiPeriodo(lecturas, gps, e.desde, cierre, e.zona);
    let litrosRalenti = 0, coste = 0;
    for (const t of r.tramos) {
      if (t.estado !== "ok" || t.horasRalenti == null) continue;
      const l = t.horasRalenti * litrosHora;
      const p = precioEn(t.fechaDesde, e.precios);
      if (p.porDefecto) precioPorDefecto = true;
      litrosRalenti += l; coste += l * p.eurLitro;
      const d = dia(t.fechaDesde);
      d.horasRalenti += t.horasRalenti; d.litrosRalenti += l; d.costeRalenti += l * p.eurLitro;
    }
    const medido = r.tramosOk > 0;
    return {
      ...base,
      horasMarcha: medido ? r.horasMarcha : null,
      horasRalenti: medido ? r.horasRalenti : null,
      pctRalenti: medido ? r.pctRalenti : null,
      fiabilidad: r.fiabilidad, tramosOk: r.tramosOk, tramosMalos: r.tramosMalos,
      litrosRalenti: medido ? r2(litrosRalenti) : null,
      costeRalenti: medido ? r2(coste) : null,
      kgCo2Ralenti: medido ? r2(litrosRalenti * e.config.kgCo2Litro) : null,
    };
  });

  const medidos = vehiculos.filter((v) => v.horasRalenti != null);
  // El % de la flota sale de las horas de motor de los MISMOS tramos que dan
  // el ralentí, no de todas las del vehículo: si no, un tramo sin GPS bajaría
  // el porcentaje sin haber medido nada.
  const hMotorMedidos = medidos.reduce((s, v) => s + (v.horasMarcha ?? 0) + (v.horasRalenti ?? 0), 0);
  const hRalenti = medidos.reduce((s, v) => s + (v.horasRalenti ?? 0), 0);
  const totales: TotalesRalenti = {
    vehiculos: vehiculos.length,
    conHorasMotor: vehiculos.filter((v) => v.horasMotor > 0).length,
    conRalentiMedido: medidos.length,
    horasMotorFlota: r2(vehiculos.reduce((s, v) => s + v.horasMotor, 0)),
    litrosFlota: r2(vehiculos.reduce((s, v) => s + (v.litros ?? 0), 0)),
    kmFlota: r2(vehiculos.reduce((s, v) => s + (v.km ?? 0), 0)),
    horasMotorMedidos: r2(hMotorMedidos),
    horasMarcha: r2(medidos.reduce((s, v) => s + (v.horasMarcha ?? 0), 0)),
    horasRalenti: r2(hRalenti),
    pctRalenti: hMotorMedidos > 0 ? Math.round((hRalenti / hMotorMedidos) * 1000) / 10 : null,
    litrosRalenti: r2(medidos.reduce((s, v) => s + (v.litrosRalenti ?? 0), 0)),
    costeRalenti: r2(medidos.reduce((s, v) => s + (v.costeRalenti ?? 0), 0)),
    kgCo2Ralenti: r2(medidos.reduce((s, v) => s + (v.kgCo2Ralenti ?? 0), 0)),
  };
  const dias = [...porDia.values()].sort((a, b) => a.fecha.localeCompare(b.fecha))
    .map((d) => ({ fecha: d.fecha, horasMotor: r2(d.horasMotor), horasRalenti: r2(d.horasRalenti), litrosRalenti: r2(d.litrosRalenti), costeRalenti: r2(d.costeRalenti) }));
  return { desde: e.desde, hasta: e.hasta, totales, vehiculos, dias, precioPorDefecto };
}

/**
 * El resumen del periodo y, si se pide, el del periodo anterior de la misma
 * duración para comparar. Las lecturas y el GPS tienen que cubrir los dos.
 */
export function resumenRalenti(e: EntradaResumen, conAnterior = true): ResumenRalenti {
  const actual = unPeriodo(e);
  if (!conAnterior) return { ...actual, anterior: null };
  const n = diasDelPeriodo(e.desde, e.hasta);
  const anterior = unPeriodo({ ...e, desde: diasAtras(e.desde, n), hasta: diasAtras(e.desde, 1) });
  return { ...actual, anterior: anterior.totales, precioPorDefecto: actual.precioPorDefecto };
}

/** La fila de `tc_ralenti_config`, o los valores por defecto donde falte. */
export function configDeFila(f: Record<string, unknown> | null | undefined): ConfigRalenti {
  const n = (v: unknown, def: number) => (v == null || v === "" || !Number.isFinite(Number(v)) ? def : Number(v));
  const d = CONFIG_POR_DEFECTO;
  if (!f) return { ...d };
  return {
    litrosHora: n(f.litros_hora, d.litrosHora),
    litrosHoraClima: n(f.litros_hora_clima, d.litrosHoraClima),
    kgCo2Litro: n(f.kg_co2_litro, d.kgCo2Litro),
    objetivoPct: f.objetivo_pct == null || f.objetivo_pct === "" ? null : n(f.objetivo_pct, 0),
    velocidadMaxKmh: n(f.velocidad_max_kmh, d.velocidadMaxKmh),
    minDeteccionS: n(f.min_deteccion_s, d.minDeteccionS),
    alerta1Min: n(f.alerta_1_min, d.alerta1Min),
    alerta2Min: n(f.alerta_2_min, d.alerta2Min),
    prolongadoMin: n(f.prolongado_min, d.prolongadoMin),
    criticoMin: n(f.critico_min, d.criticoMin),
  };
}
