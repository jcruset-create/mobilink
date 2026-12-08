/**
 * Elige el adapter de un dispositivo. Es el único sitio que sabe que existen
 * RUT241, VPN o RMS: el resto del módulo habla con `AccessDeviceAdapter`.
 *
 *   mock                    → simulador (desarrollo, pruebas, demo)
 *   gateway                 → pasarela del VPS (VPN RMS) → RUT241: lo de producción
 *   direct_http / vpn_http  → RutOS (RUT241 y otros Teltonika con RutOS 7.x)
 *   rms                     → preparado, no implementado
 *
 * Otros controladores (módulos de relés…) serán otro adapter aquí, sin tocar
 * el dominio.
 */

import { GatewayAdapter } from "./gateway.ts";
import { MockAccessDeviceAdapter } from "./mock.ts";
import { RmsAdapter } from "./rms.ts";
import { Rut241Adapter } from "./rutos.ts";
import { ErrorDispositivo, type AccessDeviceAdapter, type DispositivoAcceso } from "./types.ts";

export * from "./types.ts";

const mock = new MockAccessDeviceAdapter();
const rutos = new Rut241Adapter();
const rms = new RmsAdapter();
const pasarela = new GatewayAdapter();

/**
 * Conexión DIRECTA del servidor de Mobilink a un router (`direct_http`,
 * `vpn_http`): apagada salvo que el servidor la active con
 * SS_ACCESS_DIRECT_DEVICES=1. En producción todo va por la pasarela del VPS;
 * así, quien gestione dispositivos en el panel no puede hacer que el servidor
 * (Render) se conecte a la dirección que escriba.
 */
export const conexionDirectaActiva = () => process.env.SS_ACCESS_DIRECT_DEVICES === "1";
const MOTIVO_DIRECTA = "Conexión directa desactivada en este servidor: usa la pasarela del VPS (o SS_ACCESS_DIRECT_DEVICES=1 en desarrollo).";
const directaApagada: AccessDeviceAdapter = {
  testConnection: async () => ({ ok: false, latencyMs: 0, code: "NOT_CONFIGURED", message: MOTIVO_DIRECTA }),
  getStatus: async () => ({ online: false, latencyMs: 0, code: "NOT_CONFIGURED", message: MOTIVO_DIRECTA }),
  activateOutput: async () => ({ ok: false, latencyMs: 0, code: "NOT_CONFIGURED", message: MOTIVO_DIRECTA }),
  syncAuthorizedPhones: async () => ({ ok: false, applied: [], code: "NOT_CONFIGURED", message: MOTIVO_DIRECTA }),
  getAuthorizedPhones: async () => {
    throw new ErrorDispositivo("NOT_CONFIGURED", MOTIVO_DIRECTA);
  },
};

/** Sustituible en pruebas. */
let sustituto: ((d: DispositivoAcceso) => AccessDeviceAdapter | null) | null = null;
export function fijarAdapter(f: typeof sustituto): void {
  sustituto = f;
}

export function adapterDe(d: DispositivoAcceso): AccessDeviceAdapter {
  const s = sustituto?.(d);
  if (s) return s;
  switch (d.connectionType) {
    case "mock":
      return mock;
    case "gateway":
      return pasarela;
    case "direct_http":
    case "vpn_http":
      return conexionDirectaActiva() ? rutos : directaApagada;
    case "rms":
      return rms;
  }
}
