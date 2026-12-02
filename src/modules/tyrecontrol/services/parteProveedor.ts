/**
 * El parte de trabajo del proveedor, traducido a lo nuestro.
 *
 * El taller manda un PDF escaneado —«El Gegant del Pneumàtic», Comercial Sea—
 * con lo que le ha hecho al vehículo: las presiones y profundidades de cada
 * rueda, cuáles ha cambiado, qué gomas ha puesto y qué ha facturado. Hoy eso
 * se teclea a mano en TyreControl, ocho filas por parte, y por eso casi nunca
 * se teclea.
 *
 * Aquí está la parte que DECIDE, sin red ni navegador: qué fila es qué rueda,
 * qué es un cambio y qué es solo una medición, qué goma se ha montado y qué
 * no cuadra. Lo que lee el papel es un modelo de IA y vive en el servidor;
 * lo que lo escribe es `tc_guardar_parte_guiado`, que ya existe. En medio,
 * esto: código puro, con pruebas, y una persona que confirma antes de guardar.
 *
 * ── La regla que manda ──────────────────────────────────────────────────────
 *
 * Ante la duda, NO se escribe. Un número mal atribuido a una rueda no da un
 * error: da un dato creíble y falso que entra en el histórico del neumático y
 * descuadra lo que ha durado. Por eso cada cosa que no encaja sale como aviso
 * —o como error, si impide seguir— y la resuelve quien confirma.
 */

import { baseMedida, medidaCanonica } from "./medidas";

// ── Lo que devuelve el lector del papel ─────────────────────────────────────

/** Una fila del cuadro «EXAMEN DEL VEHÍCULO». */
export interface FilaParteProveedor {
  /** El número de rueda del croquis del proveedor: 1, 2, 3… */
  posicion: number | null;
  presion_bar: number | null;
  /** Profundidad interior y exterior. El papel trae las dos. */
  mm_int: number | null;
  mm_ext: number | null;
  /** «NUEV», «RECAU»… o vacío si solo se midió. */
  operacion: string | null;
  montadas: string | null;
  quitadas: string | null;
}

/** Una línea de «PRODUCTOS Y SERVICIOS». */
export interface ProductoParteProveedor {
  descripcion: string;
  unidades: number | null;
  precio_unitario: number | null;
  precio_total: number | null;
}

/**
 * Una goma de las tablas de la orden de reparación: «desmontados/permutados»
 * y «montados/permutados». A mano, con su serie y su DOT.
 */
export interface GomaDelParte {
  posicion: number | null;
  marca: string | null;
  medida: string | null;
  modelo: string | null;
  /** Tal cual; «BORRADO» cuando el taller no lo ha podido leer en la goma. */
  numero_serie: string | null;
  dot: string | null;
  /** Profundidad con la que sale (en las desmontadas). */
  mm: number | null;
  /** Columna «Destino»: D, R, AT, AF, RE, MV… Casi siempre vacía. */
  destino: string | null;
}

/**
 * Los dos impresos del taller que se saben leer.
 *
 * - `examen`: el «EXAMEN DEL VEHÍCULO» del PT, con presión y profundidad de
 *   cada rueda y «NUEV» en las cambiadas.
 * - `orden_reparacion`: la hoja de la O.R. rellenada a mano, con una tabla de
 *   gomas que salen y otra de gomas que entran, cada una con serie y DOT. Suele
 *   llegar grapada a su albarán, que es de donde sale el precio.
 */
export type FormatoParte = "examen" | "orden_reparacion";

/** El parte entero tal como lo lee el modelo. Todo puede venir a null. */
export interface LecturaParteProveedor {
  /** null o ausente en las lecturas de antes de que hubiera dos formatos: examen. */
  formato?: FormatoParte | null;
  pt_numero: string | null;
  /** Nº O.R. de la hoja a mano. */
  or_numero?: string | null;
  albaran_numero?: string | null;
  /** El croquis marcado en la O.R.: "C2-4", "C2-4-2", "R2-2"… */
  croquis?: string | null;
  desmontados?: GomaDelParte[];
  montados?: GomaDelParte[];
  fecha: string | null;
  matricula: string | null;
  numero_unidad: string | null;
  km: number | null;
  cliente_nombre: string | null;
  cliente_cif: string | null;
  tecnico: string | null;
  filas: FilaParteProveedor[];
  productos: ProductoParteProveedor[];
  confianza: number | null;
  aviso: string | null;
}

// ── Lo que se le propone a quien confirma ───────────────────────────────────

/** Una posición del plano del vehículo, lo justo que hace falta de ella. */
export interface PosicionDelPlano {
  id: string;
  codigo_posicion: string;
  nombre?: string | null;
  eje?: number | null;
  orden_visual: number;
}

export interface MedicionPropuesta {
  /** El número que traía el papel. */
  numero: number;
  posicionId: string;
  codigo: string;
  presionBar: number | null;
  profundidadMm: number | null;
  /** Las dos lecturas, para poder mirarlas al confirmar. */
  mmInt: number | null;
  mmExt: number | null;
}

