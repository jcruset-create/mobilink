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
 * Cuánto se guarda una clave. Pasado este tiempo se borra y una petición con
 * esa clave se trataría como nueva: por eso el cliente no reutiliza claves de
 * más de 24 h sin comprobar antes (ver `src/modules/altaSegura.ts`).
 */
export const RETENCION_MS = 48 * 3_600_000;

/** UUID o similar: 16-100 caracteres seguros. Nada que se pueda adivinar ni inyectar. */
const FORMATO_CLAVE = /^[A-Za-z0-9_-]{16,100}$/;

export function claveValida(v: unknown): v is string {
  return typeof v === "string" && FORMATO_CLAVE.test(v);
}
