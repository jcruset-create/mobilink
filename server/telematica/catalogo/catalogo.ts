/**
 * Catálogo AVL: qué es cada identificador y cómo se lee su valor.
 *
 * Tiene dos capas, y no se mezclan:
 *
 *   1. La TABLA OFICIAL del fabricante (`fmc650.generado.ts`), tal cual, con
 *      sus erratas. Se regenera con `scripts/telematica-generar-catalogo.py`.
 *   2. Las REVISIONES de este fichero: los pocos identificadores que hemos
 *      estudiado uno a uno, con su nombre en castellano, la unidad en la que
 *      los entrega Mobilink y de dónde sale cada afirmación.
 *
 * Reglas:
 *   - Lo que no está en ninguna de las dos capas NO se interpreta: se devuelve
 *     el valor crudo y `conocido: false`. Aquí no se inventan identificadores.
 *   - NINGÚN identificador está validado todavía con un FMC650 real. El campo
 *     `validadoEnHardware` existe para que eso se vea en cada dato y no solo
 *     en la documentación; hoy es `false` en todos.
 *   - El receptor NO usa este catálogo: guarda los valores crudos con su
 *     tamaño. Así una corrección de aquí reinterpreta todo el histórico sin
 *     tocar un solo registro.
 */

import type { ElementosIo, ValorIo } from "../protocolo/tipos.ts";
import { FILAS_FMC650, ORIGEN_FMC650, type FilaOficial } from "./fmc650.generado.ts";

export type TipoAvl = FilaOficial[4];

export type DefinicionOficial = {
  id: number;
  nombre: string;
  /** Tamaño publicado: «1», «2», «4», «8», «1-8», «Variable»… */
  bytes: string | null;
  bytesFijos: number | null;
  tipo: TipoAvl;
  minimo: string | null;
  maximo: string | null;
  /** Multiplicador tal y como se publica («0,001», «0.01*»…). */
  multiplicador: string | null;
  /** El mismo como número, solo cuando no admite dudas. */
  factor: number | null;
  unidad: string | null;
  secciones: readonly string[];
};

/** Lo que hemos estudiado de un identificador, además de lo que publica el fabricante. */
export type Revision = {
  nombre: string;
  /** Factor que se aplica al valor crudo. Sustituye al oficial. */
  factor: number;
  /** Unidad del valor ya multiplicado. */
  unidad: string | null;
  /** Qué clase de dato es. Sirve para no confundir odómetros entre sí. */
  naturaleza?: "odometro_vehiculo" | "odometro_equipo" | "odometro_trayecto" | "odometro_adaptador";
  /** De dónde sale y qué falta por confirmar. */
  nota: string;
};

