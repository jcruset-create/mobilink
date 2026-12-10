/**
 * Avisos de WhatsApp de Mobilink Assist (outbox).
 *
 * Diseño, estados, pruebas y reversión: `docs/alta-movil-whatsapp/plan-tecnico.md`
 * (Fase A1). Apagado por defecto: sin `ASSIST_WHATSAPP_MODO`, todo sigue como
 * antes de existir este módulo.
 */

export { modoNotificaciones, outboxActivo } from "./config.ts";
export { initNotificacionesAssist } from "./esquema.ts";
export {
  altaConSeguimiento, altaLlevaSeguimiento, cambiarEstadoConAviso, encolarAvisoEstado, encolarSeguimientoDeAlta,
  encolarSeguimientoManual, type OpcionesSeguimientoAlta, type ResumenAviso,
} from "./avisos.ts";
export { procesarAhora } from "./worker.ts";
export { procesarCallbackAviso } from "./callback.ts";
export { createAvisosAssistRouter } from "./router.ts";
export { startAvisosAssist } from "./worker.ts";
