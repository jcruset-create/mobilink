/**
 * Las dos líneas del mapa de seguimiento:
 *
 *  · la RUTA que le falta a la furgoneta, por carretera, en azul: la da Google
 *    en la misma consulta que calcula la ETA (`routes.polyline`), codificada
 *    en el formato «encoded polyline»;
 *  · el RECORRIDO hecho desde que salió del taller, en gris punteado: las
 *    posiciones de Webfleet o de la tablet.
 *
 * Aquí solo las cuentas: decodificar el trazado de Google y aligerar una
 * lista de puntos para que el mapa (y la respuesta) no carguen miles.
 */

export type Punto = [number, number]; // [lat, lng]

/**
 * Decodifica una «encoded polyline» de Google (precisión 1e5).
 * https://developers.google.com/maps/documentation/utilities/polylinealgorithm
 * Si viene rota, devuelve lo que haya podido leer hasta ahí.
 */
export function decodificarPolyline(codificada: string | null | undefined): Punto[] {
  const s = String(codificada ?? "");
  const puntos: Punto[] = [];
  let i = 0;
  let lat = 0;
  let lng = 0;
  const leer = (): number | null => {
    let resultado = 0;
    let desplazamiento = 0;
    let b: number;
    do {
      if (i >= s.length) return null;
      b = s.charCodeAt(i++) - 63;
      resultado |= (b & 0x1f) << desplazamiento;
      desplazamiento += 5;
    } while (b >= 0x20);
    return resultado & 1 ? ~(resultado >> 1) : resultado >> 1;
  };
  while (i < s.length) {
    const dLat = leer();
    const dLng = leer();
    if (dLat == null || dLng == null) break;
    lat += dLat;
    lng += dLng;
    puntos.push([lat / 1e5, lng / 1e5]);
  }
  return puntos;
}

/**
 * Como mucho `max` puntos, repartidos a lo largo, conservando siempre el
 * primero y el último (de dónde sale y dónde está ahora).
 */
export function reducirPuntos(puntos: Punto[], max = 400): Punto[] {
  const validos = puntos.filter(
    (p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && !(p[0] === 0 && p[1] === 0)
  );
  if (validos.length <= max) return validos;
  const paso = (validos.length - 1) / (max - 1);
  const salida: Punto[] = [];
  for (let k = 0; k < max; k++) salida.push(validos[Math.round(k * paso)]);
  return salida;
}
