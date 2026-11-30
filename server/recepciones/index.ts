/**
 * Punto de entrada del módulo Recepciones.
 *
 * Misma forma que `server/therefore/index.ts`: init del esquema y montaje del
 * router, para que `server/index.ts` sólo tenga que llamar a dos funciones.
 *
 * ── Qué es este módulo ──────────────────────────────────────────────────────
 *
 * El control de la RECEPCIÓN FÍSICA de mercancía de proveedores: qué se pidió,
 * qué expidió el proveedor, qué llegó al muelle, quién lo contó y cuándo, con
 * qué resultado, y el albarán recepcionado (el original del proveedor más la
 * hoja del sello) que queda como justificante.
 *
 * NO gestiona existencias. No escribe en `movimientos_stock` ni conoce el
 * saldo de nada: la entrada del albarán en GENES la hace una persona después,
 * a mano, con el papel que sale de aquí.
 */

import { RUTA_ESTADO_AVISO, createEstadoAvisoRouter } from "./routerEstadoAviso.ts";
import { respaldoPorSms } from "./service.ts";
import type { Express } from "express";
import { initRecepciones } from "./schema.ts";
import { createRecepcionesRouter } from "./router.ts";
import { startRecepcionesBuzon, stopRecepcionesBuzon } from "./buzon.ts";

export { initRecepciones, startRecepcionesBuzon, stopRecepcionesBuzon };

export function mountRecepciones(app: Express): void {
  // El estado de entrega de los avisos: lo llama Twilio, sin sesión pero con
  // firma. Fuera de /api/recepciones para no pasar por su autenticación.
  app.use(RUTA_ESTADO_AVISO, createEstadoAvisoRouter(respaldoPorSms));
  app.use("/api/recepciones", createRecepcionesRouter());
  console.log("Módulo Recepciones: API montada en /api/recepciones");
}