export interface CambioPropuesto {
  numero: number;
  posicionId: string;
  codigo: string;
  /** Lo que ponía en la columna OP.: «NUEV», «RECAU»… */
  operacion: string;
  /** La goma que sale, cuando el parte la describe (orden de reparación). */
  sale?: { numeroSerie: string | null; dot: string | null; mm: number | null; destino: string | null };
  /** Y la que entra, con lo que hace falta para darla de alta con su serie. */
  entra?: {
    numeroSerie: string | null; dot: string | null;
    marca: string | null; medida: string | null; modelo: string | null;
  };
}

export interface NeumaticoDelParte {
  /** La línea del papel, tal cual. */
  texto: string;
  /** Medida ya en nuestra forma: "295/80R22.5". */
  medida: string;
  unidades: number;
  precioUnitario: number | null;
}

export interface ServicioPropuesto {
  /** Código de `tc_cat_servicios`. */
  codigo: string;
  cantidad: number;
  /** La línea del papel de la que sale, para poder cotejarla. */
  origen: string;
}

export interface PropuestaParte {
  /** Las que se guardan: las de las ruedas que NO se tocaron. */
  mediciones: MedicionPropuesta[];
  /**
   * Las de las ruedas que se cambiaron, que se enseñan pero NO se guardan.
   *
   * En el parte real, las posiciones con «NUEV» traen 14,9 y 15,2 mm: son las
   * de la goma que se acaba de poner, no las de la que se ha tirado. Guardarlas
   * como medición de la posición diría que la goma retirada tenía 15 mm, que es
   * justo lo contrario de lo que pasó, y esa cifra acabaría en el informe de
   * coste por kilómetro del neumático desmontado.
   *
   * La goma nueva ya entra con la profundidad de dibujo de su referencia
   * cuando se monta, así que no se pierde nada.
   */
  medicionesDeGomaNueva: MedicionPropuesta[];
  cambios: CambioPropuesto[];
  servicios: ServicioPropuesto[];
  /** Las líneas de producto que no se han sabido casar con nuestro catálogo. */
  serviciosSinCasar: string[];
  neumatico: NeumaticoDelParte | null;
  /** Cosas que mirar, pero que no impiden guardar. */
  avisos: string[];
  /** Cosas que sí lo impiden. */
  errores: string[];
}

// ── Piezas ──────────────────────────────────────────────────────────────────

/**
 * Las ruedas del papel, numeradas como las numera el papel.
 *
 * ── Y no es contar de uno en uno ────────────────────────────────────────────
 *
 * El croquis del impreso tiene CUADRÍCULA: cada eje se lleva su bloque de
 * huecos, los ocupe o no. El eje directriz son dos (1 y 2, que no lleva
 * gemelos), y cada eje de atrás son cuatro: exterior izquierda, interior
 * izquierda, interior derecha, exterior derecha.
 *
 * Por eso en el parte real de un autocar 2x4x2 —ocho ruedas— la última rueda
 * es la número 10 y no la 8: su tercer eje es simple, así que ocupa los dos
 * huecos de FUERA de su bloque (7 y 10) y deja vacíos los dos de dentro (8 y
 * 9), que en el dibujo salen como dos recuadros en blanco.
 *
 * Contar de uno en uno daba 8 y habría rechazado el parte entero por «trae la
 * rueda 10 y el vehículo tiene 8 posiciones». Peor aún: en un vehículo con
 * dos ejes traseros simples habría casado la 7 con la rueda equivocada sin
 * decir nada.
 *
 * Con todos los ejes gemelos las dos cuentas coinciden, que es por lo que el
 * error no se veía con el autocar de 10 ruedas.
 *
 * Devuelve null cuando el plano no encaja en esta cuadrícula (un eje de tres
 * ruedas, o sin número de eje): entonces no se sabe numerar, y no saberlo se
 * dice, no se aproxima.
 */
export function numeracionDelProveedor(
  posiciones: PosicionDelPlano[],
): Map<number, PosicionDelPlano> | null {
  if (posiciones.length === 0) return null;
  if (posiciones.some((p) => p.eje == null)) return null;

  const ejes = new Map<number, PosicionDelPlano[]>();
  for (const p of posiciones) {
    const e = p.eje as number;
    ejes.set(e, [...(ejes.get(e) ?? []), p]);
  }

  const mapa = new Map<number, PosicionDelPlano>();
  let hueco = 0;
  const numerosDeEje = [...ejes.keys()].sort((a, b) => a - b);

  numerosDeEje.forEach((numeroEje, i) => {
    const ruedas = (ejes.get(numeroEje) as PosicionDelPlano[])
      .sort((a, b) => a.orden_visual - b.orden_visual);
    // El directriz son dos huecos; los de atrás, cuatro. Salvo que el
    // directriz venga gemelo, que entonces también son cuatro.
    const ancho = i === 0 && ruedas.length <= 2 ? 2 : 4;

    if (ruedas.length === ancho) {
      ruedas.forEach((r, j) => mapa.set(hueco + j + 1, r));
    } else if (ruedas.length === 2 && ancho === 4) {
      // Eje simple en un bloque de cuatro: los dos de FUERA.
      mapa.set(hueco + 1, ruedas[0]);
      mapa.set(hueco + 4, ruedas[1]);
    } else {
      hueco = -1; // marca de que no se sabe
    }
    if (hueco >= 0) hueco += ancho;
  });

  return hueco < 0 ? null : mapa;
}

