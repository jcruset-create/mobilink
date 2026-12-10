/**
 * Alta idempotente de Assist (Alta móvil y WhatsApp · A2).
 *
 * Apagado por defecto: sin `ASSIST_ALTA_IDEMPOTENTE=1` no se crea la tabla, no
 * arranca la limpieza y la cabecera `Idempotency-Key` se ignora.
 */

import { altaIdempotenteActiva, RETENCION_MS } from "./config.ts";
import { limpiarClaves } from "./alta.ts";

export { altaIdempotenteActiva } from "./config.ts";
export { initAltaIdempotente } from "./esquema.ts";
export { identidadDelAlta, type Identidad } from "./identidad.ts";
export { altaIdempotente, marcarAltaCompletada, type PeticionIdempotente, type ResultadoAlta } from "./alta.ts";
export { createAltaIdempotenteRouter } from "./router.ts";

let temporizador: NodeJS.Timeout | null = null;

/** Borra cada hora las claves de más de 48 h. No hace nada apagado. */
export function startAltaIdempotente(): void {
  if (temporizador || !altaIdempotenteActiva()) return;
  const limpiar = () => limpiarClaves(Date.now(), RETENCION_MS).catch((e) => console.error("[Alta idempotente] limpieza:", e?.message ?? e));
  void limpiar();
  temporizador = setInterval(limpiar, 3_600_000);
  temporizador.unref?.();
}
