/**
 * El gasóleo en «Por dónde ruedan». Puro, para poder probarlo.
 *
 * Sale de las fotos diarias del contador del aparato de Movertis
 * (`tc_lecturas_aparato`, una por vehículo y día a las 04:00). Dos cosas:
 *
 *   · La MEDIA DE TODA LA VIDA: litros totales ÷ km totales de la última
 *     foto, con la misma ventana de cifras creíbles que la ficha
 *     (`consumoMedioL100` de lecturaAparato.ts). Sale ya hoy, sin esperar a
 *     que se junten días.
 *   · El DÍA A DÍA de un periodo: la resta de cada foto con la siguiente
 *     (`tramos` de lecturasAparato/calculo.ts, que ya descarta contadores que
 *     bajan y saltos imposibles). Cada tramo lleva la fecha de su primera
 *     foto: la de las 04:00 del 28 a las 04:00 del 29 es el día 28.
 */

import { consumoMedioL100 } from "../lecturaAparato.ts";
import { tramos, resumen, type Foto, type Resumen } from "../lecturasAparato/calculo.ts";

export interface FilaLectura {
  vehiculo_id?: string;
  fecha: string;
  leido_en: string;
  horas_motor?: number | string | null;
  consumido_l: number | string | null;
  odometro_km: number | string | null;
}

const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function aFoto(f: FilaLectura): Foto {
  return {
    fecha: String(f.fecha).slice(0, 10),
    leidoEnMs: Date.parse(String(f.leido_en)),
    horasMotor: num(f.horas_motor),
    consumidoL: num(f.consumido_l),
    odometroKm: num(f.odometro_km),
  };
}

/** La media de toda la vida por vehículo, con la foto más reciente que tenga litros y km. */
export function mediaDeTodaLaVida(filas: FilaLectura[]): Map<string, number> {
  const ultima = new Map<string, FilaLectura>();
  for (const f of filas) {
    if (!f.vehiculo_id || num(f.consumido_l) == null || num(f.odometro_km) == null) continue;
    const ya = ultima.get(f.vehiculo_id);
    if (!ya || String(f.fecha) > String(ya.fecha)) ultima.set(f.vehiculo_id, f);
  }
  const out = new Map<string, number>();
  for (const [id, f] of ultima) {
    const v = consumoMedioL100(num(f.consumido_l), num(f.odometro_km));
    if (v != null) out.set(id, v);
  }
  return out;
}

export interface DiaConsumo { fecha: string; km: number | null; litros: number | null; l100: number | null; aviso: string | null }

/**
 * Los días de [desde, hasta]. Hacen falta las fotos de esos días y la del
 * día siguiente a `hasta`, que es la que cierra el último.
 */
export function consumoPorDias(filas: FilaLectura[], desde: string, hasta: string): { dias: DiaConsumo[]; total: Resumen } {
  const ts = tramos(filas.map(aFoto)).filter((t) => t.desde >= desde && t.desde <= hasta);
  return {
    dias: ts.map((t) => ({ fecha: t.desde, km: t.km, litros: t.litros, l100: t.l100, aviso: t.aviso })),
    total: resumen(ts),
  };
}
