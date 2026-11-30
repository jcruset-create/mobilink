/**
 * El informe completo de UNA intervención: de lo guardado en la base a lo que
 * se pinta. Puro (ni base ni PDF) para poder probarlo.
 *
 * Distinto del «PDF del parte» (`../parte/`), que rellena la plantilla
 * Conti360: este es el informe para entregar al cliente con la avería de
 * origen, el informe redactado, los planos antes/después, las operaciones
 * una a una, los servicios, las mediciones al acabar y las firmas.
 *
 * Nada se inventa: lo que no está guardado sale con «—».
 */

/** Una rueda del plano tal como la guarda el cierre (montaje_antes/_despues). */
export interface RuedaSnapshot {
  posicion_id?: string | null;
  codigo?: string | null;
  x?: number | null; y?: number | null; w?: number | null; h?: number | null;
  marca?: string | null; modelo?: string | null; medida?: string | null;
  mm?: number | string | null; presion?: number | string | null;
  reesc?: boolean | null; recau?: boolean | null; girado?: boolean | null;
  averias?: string[] | null;
}

export interface IncidenciaSnapshot { codigo?: string | null; averias?: string[] | null; gravedad?: string | null }

export interface OperacionLeida {
  tipo_operacion: string | null;
  motivo: string | null;
  destino: string | null;
  estado_anterior: string | null;
  observaciones: string | null;
  is_anulada: boolean | null;
  status: string | null;
  created_at: string | null;
  km_vehiculo: number | null;
  neumatico: { marca?: string | null; modelo?: string | null; medida?: string | null;
               numero_serie?: string | null; dot?: string | null; numero_interno?: string | null;
               reesculturado?: boolean | null } | null;
  origen: string | null;
  destinoPos: string | null;
}

export interface IntervencionLeida {
  numero: string | null;
  fecha: string;                     // yyyy-mm-dd
  inicio_at: string | null; fin_at: string | null; duracion_seg: number | null;
  pausa_seg: number | null;
  cliente: string | null;
  matricula: string | null; unidad: string | null; tipoVehiculo: string | null;
  kmVehiculo: number | null;
  tecnico: string | null;
  lugar: string | null;
  ordenFlota: string | null;
  resumen: string | null; resumenIa: string | null;
  incidencias: IncidenciaSnapshot[] | null;
  antes: RuedaSnapshot[] | null; despues: RuedaSnapshot[] | null;
  firmaClienteNombre: string | null; firmaClienteDni: string | null; firmaTecnicoNombre: string | null;
  firmadoAt: string | null;
}

export type ColorRueda = "cambio" | "nuevo" | "igual";

export interface RuedaPlano {
  codigo: string;
  caja: { x: number; y: number; w: number; h: number } | null;
  marca: string | null;
  mm: number | null;
  presion: number | null;
  etiquetas: string[];
  color: ColorRueda;
}

export interface FilaOperacion {
  hora: string; tipo: string; desmonta: boolean; posicion: string;
  neumatico: string; serieDot: string; mm: number | null; motivoDestino: string;
}

export interface Medicion { codigo: string; mm: number | null; presion: number | null }

export interface InformeIntervencion {
  titulo: string;                    // «Parte P-…» o «Intervención»
  fecha: string;                     // dd/mm/aaaa
  datos: Array<[string, string]>;
  averias: string[];
  informe: string;
  antes: RuedaPlano[]; despues: RuedaPlano[];
  resumen: { montados: number; montadosTexto: string; retirados: number; retiradosTexto: string; mmAntes: number | null; mmDespues: number | null };
  operaciones: FilaOperacion[];
  servicios: Array<{ nombre: string; cantidad: string }>;
  mediciones: Medicion[];
  medicionesDeRevision: boolean;
  firmas: { tecnico: string | null; cliente: string | null; clienteDetalle: string | null };
  matricula: string | null;
}

