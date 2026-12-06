/**
 * Pestaña «Resumen» de «Por dónde ruedan»: la flota marcada en conjunto,
 * sin nada por vehículo (Jordi, 06/12/2026). Suma lo que ya trae cada
 * vehículo en la respuesta de /flota: km y tiempo por tipo de vía, consumo
 * y ralentí.
 *
 * El consumo medio es litros ÷ km de los vehículos con consumo fiable o
 * medio (los «no fiables» no suman: un contador parado bajaría la media). El
 * ralentí, de los tramos buenos de ralenti.ts, como en su pestaña.
 */

import type { PorTipo, TipoVia, VehiculoFlotaVias } from "./porDondeRueda";

/** Los mismos que TIPOS_VIA de porDondeRueda.ts; aquí solo con tipos, para no arrastrar la conexión a la base. */
const TIPOS_VIA: readonly TipoVia[] = ["autopista", "autovia", "nacional", "autonomica", "local", "urbana", "sin_via"];

/** Precio del gasóleo por defecto para pasar litros a euros; se cambia en la pantalla. */
export const PRECIO_GASOLEO_DEFECTO = 1.4;

export interface ResumenGlobal {
  vehiculos: number;
  km: number;
  horasMarcha: number;
  /** km ÷ horas en marcha. */
  velocidadMedia: number | null;
  porTipo: PorTipo;
  consumo: { litros: number; km: number; l100: number | null; vehiculos: number };
  ralenti: { horasMotor: number; horasMarcha: number; horasRalenti: number; pct: number | null; vehiculos: number };
  ciudad: { pctKm: number | null; pctTiempo: number | null };
}

const r1 = (x: number) => Math.round(x * 10) / 10;

export function resumenGlobal(vehiculos: VehiculoFlotaVias[]): ResumenGlobal {
  const porTipo = Object.fromEntries(TIPOS_VIA.map((t) => [t, { km: 0, segundos: 0 }])) as PorTipo;
  for (const v of vehiculos) for (const t of TIPOS_VIA) {
    porTipo[t].km += v.porTipo?.[t].km ?? 0;
    porTipo[t].segundos += v.porTipo?.[t].segundos ?? 0;
  }
  const km = TIPOS_VIA.reduce((s, t) => s + porTipo[t].km, 0);
  const seg = TIPOS_VIA.reduce((s, t) => s + porTipo[t].segundos, 0);

  const conConsumo = vehiculos.filter((v) => v.consumo && v.consumo.l100 != null && v.consumo.fiabilidad !== "no_fiable"
    && (v.consumo.litros ?? 0) > 0 && (v.consumo.km ?? 0) > 0);
  const litros = conConsumo.reduce((s, v) => s + (v.consumo!.litros ?? 0), 0);
  const kmConsumo = conConsumo.reduce((s, v) => s + (v.consumo!.km ?? 0), 0);

  const conRalenti = vehiculos.filter((v) => (v.ralenti?.horasMotor ?? 0) > 0);
  const motor = conRalenti.reduce((s, v) => s + v.ralenti!.horasMotor, 0);
  const marchaR = conRalenti.reduce((s, v) => s + v.ralenti!.horasMarcha, 0);
  const ralenti = conRalenti.reduce((s, v) => s + v.ralenti!.horasRalenti, 0);

  return {
    vehiculos: vehiculos.length,
    km: Math.round(km),
    horasMarcha: r1(seg / 3600),
    velocidadMedia: seg > 0 ? Math.round(km / (seg / 3600)) : null,
    porTipo,
    consumo: { litros: Math.round(litros), km: Math.round(kmConsumo), l100: kmConsumo > 0 ? r1((100 * litros) / kmConsumo) : null, vehiculos: conConsumo.length },
    ralenti: { horasMotor: r1(motor), horasMarcha: r1(marchaR), horasRalenti: r1(ralenti), pct: motor > 0 ? Math.round((100 * ralenti) / motor) : null, vehiculos: conRalenti.length },
    ciudad: {
      pctKm: km > 0 ? Math.round((100 * porTipo.urbana.km) / km) : null,
      pctTiempo: seg > 0 ? Math.round((100 * porTipo.urbana.segundos) / seg) : null,
    },
  };
}
