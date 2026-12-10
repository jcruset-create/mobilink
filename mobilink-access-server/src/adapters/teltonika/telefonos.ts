/**
 * Teléfonos del grupo de un RUT241: normalización al formato del equipo y
 * cálculo de la lista final. Puro (sin red): es lo que más importa no romper.
 *
 * FORMATO DEL EQUIPO. Comprobado en el RUT241 «Mobilink - Puerta 01» con SIM
 * de Orange: el identificador de llamada llega SIN el +34 (6XXXXXXXX). Otros
 * operadores o países pueden mandar otro formato, así que es una opción del
 * dispositivo (`formatoTelefono`):
 *
 *   es_nacional   +34 611 222 333 → 611222333  (lo comprobado)
 *   e164          +34 611 222 333 → +34611222333
 *
 * Con `es_nacional`, un número de OTRO país no se recorta a ciegas: se
 * rechaza salvo que el dispositivo diga qué hacer con ellos
 * (`extranjeros: "e164"`), porque no está comprobado cómo los recibe el
 * operador.
 *
 * NÚMEROS CORTOS CORPORATIVOS (de 3 a 8 cifras, p. ej. una extensión de
 * centralita de 5 cifras). Sólo los admite un dispositivo que los declara en
 * su registro (`numerosCortos: { "cifras": [5] }`), y sólo con esas
 * longitudes: así un número nacional al que le falta una cifra no pasa por
 * «corto». Nunca son el acceso de un cliente: sólo van como protegidos o para
 * quitar.
 *
 * LISTA FINAL. Nunca se escribe «la lista que creemos que hay»: se parte de
 * la que el equipo tiene AHORA y se tocan sólo los números afectados:
 *
 *   final = (actual − quitar) ∪ asegurar
 *
 *   · un número protegido no se quita nunca (aunque se pida);
 *   · el mismo número escrito de otra forma en el equipo (+34…, 0034…, sin
 *     prefijo) es EL MISMO número: una baja lo quita en todas sus formas y
 *     una protección lo protege en todas sus formas;
 *   · un número que el equipo tiene y Mobilink no conoce se deja como está
 *     (se informa como diferencia, para importarlo o revisarlo);
 *   · sin duplicados, en un orden estable.
 */

export type FormatoTelefono = "es_nacional" | "e164";
export type PoliticaExtranjeros = "rechazar" | "e164";

export type OpcionesFormato = {
  formato: FormatoTelefono;
  extranjeros?: PoliticaExtranjeros;
  /** Cifras de los números cortos corporativos que admite ESTE dispositivo (p. ej. [5]). Sin ellas, ninguno. */
  cortos?: readonly number[];
};

export class TelefonoNoValido extends Error {
  readonly codigo = "TELEFONO_NO_VALIDO";
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "TelefonoNoValido";
  }
}

const soloCifras = (s: string) => s.replace(/[\s().\-/]/g, "");

/** Número español nacional: 9 cifras que empiezan por 6, 7, 8 o 9. */
const ES_NACIONAL = /^[6789]\d{8}$/;
const CORTO = /^\d{3,8}$/;

/**
 * Pasa cualquier forma razonable a E.164 (+CC…). Un número nacional español
 * de 9 cifras se entiende como +34. Devuelve null para un número corto.
 */
export function aE164(entrada: string): string | null {
  const s = soloCifras(String(entrada).trim());
  if (!s) throw new TelefonoNoValido("Teléfono vacío.");
  let e164: string;
  if (s.startsWith("+")) e164 = s;
  else if (s.startsWith("00")) e164 = `+${s.slice(2)}`;
  else if (ES_NACIONAL.test(s)) e164 = `+34${s}`;
  else if (CORTO.test(s)) return null;
  else throw new TelefonoNoValido(`«${entrada}» no es un teléfono reconocible: escríbelo con el prefijo del país (+34…).`);
  if (!/^\+[1-9]\d{6,14}$/.test(e164)) throw new TelefonoNoValido(`«${entrada}» no es un teléfono válido.`);
  if (e164.startsWith("+34") && !ES_NACIONAL.test(e164.slice(3))) throw new TelefonoNoValido(`«${entrada}» no es un teléfono español válido.`);
  return e164;
}

/** Formato en que el equipo recibe el número (y en que se guarda en su grupo). */
export function formatoEquipo(entrada: string, o: OpcionesFormato): string {
  const e164 = aE164(entrada);
  if (e164 === null) {
    const cifras = soloCifras(String(entrada).trim());
    const admitidas = o.cortos ?? [];
    if (!admitidas.length) {
      throw new TelefonoNoValido(`«${entrada}» es un número corto y este dispositivo no admite números cortos (se declaran en el registro del VPS: «numerosCortos»).`);
    }
    if (!admitidas.includes(cifras.length)) {
      throw new TelefonoNoValido(`«${entrada}» tiene ${cifras.length} cifras: no es un teléfono nacional y este dispositivo sólo admite números cortos de ${admitidas.join(" o ")} cifras.`);
    }
    return cifras;
  }
  if (o.formato === "e164") return e164;
  if (e164.startsWith("+34")) return e164.slice(3);
  if ((o.extranjeros ?? "rechazar") === "e164") return e164;
  throw new TelefonoNoValido(`«${entrada}» es de otro país y este dispositivo no tiene comprobado cómo recibe los números extranjeros.`);
}