const MADRID = "Europe/Madrid";
const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
export const hora = (iso: string | null | undefined): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(+d) ? "—" : new Intl.DateTimeFormat("es-ES", { timeZone: MADRID, hour: "2-digit", minute: "2-digit" }).format(d);
};
const fechaHora = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(+d) ? "" : new Intl.DateTimeFormat("es-ES", { timeZone: MADRID, dateStyle: "short", timeStyle: "short" }).format(d);
};
export const fechaEs = (iso: string) => { const [a, m, d] = iso.slice(0, 10).split("-"); return a && m && d ? `${d}/${m}/${a}` : iso; };
export const duracion = (seg: number | null): string => {
  if (seg == null) return "";
  const m = Math.round(seg / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};
const coma = (v: number | null) => (v == null ? "—" : v.toFixed(1).replace(".", ","));

/** «45ABC1234K» → «45******4K»: en papel no hace falta el DNI entero. */
export function dniCorto(dni: string | null | undefined): string | null {
  const d = (dni ?? "").replace(/\s+/g, "");
  if (!d) return null;
  if (d.length <= 4) return d;
  return `${d.slice(0, 2)}${"*".repeat(d.length - 4)}${d.slice(-2)}`;
}

/** Código del catálogo a texto: el nombre del catálogo si lo hay, si no «fin_vida» → «Fin vida». */
export function etiqueta(codigo: string | null | undefined, catalogo: Record<string, string> = {}): string | null {
  const c = (codigo ?? "").trim();
  if (!c) return null;
  if (catalogo[c]) return catalogo[c];
  const t = c.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const LUGAR: Record<string, string> = { taller: "Taller", flota: "En la flota", carretera: "En carretera" };
const TIPO: Record<string, string> = {
  montaje: "Montaje", desmontaje: "Desmontaje", sustitucion: "Sustitución", rotacion: "Rotación",
  cambio_posicion: "Cambio de posición", intercambio: "Intercambio", reparacion: "Reparación",
};

/** ¿Cambió la goma de esa posición entre antes y después? (misma regla que la tablet) */
function cambiadas(antes: RuedaSnapshot[], despues: RuedaSnapshot[]): Set<string> {
  const porPos = new Map(antes.map((a) => [a.posicion_id ?? a.codigo ?? "", a]));
  const out = new Set<string>();
  for (const d of despues) {
    const clave = d.posicion_id ?? d.codigo ?? "";
    const a = porPos.get(clave);
    if (!a || a.marca !== d.marca || a.medida !== d.medida || num(a.mm) !== num(d.mm)) out.add(clave);
  }
  return out;
}

function ruedasPlano(s: RuedaSnapshot[], cambio: Set<string>, esAntes: boolean): RuedaPlano[] {
  return s.filter((r) => r.codigo).map((r) => {
    const clave = r.posicion_id ?? r.codigo ?? "";
    const x = num(r.x), y = num(r.y);
    const averia = esAntes && Array.isArray(r.averias) && r.averias.length > 0;
    return {
      codigo: String(r.codigo),
      caja: x != null && y != null ? { x, y, w: num(r.w) ?? 16, h: num(r.h) ?? 10 } : null,
      marca: r.marca ?? null,
      mm: num(r.mm), presion: num(r.presion),
      etiquetas: [r.recau ? "RECAUCH." : "", r.reesc ? "REESC." : "", r.girado ? "GIRADO" : ""].filter(Boolean),
      color: averia || (esAntes && cambio.has(clave)) ? "cambio" : !esAntes && cambio.has(clave) ? "nuevo" : "igual",
    };
  });
}

const media = (v: Array<number | null>): number | null => {
  const ok = v.filter((x): x is number => x != null);
  return ok.length ? Math.round((ok.reduce((a, b) => a + b, 0) / ok.length) * 10) / 10 : null;
};

export function armarInformeIntervencion(
  iv: IntervencionLeida,
  ops: OperacionLeida[],
  servicios: Array<{ nombre: string; cantidad: number; unidad?: string | null }>,
  medicionRevision: Record<string, { mm: number | null; presion: number | null }> | null,
  catalogos: { motivos?: Record<string, string>; destinos?: Record<string, string> } = {},
): InformeIntervencion {
  const antes = Array.isArray(iv.antes) ? iv.antes : [];
  const despues = Array.isArray(iv.despues) ? iv.despues : [];
  const cambio = cambiadas(antes, despues);
  const mmAntes = new Map(antes.map((a) => [a.codigo ?? "", num(a.mm)]));
  const mmDespues = new Map(despues.map((d) => [d.codigo ?? "", num(d.mm)]));

  const validas = ops.filter((o) => !o.is_anulada && (o.status == null || o.status === "completada"));
  const operaciones: FilaOperacion[] = validas.map((o) => {
    const desmonta = o.tipo_operacion === "desmontaje" || (o.tipo_operacion === "sustitucion" && o.estado_anterior === "montado");
    const posicion = o.origen && o.destinoPos && o.origen !== o.destinoPos
      ? `${o.origen} > ${o.destinoPos}` : (desmonta ? o.origen : o.destinoPos) ?? o.origen ?? o.destinoPos ?? "—";
    const n = o.neumatico ?? {};
    const neumatico = [n.marca, n.modelo, n.medida].map((x) => (x ?? "").trim()).filter(Boolean).join(" ")
      + (n.reesculturado ? " (reesc.)" : "");
    const serieDot = [n.numero_serie || n.numero_interno, n.dot].map((x) => (x ?? "").trim()).filter(Boolean).join(" · ");
    const mm = desmonta ? (mmAntes.get(o.origen ?? "") ?? null) : (mmDespues.get(o.destinoPos ?? "") ?? null);
    const motivoDestino = [etiqueta(o.motivo, catalogos.motivos), desmonta ? etiqueta(o.destino, catalogos.destinos) : null]
      .filter(Boolean).join(" · ");
    return {
      hora: hora(o.created_at), tipo: TIPO[o.tipo_operacion ?? ""] ?? etiqueta(o.tipo_operacion) ?? "—", desmonta,
      posicion, neumatico: neumatico || "—", serieDot: serieDot || "—", mm, motivoDestino: motivoDestino || "—",
    };
  });

  // Resumen: montadas, retiradas y a dónde, y el antes/después de las posiciones cambiadas.
  const montadas = validas.filter((o) => o.tipo_operacion === "montaje" || (o.tipo_operacion === "sustitucion" && o.estado_anterior !== "montado"));
  const retiradas = validas.filter((o) => o.tipo_operacion === "desmontaje" || (o.tipo_operacion === "sustitucion" && o.estado_anterior === "montado"));
  const marcasMontadas = [...new Set(montadas.map((o) => [o.neumatico?.marca, o.neumatico?.medida].filter(Boolean).join(" ")).filter(Boolean))];
  const porDestino = new Map<string, number>();
  for (const o of retiradas) {
    const d = etiqueta(o.destino, catalogos.destinos) ?? "sin destino";
    porDestino.set(d, (porDestino.get(d) ?? 0) + 1);
  }
  const codCambiados = despues.filter((d) => cambio.has(d.posicion_id ?? d.codigo ?? "")).map((d) => d.codigo ?? "");

  const mediciones: Medicion[] = (despues.length ? despues : antes).filter((r) => r.codigo).map((r) => {
    const m = medicionRevision?.[String(r.codigo)];
    return m ? { codigo: String(r.codigo), mm: m.mm, presion: m.presion }
      : { codigo: String(r.codigo), mm: num(r.mm), presion: num(r.presion) };
  });

  const horario = iv.inicio_at
    ? `${hora(iv.inicio_at)}${iv.fin_at ? ` - ${hora(iv.fin_at)}` : ""}${iv.duracion_seg != null ? ` · ${duracion(iv.duracion_seg)}` : ""}`
    : "—";
  const kmOps = validas.map((o) => num(o.km_vehiculo)).find((k) => k != null && k > 0) ?? null;
  const km = kmOps ?? iv.kmVehiculo;
  const vehiculo = [iv.matricula ?? "—", iv.unidad?.trim() ? `Nº ${iv.unidad.trim()}` : null].filter(Boolean).join(" · ");

  return {
    titulo: iv.numero ? `Parte ${iv.numero}` : "Intervención",
    fecha: fechaEs(iv.fecha),
    matricula: iv.matricula,
    datos: [
      ["CLIENTE", iv.cliente ?? "—"], ["VEHÍCULO", vehiculo], ["TIPO", iv.tipoVehiculo ?? "—"],
      ["KM DEL VEHÍCULO", km != null ? Math.round(km).toLocaleString("es-ES") : "—"],
      ["TÉCNICO", iv.tecnico ?? "—"], ["LUGAR", LUGAR[iv.lugar ?? ""] ?? iv.lugar ?? "—"],
      ["HORARIO", horario], ["ORDEN DE FLOTA", iv.ordenFlota?.trim() || "—"],
    ],
    averias: (iv.incidencias ?? [])
      .filter((i) => Array.isArray(i?.averias) && i.averias.length)
      .map((i) => `${i.codigo ?? "—"}: ${(i.averias ?? []).join(" · ")}${i.gravedad ? ` (${i.gravedad})` : ""}`),
    informe: (iv.resumenIa?.trim() || iv.resumen?.trim() || "—"),
    antes: ruedasPlano(antes, cambio, true),
    despues: ruedasPlano(despues, cambio, false),
    resumen: {
      montados: montadas.length, montadosTexto: marcasMontadas.join(", "),
      retirados: retiradas.length, retiradosTexto: [...porDestino.entries()].map(([d, n]) => `${n} a ${d.toLowerCase()}`).join(" · "),
      mmAntes: media(codCambiados.map((c) => mmAntes.get(c) ?? null)),
      mmDespues: media(codCambiados.map((c) => mmDespues.get(c) ?? null)),
    },
    operaciones,
    servicios: servicios.map((s) => ({
      nombre: s.nombre,
      cantidad: `${String(s.cantidad).replace(".", ",")}${s.unidad === "hora" ? " h" : s.unidad === "km" ? " km" : ""}`,
    })),
    mediciones,
    medicionesDeRevision: medicionRevision != null,
    firmas: {
      tecnico: iv.firmaTecnicoNombre ?? iv.tecnico,
      cliente: iv.firmaClienteNombre,
      clienteDetalle: [dniCorto(iv.firmaClienteDni) ? `DNI ${dniCorto(iv.firmaClienteDni)}` : null, fechaHora(iv.firmadoAt) || null]
        .filter(Boolean).join(" · ") || null,
    },
  };
}

export { coma };
