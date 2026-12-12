/**
 * Qué se hace en cada rueda de un trabajo de OTF: cambiarla, reparar un
 * pinchazo, rayarla, ajustar la presión, permutarla con otra…
 *
 * Lo comparten el panel (para marcar y enseñar el texto) y el servidor (para
 * validar lo que llega y registrarlo en TyreControl). Sin React ni base de
 * datos: se prueba aparte.
 *
 * En TyreControl, el cambio es un montaje (`tc_montar_desde_catalogo`) y todo
 * lo demás va en UNA operación `plan_trabajo` (`tc_aplicar_plan_trabajo`),
 * con un movimiento por rueda, que es lo que el historial del neumático
 * enseña y lo que «deshacer» revierte entero.
 */

export const TIPOS_INTERVENCION = [
  "cambio", "pinchazo", "rayar", "presion", "permutar", "girar", "valvula", "equilibrar", "revisar",
] as const;
export type TipoIntervencion = (typeof TIPOS_INTERVENCION)[number];

export const INTERVENCIONES: Record<TipoIntervencion, { etiqueta: string; icono: string; color: string; ayuda: string }> = {
  cambio: { etiqueta: "Cambio", icono: "🔄", color: "#f97316", ayuda: "monta neumático" },
  pinchazo: { etiqueta: "Pinchazo", icono: "🩹", color: "#ef4444", ayuda: "reparar" },
  rayar: { etiqueta: "Rayar", icono: "〰️", color: "#a855f7", ayuda: "reesculpido" },
  presion: { etiqueta: "Presión", icono: "💨", color: "#0ea5e9", ayuda: "inflar / ajustar" },
  permutar: { etiqueta: "Permutar", icono: "🔁", color: "#22c55e", ayuda: "cambiar de posición" },
  girar: { etiqueta: "Girar", icono: "↻", color: "#14b8a6", ayuda: "girar en llanta" },
  valvula: { etiqueta: "Válvula", icono: "🔧", color: "#64748b", ayuda: "cambiar válvula" },
  equilibrar: { etiqueta: "Equilibrar", icono: "⚖️", color: "#84cc16", ayuda: "equilibrado" },
  revisar: { etiqueta: "Revisar", icono: "👁", color: "#eab308", ayuda: "inspección" },
};

export const ZONAS_PINCHAZO = ["banda", "hombro", "flanco"] as const;
export const LADOS_PINCHAZO = ["interior", "centro", "exterior"] as const;
export const REPARACIONES = ["mecha", "mecha_parche", "parche", "camara"] as const;
export const NOMBRE_REPARACION: Record<(typeof REPARACIONES)[number], string> = {
  mecha: "mecha", mecha_parche: "mecha-parche", parche: "parche", camara: "cámara",
};

export type Intervencion = {
  /** Código de la posición (el del plano de TyreControl). */
  codigo: string;
  tipo: TipoIntervencion;
  zona?: (typeof ZONAS_PINCHAZO)[number] | null;
  lado?: (typeof LADOS_PINCHAZO)[number] | null;
  reparacion?: (typeof REPARACIONES)[number] | null;
  mmAntes?: number | null;
  mmDespues?: number | null;
  barEncontrada?: number | null;
  barDejada?: number | null;
  /** Permutar: código de la posición a la que va. */
  destino?: string | null;
  nota?: string | null;
};

type Pos = { id: string; codigo: string; eje: number | null; lado: string | null; interiorExterior: string | null };

/** Varias cosas en la misma rueda sí; estas no se juntan con un cambio. */
const NO_CON_CAMBIO: TipoIntervencion[] = ["pinchazo", "rayar", "permutar", "girar"];

export function chocaConCambio(t: TipoIntervencion): boolean {
  return NO_CON_CAMBIO.includes(t);
}

const num = (v: unknown, min: number, max: number): number | null => {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) && n >= min && n <= max ? Math.round(n * 10) / 10 : null;
};
const de = <T extends string>(lista: readonly T[], v: unknown): T | null =>
  (lista as readonly string[]).includes(String(v)) ? (v as T) : null;

/**
 * Lo que manda el panel, limpio: tipos conocidos, posiciones del plano, una
 * sola intervención de cada tipo por rueda y nada incompatible con un cambio.
 * Lanza Error con un mensaje para el usuario si algo no cuadra.
 */
