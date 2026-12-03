// La llanta del vehículo, por pasos: tipo (hierro / aluminio) → tapacubo (solo
// hierro) → medida → centrada o desplazada (solo la 11.75x22.5) → agujeros.
//
// Cada combinación es una fila de `tc_tipos_llanta`; la ficha guarda su id.
// La fila la busca o la crea la base (`tc_llanta_por_pasos`), con estas mismas
// reglas: no se teclean llantas a mano.

export type MaterialLlanta = "hierro" | "aluminio";
export type CentradoLlanta = "centrada" | "desplazada";

export const MATERIALES_LLANTA: MaterialLlanta[] = ["hierro", "aluminio"];
export const MEDIDAS_LLANTA = ["8.25x22.5", "9.00x22.5", "11.75x22.5"] as const;
export const AGUJEROS_LLANTA = [10, 8, 6, 5, 4] as const;
/** La única medida en la que se pregunta centrada o desplazada. */
export const MEDIDA_CON_OFFSET = "11.75x22.5";

export interface PasosLlanta {
  material: MaterialLlanta | null;
  tapacubo: boolean | null;
  medida: string | null;
  centrado: CentradoLlanta | null;
  agujeros: number | null;
}

export const PASOS_VACIOS: PasosLlanta = { material: null, tapacubo: null, medida: null, centrado: null, agujeros: null };

/** «11.75X22.5», «11,75 x 22.5» → «11.75x22.5». */
export function normalizarMedidaLlanta(m: string | null | undefined): string | null {
  if (!m) return null;
  const s = m.toLowerCase().replace(/\s+/g, "").replace(/,/g, ".");
  return s || null;
}

export function normalizarMaterial(m: string | null | undefined): MaterialLlanta | null {
  const s = (m ?? "").trim().toLowerCase();
  if (s === "hierro" || s === "acero") return "hierro";
  if (s === "aluminio") return "aluminio";
  return null;
}

export const pideTapacubo = (p: Pick<PasosLlanta, "material">) => p.material === "hierro";
export const pideCentrado = (p: Pick<PasosLlanta, "medida">) => normalizarMedidaLlanta(p.medida) === MEDIDA_CON_OFFSET;

/** Los pasos de una llanta ya guardada (null en lo que no se sepa). */
export function pasosDeLlanta(l: { material?: string | null; medida?: string | null; tapacubo?: boolean | null; centrado?: string | null; agujeros?: number | null } | null | undefined): PasosLlanta {
  if (!l) return { ...PASOS_VACIOS };
  const material = normalizarMaterial(l.material);
  const medida = normalizarMedidaLlanta(l.medida);
  return {
    material,
    // En hierro, «sin tapacubo» es lo que dejaba el catálogo viejo por defecto: vale.
    tapacubo: material === "hierro" ? !!l.tapacubo : null,
    medida,
    centrado: medida === MEDIDA_CON_OFFSET && (l.centrado === "centrada" || l.centrado === "desplazada") ? l.centrado : null,
    agujeros: l.agujeros ?? null,
  };
}

/** Lo que le falta para ser una llanta completa. Vacío = completa. */
export function faltaEnLlanta(p: PasosLlanta): string[] {
  const f: string[] = [];
  if (!p.material) f.push("hierro o aluminio");
  if (pideTapacubo(p) && p.tapacubo == null) f.push("con o sin tapacubo");
  if (!p.medida) f.push("la medida");
  if (pideCentrado(p) && !p.centrado) f.push("centrada o desplazada");
  if (p.agujeros == null) f.push("los agujeros");
  return f;
}

/** Al cambiar un paso se limpian los que dejan de tener sentido. */
export function cambiarPaso(p: PasosLlanta, cambio: Partial<PasosLlanta>): PasosLlanta {
  const n = { ...p, ...cambio };
  if (!pideTapacubo(n)) n.tapacubo = null;
  if (!pideCentrado(n)) n.centrado = null;
  return n;
}

/** «Hierro · con tapacubo · 11.75x22.5 · desplazada · 10 aguj.» */
export function etiquetaLlanta(p: PasosLlanta, medidaOriginal?: string | null): string {
  const partes: string[] = [];
  if (p.material) partes.push(p.material === "hierro" ? "Hierro" : "Aluminio");
  if (p.material === "hierro" && p.tapacubo != null) partes.push(p.tapacubo ? "con tapacubo" : "sin tapacubo");
  const medida = p.medida ?? normalizarMedidaLlanta(medidaOriginal);
  if (medida) partes.push(medida);
  if (p.centrado) partes.push(p.centrado);
  if (p.agujeros) partes.push(`${p.agujeros} aguj.`);
  return partes.join(" · ") || "—";
}

/** La fila del catálogo que es exactamente esta combinación (o null). */
export function buscarCombinacion<T extends { id: string; material: string; medida: string; tapacubo?: boolean | null; centrado?: string | null; agujeros?: number | null }>(
  lista: T[], p: PasosLlanta,
): T | null {
  return lista.find((l) => {
    const q = pasosDeLlanta(l);
    return q.material === p.material && q.medida === p.medida && (q.tapacubo ?? null) === (p.tapacubo ?? null)
      && (q.centrado ?? null) === (p.centrado ?? null) && (q.agujeros ?? null) === (p.agujeros ?? null);
  }) ?? null;
}
