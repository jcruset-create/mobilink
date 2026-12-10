/**
 * Fase 2 · F2-1 — Plano real de ruedas de un vehículo vinculado, para Assist.
 *
 * Funciones PURAS (sin base de datos ni red): fusionan lo que ya se lee de
 * TyreControl por dos caminos y deciden qué ve cada uno.
 *
 *   · `planoTc` (server/otf/neumaticosTcServicio.ts) trae la GEOMETRÍA: imagen
 *     del chasis y coordenadas calibradas de cada posición.
 *   · `estadoDeVehiculo` (./estadoVehiculo.ts) trae la GOMA: lo montado en cada
 *     posición (marca, modelo, medida, DOT, serie, RFID, profundidad de TC), la
 *     última revisión y el testigo de cambio `montajeActualId`.
 *
 * Se cruzan por `posicionId` (los dos son `tc_posiciones_vehiculo.id`). Si el
 * tipo no tiene coordenadas, se toman las de `generarPosiciones` por código; y
 * `cotejarPlano` dice si el plano cuadra con la configuración de ejes.
 *
 * Las dos profundidades (la de TC y la de la última revisión) van SEPARADAS en
 * la respuesta del panel, igual que en `NeumaticoTc`: fundirlas inventaría un
 * dato. Solo la vista del técnico da «la última disponible», diciendo de dónde
 * sale.
 */

import type { Plano } from "../otf/neumaticosTcServicio.ts";
import { cotejarPlano, generarPosiciones } from "./posicionesDesdeConfig.ts";
import type { EstadoVehiculoTc, PosicionTc } from "./types.ts";

/** Llave de la unidad. Además hace falta `TC_VINCULO_EMPRESA=1`. */
export function ruedasEncendido(env: Record<string, string | undefined> = process.env): boolean {
  return String(env.TC_RUEDAS ?? "").trim() === "1";
}

export type PosicionRueda = {
  posicionId: string | null;
  codigo: string;
  nombre: string | null;
  eje: number | null;
  lado: string | null;
  interiorExterior: string | null;
  x: number | null; y: number | null; w: number | null; h: number | null;
  montajeActualId: string | null;
  /** Neumático montado según TC (`tc_neumaticos.id`). Va con `montajeActualId`: o los dos o ninguno. */
  neumaticoId: string | null;
  neumatico: {
    marca: string | null; modelo: string | null; medida: string | null; dot: string | null;
    serie: string | null; rfid: string | null; estado: string | null; profActualMm: number | null;
  } | null;
  revision: {
    profMm: number | null; presionBar: number | null; fecha: string | null;
    alerta: boolean; neumaticoAusente: boolean; noAccesible: boolean;
  } | null;
};

export type PlanoRuedas = {
  imagenUrl: string | null;
  configuracion: string | null;
  /** De dónde salen las coordenadas: calibradas en TC, generadas por la configuración, o ninguna. */
  coordenadas: "tc" | "configuracion" | "ninguna";
  /** Hay imagen y todas las posiciones tienen coordenadas: se pinta sobre la imagen. */
  calibrado: boolean;
  cuadra: boolean;
  faltan: string[];
  sobran: string[];
  posiciones: PosicionRueda[];
};

const conCoords = (p: { x: number | null; y: number | null }) => p.x != null && p.y != null;

/**
 * Plano + estado → una posición por rueda, con su goma.
 *
 * Manda la lista de posiciones ACTIVAS del plano (la misma que pinta TC). Si el
 * plano no llega (tipo sin leer) se usan las del estado. Una posición del
 * estado que no está en el plano no se pinta: no tendría sitio en la imagen y
 * el aviso de «no cuadra» ya lo dice.
 */
export function fusionarPlano(plano: Plano | null, estado: EstadoVehiculoTc | null): PlanoRuedas | null {
  const config = plano?.tipo.config ?? null;
  const porId = new Map<string, PosicionTc>((estado?.posiciones ?? []).map((p) => [p.posicionId, p]));

  let base: Omit<PosicionRueda, "montajeActualId" | "neumaticoId" | "neumatico" | "revision">[] = plano
    ? plano.posiciones.map((p) => ({
        posicionId: p.id, codigo: p.codigo, nombre: p.nombre ?? null, eje: p.eje ?? null, lado: p.lado ?? null,
        interiorExterior: p.interiorExterior ?? null, x: p.x ?? null, y: p.y ?? null, w: p.w ?? null, h: p.h ?? null,
      }))
    : (estado?.posiciones ?? []).map((p) => ({
        posicionId: p.posicionId, codigo: p.codigoPosicion, nombre: p.nombre, eje: p.eje, lado: p.lado,
        interiorExterior: p.interiorExterior, x: null, y: null, w: null, h: null,
      }));

  // El tipo no tiene posiciones en TC: plano geométrico de la configuración, sin goma.
  let coordenadas: PlanoRuedas["coordenadas"] = base.length && base.every(conCoords) ? "tc" : "ninguna";
  const generadas = generarPosiciones(config);
  if (!base.length && generadas.length) {
    base = generadas.map((g) => ({
      posicionId: null, codigo: g.codigo_posicion, nombre: g.nombre, eje: g.eje, lado: g.lado,
      interiorExterior: g.interior_exterior, x: g.pos_x, y: g.pos_y, w: g.pos_w, h: g.pos_h,
    }));
    coordenadas = "configuracion";
  } else if (coordenadas === "ninguna" && generadas.length) {
    // Sin calibrar en TC: las coordenadas de la configuración, por código.
    const g = new Map(generadas.map((x) => [x.codigo_posicion, x]));
    base = base.map((p) => {
      if (conCoords(p)) return p;
      const x = g.get(p.codigo);
      return x ? { ...p, x: x.pos_x, y: x.pos_y, w: x.pos_w, h: x.pos_h } : p;
    });
    if (base.every(conCoords)) coordenadas = "configuracion";
  }
  if (!base.length) return null;

  const cotejo = cotejarPlano(config, base.map((p) => p.codigo));
  const imagenUrl = plano?.imagenUrl ?? null;
  return {
    imagenUrl,
    configuracion: config,
    coordenadas,
    calibrado: !!imagenUrl && base.every(conCoords),
    cuadra: cotejo.cuadra,
    faltan: cotejo.faltan,
    sobran: cotejo.sobran,
    posiciones: base.map((p) => {
      const e = p.posicionId ? porId.get(p.posicionId) : undefined;
      const n = e?.neumatico ?? null;
      const r = e?.ultimaRevision ?? null;
      return {
        ...p,
        montajeActualId: e?.montajeActualId ?? null,
        neumaticoId: n?.neumaticoId ?? null,
        neumatico: n ? {
          marca: n.marca, modelo: n.modelo, medida: n.medida, dot: n.dot, serie: n.numeroSerie, rfid: n.rfid,
          estado: n.estado || null, profActualMm: n.profundidadActualMm,
        } : null,
        revision: r ? {
          profMm: r.profundidadMm, presionBar: r.ultimaPresionBar, fecha: r.fecha, alerta: r.alertaGenerada,
          neumaticoAusente: r.neumaticoAusente, noAccesible: r.noAccesible,
        } : null,
      };
    }),
  };
}

