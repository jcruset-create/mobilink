/**
 * Trabajos programados de Self Storage.
 *
 * Las tareas críticas no dependen de que alguien tenga el panel abierto: las
 * ejecuta el servidor cada pocos minutos. Producción irá en un servicio de
 * Render que no se duerme (decisión confirmada); en el plan gratuito, al
 * despertar se ponen al día solas porque cada trabajo procesa todo lo vencido.
 *
 * Cada trabajo coge un arrendamiento propio en `self_storage_job_leases`
 * (`arrendamiento.ts`): si otra instancia ya lo está ejecutando, ésta se lo
 * salta (no espera); si la que lo tenía murió a mitad, caduca solo. Antes era
 * un cerrojo consultivo de sesión, que detrás del pooler de Supabase en modo
 * transacción no excluía y se quedaba huérfano (ver `arrendamiento.ts`).
 * Todos son idempotentes: ejecutarlos dos veces no duplica facturas, avisos ni
 * bloqueos.
 *
 * SELF_STORAGE_JOBS=0 los desactiva (pruebas, entornos de desarrollo).
 */

import { pool } from "../shared/db.ts";
import { conArrendamiento } from "./arrendamiento.ts";
import { facturarPeriodosManuales } from "../modules/facturas/service.ts";
import { ejecutarImpagos, marcarVencidas } from "../modules/impagos/service.ts";
import { enviarPendientes } from "../modules/notificaciones/service.ts";

export const TRABAJOS = ["facturacion", "vencimientos", "impagos", "notificaciones", "stripe_reintentos", "accesos", "llamadas_retencion"] as const;
export type Trabajo = (typeof TRABAJOS)[number];

async function cuerpo(t: Trabajo): Promise<unknown> {
  switch (t) {
    case "facturacion":
      return facturarPeriodosManuales();
    case "vencimientos":
    {
      const { marcarPendientesDeDevolucion } = await import("../modules/bajas/service.ts");
      return { vencidas: await marcarVencidas(), pendientesDeDevolucion: await marcarPendientesDeDevolucion() };
    }
    case "impagos":
      return ejecutarImpagos();
    case "notificaciones":
      return enviarPendientes();
    case "accesos": {
      const { trabajoAccesos } = await import("../modules/accesos/sincronizacion.ts");
      return trabajoAccesos();
    }
    case "llamadas_retencion": {
      const { purgarTranscripciones } = await import("../modules/callcenter/retencion.ts");
      return purgarTranscripciones();
    }
    case "stripe_reintentos": {
      const { reintentarFallidos } = await import("../integrations/stripe/webhook.ts");
      return { reprocesados: await reintentarFallidos() };
    }
  }
}

export async function ejecutarTrabajo(t: Trabajo): Promise<{ trabajo: Trabajo; ejecutado: boolean; resultado?: unknown }> {
  const r = await conArrendamiento(pool, t, () => cuerpo(t));
  return r.ejecutado ? { trabajo: t, ejecutado: true, resultado: r.resultado } : { trabajo: t, ejecutado: false };
}

let temporizador: NodeJS.Timeout | null = null;

export function startSelfStorageJobs(intervaloMs = 5 * 60_000): void {
  if (process.env.SELF_STORAGE_JOBS === "0" || temporizador) return;
  const vuelta = async () => {
    // En este orden: lo que se factura hoy, lo que vence, el impago que avanza
    // y, al final, los avisos que todo lo anterior haya dejado en la bandeja.
    // `accesos` después de `impagos`: una suspensión de hoy llega al dispositivo en la misma vuelta.
    for (const t of ["facturacion", "vencimientos", "impagos", "accesos", "stripe_reintentos", "notificaciones", "llamadas_retencion"] as Trabajo[]) {
      try {
        await ejecutarTrabajo(t);
      } catch (e) {
        console.error(`[Self Storage] el trabajo ${t} falló:`, e);
      }
    }
  };
  temporizador = setInterval(() => void vuelta(), intervaloMs);
  temporizador.unref?.();
  setTimeout(() => void vuelta(), 30_000).unref?.();
  console.log("Self Storage: trabajos programados en marcha");
}

export function stopSelfStorageJobs(): void {
  if (temporizador) clearInterval(temporizador);
  temporizador = null;
}
