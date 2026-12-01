/**
 * Plantillas de contrato: qué versión rige, comparar versiones y revisar los
 * campos del texto. Puro.
 */

import { CAMPOS_CONDICIONES } from "./condiciones.ts";

export type PlantillaResumen = {
  id: string;
  centerId: string | null;
  status: "draft" | "published" | "archived";
  effectiveFrom: string | null; // YYYY-MM-DD
};

/**
 * La plantilla que rige un día en un centro: la PUBLICADA con la fecha de
 * entrada en vigor más reciente que ya haya llegado. Si el centro tiene
 * alguna en vigor, gana a las de la empresa. null: no hay ninguna (se usa el
 * texto de la configuración, como antes de las plantillas).
 */
export function plantillaVigente<T extends PlantillaResumen>(lista: T[], centerId: string | null, dia: string): T | null {
  const vigentes = lista.filter((p) => p.status === "published" && p.effectiveFrom != null && p.effectiveFrom <= dia);
  const mejor = (xs: T[]) => xs.sort((a, b) => (a.effectiveFrom! < b.effectiveFrom! ? 1 : -1))[0] ?? null;
  return (centerId ? mejor(vigentes.filter((p) => p.centerId === centerId)) : null) ?? mejor(vigentes.filter((p) => p.centerId === null));
}

/** Los {{campos}} del texto que no existen (una errata dejaría el campo sin rellenar). */
export function camposDesconocidos(texto: string): string[] {
  const vistos = new Set<string>();
  for (const m of texto.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)) {
    const n = m[1].toLowerCase();
    if (!(n in CAMPOS_CONDICIONES)) vistos.add(m[1]);
  }
  return [...vistos];
}

export type LineaDiff = { tipo: "igual" | "quitada" | "nueva"; texto: string };

/** Diferencias línea a línea entre dos versiones (subsecuencia común más larga). */
export function diffLineas(antes: string, despues: string): LineaDiff[] {
  const a = antes.split(/\r?\n/);
  const b = despues.split(/\r?\n/);
  // Tabla de longitudes de la subsecuencia común; los textos de un contrato
  // son de cientos de líneas como mucho.
  const m = a.length;
  const n = b.length;
  const t: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const out: LineaDiff[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ tipo: "igual", texto: a[i] });
      i++;
      j++;
    } else if (t[i + 1][j] >= t[i][j + 1]) out.push({ tipo: "quitada", texto: a[i++] });
    else out.push({ tipo: "nueva", texto: b[j++] });
  }
  while (i < m) out.push({ tipo: "quitada", texto: a[i++] });
  while (j < n) out.push({ tipo: "nueva", texto: b[j++] });
  return out;
}
