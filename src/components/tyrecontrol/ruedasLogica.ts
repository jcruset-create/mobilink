/**
 * Lógica pura del plano de ruedas (sin React): umbrales de color, selección
 * múltiple, nombres cortos y orden en la rejilla. Probada en
 * ruedasLogica.test.ts.
 */
import { COLOR_ESTADO_VISUAL } from "../../modules/tyrecontrol/components/TirePosition";
import { coordAVista } from "../../../shared/planoMargen";

/** Una rueda tal como la devuelve GET /api/tyrecontrol/asistencias/:id/ruedas. */
export type RuedaPanel = {
  posicionId: string | null; codigo: string; nombre: string | null;
  eje: number | null; lado: string | null; interiorExterior: string | null;
  x: number | null; y: number | null; w: number | null; h: number | null;
  montajeActualId: string | null;
  neumatico: {
    marca: string | null; modelo: string | null; medida: string | null; dot: string | null;
    serie: string | null; rfid: string | null; estado: string | null; profActualMm: number | null;
  } | null;
  revision: {
    profMm: number | null; presionBar: number | null; fecha: string | null;
    alerta: boolean; neumaticoAusente: boolean; noAccesible: boolean;
  } | null;
};

/* ── Umbrales (los de TyreControl) ───────────────────────────────────────── */

export type EstadoGoma = "bien" | "vigilar" | "cambiar" | "sin_datos";

export const UMBRAL_CAMBIAR_MM = 3;
export const UMBRAL_VIGILAR_MM = 5;

/**
 * Estado de la goma por la profundidad que TC tiene como actual: > 5 mm bien,
 * 3–5 mm vigilar, < 3 mm (o alerta en la última revisión) cambiar. Sin
 * neumático o sin profundidad: sin datos (nunca se toma la de la revisión como
 * si fuera la actual).
 */
export function estadoGoma(r: Pick<RuedaPanel, "neumatico" | "revision">): EstadoGoma {
  if (!r.neumatico) return "sin_datos";
  if (r.revision?.alerta) return "cambiar";
  const mm = r.neumatico.profActualMm;
  if (mm == null || !Number.isFinite(mm)) return "sin_datos";
  if (mm < UMBRAL_CAMBIAR_MM) return "cambiar";
  if (mm <= UMBRAL_VIGILAR_MM) return "vigilar";
  return "bien";
}

/** Colores: la paleta de estados de TyreControl (TirePosition), ya revisada de contraste. */
export const COLOR_GOMA: Record<EstadoGoma, string> = {
  bien: COLOR_ESTADO_VISUAL.correcto,
  vigilar: COLOR_ESTADO_VISUAL.revision,
  cambiar: COLOR_ESTADO_VISUAL.sustituir_ya,
  sin_datos: COLOR_ESTADO_VISUAL.libre,
};

export const TEXTO_GOMA: Record<EstadoGoma, string> = {
  bien: "> 5 mm", vigilar: "3–5 mm", cambiar: "< 3 mm o alerta", sin_datos: "sin datos",
};

/* ── Selección ───────────────────────────────────────────────────────────── */

export function alternar(seleccion: string[], codigo: string): string[] {
  return seleccion.includes(codigo) ? seleccion.filter((c) => c !== codigo) : [...seleccion, codigo];
}

/** Todo el eje: si ya estaba entero, se quita; si no, se añade lo que falte. */
export function alternarEje(seleccion: string[], posiciones: { codigo: string; eje: number | null }[], eje: number): string[] {
  const suyos = posiciones.filter((p) => p.eje === eje).map((p) => p.codigo);
  if (!suyos.length) return seleccion;
  return suyos.every((c) => seleccion.includes(c))
    ? seleccion.filter((c) => !suyos.includes(c))
    : [...seleccion, ...suyos.filter((c) => !seleccion.includes(c))];
}

/* ── Textos ──────────────────────────────────────────────────────────────── */

type Geo = { codigo: string; eje: number | null; lado: string | null; interiorExterior: string | null };

export function ladoDe(p: Geo): "izq" | "der" {
  if (p.lado) return /^d/i.test(p.lado) ? "der" : "izq";
  return /DER/i.test(p.codigo) ? "der" : "izq";
}

/** En la rejilla: a la izquierda exterior→interior, a la derecha interior→exterior. */
export function ordenEnLado(p: Geo): number {
  const ie = /^int/i.test(p.interiorExterior ?? "") ? "int" : /^ext/i.test(p.interiorExterior ?? "") ? "ext" : null;
  if (!ie) return 1;
  return ladoDe(p) === "izq" ? (ie === "ext" ? 0 : 2) : (ie === "int" ? 0 : 2);
}

/** «E2 IZQ EXT». */
export function nombreCorto(p: Geo): string {
  if (p.eje == null) return p.codigo;
  const ie = /^int/i.test(p.interiorExterior ?? "") ? " INT" : /^ext/i.test(p.interiorExterior ?? "") ? " EXT" : "";
  return `E${p.eje} ${ladoDe(p) === "der" ? "DER" : "IZQ"}${ie}`;
}

/** «6,5 mm»; sin dato, «— mm». */
export function formatoMm(mm: number | null | undefined): string {
  if (mm == null || !Number.isFinite(mm)) return "— mm";
  return `${mm.toLocaleString("es-ES", { maximumFractionDigits: 1 })} mm`;
}

