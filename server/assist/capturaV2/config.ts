/**
 * Captura WhatsApp v2 (Alta móvil y WhatsApp · C3a) · configuración.
 *
 * APAGADA POR DEFECTO. Solo con `ASSIST_CAPTURA_V2=1` se crean las tablas, se
 * montan las rutas, arrancan los procesos y el webhook mira la regla v2.
 * Apagada, el webhook, la captura tradicional de Assist y la de Central Pro
 * hacen exactamente lo de siempre.
 *
 * Todos los plazos son configurables; los valores por defecto son los que se
 * aprobaron (72 h de borrador, 30 días de conservación, 10 min de margen).
 */

type Env = Record<string, string | undefined>;

export function capturaV2Activa(env: Env = process.env): boolean {
  return String(env.ASSIST_CAPTURA_V2 ?? "").trim() === "1";
}

function numero(v: string | undefined, porDefecto: number, minimo: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= minimo ? n : porDefecto;
}

/** Un borrador sin tocar caduca a las 72 h (`ASSIST_BORRADOR_CADUCIDAD_H`, mínimo 1). */
export function caducidadBorradorMs(env: Env = process.env): number {
  return numero(env.ASSIST_BORRADOR_CADUCIDAD_H, 72, 1) * 3_600_000;
}

/**
 * Conservación PROVISIONAL de lo que no ha llegado a un expediente: borradores
 * caducados o descartados y capturas sin vincular (`ASSIST_CAPTURA_RETENCION_DIAS`,
 * 30 por defecto, mínimo 1). Lo que ya está en una asistencia no se purga aquí.
 */
export function conservacionMs(env: Env = process.env): number {
  return numero(env.ASSIST_CAPTURA_RETENCION_DIAS, 30, 1) * 86_400_000;
}

/**
 * Margen de protección tras cerrar, pausar o cambiar de captura
 * (`ASSIST_CAPTURA_MARGEN_MIN`, 10 por defecto). Un mensaje de ese teléfono
 * que llega dentro del margen no se asigna solo: queda «sin asignar».
 */
export function margenMs(env: Env = process.env): number {
  return numero(env.ASSIST_CAPTURA_MARGEN_MIN, 10, 0) * 60_000;
}

/** Una captura sin mensajes se pausa sola a los 30 min (`ASSIST_CAPTURA_INACTIVIDAD_MIN`). */
export function inactividadMs(env: Env = process.env): number {
  return numero(env.ASSIST_CAPTURA_INACTIVIDAD_MIN, 30, 1) * 60_000;
}

/** Vigencia del código de verificación de un teléfono de reenvío. */
export const CODIGO_VIGENCIA_MS = 15 * 60_000;
/** Intentos fallidos antes de anular el código. */
export const CODIGO_MAX_INTENTOS = 5;
/** Intentos de archivado antes de marcarlo «con errores» (sigue reintentable a mano). */
export const ARCHIVADO_MAX_INTENTOS = 10;

/**
 * Teléfono en E.164 (`+34600111222`). Acepta `whatsapp:+34…`, espacios,
 * guiones y el 00 internacional; un número español de 9 cifras recibe el +34.
 * Devuelve null si no parece un teléfono.
 */
export function normalizarTelefono(v: unknown): string | null {
  let s = String(v ?? "").trim().replace(/^whatsapp:/i, "").replace(/[\s\-().]/g, "");
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  if (/^[6789]\d{8}$/.test(s)) s = `+34${s}`;
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

/** Para logs y respuestas a terceros: nunca el teléfono completo. */
export function enmascararTelefono(t: string | null | undefined): string {
  const s = String(t ?? "");
  return s.length > 4 ? `${"•".repeat(Math.max(0, s.length - 4))}${s.slice(-4)}` : "••••";
}
