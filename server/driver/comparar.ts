/**
 * Mobilink Driver · lo que dice el conductor frente a lo que dice el expediente.
 *
 * Lógica pura. La central ve cada campo con una de estas marcas:
 *
 *   · confirmado   — el conductor dice lo mismo que ya constaba.
 *   · aportado     — no constaba nada y el conductor lo trae.
 *   · discrepancia — constaba otra cosa. NO se pisa: la central decide.
 *   · pendiente    — se le pidió y no lo ha contestado.
 *
 * ── Por qué el servidor exige `actualVisto` al incorporar ───────────────────
 *
 * Entre que el operador abre la revisión y pulsa «Incorporar», otra persona
 * puede haber corregido la matrícula a mano. Si se aplicara sin mirar, la
 * decisión del operador —tomada sobre un valor que ya no existe— pisaría la
 * corrección. Por eso cada decisión lleva el valor que el operador tenía
 * delante, y si ya no coincide con el del expediente se rechaza con 409.
 */

import { type CampoDriver, type DatosRespuesta, type PuntoCarretera, textoPuntoCarretera, type Ubicacion, valorLegible } from "./campos.ts";

export type MarcaCampo = "confirmado" | "aportado" | "discrepancia" | "pendiente";

/** Lo que el expediente ya sabe, en el mismo formato que la respuesta. */
export type Conocidos = Partial<{
  ubicacion: { lat: number | null; lng: number | null; direccion: string | null };
  puntoCarretera: PuntoCarretera | null;
  matricula: string | null;
  matriculaRemolque: string | null;
  nombreConductor: string | null;
  telefonoContacto: string | null;
}>;

export type FilaComparacion = {
  campo: CampoDriver;
  marca: MarcaCampo;
  actual: string;
  aportado: string;
  /** Si este campo tiene sitio propio en el expediente (si no, va a las notas). */
  tieneColumna: boolean;
};

/** Campos que PUEDEN tener columna propia; cada adaptador dice cuáles tiene. El resto se anota. */
export const CAMPOS_CON_COLUMNA: readonly CampoDriver[] = [
  "ubicacion", "puntoCarretera", "matricula", "matriculaRemolque", "nombreConductor", "telefonoContacto",
];

