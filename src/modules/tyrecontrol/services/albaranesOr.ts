/**
 * «Importar albaranes y OR»: el PDF de Comercial Sea con varias parejas
 * albarán + OR, convertido en una operación de TyreControl por pareja.
 *
 * Aquí está la parte que DECIDE, sin red: qué página es qué, qué albarán va
 * con qué OR, de dónde sale cada goma montada y qué acciones se mandan a
 * `tc_guardar_parte_guiado`. Lo lee un modelo en el servidor (el mismo lector
 * del «Parte del taller», página a página); lo guarda una persona al
 * confirmar. Decisiones de Jordi (02/12/2026):
 *
 *   · NU-CL  → nueva del almacén del cliente: se descuenta su stock nuevo
 *              (tc_montar_desde_almacen, condición «nuevo»).
 *   · US-CL  → usada del cliente: se ESCOGE la goma concreta del almacén de
 *              usados (tc_montar_usado_elegido). Si el albarán factura
 *              RAYADO / REESCULTURADO, queda reesculturada a 8 mm. Si no hay
 *              ninguna de esa medida, se monta como usada sin ficha
 *              (tc_montar_fuera_almacen) y se avisa.
 *   · NUEV   → nueva vendida por el taller, no es de su almacén: se da de alta
 *              como nueva con la marca, modelo y medida del albarán
 *              (tc_montar_fuera_almacen, «aportado por el proveedor»).
 *   · La que sale de la rueda va al almacén de usados («A almacén de la
 *     flota»: queda como usado en stock y sale en «Almacén de usados»).
 *   · Se importan TODOS los albaranes, aunque no toquen neumáticos.
 */

import { baseMedida } from "./medidas";
import {
  medidaDeTexto, type LecturaParteProveedor, type ProductoParteProveedor,
} from "./parteProveedor";

export type TipoPagina = "albaran" | "or" | "otra";

export interface PaginaLeida {
  /** 0, 1, 2… en el PDF. */
  indice: number;
  lectura: LecturaParteProveedor | null;
  error?: string | null;
}

export const normMatricula = (s: string | null | undefined) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Cuántas letras hay que cambiar, quitar o poner para pasar de una matrícula a otra (7851NT → 7851JNT: 1). */
export function distanciaMatricula(a: string, b: string): number {
  const x = normMatricula(a), y = normMatricula(b);
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[y.length];
}

/** El Nº de vehículo del cliente: la cabecera o la línea «NºVEHICULO:1015» del albarán. */
export function unidadDeLectura(l: LecturaParteProveedor | null | undefined): string | null {
  const directa = String(l?.numero_unidad ?? "").trim();
  if (directa) return directa;
  for (const p of l?.productos ?? []) {
    const m = (p.descripcion ?? "").match(/N\W{0,2}\s*(?:DE\s+)?VEH[IÍ]CULO\s*[:.]?\s*(\d+)/i);
    if (m) return m[1];
  }
  return null;
}

/**
 * El vehículo de una matrícula leída. Si no existe tal cual: el que tenga ese
 * Nº de vehículo y una matrícula casi igual (hasta 2 letras), o el único que
 * se diferencia en una letra (cambiada, de más o de menos). Siempre con aviso.
 */
export function buscarVehiculo<V extends { matricula: string; numero_unidad?: string | null }>(
  leida: string | null | undefined, unidad: string | null | undefined, vehiculos: V[],
): { vehiculo: V; aviso: string | null } | null {
  const m = normMatricula(leida);
  const exacto = m ? vehiculos.find((v) => normMatricula(v.matricula) === m) : undefined;
  if (exacto) return { vehiculo: exacto, aviso: null };
  const u = String(unidad ?? "").trim();
  if (u) {
    const porUnidad = vehiculos.filter((v) => String(v.numero_unidad ?? "").trim() === u && (!m || distanciaMatricula(v.matricula, m) <= 2));
    if (porUnidad.length === 1) {
      return { vehiculo: porUnidad[0], aviso: `Se ha leído «${leida ?? "sin matrícula"}», que no existe: por el Nº de vehículo ${u} es ${porUnidad[0].matricula}. Compruébalo.` };
    }
  }
  if (!m) return null;
  const casi = vehiculos.filter((v) => distanciaMatricula(v.matricula, m) === 1);
  return casi.length === 1
    ? { vehiculo: casi[0], aviso: `Se ha leído «${leida}», que no existe: se ha tomado ${casi[0].matricula}, que solo cambia en una letra. Compruébalo.` }
    : null;
}