const REVISIONES: ReadonlyMap<number, Revision> = new Map<number, Revision>([
  [239, { nombre: "Contacto", factor: 1, unidad: null, nota: "0 apagado, 1 encendido. La fuente del contacto se configura en el equipo." }],
  [240, { nombre: "Movimiento", factor: 1, unidad: null, nota: "0 parado, 1 en movimiento, según el acelerómetro o la fuente configurada." }],
  [21, { nombre: "Cobertura móvil", factor: 1, unidad: null, nota: "Escala de 0 a 5." }],
  [200, { nombre: "Modo de reposo", factor: 1, unidad: null, nota: "0 despierto; el resto, modos de ahorro. Con RS-485 importa: se apaga en reposo." }],
  [24, { nombre: "Velocidad", factor: 1, unidad: "km/h", nota: "Velocidad del equipo; la fuente (GNSS u otra) depende de la configuración." }],
  [181, { nombre: "PDOP del GNSS", factor: 0.1, unidad: null, nota: "Multiplicador 0,1 según la tabla oficial." }],
  [182, { nombre: "HDOP del GNSS", factor: 0.1, unidad: null, nota: "Multiplicador 0,1 según la tabla oficial." }],
  [
    66,
    {
      nombre: "Tensión de alimentación",
      factor: 0.001,
      unidad: "V",
      nota: "Llega en milivoltios (rango 0–30000, multiplicador 0,001).",
    },
  ],
  [
    67,
    {
      nombre: "Tensión de la batería interna",
      factor: 0.001,
      unidad: "V",
      nota:
        "Llega en MILIVOLTIOS, igual que el 66 (rango 0–30000, multiplicador 0,001). La auditoría de Fase 0 decía " +
        "«en voltios»: era un error y se corrigió en la Fase 0.1.",
    },
  ],
  [68, { nombre: "Corriente de la batería interna", factor: 1, unidad: "mA", nota: "Miliamperios, sin multiplicador." }],
  [
    216,
    {
      nombre: "Odómetro total del equipo",
      factor: 0.001,
      unidad: "km",
      naturaleza: "odometro_equipo",
      nota:
        "Llega en metros. Mientras Teltonika no confirme el efecto del parámetro 117 (origen del odómetro), se trata " +
        "como distancia ACUMULADA POR EL DISPOSITIVO desde su instalación, no como el kilometraje del vehículo.",
    },
  ],
  [
    199,
    {
      nombre: "Odómetro del trayecto",
      factor: 0.001,
      unidad: "km",
      naturaleza: "odometro_trayecto",
      nota: "Llega en metros. Distancia del trayecto o entre registros, según el modo configurado. Nunca es un kilometraje absoluto.",
    },
  ],
  [
    192,
    {
      nombre: "Odómetro del vehículo (tacógrafo / FMS)",
      factor: 0.001,
      unidad: "km",
      naturaleza: "odometro_vehiculo",
      nota:
        "Llega en metros. Es el candidato a kilometraje real por FMS, y solo vale junto con el 48, que dice de dónde " +
        "viene. Pendiente de probar en vehículo: no está documentado que funcione sin tacógrafo.",
    },
  ],
  [
    48,
    {
      nombre: "Origen de los datos del tacógrafo",
      factor: 1,
      unidad: null,
      nota: "El valor 4 indica FMS. Los demás valores están en la página de origen; se anotarán al validarlos.",
    },
  ],
  [
    36,
    {
      nombre: "Kilometraje del cuadro (adaptador CAN)",
      factor: 0.001,
      unidad: "km",
      naturaleza: "odometro_adaptador",
      nota: "Llega en metros. Solo existe con un adaptador LV-CAN200, ALL-CAN300 o ECAN02, y depende del modelo de vehículo.",
    },
  ],
  [
    16,
    {
      nombre: "Kilometraje contado por el adaptador CAN",
      factor: 0.001,
      unidad: "km",
      naturaleza: "odometro_adaptador",
      nota: "Llega en metros. Lo cuenta el adaptador: no es la lectura del cuadro.",
    },
  ],
]);

const OFICIALES: ReadonlyMap<number, DefinicionOficial> = new Map(
  FILAS_FMC650.map((f) => [
    f[0],
    {
      id: f[0],
      nombre: f[1],
      bytes: f[2],
      bytesFijos: f[3],
      tipo: f[4],
      minimo: f[5],
      maximo: f[6],
      multiplicador: f[7],
      factor: f[8],
      unidad: f[9],
      secciones: f[10],
    },
  ]),
);

export const ORIGEN_DEL_CATALOGO = ORIGEN_FMC650;

export function definicionOficial(id: number): DefinicionOficial | null {
  return OFICIALES.get(id) ?? null;
}

export function revision(id: number): Revision | null {
  return REVISIONES.get(id) ?? null;
}

export function identificadoresOficiales(): number[] {
  return [...OFICIALES.keys()];
}

export function identificadoresRevisados(): number[] {
  return [...REVISIONES.keys()];
}