/** ¿Esta fila dice que se cambió la rueda, o solo que se midió? */
export function esCambio(operacion: string | null | undefined): boolean {
  const t = (operacion ?? "").trim().toUpperCase();
  if (!t) return false;
  // «NUEV» es como lo abrevia el parte. Se admiten las formas largas y el
  // recauchutado, que también es una goma que entra. «NU-CL» y «US-CL» son
  // nueva y usada DEL CLIENTE (de su almacén): también entra una goma.
  return /^(N|NUEV|NUEVA|NUEVAS|NUEVO|NUEVOS|RECAU|RECAUCHUTAD[AO]S?)$/.test(t)
    || /^(NU|US)\s*-?\s*CL$/.test(t)
    || /^(NUEVA|USADA)S?\s+CLIENTE$/.test(t);
}

/**
 * La profundidad que se guarda cuando el papel trae interior y exterior.
 *
 * La MENOR de las dos. Es la que manda para decidir si la goma está para
 * cambiar: una rueda con 14 mm por fuera y 3 por dentro está gastada, y
 * quedarse con la media —o con la de fuera— la daría por buena.
 */
export function profundidadDeFila(mmInt: number | null, mmExt: number | null): number | null {
  const v = [mmInt, mmExt].filter((x): x is number => typeof x === "number" && x > 0);
  return v.length ? Math.min(...v) : null;
}

/** La medida que se lee en una línea de producto, ya en nuestra forma. */
export function medidaDeTexto(texto: string): string | null {
  // El papel escribe "295/80X22.5"; el catálogo, "295/80R22.5".
  const t = texto.toUpperCase().replace(/(\d)\s*X\s*(\d)/g, "$1R$2");
  const m = t.match(/\d{3}\s*\/\s*\d{2}\s*R\s*\d{2}([.,]\d)?/);
  return m ? medidaCanonica(m[0]) : null;
}

/**
 * Qué goma se ha montado, de entre las líneas facturadas.
 *
 * Se busca la que TIENE medida de neumático y unidades: el papel mezcla la
 * cubierta con los montajes, los equilibrados y las contrapesas. Si hay varias
 * —un parte que cambia gomas de dos medidas—, se devuelve la de más importe y
 * se avisa, porque repartir cuál va en cada rueda no se puede adivinar.
 */
export function neumaticoDelParte(productos: ProductoParteProveedor[]): {
  neumatico: NeumaticoDelParte | null; avisos: string[];
} {
  const avisos: string[] = [];
  const candidatos = productos
    .map((p) => ({ p, medida: medidaDeTexto(p.descripcion ?? "") }))
    .filter((c) => c.medida && (c.p.unidades ?? 0) > 0 && (c.p.precio_total ?? 0) > 0);

  if (candidatos.length === 0) return { neumatico: null, avisos };

  candidatos.sort((a, b) => (b.p.precio_total ?? 0) - (a.p.precio_total ?? 0));
  if (candidatos.length > 1) {
    avisos.push(
      `El parte factura ${candidatos.length} medidas distintas de neumático. Se propone ` +
      `«${candidatos[0].p.descripcion}»; comprueba qué goma va en cada rueda.`);
  }
  const g = candidatos[0];
  return {
    neumatico: {
      texto: g.p.descripcion,
      medida: g.medida as string,
      unidades: g.p.unidades as number,
      precioUnitario: g.p.precio_unitario ?? null,
    },
    avisos,
  };
}

/**
 * El servicio de nuestro catálogo que corresponde a una línea del proveedor.
 *
 * Por palabras y en un solo sitio, porque cada taller la escribe a su manera:
 * «MONTAJE FIJACIÓN(QUIT.PONER)CM» y «QUITAR Y PONER RUEDAS» son lo mismo.
 * Lo que no se reconoce devuelve null y lo coloca una persona: inventar un
 * código de servicio es facturar algo que no se hizo.
 */