/** Qué es cada página. La OR lleva número de PT (o filas de ruedas); el albarán, solo su número. */
export function tipoDePagina(l: LecturaParteProveedor | null): TipoPagina {
  if (!l) return "otra";
  if (l.pt_numero || l.or_numero || (l.filas ?? []).length > 0) return "or";
  if (l.albaran_numero) return "albaran";
  return "otra";
}

/** Fecha de la lectura en AAAA-MM-DD (el papel la trae como 02/12/2026). */
export function fechaIso(f: string | null | undefined): string | null {
  const t = (f ?? "").trim();
  let m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

export interface Pareja {
  clave: string;
  albaran: PaginaLeida | null;
  or: PaginaLeida | null;
  matricula: string | null;
  fecha: string | null;
  avisos: string[];
}

/**
 * Albarán con su OR: misma matrícula y misma fecha. Si hay varias candidatas,
 * la de la página siguiente (el PDF las trae seguidas). Lo que no casa queda
 * solo, con su aviso: no se empareja a ciegas.
 */
export function emparejar(paginas: PaginaLeida[]): { parejas: Pareja[]; sueltas: PaginaLeida[] } {
  const albaranes = paginas.filter((p) => tipoDePagina(p.lectura) === "albaran");
  const ors = paginas.filter((p) => tipoDePagina(p.lectura) === "or");
  const usadas = new Set<number>();
  const parejas: Pareja[] = [];

  for (const a of albaranes) {
    const mat = normMatricula(a.lectura?.matricula);
    const fec = fechaIso(a.lectura?.fecha);
    const candidatas = ors.filter((o) => !usadas.has(o.indice)
      && normMatricula(o.lectura?.matricula) === mat && mat !== "");
    const mismaFecha = candidatas.filter((o) => fechaIso(o.lectura?.fecha) === fec);
    let lista = mismaFecha.length ? mismaFecha : candidatas;
    // La matrícula de una de las dos se ha leído mal (7851JNT / 7851NT): mismo
    // día y además casi la misma matrícula, los mismos km o el mismo Nº de vehículo.
    let aproximada = false;
    if (!lista.length && fec) {
      const km = a.lectura?.km ?? 0, u = unidadDeLectura(a.lectura);
      lista = ors.filter((o) => !usadas.has(o.indice) && fechaIso(o.lectura?.fecha) === fec && (
        (mat !== "" && distanciaMatricula(o.lectura?.matricula ?? "", mat) <= 1)
        || (km > 0 && o.lectura?.km === km)
        || (u !== null && unidadDeLectura(o.lectura) === u)));
      aproximada = lista.length > 0;
    }
    lista.sort((x, y) => Math.abs(x.indice - a.indice - 1) - Math.abs(y.indice - a.indice - 1));
    const or = lista[0] ?? null;
    const avisos: string[] = [];
    if (or) {
      usadas.add(or.indice);
      if (aproximada) avisos.push(`La OR dice «${or.lectura?.matricula ?? "sin matrícula"}» y el albarán «${a.lectura?.matricula ?? "sin matrícula"}»: se han emparejado por fecha, km o Nº de vehículo. Compruébalo.`);
      else if (!mismaFecha.length) avisos.push("El albarán y la OR tienen fechas distintas: comprueba que son del mismo trabajo.");
    } else {
      avisos.push("Este albarán no tiene OR en el PDF: se importa solo con el albarán.");
    }
    parejas.push({
      clave: `A${a.indice}`, albaran: a, or, matricula: a.lectura?.matricula ?? or?.lectura?.matricula ?? null,
      fecha: fec ?? fechaIso(or?.lectura?.fecha), avisos,
    });
  }
  for (const o of ors) {
    if (usadas.has(o.indice)) continue;
    parejas.push({
      clave: `O${o.indice}`, albaran: null, or: o, matricula: o.lectura?.matricula ?? null,
      fecha: fechaIso(o.lectura?.fecha), avisos: ["Esta OR no tiene albarán en el PDF: se importa sola."],
    });
  }
  parejas.sort((x, y) => (x.albaran?.indice ?? x.or!.indice) - (y.albaran?.indice ?? y.or!.indice));
  const sueltas = paginas.filter((p) => tipoDePagina(p.lectura) === "otra");
  return { parejas, sueltas };
}

/**
 * La lectura con la que se arma la operación: las ruedas y el técnico de la
 * OR; el número de albarán, los km y las líneas facturadas (con precio) del
 * albarán. Lo que falte en uno se toma del otro.
 */
export function lecturaDePareja(p: Pareja): LecturaParteProveedor {
  const a = p.albaran?.lectura ?? null;
  const o = p.or?.lectura ?? null;
  const base = (o ?? a)!;
  return {
    ...base,
    pt_numero: o?.pt_numero ?? o?.or_numero ?? null,
    or_numero: o?.or_numero ?? null,
    albaran_numero: a?.albaran_numero ?? o?.albaran_numero ?? null,
    fecha: a?.fecha ?? o?.fecha ?? null,
    matricula: a?.matricula ?? o?.matricula ?? null,
    numero_unidad: unidadDeLectura(a) ?? unidadDeLectura(o),
    km: (a?.km ?? 0) > 0 ? a!.km : (o?.km ?? 0) > 0 ? o!.km : null,
    tecnico: o?.tecnico ?? a?.tecnico ?? null,
    filas: o?.filas ?? [],
    productos: (a?.productos?.length ? a.productos : o?.productos) ?? [],
  };
}

// ── De dónde sale cada goma ─────────────────────────────────────────────────

export type Origen = "cliente_nuevo" | "cliente_usado" | "cliente_usado_sin_ficha" | "proveedor_nuevo";
export const NOMBRE_ORIGEN: Record<Origen, string> = {
  cliente_nuevo: "Nueva del almacén del cliente",
  cliente_usado: "Usada del almacén de usados",
  cliente_usado_sin_ficha: "Usada del cliente, sin ficha en el almacén",
  proveedor_nuevo: "Nueva vendida por el taller",
};

/** La columna OP. de la OR: NU-CL, US-CL, NUEV… */
export function origenDeOperacion(op: string | null | undefined): Origen | null {
  const t = (op ?? "").trim().toUpperCase().replace(/\s+/g, " ");
  if (!t) return null;
  if (/^NU\s*-?\s*CL$|^NUEVAS? CLIENTE$/.test(t)) return "cliente_nuevo";
  if (/^US\s*-?\s*CL$|^USADAS? CLIENTE$/.test(t)) return "cliente_usado";
  if (/^(N|NUEV|NUEVA|NUEVAS|NUEVO|NUEVOS)$/.test(t)) return "proveedor_nuevo";
  return null;
}

export interface GomaDeTexto { texto: string; medida: string | null; marca: string | null; modelo: string | null }

/** «295/80X22.5 HANKOOK AH51 154M» → medida, marca y modelo. */
export function gomaDeTexto(texto: string): GomaDeTexto {
  const t = (texto ?? "").replace(/^.*?:\s*/, "").trim();
  const medida = medidaDeTexto(t);
  const resto = t.toUpperCase().replace(/(\d)\s*X\s*(\d)/g, "$1R$2")
    .replace(/\d{3}\s*\/\s*\d{2}\s*R\s*\d{2}([.,]\d)?/, "").trim().split(/\s+/).filter(Boolean);
  const palabras = resto.filter((w) => !/^\d+[A-Z]?(\/\d+[A-Z]?)?$/.test(w) && !/^\d+[A-Z]\d+$/.test(w));
  return { texto: t, medida, marca: palabras[0] ?? null, modelo: palabras.slice(1).join(" ") || null };
}

/** La línea «Salidas Almacen Cliente: …  -2,00» del albarán. */
export function salidaDeAlmacen(productos: ProductoParteProveedor[]): (GomaDeTexto & { cantidad: number }) | null {
  const l = productos.find((p) => /SALIDAS?\s+ALMAC[EÉ]N\s+CLIENTE/i.test(p.descripcion ?? ""));
  if (!l) return null;
  return { ...gomaDeTexto(l.descripcion), cantidad: Math.abs(l.unidades ?? 0) || 0 };
}

/** Las cubiertas que el taller VENDE (línea con medida y precio): las NUEV. */
export function gomasVendidas(productos: ProductoParteProveedor[]): Array<GomaDeTexto & { cantidad: number; precio: number | null }> {
  return productos
    .filter((p) => !/SALIDAS?\s+ALMAC|MONTA\s*\d|CUBIERTAS/i.test(p.descripcion ?? ""))
    .map((p) => ({ ...gomaDeTexto(p.descripcion), cantidad: p.unidades ?? 0, precio: p.precio_unitario ?? null }))
    .filter((g) => g.medida && g.cantidad > 0 && (g.precio ?? 0) > 1);
}

/** ¿Lleva el albarán reesculturado de las usadas? */
export const llevaReesculturado = (productos: ProductoParteProveedor[]) =>
  productos.some((p) => /RAYADO|REESCULT/i.test(p.descripcion ?? ""));

// ── Casar con el almacén ────────────────────────────────────────────────────

export interface LineaStock { producto_id: string; marca: string | null; modelo: string | null; medida: string | null; nuevo: number; usado: number }

const tokens = (s: string | null | undefined) => new Set((s ?? "").toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean));

