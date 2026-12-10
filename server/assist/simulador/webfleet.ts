/**
 * Alta móvil y WhatsApp · Webfleet SIMULADO para el piloto en STAGING.
 *
 * Staging no tiene credenciales de Webfleet (y el bloqueo de salidas cortaría
 * cualquier llamada). Para probar el alta completa —elegir furgoneta, verla en
 * el mapa, la ocupación y el «En camino»— el simulador contesta lo que
 * contestaría `showObjectReportExtern` para las furgonetas de pruebas que
 * tienen un identificador ficticio `SIM-…` (ver la semilla).
 *
 * Solo se usa en los DOS puntos de Assist (`/api/webfleet/vehicles` y la
 * posición de una furgoneta). Las rutas de TyreControl no lo ven: siguen
 * yendo a Webfleet (y en staging, sin credenciales, no van a ninguna parte).
 *
 * Activo solo con `simuladorPermitido()` y `WEBFLEET_SIMULADO=1`. Nunca toca
 * Webfleet real: ni lee ni escribe vehículos, posiciones, conductores ni
 * asignaciones de verdad.
 */

import db from "../../db.ts";
import { simuladorPermitido } from "./index.ts";

type Env = Record<string, string | undefined>;

export function webfleetSimuladoActivo(env: Env = process.env): boolean {
  return simuladorPermitido(env) && env.WEBFLEET_SIMULADO === "1";
}

/** Base de cada furgoneta simulada (polígonos ficticios de Tarragona). */
const BASES: [number, number][] = [
  [41.1189, 1.2445],
  [41.1430, 1.1690],
  [41.0870, 1.1300],
];

type Fila = { webfleetVehicleId: string; name: string; plate: string | null; lat: number | null; lng: number | null; status: string | null; updatedAtMs: string | null };

/**
 * Posición de una furgoneta simulada. En el taller, parada en su base. Con una
 * asistencia en camino, avanza en línea recta hacia el punto en 20 minutos
 * desde que cambió de estado; en el punto o reparando, parada allí.
 */
export function posicionSimulada(i: number, f: Pick<Fila, "lat" | "lng" | "status" | "updatedAtMs">, ahoraMs = Date.now()) {
  const [blat, blng] = BASES[i % BASES.length];
  const destino = f.lat != null && f.lng != null ? [Number(f.lat), Number(f.lng)] : null;
  if (destino && f.status === "en_camino") {
    const t = Math.min(1, Math.max(0, (ahoraMs - Number(f.updatedAtMs ?? ahoraMs)) / (20 * 60_000)));
    return { lat: blat + (destino[0] - blat) * t, lng: blng + (destino[1] - blng) * t, speed: t < 1 ? 62 : 0 };
  }
  if (destino && (f.status === "en_punto" || f.status === "inicio_reparacion")) return { lat: destino[0], lng: destino[1], speed: 0 };
  return { lat: blat, lng: blng, speed: 0 };
}

/** Lo que contestaría Webfleet (`showObjectReportExtern`), como Response, para no tocar el código que lo lee. */
export async function respuestaWebfleetSimulada(objectno?: string, ahoraMs = Date.now()): Promise<Response> {
  const r = await db.query<Fila>(`
    SELECT rv."webfleetVehicleId", rv.name, rv.plate, a.latitude AS lat, a.longitude AS lng, a.status, a."updatedAtMs"
      FROM roadside_vehicles rv
      LEFT JOIN LATERAL (
        SELECT ra.latitude, ra.longitude, ra.status, ra."updatedAtMs" FROM roadside_assistances ra
         WHERE ra."assignedVehicleName" = rv.name AND ra.status IN ('asignada','en_camino','en_punto','inicio_reparacion')
         ORDER BY ra."createdAtMs" DESC LIMIT 1
      ) a ON true
     WHERE rv."webfleetVehicleId" LIKE 'SIM-%'
     ORDER BY rv."webfleetVehicleId"`);
  const objetos = r.rows
    .map((f, i) => {
      const p = posicionSimulada(i, f, ahoraMs);
      return {
        objectno: f.webfleetVehicleId,
        objectname: `${f.name} (simulada)`,
        latitude_mdeg: Math.round(p.lat * 1_000_000),
        longitude_mdeg: Math.round(p.lng * 1_000_000),
        postext_short: "Posición SIMULADA (staging)",
        pos_time: new Date(ahoraMs).toISOString(),
        speed: p.speed,
        speed_kmh: p.speed,
      };
    })
    .filter((o) => !objectno || o.objectno === objectno);
  return new Response(JSON.stringify(objetos), { status: 200, headers: { "content-type": "application/json" } });
}
