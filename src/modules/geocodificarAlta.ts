/**
 * Alta móvil y WhatsApp · el botón «Geocodificar» del alta y de la edición.
 *
 * Antes mandaba el contenido de «Enlace Google Maps» al geocodificador de
 * direcciones tal cual: un enlace corto (`maps.app.goo.gl/…`) escrito a mano
 * se buscaba como si fuera una dirección. Ahora lo lee el MISMO lector que la
 * ubicación pegada (C1) y la captura WhatsApp v2:
 *   · coordenadas o enlace largo con coordenadas → sin red;
 *   · enlace corto → lo expande el servidor (lista blanca de C1);
 *   · una dirección → el geocodificador de siempre.
 * Devuelve siempre la fuente, para enseñarla.
 */

import { geocodeAddress } from "./roadsideAssistanceApi";
import { distanciaM, leerUbicacionPegada, valida } from "./ubicacionPegada";
import { resolverUbicacionPegada, UBICACION_PEGADA } from "./ubicacionPegadaApi";

export type FuenteGeocodificada = "coordenadas" | "dms" | "enlace_maps" | "direccion";

export const NOMBRE_FUENTE: Record<FuenteGeocodificada, string> = {
  coordenadas: "coordenadas escritas",
  dms: "coordenadas en grados",
  enlace_maps: "enlace de Google Maps",
  direccion: "dirección buscada",
};

export type Geocodificada = { lat: number; lng: number; fuente: FuenteGeocodificada };

type Dependencias = {
  geocodificar: (direccion: string) => Promise<{ lat: number; lng: number }>;
  resolver: (texto: string) => Promise<{ lat: number; lng: number }>;
  resolverActivo: boolean;
};

const reales: Dependencias = {
  geocodificar: (d) => geocodeAddress(d),
  resolver: (t) => resolverUbicacionPegada(t),
  resolverActivo: UBICACION_PEGADA,
};

export async function geocodificarAlta(
  enlace: string,
  direccion: string,
  deps: Dependencias = reales,
): Promise<Geocodificada> {
  const texto = enlace.trim();
  if (texto) {
    const leida = leerUbicacionPegada(texto);
    if (leida.tipo === "coordenadas") return { lat: leida.lat, lng: leida.lng, fuente: leida.origen };
    if (leida.tipo === "ambiguo") throw new Error(leida.motivo);
    if (leida.tipo === "enlace") {
      if (!deps.resolverActivo) {
        throw new Error("Es un enlace corto de Google Maps: ábrelo y copia las coordenadas, o escribe la dirección.");
      }
      const r = await deps.resolver(texto);
      return { lat: r.lat, lng: r.lng, fuente: "enlace_maps" };
    }
    // No es un enlace ni unas coordenadas: si no hay dirección, se busca el texto.
    if (!direccion.trim()) {
      const r = await deps.geocodificar(texto);
      return { lat: r.lat, lng: r.lng, fuente: "direccion" };
    }
  }
  if (!direccion.trim()) throw new Error("Indica una dirección o un enlace de Google Maps primero.");
  const r = await deps.geocodificar(direccion.trim());
  return { lat: r.lat, lng: r.lng, fuente: "direccion" };
}

/**
 * ¿Pisaría unas coordenadas que ya hay? A menos de 30 m son las mismas.
 * Quien llama pide confirmación antes de cambiarlas.
 */
export function pisaCoordenadas(latitud: string, longitud: string, nueva: { lat: number; lng: number }): boolean {
  const lat = Number(String(latitud).replace(",", ".")), lng = Number(String(longitud).replace(",", "."));
  if (!String(latitud).trim() || !String(longitud).trim() || !valida({ lat, lng })) return false;
  return distanciaM({ lat, lng }, nueva) > 30;
}