/** El producto del almacén del cliente que corresponde a una goma del papel. */
export function casarProducto(g: GomaDeTexto, stock: LineaStock[], condicion: "nuevo" | "usado"): LineaStock | null {
  if (!g.medida) return null;
  const misma = stock.filter((s) => s.medida && baseMedida(s.medida) === baseMedida(g.medida!));
  const puntuar = (s: LineaStock) => {
    let p = 0;
    if (g.marca && (s.marca ?? "").toUpperCase() === g.marca) p += 4;
    const tm = tokens(g.modelo);
    for (const t of tokens(s.modelo)) if (tm.has(t)) p += 2;
    p += Math.min(3, condicion === "nuevo" ? s.nuevo : s.usado) / 10;
    return p;
  };
  const conStock = misma.filter((s) => (condicion === "nuevo" ? s.nuevo : s.usado) > 0);
  const lista = (conStock.length ? conStock : misma).sort((a, b) => puntuar(b) - puntuar(a));
  return lista[0] ?? null;
}

// ── Lo que se manda a tc_guardar_parte_guiado ───────────────────────────────

export interface CambioDecidido {
  posicionId: string;
  codigo: string;
  origen: Origen;
  /** Producto del almacén del cliente (las nuevas). */
  productoId?: string | null;
  /** La goma usada escogida del almacén de usados. */
  neumaticoId?: string | null;
  /** Para las NUEV: lo que dice el albarán. */
  goma?: GomaDeTexto | null;
  /** ¿Había goma montada en esa posición? Si la hay, se desmonta antes. */
  haySaliente: boolean;
  /** A dónde va la que había: almacén de usados (por defecto), papelera o a otra rueda del vehículo. */
  sale?: SaleDe | null;
  /** Esta rueda recibe la goma que estaba en otra posición (su id): no entra nada nuevo. */
  desde?: string | null;
}

