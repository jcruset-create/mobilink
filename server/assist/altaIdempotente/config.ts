/**
 * Alta idempotente de Assist · configuración.
 *
 * APAGADO POR DEFECTO. Solo con `ASSIST_ALTA_IDEMPOTENTE=1` se crea la tabla,
 * se lee la cabecera `Idempotency-Key` y se sirve la recuperación por clave.
 * Apagado, el alta es exactamente la de antes: la cabecera se ignora.
 */

type Env = Record<string, string | undefined>;

export function altaIdempotenteActiva(env: Env = process.env): boolean {
  return String(env.ASSIST_ALTA_IDEMPOTENTE ?? "").trim() === "1";
}

/**
 * Cuánto se guarda una clave: 30 días por defecto, configurable con
 * `ASSIST_ALTA_IDEMPOTENTE_RETENCION_DIAS` (mínimo 2). Mientras se guarda, la
 * consulta por clave es fiable: «no consta» quiere decir que no se creó. El
 * navegador nunca descarta solo un alta incierta; pasado este plazo pide
 * confirmación antes de crearla (ver `src/modules/altaSegura.ts`).
 */
export function retencionMs(env: Env = process.env): number {
  const dias = Number(env.ASSIST_ALTA_IDEMPOTENTE_RETENCION_DIAS);
  return (Number.isFinite(dias) && dias >= 2 ? dias : 30) * 86_400_000;
}

/** Un alta sin marcar como completada pasado este tiempo se da por interrumpida. */
export const INCOMPLETA_TRAS_MS = 2 * 60_000;

/** UUID o similar: 16-100 caracteres seguros. Nada que se pueda adivinar ni inyectar. */
const FORMATO_CLAVE = /^[A-Za-z0-9_-]{16,100}$/;

export function claveValida(v: unknown): v is string {
  return typeof v === "string" && FORMATO_CLAVE.test(v);
}