/* ── Vista del técnico (D3) ──────────────────────────────────────────────── */

/**
 * Lo que ve el técnico de cada rueda. LISTA BLANCA, campo a campo (D3):
 * posición, marca, medida, modelo, DOT, identificación y última profundidad.
 * Nada de empresa, ids de TC, presiones, alertas, estados ni nada económico.
 * Se construye desde cero; nunca con `...` de un objeto más rico.
 */
export type PosicionTecnico = {
  codigo: string; eje: number | null; lado: string | null; interiorExterior: string | null;
  x: number | null; y: number | null; w: number | null; h: number | null;
  neumatico: {
    marca: string | null; modelo: string | null; medida: string | null; dot: string | null;
    identificacion: { serie: string | null; rfid: string | null };
  } | null;
  ultimaProfundidad: { mm: number; origen: "tc" | "revision"; fecha: string | null } | null;
};

export type PlanoTecnico = {
  imagenUrl: string | null; calibrado: boolean; cuadra: boolean; posiciones: PosicionTecnico[];
};

/** La última profundidad disponible: la de TC; si no hay, la de la última revisión. Dice cuál es. */
export function ultimaProfundidad(p: PosicionRueda): PosicionTecnico["ultimaProfundidad"] {
  if (p.neumatico?.profActualMm != null) return { mm: p.neumatico.profActualMm, origen: "tc", fecha: null };
  if (p.neumatico && p.revision?.profMm != null) return { mm: p.revision.profMm, origen: "revision", fecha: p.revision.fecha };
  return null;
}

export function planoParaTecnico(plano: PlanoRuedas | null, conDatos: boolean): PlanoTecnico | null {
  if (!plano) return null;
  return {
    imagenUrl: plano.imagenUrl,
    calibrado: plano.calibrado,
    cuadra: plano.cuadra,
    posiciones: plano.posiciones.map((p) => ({
      codigo: p.codigo, eje: p.eje, lado: p.lado, interiorExterior: p.interiorExterior,
      x: p.x, y: p.y, w: p.w, h: p.h,
      neumatico: conDatos && p.neumatico ? {
        marca: p.neumatico.marca, modelo: p.neumatico.modelo, medida: p.neumatico.medida, dot: p.neumatico.dot,
        identificacion: { serie: p.neumatico.serie, rfid: p.neumatico.rfid },
      } : null,
      ultimaProfundidad: conDatos ? ultimaProfundidad(p) : null,
    })),
  };
}

/** Solo la geometría: para un vínculo restringido (empresa fuera del ámbito). Sin goma ni ids de TC. */
export function soloGeometria(plano: PlanoRuedas | null): PlanoRuedas | null {
  if (!plano) return null;
  return {
    ...plano,
    posiciones: plano.posiciones.map((p) => ({ ...p, posicionId: null, montajeActualId: null, neumaticoId: null, neumatico: null, revision: null })),
  };
}

/* ── Posición de un vehículo, para las operaciones de ruedas ─────────────── */

/**
 * Normalización ÚNICA que se admite al buscar un código de posición: quitar
 * espacios de los extremos y pasar a mayúsculas. Nada más: `E1IZQ` NO es
 * `E1_IZQ` ni `E1-IZQ` es `E1_IZQ`. Si se «arreglase» el código, una
 * operación podría acabar en una rueda que nadie eligió.
 */
export const codigoPosicionLimpio = (v: unknown): string => (typeof v === "string" ? v.trim().toUpperCase() : "");

/**
 * La posición REAL de TC con ese código en este plano, o null.
 *
 * Solo cuenta una posición con `posicionId` (existe en `tc_posiciones_vehiculo`
 * para el tipo del vehículo). Las posiciones generadas por la configuración de
 * ejes (tipo sin calibrar) no son de TC y no sirven para operar.
 */
export function posicionDelPlano(plano: PlanoRuedas | null, codigo: unknown): PosicionRueda | null {
  const c = codigoPosicionLimpio(codigo);
  if (!plano || !c) return null;
  return plano.posiciones.find((p) => p.posicionId != null && codigoPosicionLimpio(p.codigo) === c) ?? null;
}