/** El destino de la goma que se quita. */
export type SaleDe = { a: "almacen" } | { a: "papelera" } | { a: "posicion"; posicionId: string };

export interface OpcionesAcciones {
  vehiculoId: string;
  km: number | null;
  fecha: string | null;
  destinoSaliente: string;
  observacion: string;
  reesculturado: boolean;
  /** El albarán ya tiene su salida apuntada en el almacén: no se descuenta otra vez. */
  salidaYaApuntada: boolean;
  proveedor: string;
  /** Profundidad estándar de un reesculturado (8 mm, Jordi 02/12/2026). */
  mmReesculturado?: number;
}

/** La profundidad que queda tras reesculturar, por norma. */
export const MM_REESCULTURADO = 8;

export const MOTIVO_PROVEEDOR = "Neumático aportado por el proveedor/taller externo";
export const MOTIVO_USADA_SIN_FICHA = "Neumático usado del cliente sin ficha en el almacén de usados";

/**
 * Las acciones, en el orden en que se pueden ejecutar:
 *  1. se quita lo que va al almacén de usados o a la papelera;
 *  2. se pasan de rueda las que se quedan en el vehículo, primero las que van
 *     a una rueda ya libre (E1 → E3 solo después de quitar la de E3);
 *  3. se monta lo que entra nuevo o del almacén.
 */
