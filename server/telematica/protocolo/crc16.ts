/**
 * CRC-16/IBM (también llamado CRC-16/ARC), el que usa Teltonika en sus
 * paquetes TCP.
 *
 * Polinomio 0x8005 reflejado (0xA001), valor inicial 0, sin XOR final. Se
 * calcula desde el byte del códec hasta el segundo «número de registros»,
 * ambos incluidos, y viaja en los 4 últimos bytes del paquete (los dos altos
 * siempre a cero).
 *
 * Fuente: https://wiki.teltonika-gps.com/view/Codec#CRC-16
 */

const TABLA = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let b = 0; b < 8; b++) c = c & 1 ? (c >>> 1) ^ 0xa001 : c >>> 1;
    t[i] = c;
  }
  return t;
})();

export function crc16Ibm(datos: Uint8Array, desde = 0, hasta = datos.length): number {
  let crc = 0;
  for (let i = desde; i < hasta; i++) crc = (crc >>> 8) ^ TABLA[(crc ^ datos[i]) & 0xff];
  return crc & 0xffff;
}
