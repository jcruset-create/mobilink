/**
 * Fase 2 · Lectura del plano REAL de ruedas de un vehículo de TyreControl.
 *
 * La usan el plano del panel y del técnico (`routerRuedas.ts`) y las
 * operaciones de ruedas (unidad 1), que comprueban en el servidor que la
 * posición existe en ESTE vehículo y fijan el testigo de montaje leyendo TC.
 * Solo lee; no escribe nada ni en Assist ni en TC.
 */

import { planoTc } from "../otf/neumaticosTcServicio.ts";
import { supabase } from "../supabase.ts";
import { estadoDeVehiculo } from "./estadoVehiculo.ts";
import { fusionarPlano, type PlanoRuedas } from "./ruedas.ts";
import type { VehiculoTc } from "./types.ts";
import { cargarVehiculo } from "./vehiculos.ts";

/**
 * El plano de un vehículo de TC. `conGoma = false` lee solo la geometría (tipo
 * y posiciones), sin montajes ni revisiones: es lo que se usa cuando quien mira
 * no puede ver los datos de esa empresa.
 *
 * `veh` null = el vehículo no existe en TC. `plano` null = existe pero no
 * tiene tipo (o el tipo no tiene posiciones ni configuración).
 */
export async function leerPlanoVehiculo(tcVehiculoId: string, conGoma: boolean):
  Promise<{ veh: VehiculoTc | null; plano: PlanoRuedas | null }> {
  const veh = await cargarVehiculo(tcVehiculoId);
  if (!veh) return { veh: null, plano: null };
  if (!veh.tipoVehiculoId) return { veh, plano: null };
  const fila = (await supabase.from("tc_vehiculos").select("config_ejes_id").eq("id", tcVehiculoId).maybeSingle()).data as
    { config_ejes_id?: string | null } | null;
  const [plano, estado] = await Promise.all([
    planoTc(veh.tipoVehiculoId, { configEjesId: fila?.config_ejes_id ?? null }),
    conGoma ? estadoDeVehiculo(veh) : Promise.resolve(null),
  ]);
  return { veh, plano: fusionarPlano(plano, estado) };
}