export function acciones(cambios: CambioDecidido[], o: OpcionesAcciones): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const ocupadas = new Set(cambios.filter((c) => c.haySaliente).map((c) => c.posicionId));
  for (const c of cambios) {
    if (!c.haySaliente || c.sale?.a === "posicion") continue;
    out.push(c.sale?.a === "papelera"
      ? { rpc: "tc_desmontar_neumatico", posicion_origen: c.posicionId,
          args: { p_km: o.km, p_motivo: "desgaste", p_nuevo_estado: "pendiente_reciclaje", p_obs: o.observacion } }
      : { rpc: "tc_desmontar_neumatico", posicion_origen: c.posicionId, destino_codigo: o.destinoSaliente,
          args: { p_km: o.km, p_motivo: "desgaste", p_obs: o.observacion } });
    ocupadas.delete(c.posicionId);
  }
  let pases = cambios.filter((c) => c.haySaliente && c.sale?.a === "posicion");
  while (pases.length) {
    const libre = pases.find((c) => !ocupadas.has((c.sale as { posicionId: string }).posicionId));
    if (!libre) throw new Error(`Los pases de rueda no tienen salida: ${pases.map((c) => c.codigo).join(", ")} van a ruedas que siguen ocupadas`);
    out.push({
      rpc: "tc_cambiar_posicion", posicion_origen: libre.posicionId,
      args: { p_posicion_destino: (libre.sale as { posicionId: string }).posicionId, p_km: o.km, p_obs: o.observacion },
    });
    ocupadas.delete(libre.posicionId);
    pases = pases.filter((c) => c !== libre);
  }
  for (const c of cambios) {
    if (c.desde) continue;
    const usada = c.origen === "cliente_usado" || c.origen === "cliente_usado_sin_ficha";
    const obs = usada && o.reesculturado ? `${o.observacion} [REESCULTURADO]` : o.observacion;
    const fueraDeAlmacen = c.origen === "proveedor_nuevo" || c.origen === "cliente_usado_sin_ficha"
      || (c.origen === "cliente_nuevo" && o.salidaYaApuntada);
    if (c.origen === "cliente_usado") {
      out.push({
        rpc: "tc_montar_usado_elegido",
        args: {
          p_vehiculo: o.vehiculoId, p_posicion: c.posicionId, p_neumatico: c.neumaticoId ?? null,
          p_km: o.km, p_fecha: o.fecha, p_obs: obs,
          p_reesculturar_mm: o.reesculturado ? (o.mmReesculturado ?? MM_REESCULTURADO) : null,
        },
      });
    } else if (!fueraDeAlmacen && c.productoId) {
      out.push({
        rpc: "tc_montar_desde_almacen",
        args: {
          p_vehiculo: o.vehiculoId, p_posicion: c.posicionId, p_producto_almacen: c.productoId,
          p_control_individual: null, p_datos: {}, p_km: o.km, p_fecha: o.fecha, p_obs: obs,
          p_condicion: "nuevo",
        },
      });
    } else {
      const g = c.goma ?? null;
      out.push({
        rpc: "tc_montar_fuera_almacen",
        args: {
          p_vehiculo: o.vehiculoId, p_posicion: c.posicionId, p_control_individual: false,
          p_datos: { marca: g?.marca ?? null, modelo: g?.modelo ?? null, medida: g?.medida ?? null, proveedor: o.proveedor },
          p_motivo: c.origen === "cliente_usado_sin_ficha" ? MOTIVO_USADA_SIN_FICHA : MOTIVO_PROVEEDOR, p_km: o.km, p_fecha: o.fecha,
          p_obs: c.origen === "cliente_nuevo" ? `${obs} [YA DESCONTADA EN ALMACÉN]`
            : c.origen === "cliente_usado_sin_ficha" ? `${obs} [USADA]` : obs,
        },
      });
    }
  }
  return out;
}

