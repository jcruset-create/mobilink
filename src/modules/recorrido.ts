/**
 * Lo que necesita el mapa del recorrido de una furgoneta (RecorridoFurgonetaPage)
 * a partir de lo que devuelve `/api/webfleet/vehicle/:objectno/recorrido`.
 * Sin React ni Leaflet: se prueba aparte.
 */

export type MovimientoRecorrido = {
  n: number;
  salidaMs: number; salidaLugar: string; salidaLat: number; salidaLng: number; salidaConocida: boolean;
  llegadaMs: number; llegadaLugar: string; llegadaLat: number; llegadaLng: number; llegadaConocida: boolean;
  viajeSec: number; conduccionSec: number; km: number; paradasCortas: number;
  velMaxKmh: number | null; paradoSec: number | null;
};

export type RespuestaRecorrido = {
  objectno: string;
  matricula: string | null;
  nombre: string | null;
  desdeMs: number;
  hastaMs: number;
  minParadaSec: number;
  resumen: {
    km: number; conduccionSec: number; paradoSec: number; movimientos: number;
    primeraSalidaMs: number | null; ultimaLlegadaMs: number | null;
    velMaxKmh: number | null; conductor: string | null;
  };
  movimientos: MovimientoRecorrido[];
  track: [number, number][];
};

/** Un punto de la lista y del mapa: la salida del día (n = 0) y cada llegada. */
export type Parada = {
  n: number;
  lugar: string;
  conocido: boolean;
  lat: number;
  lng: number;
  llegaMs: number | null;
  saleMs: number | null;
  /** null en el último punto: el periodo se acaba con la furgoneta allí. */
  paradoSec: number | null;
  /** El trayecto que trajo hasta aquí. */
  viaje: { sec: number; km: number; paradasCortas: number } | null;
  ultima: boolean;
};

export function paradasDeMovimientos(movs: MovimientoRecorrido[]): Parada[] {
  if (movs.length === 0) return [];
  const primero = movs[0];
  const out: Parada[] = [{
    n: 0, lugar: primero.salidaLugar, conocido: primero.salidaConocida,
    lat: primero.salidaLat, lng: primero.salidaLng,
    llegaMs: null, saleMs: primero.salidaMs, paradoSec: null, viaje: null, ultima: false,
  }];
  movs.forEach((m, i) => {
    const siguiente = movs[i + 1];
    out.push({
      n: m.n, lugar: m.llegadaLugar, conocido: m.llegadaConocida,
      lat: m.llegadaLat, lng: m.llegadaLng,
      llegaMs: m.llegadaMs, saleMs: siguiente ? siguiente.salidaMs : null,
      paradoSec: m.paradoSec,
      viaje: { sec: m.viajeSec, km: m.km, paradasCortas: m.paradasCortas },
      ultima: !siguiente,
    });
  });
  return out;
}

/** «Calle del Coure, 43006 Tarragona» → título «Calle del Coure» y detalle «43006 Tarragona». */
export function partirLugar(lugar: string): { titulo: string; detalle: string } {
  const i = lugar.indexOf(",");
  if (i < 0) return { titulo: lugar, detalle: "" };
  return { titulo: lugar.slice(0, i).trim(), detalle: lugar.slice(i + 1).trim() };
}

export function duracion(sec: number): string {
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

export function hora(ms: number): string {
  return new Date(ms).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" });
}

export function km(v: number): string {
  return `${v.toLocaleString("es-ES", { maximumFractionDigits: 1, minimumFractionDigits: v < 10 ? 1 : 0 })} km`;
}

const coord = (v: number) => v.toFixed(6);

/** Street View de Google Maps en ese punto, en otra pestaña. No hace falta clave. */
export function urlStreetView(lat: number, lng: number): string {
  return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${coord(lat)},${coord(lng)}`;
}

export function urlGoogleMaps(lat: number, lng: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${coord(lat)},${coord(lng)}`;
}

/**
 * Street View dentro de la página (Maps Embed API). Solo con clave: si no la
 * hay, null y la página abre Street View en otra pestaña.
 */
export function urlStreetViewIncrustado(lat: number, lng: number, clave: string | undefined): string | null {
  if (!clave) return null;
  return `https://www.google.com/maps/embed/v1/streetview?key=${encodeURIComponent(clave)}` +
    `&location=${coord(lat)},${coord(lng)}&fov=90&language=es&region=ES`;
}

/** Del día «2026-12-10» al rango de ese día en hora local, como hace /flota. */
export function rangoDelDia(fecha: string): { from: number; to: number } {
  const from = new Date(`${fecha}T00:00:00`).getTime();
  return { from, to: from + 24 * 60 * 60 * 1000 - 1 };
}

export function moverDia(fecha: string, dias: number): string {
  const d = new Date(`${fecha}T12:00:00`);
  d.setDate(d.getDate() + dias);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
