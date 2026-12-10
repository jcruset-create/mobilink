/**
 * Captura WhatsApp v2 · guardas para las rutas ANTIGUAS.
 *
 * Las rutas de la captura tradicional de Assist (`/api/whatsapp-capture/
 * sessions/:id/…`) y las de Central Pro (`/whatsapp-capture/:id…`) actúan
 * sobre cualquier id sin comprobar de quién es, porque antes no hacía falta.
 * Una captura v2 cerrada es 'CLOSED' como las demás, así que sin esta guarda
 * se podría reabrir como 'ACTIVE' (y recibiría mensajes de cualquiera),
 * vincular a otra asistencia o aplicarle sugerencias sin comparar.
 *
 * Con la guarda, esas rutas no la ven (404) o la rechazan (409): una captura
 * v2 solo se gestiona por las rutas v2, que comprueban propietario, sistema y
 * ámbito.
 *
 * Funciona aunque se APAGUE el interruptor después de haberlo usado: mira si
 * existe la tabla, no el interruptor, para que las capturas v2 que ya existan
 * sigan protegidas. Si la tabla no existe (la v2 no se ha activado nunca),
 * responde «no» sin consultar nada más: la ruta antigua se comporta como
 * siempre.
 */

import db from "../../db.ts";

let tablaExiste: boolean | null = null;
let comprobadaAtMs = 0;

async function hayTabla(): Promise<boolean> {
  // Si existe, existe para siempre; si no, se vuelve a mirar como mucho cada minuto.
  if (tablaExiste === true) return true;
  if (tablaExiste === false && Date.now() - comprobadaAtMs < 60_000) return false;
  const r = await db.query(`SELECT to_regclass('public.assist_capturas') IS NOT NULL AS hay`);
  tablaExiste = r.rows[0]?.hay === true;
  comprobadaAtMs = Date.now();
  return tablaExiste;
}

/** ¿Esta sesión de captura es de Assist v2? */
export async function esCapturaAssistV2(sesionId: unknown): Promise<boolean> {
  const id = Number(sesionId);
  if (!Number.isInteger(id) || id <= 0) return false;
  if (!(await hayTabla())) return false;
  const r = await db.query(`SELECT 1 FROM assist_capturas WHERE "sesionId" = $1`, [id]);
  return (r.rowCount ?? 0) > 0;
}

/** Para las pruebas. */
export function olvidarTabla(): void {
  tablaExiste = null;
  comprobadaAtMs = 0;
}

export const RESPUESTA_V2 = {
  error: "Esta captura es de la captura WhatsApp v2: se gestiona desde «Nueva asistencia».",
  codigo: "CAPTURA_V2",
} as const;