export function servicioDeProducto(descripcion: string): string | null {
  const t = (descripcion ?? "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();

  if (/EQUILIBRA/.test(t)) return "equilibrado";
  if (/QUIT.*PONER|PONER.*QUIT|FIJACION/.test(t)) return "quitar_poner_rueda";
  if (/MONTAJE|MONTA\b|DESMONTA/.test(t)) return "desmontar_montar_cubierta";
  if (/PINCHAZO|REPARACION DE PINCHAZO/.test(t)) return "pinchazo";
  if (/ALINEA|DIRECCION/.test(t)) return /COMPLEJ/.test(t) ? "alineacion_compleja" : "alineacion_standard";
  if (/VALVULA/.test(t)) return "valvulas";
  if (/ALARGADERA/.test(t)) return "alargaderas";
  return null;
}

// ── El traductor ────────────────────────────────────────────────────────────

export interface ContextoParte {
  /** El plano del tipo del vehículo. */
  posiciones: PosicionDelPlano[];
  /** Los kilómetros que ya tenemos, para contrastar los del papel. */
  kmActual?: number | null;
  /** Medida que lleva el vehículo según su ficha, si la tiene. */
  medidaVehiculo?: string | null;
  /**
   * Lo que TyreControl tiene montado ahora en cada posición. Sirve para
   * comprobar que la goma que el parte dice quitar es la que teníamos.
   */
  montajes?: { posicionId: string; numeroSerie: string | null; dot: string | null }[];
}

/**
 * Traduce el parte leído a lo que se va a guardar, o dice por qué no se puede.
 */
export function interpretarParte(
  lectura: LecturaParteProveedor,
  ctx: ContextoParte,
): PropuestaParte {
  const avisos: string[] = [];
  const errores: string[] = [];

  const numerado = numeracionDelProveedor(ctx.posiciones);
  const porNumero = numerado ?? new Map<number, PosicionDelPlano>();
  if (ctx.posiciones.length === 0) {
    errores.push("Este vehículo no tiene plano de ruedas: sin él no se sabe a qué rueda va cada fila.");
  } else if (!numerado) {
    errores.push(
      "El plano de este vehículo no encaja con la cuadrícula del parte (ejes sin numerar, o un eje " +
      "con un número de ruedas que el impreso no contempla). Hay que meterlo a mano.");
  }

  // Un 0 en el papel es una casilla sin rellenar, no una medida: el impreso
  // de Comercial Sea trae «0 0» en las 23 filas. 0 bar o 0 mm no se miden.
  const positivo = (v: number | null) => (typeof v === "number" && v > 0 ? v : null);
  const filas = (lectura.filas ?? []).map((f) => ({
    ...f, presion_bar: positivo(f.presion_bar), mm_int: positivo(f.mm_int), mm_ext: positivo(f.mm_ext),
  })).filter((f) => {
    if (f.posicion == null) return false;
    // Una fila vacía del cuadro no es una medición: el papel trae 23 huecos.
    return f.presion_bar != null || f.mm_int != null || f.mm_ext != null || !!f.operacion;
  });

  const mediciones: MedicionPropuesta[] = [];
  const medicionesDeGomaNueva: MedicionPropuesta[] = [];
  const cambios: CambioPropuesto[] = [];
  const fuera: number[] = [];
  const repetidas: number[] = [];
  const vistas = new Set<number>();

  for (const f of filas) {
    const n = f.posicion as number;
    const pos = porNumero.get(n);
    if (!pos) { fuera.push(n); continue; }
    if (vistas.has(n)) { repetidas.push(n); continue; }
    vistas.add(n);

    const profundidad = profundidadDeFila(f.mm_int, f.mm_ext);
    const cambiada = esCambio(f.operacion);
    if (f.presion_bar != null || profundidad != null) {
      const m: MedicionPropuesta = {
        numero: n, posicionId: pos.id, codigo: pos.codigo_posicion,
        presionBar: f.presion_bar, profundidadMm: profundidad,
        mmInt: f.mm_int, mmExt: f.mm_ext,
      };
      // Ver el comentario de `medicionesDeGomaNueva`: la medida de una
      // posición que se acaba de cambiar es de la rueda nueva.
      (cambiada ? medicionesDeGomaNueva : mediciones).push(m);
    }
    if (cambiada) {
      cambios.push({ numero: n, posicionId: pos.id, codigo: pos.codigo_posicion,
                     operacion: (f.operacion ?? "").trim() });
    }
  }

  // El croquis no encaja con el plano. No se reparte «lo que quepa»: una
  // medición en la rueda equivocada es peor que ninguna medición.
  if (fuera.length && numerado) {
    errores.push(
      `${fuera.length > 1 ? "Las ruedas" : "La rueda"} ${fuera.join(", ")} del parte no ` +
      `${fuera.length > 1 ? "corresponden" : "corresponde"} a ninguna rueda de este vehículo, que tiene ` +
      `${ctx.posiciones.length}. O el tipo está mal puesto, o este parte no es suyo.`);
  }
  if (repetidas.length) {
    avisos.push(`La rueda ${repetidas.join(", ")} sale más de una vez; se ha tomado la primera.`);
  }

  const { neumatico, avisos: avisosGoma } = neumaticoDelParte(lectura.productos ?? []);
  avisos.push(...avisosGoma);

  if (cambios.length > 0 && !neumatico) {
    avisos.push(
      `El parte cambia ${cambios.length} rueda(s) pero no factura ninguna cubierta: ` +
      `elige a mano qué se ha montado.`);
  }
  if (neumatico && cambios.length > 0 && neumatico.unidades !== cambios.length) {
    avisos.push(
      `Se facturan ${neumatico.unidades} cubiertas y el croquis marca ${cambios.length} ruedas ` +
      `cambiadas. Comprueba cuál de los dos manda.`);
  }
  if (neumatico && ctx.medidaVehiculo &&
      baseMedida(neumatico.medida) !== baseMedida(ctx.medidaVehiculo)) {
    avisos.push(
      `La cubierta facturada (${neumatico.medida}) no es la medida que tiene el vehículo ` +
      `(${ctx.medidaVehiculo}).`);
  }

  // Los kilómetros del papel, contra los que ya teníamos. No se bloquea: un
  // cuentakilómetros cambiado existe, y un parte de hace un mes también.
  if (lectura.km != null && ctx.kmActual != null && ctx.kmActual > 0) {
    if (lectura.km < ctx.kmActual) {
      avisos.push(
        `Los kilómetros del parte (${lectura.km.toLocaleString("es-ES")}) son menores que los ` +
        `que tenemos (${ctx.kmActual.toLocaleString("es-ES")}).`);
    }
  }
  if (lectura.km == null) {
    avisos.push("El parte no trae kilómetros, o no se han podido leer.");
  }
  if (!lectura.pt_numero) {
    errores.push("No se ha leído el número de PT, y es lo que evita que el mismo parte entre dos veces.");
  }
  if (!lectura.matricula) {
    errores.push("No se ha leído la matrícula.");
  }

  const { servicios, sinCasar } = serviciosDe(lectura.productos ?? []);

  return {
    mediciones, medicionesDeGomaNueva, cambios, servicios,
    serviciosSinCasar: sinCasar, neumatico, avisos, errores,
  };
}

/**
 * Los servicios del papel, ya casados con nuestro catálogo.
 *
 * Se agrupan por código, porque dos líneas del papel pueden caer en el mismo
 * servicio nuestro y en el parte son una cantidad, no dos filas.
 */
export function serviciosDe(productos: ProductoParteProveedor[]): {
  servicios: ServicioPropuesto[]; sinCasar: string[];
} {
  const porCodigo = new Map<string, ServicioPropuesto>();
  const sinCasar: string[] = [];
  for (const p of productos) {
    if (medidaDeTexto(p.descripcion ?? "")) continue; // la cubierta no es un servicio
    const codigo = servicioDeProducto(p.descripcion ?? "");
    const cantidad = p.unidades ?? 0;
    if (!codigo) { if ((p.descripcion ?? "").trim()) sinCasar.push(p.descripcion); continue; }
    if (cantidad <= 0) continue;
    const ya = porCodigo.get(codigo);
    if (ya) { ya.cantidad += cantidad; ya.origen += ` · ${p.descripcion}`; }
    else porCodigo.set(codigo, { codigo, cantidad, origen: p.descripcion });
  }
  return { servicios: [...porCodigo.values()], sinCasar };
}

// ── La orden de reparación ─────────────────────────────────────────────────

/**
 * Las ruedas de la O.R., numeradas como las numera ESA hoja: seguidas.
 *
 * No es la cuadrícula del «Examen del vehículo». Los croquis impresos en la
 * O.R. lo dicen sin ambigüedad: en el C2-4-2 el tercer eje, simple, son el 7 y
 * el 8; en el C2-2-4 el segundo eje simple es 3 y 4 y el gemelo de atrás va del
 * 5 al 8. Cada impreso numera a su manera, y usar la cuenta de uno con el
 * otro pondría la medida de una rueda en otra sin que nada fallara.
 *
 * Con todos los ejes gemelos las dos cuentas coinciden; con un eje simple
 * detrás, no.
 */
export function numeracionSeguida(posiciones: PosicionDelPlano[]): Map<number, PosicionDelPlano> {
  const orden = [...posiciones].sort((a, b) =>
    ((a.eje ?? 0) - (b.eje ?? 0)) || (a.orden_visual - b.orden_visual));
  return new Map(orden.map((p, i) => [i + 1, p]));
}

/** "C2-4-2" → [2, 4, 2]. "R2-2" → [2, 2]. null si no se entiende. */
export function ruedasDelCroquis(croquis: string | null | undefined): number[] | null {
  const t = (croquis ?? "").toUpperCase().replace(/\s/g, "");
  const m = /^[A-Z]*(\d(?:-\d)+)$/.exec(t);
  if (!m) return null;
  const ejes = m[1].split("-").map(Number);
  return ejes.every((n) => n === 2 || n === 4) ? ejes : null;
}

/** Ruedas de cada eje del plano, en orden de eje. null si falta el eje. */
export function ruedasDelPlano(posiciones: PosicionDelPlano[]): number[] | null {
  if (posiciones.length === 0 || posiciones.some((p) => p.eje == null)) return null;
  const cuenta = new Map<number, number>();
  for (const p of posiciones) cuenta.set(p.eje as number, (cuenta.get(p.eje as number) ?? 0) + 1);
  return [...cuenta.keys()].sort((a, b) => a - b).map((e) => cuenta.get(e) as number);
}

/**
 * Un número de serie comparable: sin espacios ni guiones y en mayúsculas.
 * null si no hay, o si el taller ha escrito que no se lee («BORRADO»).
 */
export function normalizarSerie(s: string | null | undefined): string | null {
  const t = (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!t || /^(BORRAD[OA]|ILEGIBLE|NOSELEE|SINSERIE|NOVISIBLE)$/.test(t)) return null;
  return t;
}

/** Un DOT comparable: sus cuatro últimas cifras (semana y año). */
export function normalizarDot(s: string | null | undefined): string | null {
  const d = (s ?? "").replace(/\D/g, "");
  return d.length >= 4 ? d.slice(-4) : null;
}

/**
 * ¿La goma que el parte dice quitar es la que teníamos montada?
 *
 * Devuelve null si cuadra, un aviso si no se puede comprobar, o un error si
 * NO cuadra. Lo acordado es que entonces se PARA: o nuestro registro estaba
 * mal o el parte no es de este vehículo, y en los dos casos guardar el cambio
 * encima solo esconde el problema debajo de una operación que parece buena.
 *
 * Primero por serie, que identifica la goma. Si en el papel pone «BORRADO» o
 * nosotros no lo tenemos, por DOT, que no la identifica pero sí descarta: dos
 * gomas de DOT distinto no son la misma.
 */
export function verificarGomaQueSale(
  numero: number,
  sale: { numeroSerie: string | null; dot: string | null },
  nuestra: { numeroSerie: string | null; dot: string | null } | undefined,
): { error?: string; aviso?: string } | null {
  if (!nuestra) {
    return { error:
      `El parte quita una goma de la rueda ${numero} y en TyreControl no hay ninguna montada ahí. ` +
      `Falta registrar lo que llevaba antes de poder anotar el cambio.` };
  }
  const sp = normalizarSerie(sale.numeroSerie);
  const sn = normalizarSerie(nuestra.numeroSerie);
  if (sp && sn) {
    if (sp === sn) return null;
    return { error:
      `En la rueda ${numero} el parte quita la goma ${sp} y en TyreControl está montada la ${sn}. ` +
      `O nuestro registro está mal o el parte no es de este vehículo.` };
  }
  const dp = normalizarDot(sale.dot);
  const dn = normalizarDot(nuestra.dot);
  if (dp && dn) {
    if (dp === dn) return null;
    return { error:
      `En la rueda ${numero} la goma que sale es de DOT ${dp} y la que tenemos montada es de DOT ${dn}: ` +
      `no es la misma goma.` };
  }
  return { aviso:
    `No se puede comprobar que la goma que sale de la rueda ${numero} sea la que teníamos ` +
    `(${sp ? "no tenemos su serie" : "el serie está borrado"} y falta el DOT para cotejar).` };
}

/**
 * Traduce la orden de reparación a lo que se va a guardar.
 *
 * Aquí, a diferencia del «Examen», la profundidad que trae el papel SÍ es de
 * la goma que sale: está en la tabla de desmontadas, medida antes de quitarla.
 * Es justo el dato que necesita el coste por kilómetro de esa goma, así que se
 * guarda como medición de su posición.
 */
export function interpretarOrdenReparacion(
  lectura: LecturaParteProveedor,
  ctx: ContextoParte,
): PropuestaParte {
  const avisos: string[] = [];
  const errores: string[] = [];

  if (ctx.posiciones.length === 0) {
    errores.push("Este vehículo no tiene plano de ruedas: sin él no se sabe a qué rueda va cada fila.");
  }
  const porNumero = numeracionSeguida(ctx.posiciones);

  // El croquis marcado en el papel, contra el plano del vehículo.
  const delCroquis = ruedasDelCroquis(lectura.croquis);
  const delPlano = ruedasDelPlano(ctx.posiciones);
  if (delCroquis && delPlano && delCroquis.join("-") !== delPlano.join("-")) {
    errores.push(
      `El parte marca el croquis ${lectura.croquis} (${delCroquis.join("+")} ruedas) y este vehículo ` +
      `es ${delPlano.join("+")}. O el tipo está mal puesto o el parte no es suyo.`);
  } else if (lectura.croquis && !delCroquis) {
    avisos.push(`No se entiende el croquis marcado («${lectura.croquis}»); se sigue con el plano del vehículo.`);
  }

  const salen = new Map<number, GomaDelParte>();
  const entran = new Map<number, GomaDelParte>();
  for (const g of lectura.desmontados ?? []) if (g.posicion != null && !salen.has(g.posicion)) salen.set(g.posicion, g);
  for (const g of lectura.montados ?? []) if (g.posicion != null && !entran.has(g.posicion)) entran.set(g.posicion, g);

  const numeros = [...new Set([...salen.keys(), ...entran.keys()])].sort((a, b) => a - b);
  const mediciones: MedicionPropuesta[] = [];
  const cambios: CambioPropuesto[] = [];
  const fuera: number[] = [];

  for (const n of numeros) {
    const pos = porNumero.get(n);
    if (!pos) { fuera.push(n); continue; }
    const sale = salen.get(n);
    const entra = entran.get(n);
    const nuestra = (ctx.montajes ?? []).find((m) => m.posicionId === pos.id);

    if (sale && sale.mm != null && sale.mm > 0) {
      mediciones.push({
        numero: n, posicionId: pos.id, codigo: pos.codigo_posicion,
        presionBar: null, profundidadMm: sale.mm, mmInt: sale.mm, mmExt: sale.mm,
      });
    }

    if (sale && !entra) {
      errores.push(
        `La rueda ${n} se desmonta y el parte no dice qué se monta en su lugar. Un desmontaje ` +
        `sin goma nueva hay que anotarlo a mano.`);
      continue;
    }
    if (entra && !sale && nuestra) {
      errores.push(
        `En la rueda ${n} el parte monta una goma pero no dice cuál salió, y en TyreControl hay una ` +
        `montada. Sin saber qué se quitó no se puede anotar el cambio.`);
      continue;
    }
    if (sale) {
      const v = verificarGomaQueSale(n, { numeroSerie: sale.numero_serie, dot: sale.dot }, nuestra);
      if (v?.error) errores.push(v.error);
      if (v?.aviso) avisos.push(v.aviso);
    }
    if (entra) {
      cambios.push({
        numero: n, posicionId: pos.id, codigo: pos.codigo_posicion, operacion: "sustitución",
        sale: sale ? {
          numeroSerie: normalizarSerie(sale.numero_serie), dot: normalizarDot(sale.dot),
          mm: sale.mm, destino: sale.destino?.trim() || null,
        } : undefined,
        entra: {
          numeroSerie: normalizarSerie(entra.numero_serie), dot: normalizarDot(entra.dot),
          marca: entra.marca, medida: entra.medida ? medidaDeTexto(entra.medida) ?? entra.medida : null,
          modelo: entra.modelo,
        },
      });
      if (!normalizarSerie(entra.numero_serie)) {
        avisos.push(`La goma que entra en la rueda ${n} no trae número de serie: entrará sin él.`);
      }
    }
  }

  if (fuera.length) {
    errores.push(
      `${fuera.length > 1 ? "Las ruedas" : "La rueda"} ${fuera.join(", ")} del parte no ` +
      `${fuera.length > 1 ? "corresponden" : "corresponde"} a ninguna rueda de este vehículo, que tiene ` +
      `${ctx.posiciones.length}.`);
  }

  // Dos gomas nuevas con el mismo serie es un dedazo, o una mala lectura.
  const series = cambios.map((c) => c.entra?.numeroSerie).filter((x): x is string => !!x);
  const repetidos = series.filter((x, i) => series.indexOf(x) !== i);
  if (repetidos.length) {
    errores.push(`El número de serie ${[...new Set(repetidos)].join(", ")} sale en más de una goma nueva.`);
  }

  const { neumatico, avisos: avisosGoma } = neumaticoDelParte(lectura.productos ?? []);
  avisos.push(...avisosGoma);
  if (neumatico && cambios.length > 0 && neumatico.unidades !== cambios.length) {
    avisos.push(
      `Se facturan ${neumatico.unidades} cubiertas y la hoja anota ${cambios.length} gomas montadas. ` +
      `Comprueba cuál de los dos manda.`);
  }
  if (neumatico && ctx.medidaVehiculo &&
      baseMedida(neumatico.medida) !== baseMedida(ctx.medidaVehiculo)) {
    avisos.push(
      `La cubierta facturada (${neumatico.medida}) no es la medida que tiene el vehículo ` +
      `(${ctx.medidaVehiculo}).`);
  }

  if (lectura.km != null && ctx.kmActual != null && ctx.kmActual > 0 && lectura.km < ctx.kmActual) {
    avisos.push(
      `Los kilómetros del parte (${lectura.km.toLocaleString("es-ES")}) son menores que los ` +
      `que tenemos (${ctx.kmActual.toLocaleString("es-ES")}).`);
  }
  if (lectura.km == null) avisos.push("El parte no trae kilómetros, o no se han podido leer.");
  if (!numeroDelParte(lectura)) {
    errores.push("No se ha leído el número de O.R. ni el de albarán, y es lo que evita que el mismo parte entre dos veces.");
  }
  if (!lectura.matricula) errores.push("No se ha leído la matrícula.");
  if (cambios.length === 0 && errores.length === 0) {
    avisos.push("La hoja no anota ninguna goma montada.");
  }

  const { servicios, sinCasar } = serviciosDe(lectura.productos ?? []);
  return {
    mediciones, medicionesDeGomaNueva: [], cambios, servicios,
    serviciosSinCasar: sinCasar, neumatico, avisos, errores,
  };
}

/** ¿Qué impreso es? Lo dice el lector; si no, se deduce de lo que trae. */
export function formatoDe(lectura: LecturaParteProveedor): FormatoParte {
  if (lectura.formato === "orden_reparacion" || lectura.formato === "examen") return lectura.formato;
  return (lectura.desmontados?.length || lectura.montados?.length) ? "orden_reparacion" : "examen";
}

/**
 * El número que identifica al papel, para la clave que impide meterlo dos
 * veces: el PT en el «Examen»; en la orden de reparación, el ALBARÁN, y la
 * O.R. solo si no hay albarán.
 *
 * El albarán primero porque va a máquina y la O.R. a mano. Si la clave saliera
 * de una cifra manuscrita, leerla una vez como 2501071 y otra como 2501077
 * daría dos claves para el mismo papel, y el segundo intento montaría las
 * gomas otra vez: justo lo que la clave está para impedir.
 */
export function numeroDelParte(lectura: LecturaParteProveedor): string | null {
  if (formatoDe(lectura) === "orden_reparacion") {
    const alb = lectura.albaran_numero?.trim().toUpperCase();
    if (alb) return `ALB ${alb}`;
    const or = lectura.or_numero?.trim().toUpperCase();
    return or ? `OR ${or}` : null;
  }
  return lectura.pt_numero?.trim() || null;
}

/** El traductor que toca según el impreso. */
export function interpretar(lectura: LecturaParteProveedor, ctx: ContextoParte): PropuestaParte {
  return formatoDe(lectura) === "orden_reparacion"
    ? interpretarOrdenReparacion(lectura, ctx)
    : interpretarParte(lectura, ctx);
}

// ── La clave del parte ──────────────────────────────────────────────────────
//
// `tc_guardar_parte_guiado` no duplica nada si se le manda la misma clave, y
// esa es la única defensa contra el error más probable de todos: reimportar el
// mismo PDF dos veces y montar seis gomas donde se montaron tres.
//
// Por eso la clave NO es aleatoria: sale del proveedor y del número de PT, que
// es lo que identifica al papel. El mismo papel da la misma clave en cualquier
// ordenador y dentro de un año.
//
// Es un UUID v5 de manual (RFC 4122): SHA-1 del espacio de nombres más el
// texto. El SHA-1 va aquí escrito porque el navegador solo lo ofrece con una
// API asíncrona y esto tiene que poder llamarse en medio de un render y
// probarse sin montar nada.

function sha1(bytes: number[]): number[] {
  const ml = bytes.length * 8;
  const datos = [...bytes, 0x80];
  while (datos.length % 64 !== 56) datos.push(0);
  for (let i = 7; i >= 0; i--) datos.push((ml / 2 ** (i * 8)) & 0xff);

  let [h0, h1, h2, h3, h4] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const rot = (n: number, s: number) => ((n << s) | (n >>> (32 - s))) >>> 0;

  for (let i = 0; i < datos.length; i += 64) {
    const w = new Array<number>(80);
    for (let j = 0; j < 16; j++) {
      w[j] = ((datos[i + j * 4] << 24) | (datos[i + j * 4 + 1] << 16) |
              (datos[i + j * 4 + 2] << 8) | datos[i + j * 4 + 3]) >>> 0;
    }
    for (let j = 16; j < 80; j++) w[j] = rot(w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16], 1);

    let [a, b, c, d, e] = [h0, h1, h2, h3, h4];
    for (let j = 0; j < 80; j++) {
      const [f, k] =
        j < 20 ? [(b & c) | (~b & d), 0x5a827999] :
        j < 40 ? [b ^ c ^ d, 0x6ed9eba1] :
        j < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] :
                 [b ^ c ^ d, 0xca62c1d6];
      const t = (rot(a, 5) + (f >>> 0) + e + k + w[j]) >>> 0;
      e = d; d = c; c = rot(b, 30); b = a; a = t;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  const salida: number[] = [];
  for (const h of [h0, h1, h2, h3, h4]) {
    salida.push((h >>> 24) & 0xff, (h >>> 16) & 0xff, (h >>> 8) & 0xff, h & 0xff);
  }
  return salida;
}

/** Espacio de nombres propio, fijo para siempre: cambiarlo duplicaría partes. */
const ESPACIO_PARTES = [
  0x6e, 0x1a, 0x4b, 0x1d, 0x9c, 0x53, 0x4f, 0x2a,
  0x8b, 0x77, 0x0d, 0x3e, 0x51, 0xa4, 0xc6, 0x92,
];

/**
 * La clave del parte: la misma para el mismo papel, siempre.
 *
 * `proveedor` es un código corto y estable («comercial_sea»), no el nombre
 * comercial: dos proveedores pueden numerar sus partes igual, y el nombre se
 * escribe hoy de una manera y mañana de otra.
 */
export function claveDeParte(proveedor: string, ptNumero: string): string {
  const texto = `${proveedor.trim().toLowerCase()}|${ptNumero.trim().toUpperCase()}`;
  const bytes = [...ESPACIO_PARTES, ...Array.from(new TextEncoder().encode(texto))];
  const h = sha1(bytes);
  h[6] = (h[6] & 0x0f) | 0x50; // versión 5
  h[8] = (h[8] & 0x3f) | 0x80; // variante RFC 4122
  const hex = h.slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