export type ValorInterpretado = {
  id: number;
  /** false: el identificador no está en la tabla oficial. No se interpreta nada. */
  conocido: boolean;
  /** true: lo hemos estudiado y tiene revisión propia. */
  revisado: boolean;
  /** Hoy siempre false. Pasará a true identificador a identificador, con el equipo delante. */
  validadoEnHardware: false;
  nombre: string | null;
  /** Tamaño con el que llegó. */
  bytes: 1 | 2 | 4 | 8 | "x";
  /** Lo que llegó, sin tocar. */
  crudo: ValorIo;
  /**
   * Valor con el signo y el factor aplicados. null si no se puede dar con
   * garantías: identificador desconocido, dato binario o de texto, o un entero
   * de 8 bytes que no cabe en un número.
   */
  valor: number | null;
  unidad: string | null;
  /** Por qué `valor` es null o qué hay que tener presente al leerlo. */
  avisos: string[];
};

function conSigno(valor: number, bytes: 1 | 2 | 4): number {
  const limite = 2 ** (bytes * 8);
  return valor >= limite / 2 ? valor - limite : valor;
}

/** Quita los ceros de coma flotante de multiplicar por 0,001 o 0,1. */
function redondear(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/**
 * Interpreta un elemento tal y como lo guarda el receptor.
 *
 * `bytes` es el tamaño con el que viajó (el grupo de `ElementosIo`), y no es
 * un adorno: sin él no se sabe si 65535 es un 65535 o un −1.
 */
export function interpretar(id: number, crudo: ValorIo, bytes: 1 | 2 | 4 | 8 | "x"): ValorInterpretado {
  const oficial = OFICIALES.get(id);
  const rev = REVISIONES.get(id);
  const base: ValorInterpretado = {
    id,
    conocido: !!oficial,
    revisado: !!rev,
    validadoEnHardware: false,
    nombre: rev?.nombre ?? oficial?.nombre ?? null,
    bytes,
    crudo,
    valor: null,
    unidad: null,
    avisos: [],
  };

  if (!oficial) {
    base.avisos.push("identificador_fuera_del_catalogo");
    return base;
  }
  if (bytes === "x" || oficial.tipo === "hex" || oficial.tipo === "ascii") {
    base.avisos.push("dato_no_numerico");
    return base;
  }
  if (oficial.tipo === "desconocido") {
    base.avisos.push("tipo_sin_documentar");
    return base;
  }
  if (typeof crudo !== "number") {
    base.avisos.push("entero_de_8_bytes_fuera_de_rango_seguro");
    return base;
  }
  if (oficial.bytesFijos !== null && oficial.bytesFijos !== bytes) {
    // Se interpreta con el tamaño REAL; el aviso deja constancia de la diferencia.
    base.avisos.push(`tamano_distinto_del_publicado=${oficial.bytesFijos}`);
  }

  let n = crudo;
  if (oficial.tipo === "con_signo") {
    if (bytes === 8) {
      base.avisos.push("signo_de_8_bytes_sin_interpretar");
      return base;
    }
    n = conSigno(crudo, bytes);
  }

  if (rev) {
    base.valor = redondear(n * rev.factor);
    base.unidad = rev.unidad;
    return base;
  }

  if (oficial.multiplicador !== null && oficial.factor === null) {
    // P. ej. «0.01*»: el asterisco remite a una nota de la página. No se adivina.
    base.avisos.push("multiplicador_ambiguo");
    base.valor = n;
    base.unidad = null;
    return base;
  }
  if (oficial.factor !== null && oficial.factor !== 0) {
    base.valor = redondear(n * oficial.factor);
    base.unidad = oficial.unidad;
    base.avisos.push("factor_oficial_sin_revisar");
    return base;
  }
  base.valor = n;
  base.unidad = oficial.unidad;
  return base;
}

/** Interpreta todos los elementos de un registro, ordenados por identificador. */
export function interpretarElementos(io: ElementosIo): ValorInterpretado[] {
  const salida: ValorInterpretado[] = [];
  for (const [grupo, bytes] of [
    ["1", 1],
    ["2", 2],
    ["4", 4],
    ["8", 8],
  ] as const) {
    for (const [id, valor] of Object.entries(io[grupo] ?? {})) salida.push(interpretar(Number(id), valor, bytes));
  }
  for (const [id, valor] of Object.entries(io.x ?? {})) salida.push(interpretar(Number(id), valor, "x"));
  return salida.sort((a, b) => a.id - b.id);
}