export function limpiarIntervenciones(lista: unknown, posiciones: Pos[]): Intervencion[] {
  if (!Array.isArray(lista)) return [];
  const codigos = new Set(posiciones.map((p) => p.codigo));
  const vistas = new Set<string>();
  const out: Intervencion[] = [];
  for (const b of lista.slice(0, 120) as Array<Record<string, unknown> | null>) {
    const tipo = de(TIPOS_INTERVENCION, b?.tipo);
    const codigo = String(b?.codigo ?? "");
    if (!tipo || !codigos.has(codigo)) continue;
    const clave = `${codigo}|${tipo}`;
    if (vistas.has(clave)) continue;
    vistas.add(clave);
    const i: Intervencion = { codigo, tipo };
    if (tipo === "pinchazo") {
      i.zona = de(ZONAS_PINCHAZO, b.zona);
      i.lado = de(LADOS_PINCHAZO, b.lado);
      i.reparacion = de(REPARACIONES, b.reparacion);
    }
    if (tipo === "rayar") { i.mmAntes = num(b.mmAntes, 0, 40); i.mmDespues = num(b.mmDespues, 0, 40); }
    if (tipo === "presion") { i.barEncontrada = num(b.barEncontrada, 0, 15); i.barDejada = num(b.barDejada, 0, 15); }
    if (tipo === "permutar") {
      const d = String(b.destino ?? "");
      if (!codigos.has(d) || d === codigo) throw new Error(`Elige a qué rueda pasa la de ${codigo}`);
      i.destino = d;
    }
    const nota = String(b?.nota ?? "").trim().slice(0, 200);
    if (nota) i.nota = nota;
    out.push(i);
  }
  const conCambio = new Set(out.filter((i) => i.tipo === "cambio").map((i) => i.codigo));
  const choca = out.find((i) => conCambio.has(i.codigo) && chocaConCambio(i.tipo));
  if (choca) throw new Error(`En ${choca.codigo} no se puede ${INTERVENCIONES[choca.tipo].etiqueta.toLowerCase()} y cambiar a la vez`);
  const destinos = out.filter((i) => i.tipo === "permutar").map((i) => i.destino);
  if (new Set(destinos).size !== destinos.length) throw new Error("Dos ruedas no pueden pasar a la misma posición");
  return out;
}

/** «E2 IZQ EXT» */
export function nombreRueda(p: Pick<Pos, "eje" | "lado" | "interiorExterior" | "codigo">): string {
  if (p.eje == null) return p.codigo;
  const lado = /^d/i.test(p.lado ?? "") ? "DER" : "IZQ";
  const ie = /^int/i.test(p.interiorExterior ?? "") ? " INT" : /^ext/i.test(p.interiorExterior ?? "") ? " EXT" : "";
  return `E${p.eje} ${lado}${ie}`;
}

const bar = (v: number) => `${v.toLocaleString("es-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} bar`;

/** Lo que se hace en una rueda, en una frase: «reparar pinchazo en la banda, interior · mecha-parche». */
export function fraseIntervencion(i: Intervencion, nombreDe: (codigo: string) => string = (c) => c, neumatico?: string): string {
  switch (i.tipo) {
    case "cambio": return `cambio${neumatico ? ` · ${neumatico}` : ""}`;
    case "pinchazo": {
      const donde = [i.zona ? `en ${i.zona === "banda" ? "la banda" : `el ${i.zona}`}` : null, i.lado].filter(Boolean).join(", ");
      return ["reparar pinchazo" + (donde ? ` ${donde}` : ""), i.reparacion ? NOMBRE_REPARACION[i.reparacion] : null].filter(Boolean).join(" · ");
    }
    case "rayar":
      return i.mmAntes != null && i.mmDespues != null ? `rayar · de ${i.mmAntes} a ${i.mmDespues} mm`
        : i.mmDespues != null ? `rayar · queda en ${i.mmDespues} mm` : "rayar";
    case "presion":
      return ["ajustar presión", i.barEncontrada != null ? `encontrada ${bar(i.barEncontrada)}` : null,
        i.barDejada != null ? `dejada ${bar(i.barDejada)}` : null].filter(Boolean).join(" · ");
    case "permutar": return `pasa a ${i.destino ? nombreDe(i.destino) : "otra posición"}`;
    case "girar": return "girar en llanta";
    case "valvula": return "cambiar válvula";
    case "equilibrar": return "equilibrar";
    case "revisar": return `revisar${i.nota ? ` · ${i.nota}` : ""}`;
  }
}