/** Forma canónica de un número tal como lo tiene el equipo (para comparar). */
export const canonico = (s: string) => soloCifras(String(s).trim());

/**
 * El NÚMERO, se escriba como se escriba: «611222333», «+34611222333» y
 * «0034 611 222 333» dan lo mismo. Un número corto, sus cifras. Lo que no se
 * entiende como teléfono se compara tal cual.
 */
export function claveComparacion(n: string): string {
  try {
    return aE164(n) ?? canonico(n);
  } catch {
    return canonico(n);
  }
}

export type PlanTelefonos = {
  /** Tienen que estar en el equipo al terminar. */
  asegurar: string[];
  /** Tienen que no estar (si no son protegidos). */
  quitar: string[];
  /** No se quitan nunca. */
  protegidos: string[];
};

export type ListaCalculada = {
  final: string[];
  anadidos: string[];
  quitados: string[];
  /** Se pidió quitarlos, pero están protegidos: se quedan. */
  protegidosRespetados: string[];
  /** En el equipo y fuera del plan: se dejan como están. */
  desconocidos: string[];
  cambia: boolean;
};

/** Sin repetidos y en el orden en que aparecen por primera vez. */
function unicos(lista: string[]): string[] {
  const vistos = new Set<string>();
  const out: string[] = [];
  for (const n of lista.map(canonico)) {
    if (n && !vistos.has(n)) {
      vistos.add(n);
      out.push(n);
    }
  }
  return out;
}

export function calcularLista(actual: string[], plan: PlanTelefonos): ListaCalculada {
  const antes = unicos(actual);
  const protegidos = unicos(plan.protegidos);
  const asegurar = unicos(plan.asegurar);
  const clavesProtegidas = new Set(protegidos.map(claveComparacion));
  const clavesAsegurar = new Set(asegurar.map(claveComparacion));
  const pedidosQuitar = unicos(plan.quitar).filter((n) => !clavesAsegurar.has(claveComparacion(n)));
  const protegidosRespetados = pedidosQuitar.filter((n) => clavesProtegidas.has(claveComparacion(n)));
  // Lo que se quita es el NÚMERO: sale en cualquiera de las formas en que lo tenga el equipo.
  const clavesQuitar = new Set(pedidosQuitar.filter((n) => !clavesProtegidas.has(claveComparacion(n))).map(claveComparacion));

  // Se conserva el orden del equipo; lo nuevo va al final, en el formato del equipo.
  const final = antes.filter((n) => !clavesQuitar.has(claveComparacion(n)));
  const enFinal = new Set(final);
  const anadidos: string[] = [];
  for (const n of [...asegurar, ...protegidos]) {
    if (!enFinal.has(n)) {
      final.push(n);
      enFinal.add(n);
      anadidos.push(n);
    }
  }
  const conocidas = new Set([...asegurar, ...protegidos, ...pedidosQuitar].map(claveComparacion));
  const desconocidos = antes.filter((n) => !conocidas.has(claveComparacion(n)));
  const quitados = antes.filter((n) => clavesQuitar.has(claveComparacion(n)));
  return { final, anadidos, quitados, protegidosRespetados, desconocidos, cambia: anadidos.length > 0 || quitados.length > 0 };
}

/** ¿Lo que el equipo dice tener ahora cumple el plan? (Comprobación después de escribir.) */
export function cumplePlan(enEquipo: string[], plan: PlanTelefonos): { ok: boolean; faltan: string[]; sobran: string[] } {
  const tiene = unicos(enEquipo);
  const tieneSet = new Set(tiene);
  const respetadas = new Set([...unicos(plan.protegidos), ...unicos(plan.asegurar)].map(claveComparacion));
  const faltan = unicos([...plan.asegurar, ...plan.protegidos]).filter((n) => !tieneSet.has(n));
  const clavesQuitar = new Set(unicos(plan.quitar).map(claveComparacion).filter((k) => !respetadas.has(k)));
  const sobran = tiene.filter((n) => clavesQuitar.has(claveComparacion(n)));
  return { ok: faltan.length === 0 && sobran.length === 0, faltan, sobran };
}

/** Para registros: un teléfono es un dato personal, se enseña sólo el final. */
export const enmascarar = (n: string) => {
  const c = canonico(n);
  return c.length <= 4 ? "***" : `***${c.slice(-3)}`;
};
