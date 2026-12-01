/**
 * Numeradores correlativos por empresa, serie y año.
 *
 * Un único INSERT … ON CONFLICT DO UPDATE … RETURNING: la fila del numerador
 * queda bloqueada hasta el COMMIT de la transacción que pidió el número, así
 * que dos emisiones simultáneas se ponen en fila y nunca comparten número. Si
 * la transacción hace ROLLBACK, el incremento también se deshace: no quedan
 * huecos por errores (requisito de las facturas). Hay que llamarlo DENTRO de
 * la transacción que guarda el documento numerado.
 */

import type { Ejecutor } from "./db.ts";
import { formatearNumero } from "../domain/facturacion.ts";

export async function siguienteNumero(c: Ejecutor, empresaId: string, serie: string, anio: number): Promise<{ numero: string; valor: number }> {
  const { rows } = await c.query(
    `INSERT INTO self_storage_sequences (empresa_id, series, year, last_value)
     VALUES ($1, $2, $3, 1)
     ON CONFLICT (empresa_id, series, year) DO UPDATE SET last_value = self_storage_sequences.last_value + 1
     RETURNING last_value`,
    [empresaId, serie, anio]
  );
  const valor = Number(rows[0].last_value);
  return { numero: formatearNumero(serie, anio, valor), valor };
}

/** Año de una fecha 'YYYY-MM-DD'. */
export const anioDe = (fecha: string) => Number(fecha.slice(0, 4));

/** Hoy, como fecha de calendario de Madrid (donde se emiten las facturas). */
export function hoyMadrid(ahora = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).format(ahora);
}

/**
 * Instante (segundos unix) de las 00:00 en Madrid del día `fecha` ('YYYY-MM-DD'),
 * con el desfase de ESE día: +01:00 en invierno, +02:00 en verano. Un +01:00
 * fijo dejaba en verano el cobro a la 01:00 en vez de a medianoche.
 */
export function medianocheMadrid(fecha: string): number {
  const [a, m, d] = fecha.split("-").map(Number);
  const utc = Date.UTC(a, m - 1, d);
  // El desfase de la víspera a las 21:00 UTC (22:00/23:00 en Madrid) es el de la
  // medianoche siguiente: el cambio de hora es a las 02:00/03:00, no a las 00:00.
  const nombre = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Madrid", timeZoneName: "longOffset" })
    .formatToParts(new Date(utc - 3 * 3600_000))
    .find((p) => p.type === "timeZoneName")!.value; // «GMT+02:00»
  const [, signo, hh, mm] = /GMT([+-])(\d{2}):(\d{2})/.exec(nombre) ?? ["", "+", "00", "00"];
  const desfase = (signo === "-" ? -1 : 1) * (Number(hh) * 60 + Number(mm)) * 60_000;
  return Math.floor((utc - desfase) / 1000);
}