/** Una línea por rueda, en el orden del plano: «E1 IZQ: reparar pinchazo… · ajustar presión…». */
export function lineasIntervenciones(intervenciones: Intervencion[], posiciones: Pos[], neumatico?: string): string[] {
  const porCodigo = new Map(posiciones.map((p) => [p.codigo, p]));
  const nombreDe = (c: string) => (porCodigo.has(c) ? nombreRueda(porCodigo.get(c)!) : c);
  const orden = posiciones.map((p) => p.codigo).filter((c) => intervenciones.some((i) => i.codigo === c));
  return orden.map((c) => {
    const suyas = intervenciones.filter((i) => i.codigo === c)
      .sort((a, b) => TIPOS_INTERVENCION.indexOf(a.tipo) - TIPOS_INTERVENCION.indexOf(b.tipo));
    const nota = suyas.find((i) => i.tipo !== "revisar" && i.nota)?.nota;
    return `${nombreDe(c)}: ${suyas.map((i) => fraseIntervencion(i, nombreDe, neumatico)).join(" · ")}${nota ? ` (${nota})` : ""}`;
  });
}

/** Las ruedas que llevan algo: lo que el plano de la tablet y del informe marca. */
export function ruedasTocadas(intervenciones: Intervencion[]): string[] {
  return [...new Set(intervenciones.map((i) => i.codigo))];
}

/** Las ruedas que se cambian (las que monta `tc_montar_desde_catalogo`). */
export function ruedasCambio(intervenciones: Intervencion[]): string[] {
  return [...new Set(intervenciones.filter((i) => i.tipo === "cambio").map((i) => i.codigo))];
}

export type AccionPlanTc = { tipo: string; montaje: string; posicion: string | null; valor: number | null };

const TIPO_TC: Partial<Record<TipoIntervencion, string>> = {
  pinchazo: "pinchazo", rayar: "reescultura", presion: "presion", permutar: "mover",
  girar: "giro", valvula: "valvula", equilibrar: "equilibrado",
};

/**
 * Las acciones de `tc_aplicar_plan_trabajo` para lo que no es cambio.
 * `montajeDe` da el montaje actual de cada posición (después de los cambios:
 * una presión sobre una rueda recién cambiada va sobre la nueva). Las ruedas
 * sin neumático en TyreControl vuelven en `sinMontaje` y no se mandan.
 * «Revisar» no tiene acción en TyreControl: queda en el texto.
 */
export function accionesPlanTc(
  intervenciones: Intervencion[],
  posiciones: Pick<Pos, "id" | "codigo">[],
  montajeDe: (posicionId: string) => string | null,
): { acciones: AccionPlanTc[]; sinMontaje: string[] } {
  const idDe = new Map(posiciones.map((p) => [p.codigo, p.id]));
  const acciones: AccionPlanTc[] = [];
  const sinMontaje: string[] = [];
  for (const i of intervenciones) {
    const tipo = TIPO_TC[i.tipo];
    if (!tipo) continue;
    const posId = idDe.get(i.codigo);
    const montaje = posId ? montajeDe(posId) : null;
    if (!montaje) { if (!sinMontaje.includes(i.codigo)) sinMontaje.push(i.codigo); continue; }
    acciones.push({
      tipo, montaje,
      posicion: i.tipo === "permutar" ? idDe.get(i.destino ?? "") ?? null : null,
      valor: i.tipo === "rayar" ? i.mmDespues ?? null : i.tipo === "presion" ? i.barDejada ?? null : null,
    });
  }
  return { acciones, sinMontaje };
}

/** Qué herramienta dejar elegida al abrir el plano, según el texto del trabajo («pérdida de aire» → pinchazo). */
export function herramientaDeTexto(texto: string): TipoIntervencion {
  const t = texto.toLowerCase();
  if (/pinch|p[eé]rdida de aire|pierde aire|reventad/.test(t)) return "pinchazo";
  if (/rayad|rayar|reescul/.test(t)) return "rayar";
  if (/presi[oó]n|inflar|inflad/.test(t)) return "presion";
  if (/permut|rotar|rotaci[oó]n/.test(t)) return "permutar";
  if (/equilibr/.test(t)) return "equilibrar";
  if (/v[aá]lvula/.test(t)) return "valvula";
  if (/revis|inspecc/.test(t)) return "revisar";
  return "cambio";
}