/** «E1 · dirección», «E2 · motriz», «E3 · remolque». */
export function etiquetaEje(rol: "tractora" | "remolque", eje: number): string {
  if (rol === "remolque") return `E${eje} · remolque`;
  return `E${eje} · ${eje === 1 ? "dirección" : "motriz"}`;
}

/* ── Sobre la imagen o por ejes ──────────────────────────────────────────── */

type ConCoords = { x: number | null; y: number | null; w: number | null; h: number | null };

/**
 * Cuánto hay que encoger las cajas (1 = nada) para que ninguna pise a otra una
 * vez dibujadas sobre la imagen. `coordAVista` acerca los centros a la imagen
 * pero conserva el tamaño de la caja, así que las gemelas, pegadas en el
 * espacio guardado, se solapan en pantalla. Mismo criterio que la tablet
 * (tarjetas_plano.dart): el mayor tamaño común sin solaparse.
 */
export function factorSinSolape(posiciones: ConCoords[]): number {
  const cajas = posiciones.filter((p) => p.x != null && p.y != null)
    .map((p) => coordAVista({ x: p.x!, y: p.y!, w: p.w ?? 14, h: p.h ?? 14 }))
    .map((c) => ({ cx: c.x + c.w / 2, cy: c.y + c.h / 2, w: c.w, h: c.h }));
  let f = 1;
  for (let i = 0; i < cajas.length; i++) {
    for (let j = i + 1; j < cajas.length; j++) {
      const a = cajas[i], b = cajas[j];
      // A escala s no se tocan si los separa lo bastante uno de los dos ejes.
      const sx = Math.abs(a.cx - b.cx) / ((a.w + b.w) / 2);
      const sy = Math.abs(a.cy - b.cy) / ((a.h + b.h) / 2);
      f = Math.min(f, Math.max(sx, sy));
    }
  }
  return Math.max(0, f);
}

/** Ancho máximo del plano sobre imagen (px). */
export const ANCHO_MAX_PLANO = 640;
/** Por debajo, la caja sobre la imagen va compacta (código y mm). */
export const CAJA_COMPLETA_PX = 78;
/**
 * Por debajo, la caja no se lee (la cifra de mm se corta): rejilla por eje.
 * Pasa con las gemelas de casi todos los planos de TC, que encogidas para no
 * solaparse se quedan en ~65 px: entonces la rejilla dice más que la imagen.
 */
export const CAJA_MINIMA_PX = 72;
/** Ancho del bloque por debajo del cual siempre va por ejes (móvil). */
export const ANCHO_MIN_IMAGEN = 480;

export type ModoPlano = { rejilla: boolean; compacta: boolean; escala: number };

/**
 * Cómo se pinta el plano en un bloque de `ancho` px: sobre la imagen (con las
 * cajas encogidas lo justo para no solaparse, y compactas si quedan
 * estrechas) o por ejes, si no está calibrado, si la pantalla es estrecha o
 * si las cajas no caben.
 */
export function modoPlano(plano: { calibrado: boolean; posiciones: ConCoords[] }, ancho: number | null): ModoPlano {
  const estrecho = ancho != null && ancho < ANCHO_MIN_IMAGEN;
  if (!plano.calibrado || estrecho) return { rejilla: true, compacta: estrecho, escala: 1 };
  const escala = Math.min(1, factorSinSolape(plano.posiciones));
  const anchoPlano = Math.min(ANCHO_MAX_PLANO, ancho ?? ANCHO_MAX_PLANO);
  const w = Math.min(...plano.posiciones.map((p) => p.w ?? 14));
  const caja = (anchoPlano * w * escala) / 100;
  if (caja < CAJA_MINIMA_PX) return { rejilla: true, compacta: false, escala: 1 };
  return { rejilla: false, compacta: caja < CAJA_COMPLETA_PX, escala };
}

/* ── Rejilla en móvil (F2-8) ─────────────────────────────────────────────── */

/** El mayor número de ruedas de un mismo lado de un eje (2 con gemelas). */
export function maxPorLado(posiciones: Geo[]): number {
  const n = new Map<string, number>();
  for (const p of posiciones) {
    const k = `${p.eje ?? 0}-${ladoDe(p)}`;
    n.set(k, (n.get(k) ?? 0) + 1);
  }
  return Math.max(1, ...n.values());
}

/** Ancho mínimo legible de una caja de la rejilla (código y mm). */
export const CAJA_REJILLA_MIN_PX = 44;
/** Ancho de la caja de la rejilla en móvil, como en la ficha hasta ahora. */
export const CAJA_REJILLA_MOVIL_PX = 64;

/**
 * Ancho de cada caja de la rejilla para que un eje quepa en `ancho` px sin
 * desbordar. En móvil el bloque lleva borde y p-2 (18), la rejilla p-1 (8),
 * los huecos (gap-1 entre cajas y gap-1.5 a cada lado del centro: 12) y se
 * guardan 16 px para el centro (E1). Nunca más de 64 ni menos de 44; si aun
 * así no cabe (un plano raro), la rejilla tiene su propio scroll horizontal.
 */
export function anchoCajaRejilla(ancho: number, porLado: number): number {
  const util = ancho - 18 - 8 - 12 - 16 - 2 * (porLado - 1) * 4;
  const w = Math.floor(util / (2 * Math.max(1, porLado)));
  return Math.max(CAJA_REJILLA_MIN_PX, Math.min(CAJA_REJILLA_MOVIL_PX, w));
}