/** Lo que impide confirmar un cambio, o null. */
export function faltaEnCambio(c: CambioDecidido): string | null {
  if (c.desde) return null;
  if (c.origen === "proveedor_nuevo") return c.goma?.medida ? null : `${c.codigo}: falta la medida de la goma nueva`;
  if (c.origen === "cliente_usado_sin_ficha") return c.goma?.medida ? null : `${c.codigo}: falta la medida de la usada`;
  if (c.origen === "cliente_usado") return c.neumaticoId ? null : `${c.codigo}: escoge qué usada del almacén se ha montado`;
  return c.productoId ? null : `${c.codigo}: no hay nueva de esa medida en el almacén del cliente`;
}

/** Clave estable de la operación para `tc_guardar_parte_guiado`: el número de albarán (o de OR). */
export function numeroDeOperacion(l: LecturaParteProveedor): string | null {
  return (l.albaran_numero ?? l.pt_numero ?? l.or_numero ?? null)?.trim() || null;
}

/**
 * Un albarán u OR de TACÓGRAFO (revisión, kit, precintos, rollo de papel):
 * no es trabajo de neumáticos y no se importa como operación de TyreControl.
 * Lo es si alguna línea habla del tacógrafo y ninguna de cubiertas o ruedas.
 */
export function esDeTacografo(l: LecturaParteProveedor | null | undefined): boolean {
  if (!l) return false;
  if ((l.filas ?? []).length || (l.montados ?? []).length || (l.desmontados ?? []).length) return false;
  const lineas = (l.productos ?? []).map((p) => (p.descripcion ?? "").toUpperCase());
  const taco = lineas.some((d) => /TAC[OÓ]GRAFO/.test(d));
  const ruedas = lineas.some((d) => /CUBIERTA|NEUM[AÁ]TIC|RUEDA|PRESION|EQUILIBR|LLANTA|V[AÁ]LVULA|\d{3}\/\d{2}/.test(d));
  return taco && !ruedas;
}

/** La fila y todas las que cuelgan de ella por pases de rueda (E1 → E3 → E4…). */
function conColgantes(cambios: CambioDecidido[], posicionId: string): Set<string> {
  const fuera = new Set([posicionId]);
  for (let crece = true; crece;) {
    crece = false;
    for (const c of cambios) if (c.desde && fuera.has(c.desde) && !fuera.has(c.posicionId)) { fuera.add(c.posicionId); crece = true; }
  }
  return fuera;
}

/**
 * Cambia a dónde va la goma que sale de una rueda. Si va a otra rueda del
 * vehículo, esa rueda entra en la lista recibiéndola (y lo que tuviera puesto
 * tendrá a su vez su propia salida). Si antes iba a otra rueda, esa fila se
 * quita, con las que colgaran de ella.
 */
export function ponerSalida(cambios: CambioDecidido[], posicionId: string, sale: SaleDe, filaDestino?: CambioDecidido): CambioDecidido[] {
  const colgantes = conColgantes(cambios, posicionId);
  colgantes.delete(posicionId);
  const out = cambios.filter((c) => !colgantes.has(c.posicionId)).map((c) => (c.posicionId === posicionId ? { ...c, sale } : c));
  if (sale.a === "posicion" && filaDestino) out.push({ ...filaDestino, posicionId: sale.posicionId, desde: posicionId });
  return out;
}

/** Quita una rueda de la lista. Si recibía la goma de otra, esa vuelve a ir al almacén de usados. */
export function quitarCambio(cambios: CambioDecidido[], posicionId: string): CambioDecidido[] {
  const desde = cambios.find((c) => c.posicionId === posicionId)?.desde ?? null;
  const fuera = conColgantes(cambios, posicionId);
  return cambios.filter((c) => !fuera.has(c.posicionId))
    .map((c) => (c.posicionId === desde ? { ...c, sale: { a: "almacen" as const } } : c));
}
