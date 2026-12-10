/**
 * Captura WhatsApp v2 de Assist (Alta móvil y WhatsApp · C3a).
 *
 * Apagada por defecto: sin `ASSIST_CAPTURA_V2=1` no se crea ninguna tabla, no
 * se amplía el CHECK, no arranca ningún proceso, las rutas contestan 404 y el
 * webhook sigue exactamente igual que antes. La captura de siempre no cambia.
 *
 * Ver docs/alta-movil-whatsapp/c3a-arquitectura.md.
 */

import { caducarBorradores, purgarBorradores, resolverEnviando } from "./borradores.ts";
import { pausarInactivas } from "./capturas.ts";
import { capturaV2Activa, inactividadMs } from "./config.ts";
import { dependencias } from "./dependencias.ts";
import { capturaV2Lista, reconciliarEntradas } from "./entrada.ts";
import { archivarPendientes } from "./vinculo.ts";
import { motivo } from "./filas.ts";

export { capturaV2Activa } from "./config.ts";
export { initCapturaV2, ampliarEstadoV2 } from "./esquema.ts";
export { marcarEsquemaListo, capturaV2Lista, procesarEntradaV2 } from "./entrada.ts";
export { esCapturaAssistV2, RESPUESTA_V2 } from "./guardas.ts";
export { registrarDependencias } from "./dependencias.ts";
export { borradorIdValido, ErrorVinculo, vincularEnAlta } from "./vinculo.ts";
export { createCapturaV2Router } from "./router.ts";

let temporizador: NodeJS.Timeout | null = null;
let temporizadorPurga: NodeJS.Timeout | null = null;
let enMarcha = false;

/** Una vuelta de todo lo periódico. Cada paso por separado: el fallo de uno no para al resto. */
export async function vueltaCapturaV2(ahoraMs = Date.now()): Promise<void> {
  const pasos: [string, () => Promise<unknown>][] = [
    ["reconciliar", () => reconciliarEntradas(ahoraMs)],
    ["archivar", () => archivarPendientes(ahoraMs)],
    ["resolver enviando", () => resolverEnviando(ahoraMs)],
    ["caducar", () => caducarBorradores(ahoraMs)],
    ["pausar inactivas", () => pausarInactivas(inactividadMs(), ahoraMs)],
  ];
  for (const [nombre, paso] of pasos) {
    try {
      await paso();
    } catch (e) {
      console.error(`[Captura v2] ${nombre}:`, motivo(e));
    }
  }
}

/** Con el interruptor encendido y el esquema listo: cada minuto, la vuelta; cada hora, la purga. */
export function startCapturaV2(): void {
  if (temporizador || !capturaV2Activa() || !capturaV2Lista()) return;
  const vuelta = async () => {
    if (enMarcha) return; // una vuelta lenta no se solapa con la siguiente
    enMarcha = true;
    try { await vueltaCapturaV2(); } finally { enMarcha = false; }
  };
  const purgar = () => purgarBorradores((urls) => dependencias().borrarAdjuntos(urls))
    .catch((e) => console.error("[Captura v2] purga:", motivo(e)));
  temporizador = setInterval(() => void vuelta(), 60_000);
  temporizador.unref?.();
  temporizadorPurga = setInterval(purgar, 3_600_000);
  temporizadorPurga.unref?.();
  void vuelta();
}
