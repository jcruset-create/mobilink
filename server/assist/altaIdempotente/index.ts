/**
 * Alta idempotente de Assist (Alta móvil y WhatsApp · A2).
 *
 * Apagado por defecto: sin `ASSIST_ALTA_IDEMPOTENTE=1` no se crea la tabla, no
 * arranca la limpieza y la cabecera `Idempotency-Key` se ignora.
 */

import { altaIdempotenteActiva, retencionMs } from "./config.ts";
import { limpiarClaves, recuperarAltasIncompletas } from "./alta.ts";

export { altaIdempotenteActiva } from "./config.ts";
export { initAltaIdempotente } from "./esquema.ts";
export { identidadDelAlta, type Identidad } from "./identidad.ts";
export {
  altaIdempotente, marcarAltaCompletada, usaIdempotencia, pasoDeAltaUnaVez, envioDeAlta, recuperarAltasIncompletas, registrarCompletarAlta,
  type CompletarAlta, type EnvioDeAlta, type PeticionIdempotente, type ResultadoAlta,
} from "./alta.ts";
export { createAltaIdempotenteRouter } from "./router.ts";

let temporizador: NodeJS.Timeout | null = null;
let temporizadorRecuperacion: NodeJS.Timeout | null = null;

/**
 * Con el interruptor encendido: cada minuto termina las altas que quedaron a
 * medias por una caída, y cada hora borra las claves de más de la retención
 * (30 días por defecto). Apagado no arranca nada.
 */
export function startAltaIdempotente(): void {
  if (temporizador || !altaIdempotenteActiva()) return;
  const limpiar = () => limpiarClaves(Date.now(), retencionMs()).catch((e) => console.error("[Alta idempotente] limpieza:", e?.message ?? e));
  const recuperar = () => recuperarAltasIncompletas().catch((e) => console.error("[Alta idempotente] recuperación:", e?.message ?? e));
  void limpiar();
  void recuperar();
  temporizador = setInterval(limpiar, 3_600_000);
  temporizador.unref?.();
  temporizadorRecuperacion = setInterval(recuperar, 60_000);
  temporizadorRecuperacion.unref?.();
}