/** Distancia en metros entre dos puntos (haversine). */
export function distanciaM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const rad = (g: number) => (g * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Dos ubicaciones a menos de esto se consideran el mismo sitio. */
export const MISMO_SITIO_M = 150;

const limpio = (s: unknown) => String(s ?? "").toUpperCase().replace(/[\s\-·.]/g, "");

/** El valor actual del expediente, en texto, para enseñarlo y para comprobar `actualVisto`. */
export function actualLegible(campo: CampoDriver, c: Conocidos): string {
  if (campo === "ubicacion") {
    const u = c.ubicacion;
    if (!u) return "";
    const partes: string[] = [];
    if (u.direccion) partes.push(u.direccion);
    if (u.lat != null && u.lng != null) partes.push(`${Number(u.lat).toFixed(5)}, ${Number(u.lng).toFixed(5)}`);
    return partes.join(" · ");
  }
  if (campo === "puntoCarretera") return textoPuntoCarretera(c.puntoCarretera);
  const v = (c as Record<string, unknown>)[campo];
  return v == null ? "" : String(v);
}

function marcaDe(campo: CampoDriver, c: Conocidos, aportado: unknown, columnas: readonly CampoDriver[]): MarcaCampo {
  if (aportado == null || aportado === "" || (Array.isArray(aportado) && !aportado.length)) return "pendiente";
  if (!columnas.includes(campo)) return "aportado";

  if (campo === "ubicacion") {
    const u = c.ubicacion;
    const n = aportado as Ubicacion;
    const actualTieneCoords = u && u.lat != null && u.lng != null;
    if (!actualTieneCoords && !(u?.direccion)) return "aportado";
    if (actualTieneCoords && n.lat != null && n.lng != null) {
      return distanciaM({ lat: Number(u!.lat), lng: Number(u!.lng) }, n) <= MISMO_SITIO_M ? "confirmado" : "discrepancia";
    }
    // Solo hay texto en uno de los dos lados: no se puede decir que coincidan.
    return "discrepancia";
  }

  if (campo === "puntoCarretera") {
    const a = textoPuntoCarretera(c.puntoCarretera);
    if (!a) return "aportado";
    return limpio(a) === limpio(textoPuntoCarretera(aportado as PuntoCarretera)) ? "confirmado" : "discrepancia";
  }
  const actual = (c as Record<string, unknown>)[campo];
  if (actual == null || String(actual).trim() === "") return "aportado";
  if (campo === "nombreConductor") {
    return String(actual).trim().toLowerCase() === String(aportado).trim().toLowerCase() ? "confirmado" : "discrepancia";
  }
  return limpio(actual) === limpio(aportado) ? "confirmado" : "discrepancia";
}

/**
 * `columnas` son los campos que ESTE sistema guarda en una columna propia. Lo
 * decide el adaptador: Assist tiene sitio para el nombre del conductor y
 * Central no, y un campo sin columna no puede «discrepar» de nada.
 */
export function comparar(
  pedidos: readonly CampoDriver[],
  conocidos: Conocidos,
  datos: DatosRespuesta,
  columnas: readonly CampoDriver[] = CAMPOS_CON_COLUMNA,
): FilaComparacion[] {
  return pedidos.map((campo) => {
    const aportado = (datos as Record<string, unknown>)[campo];
    const tieneColumna = columnas.includes(campo);
    return {
      campo,
      marca: marcaDe(campo, conocidos, aportado, columnas),
      actual: tieneColumna ? actualLegible(campo, conocidos) : "",
      aportado: valorLegible(campo, aportado),
      tieneColumna,
    };
  });
}

/* ── Decisiones de la central ────────────────────────────────────────────── */

export type Decision = {
  campo: CampoDriver;
  /** aceptar: lo del conductor · corregir: lo que escribe el operador · descartar: no tocar. */
  accion: "aceptar" | "corregir" | "descartar";
  /** Solo con «corregir». */
  valor?: string;
  /** El valor del expediente que el operador tenía delante al decidir. */
  actualVisto?: string;
};

export type ErrorDecision = { campo: string; motivo: string };

/**
 * Comprueba las decisiones antes de tocar nada.
 *
 * Reglas:
 *   · solo campos que se pidieron y que el conductor contestó;
 *   · una discrepancia exige decisión explícita (no hay «aceptar todo» que la pise);
 *   · `actualVisto` tiene que seguir siendo el valor del expediente.
 */
export function revisarDecisiones(
  filas: FilaComparacion[],
  conocidosAhora: Conocidos,
  decisiones: unknown,
): { ok: true; decisiones: Decision[] } | { ok: false; errores: ErrorDecision[]; conflicto: boolean } {
  if (!Array.isArray(decisiones)) return { ok: false, errores: [{ campo: "*", motivo: "formato" }], conflicto: false };
  const porCampo = new Map(filas.map((f) => [f.campo, f]));
  const errores: ErrorDecision[] = [];
  const buenas: Decision[] = [];
  let conflicto = false;
  const vistos = new Set<string>();

  for (const d of decisiones as any[]) {
    const fila = porCampo.get(d?.campo);
    if (!fila) { errores.push({ campo: String(d?.campo), motivo: "campo_no_pedido" }); continue; }
    if (vistos.has(fila.campo)) { errores.push({ campo: fila.campo, motivo: "repetido" }); continue; }
    vistos.add(fila.campo);
    if (!["aceptar", "corregir", "descartar"].includes(d.accion)) { errores.push({ campo: fila.campo, motivo: "accion" }); continue; }
    if (d.accion === "descartar") { buenas.push({ campo: fila.campo, accion: "descartar" }); continue; }
    if (fila.marca === "pendiente" && d.accion === "aceptar") { errores.push({ campo: fila.campo, motivo: "sin_respuesta" }); continue; }
    if (d.accion === "corregir") {
      const valor = typeof d.valor === "string" ? d.valor.trim().slice(0, 300) : "";
      if (!valor) { errores.push({ campo: fila.campo, motivo: "valor_vacio" }); continue; }
      if (fila.campo === "ubicacion" || fila.campo === "fotos" || fila.campo === "puntoCarretera") { errores.push({ campo: fila.campo, motivo: "no_corregible" }); continue; }
    }
    const ahora = actualLegible(fila.campo, conocidosAhora);
    if (fila.tieneColumna && String(d.actualVisto ?? "") !== ahora) {
      errores.push({ campo: fila.campo, motivo: "expediente_cambiado" });
      conflicto = true;
      continue;
    }
    buenas.push({
      campo: fila.campo,
      accion: d.accion,
      valor: d.accion === "corregir" ? String(d.valor).trim().slice(0, 300) : undefined,
      actualVisto: ahora,
    });
  }

  // Ninguna discrepancia se queda sin decidir: sería «aceptar por omisión».
  for (const f of filas) {
    if (f.marca === "discrepancia" && !vistos.has(f.campo)) errores.push({ campo: f.campo, motivo: "discrepancia_sin_decidir" });
  }

  if (errores.length) return { ok: false, errores, conflicto };
  return { ok: true, decisiones: buenas };
}
