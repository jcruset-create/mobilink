/**
 * Litros por hora al ralentí y precio del gasóleo: se cambian en la pantalla
 * y se recuerdan en este navegador (no son datos de la empresa). Las usan las
 * pestañas «Ralentí» y «Resumen» de «Por dónde ruedan», con el mismo valor.
 */

const CLAVES = { litrosHora: "tc.ralenti.litrosHora", precio: "tc.gasoleo.precioLitro" } as const;
type Preferencia = keyof typeof CLAVES;
const RANGO: Record<Preferencia, [number, number]> = { litrosHora: [0.1, 20], precio: [0.1, 10] };

export function leerPreferencia(p: Preferencia, defecto: number): number {
  try {
    const v = Number(localStorage.getItem(CLAVES[p]));
    return v >= RANGO[p][0] && v <= RANGO[p][1] ? v : defecto;
  } catch {
    return defecto;
  }
}

/** Guarda si el valor tiene sentido; devuelve si lo era. */
export function guardarPreferencia(p: Preferencia, v: number): boolean {
  if (!(v >= RANGO[p][0] && v <= RANGO[p][1])) return false;
  try { localStorage.setItem(CLAVES[p], String(v)); } catch { /* sin almacenamiento: vale para esta visita */ }
  return true;
}
