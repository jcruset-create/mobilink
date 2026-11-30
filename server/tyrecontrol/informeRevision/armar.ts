/**
 * El informe de UNA revisión (o de varias, una detrás de otra): de filas de
 * la base a lo que se pinta. Puro: ni base ni PDF, para poder probarlo.
 *
 * Lo pinta `pdf.ts`; lo lee `datos.ts`. Es distinto del informe de periodo
 * (`informeRevisiones/`): aquel resume muchas revisiones de una empresa; este
 * es la hoja de UNA revisión para entregar al cliente, con la imagen del
 * vehículo y cada rueda en su sitio.
 */

import { estadoRueda } from "../informeRevisiones/armar.ts";

export type EstadoRueda = "ok" | "aviso" | "bajo_minimo" | "sin_medir";

/** Una rueda medida, tal como sale de la base (ya con su umbral). */
export interface DetalleFila {
  posicionId: string | null;
  codigo: string | null;
  nombre: string | null;
  orden: number | null;
  /** Caja de la posición en el plano (% del espacio guardado). */
  caja: { x: number; y: number; w: number; h: number } | null;
  neumatico: string | null;
  marca: string | null;
  modelo: string | null;
  medida: string | null;
  profundidad: number | null;
  int: number | null;
  ext: number | null;
  presion: number | null;
  minimo: number | null;
  aviso: number | null;
  noAccesible: boolean;
  ausente: boolean;
  observaciones: string | null;
  estadoVisual: string | null;
}

export interface IncidenciaFila {
  posicion: string | null;
  gravedad: string | null;
  estado: string | null;
  problemas: string[];
  accion: string | null;
}

export interface RevisionCabecera {
  id: string;
  fecha: string;          // ISO yyyy-mm-dd
  hora: string | null;    // HH:MM, hora de Madrid
  matricula: string | null;
  unidad: string | null;
  empresa: string | null;
  base: string | null;
  configuracion: string | null;
  km: number | null;
  operario: string | null;
  estado: string;
  observaciones: string | null;
}

export interface RuedaInforme {
  codigo: string;
  nombre: string;
  caja: DetalleFila["caja"];
  neumatico: string | null;
  marcaModelo: string | null;
  medida: string | null;
  int: number | null;
  ext: number | null;
  profundidad: number | null;
  presion: number | null;
  estado: EstadoRueda;
  observaciones: string | null;
}

export interface Informe {
  cabecera: RevisionCabecera;
  ruedas: RuedaInforme[];
  incidencias: Array<{ posicion: string; texto: string; gravedad: string | null }>;
  cuenta: { ruedas: number; bajoMinimo: number; aviso: number; sinMedir: number };
}

const GRAVEDAD: Record<string, string> = { critica: "Crítica", importante: "Importante", leve: "Leve" };
const ESTADO_REV: Record<string, string> = {
  completada: "Completada", completada_con_incidencias: "Completada con incidencias", borrador: "Borrador",
  en_curso: "En curso", anulada: "Anulada",
};

export function estadoRevisionLegible(e: string | null | undefined): string {
  const s = String(e ?? "");
  return ESTADO_REV[s] ?? (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ") : "—");
}

/** «Desgaste irregular 2,0 mm» si las dos bandas se separan al menos `delta` (sin «Δ»: la fuente del PDF no lo tiene). */
export function notaBandas(int: number | null, ext: number | null, delta: number | null): string | null {
  if (int == null || ext == null || delta == null) return null;
  const d = Math.abs(int - ext);
  return d >= delta - 1e-9 ? `Desgaste irregular ${d.toFixed(1).replace(".", ",")} mm` : null;
}

export function armarInforme(
  cab: RevisionCabecera, detalle: DetalleFila[], incidencias: IncidenciaFila[], deltaIrregular: number | null,
): Informe {
  const ruedas: RuedaInforme[] = [...detalle]
    .sort((a, b) => (a.orden ?? 999) - (b.orden ?? 999) || String(a.codigo).localeCompare(String(b.codigo)))
    .map((d) => {
      const estado = estadoRueda({
        revision_id: cab.id, posicion: d.nombre, orden: d.orden, profundidad_mm: d.profundidad, presion_bar: d.presion,
        minimo_mm: d.minimo, aviso_mm: d.aviso, no_accesible: d.noAccesible, neumatico_ausente: d.ausente,
        marca: d.marca, medida: d.medida, codigo_interno: d.neumatico,
      });
      const notas = [
        d.noAccesible ? "No accesible" : null,
        d.ausente ? "Sin neumático" : null,
        d.int != null && d.ext == null ? "Una banda" : null,
        notaBandas(d.int, d.ext, deltaIrregular),
        d.estadoVisual && d.estadoVisual !== "ok" && d.estadoVisual !== "bueno" ? d.estadoVisual : null,
        d.observaciones,
      ].filter(Boolean);
      return {
        codigo: d.codigo ?? d.nombre ?? "—",
        nombre: d.nombre ?? d.codigo ?? "—",
        caja: d.caja,
        neumatico: d.neumatico,
        marcaModelo: [d.marca, d.modelo].filter(Boolean).join(" ") || null,
        medida: d.medida,
        int: d.int, ext: d.ext, profundidad: d.profundidad, presion: d.presion,
        estado,
        observaciones: notas.length ? notas.join(" · ") : null,
      };
    });
  return {
    cabecera: cab,
    ruedas,
    incidencias: incidencias.map((i) => ({
      posicion: i.posicion ?? "General del vehículo",
      gravedad: i.gravedad ? GRAVEDAD[i.gravedad] ?? i.gravedad : null,
      texto: [i.problemas.join(", "), i.accion].filter(Boolean).join(" — ") || "Incidencia",
    })),
    cuenta: {
      ruedas: ruedas.length,
      bajoMinimo: ruedas.filter((r) => r.estado === "bajo_minimo").length,
      aviso: ruedas.filter((r) => r.estado === "aviso").length,
      sinMedir: ruedas.filter((r) => r.estado === "sin_medir").length,
    },
  };
}

/** «HH:MM» en Madrid de un instante ISO. */
export function horaMadrid(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
}
