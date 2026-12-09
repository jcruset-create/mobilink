/**
 * Mobilink Driver · qué se le puede pedir a un conductor y cómo se valida.
 *
 * Lógica pura: ni base de datos ni Express. La comparten el servidor (para
 * validar lo que llega y decidir qué se guarda) y las pruebas. El portal del
 * conductor y el modal del operador tienen su propia copia de las etiquetas en
 * `src/modules/driver/`, porque allí van traducidas.
 *
 * ── Por qué un catálogo cerrado ─────────────────────────────────────────────
 *
 * Lo que el conductor rellena acaba, si el operador lo acepta, en el
 * expediente. Un formulario abierto («pon aquí lo que quieras») convertiría el
 * enlace en una puerta para escribir texto libre en cualquier columna. Con un
 * catálogo cerrado, cada campo sabe su tipo, su límite y a qué dato del
 * expediente corresponde, y lo que no está en la lista se descarta sin más.
 *
 * Y se aplica la minimización: el enlace solo enseña y solo acepta los campos
 * que el operador ha marcado. Lo demás no existe para ese enlace.
 */

export const CAMPOS_DRIVER = [
  "ubicacion",
  "puntoCarretera",
  "matricula",
  "matriculaRemolque",
  "tipoVehiculo",
  "tipoIncidencia",
  "puedeCircular",
  "zonaPeligrosa",
  "vehiculoCargado",
  "mercanciasPeligrosas",
  "posicionNeumatico",
  "ruedaGemela",
  "medidaNeumatico",
  "nombreConductor",
  "telefonoContacto",
  "fotos",
  "observaciones",
] as const;

export type CampoDriver = (typeof CAMPOS_DRIVER)[number];

export function esCampo(v: unknown): v is CampoDriver {
  return typeof v === "string" && (CAMPOS_DRIVER as readonly string[]).includes(v);
}

export const TIPOS_INCIDENCIA = [
  "pinchazo",
  "averia_mecanica",
  "bateria",
  "accidente",
  "sin_combustible",
  "bloqueo",
  "otro",
] as const;
export type TipoIncidencia = (typeof TIPOS_INCIDENCIA)[number];

/**
 * Lo que de verdad atiende la casa: camión, remolque o bus. Con «otro», el
 * conductor escribe qué es y se guarda ese texto (ver validarRespuesta).
 */
export const TIPOS_VEHICULO = ["camion", "remolque", "autobus", "otro"] as const;

export const RUEDA = ["simple", "gemela", "no_se"] as const;

export const SI_NO = ["si", "no"] as const;
export const SI_NO_NOSE = ["si", "no", "no_se"] as const;

export const POSICIONES_NEUMATICO = [
  "delantera_izquierda",
  "delantera_derecha",
  "trasera_izquierda",
  "trasera_derecha",
  "remolque",
  "otra",
] as const;

/** Etiqueta en castellano, para el panel y para las notas del expediente. */
export const ETIQUETA_CAMPO: Record<CampoDriver, string> = {
  ubicacion: "Ubicación",
  puntoCarretera: "Carretera, km y sentido",
  matricula: "Matrícula",
  matriculaRemolque: "Matrícula del remolque",
  tipoVehiculo: "Tipo de vehículo",
  tipoIncidencia: "Tipo de incidencia",
  puedeCircular: "Puede circular",
  zonaPeligrosa: "En zona peligrosa (carril, curva, túnel)",
  vehiculoCargado: "Vehículo cargado",
  mercanciasPeligrosas: "Mercancías peligrosas",
  posicionNeumatico: "Posición del neumático",
  ruedaGemela: "Rueda simple o gemela",
  medidaNeumatico: "Medida del neumático",
  nombreConductor: "Nombre del conductor",
  telefonoContacto: "Teléfono de contacto",
  fotos: "Fotos",
  observaciones: "Observaciones",
};

export const ETIQUETA_VALOR: Record<string, string> = {
  pinchazo: "Pinchazo / rueda",
  averia_mecanica: "Avería mecánica",
  bateria: "Batería",
  accidente: "Accidente",
  sin_combustible: "Sin combustible",
  bloqueo: "Bloqueo / no arranca",
  otro: "Otro",
  si: "Sí",
  no: "No",
  no_se: "No lo sé",
  delantera_izquierda: "Delantera izquierda",
  delantera_derecha: "Delantera derecha",
  trasera_izquierda: "Trasera izquierda",
  trasera_derecha: "Trasera derecha",
  remolque: "Remolque",
  otra: "Otra",
  camion: "Camión",
  // Valores de antes del 09/12/2026: siguen leyéndose en respuestas guardadas.
  turismo: "Turismo",
  furgoneta: "Furgoneta",
  camion_rigido: "Camión rígido",
  tractora: "Tractora sola",
  tractora_semirremolque: "Tractora con semirremolque",
  autobus: "Autobús",
  simple: "Simple",
  gemela: "Gemela",
};

/* ── Presets ─────────────────────────────────────────────────────────────── */

export const PRESETS = {
  solo_ubicacion: ["ubicacion"],
  solo_matricula: ["matricula", "matriculaRemolque"],
  datos_completos: [
    "ubicacion", "puntoCarretera", "matricula", "matriculaRemolque", "tipoVehiculo", "tipoIncidencia",
    "puedeCircular", "zonaPeligrosa", "vehiculoCargado", "mercanciasPeligrosas", "nombreConductor",
    "fotos", "observaciones",
  ],
  neumaticos: [
    "ubicacion", "matricula", "tipoVehiculo", "posicionNeumatico", "ruedaGemela", "medidaNeumatico",
    "puedeCircular", "vehiculoCargado", "fotos", "observaciones",
  ],
} as const satisfies Record<string, readonly CampoDriver[]>;

export type Preset = keyof typeof PRESETS | "personalizada";

/** Limpia la lista que manda el operador: solo campos del catálogo, sin repetir, en orden de catálogo. */
export function normalizarCampos(lista: unknown): CampoDriver[] {
  if (!Array.isArray(lista)) return [];
  const pedidos = new Set(lista.filter(esCampo));
  return CAMPOS_DRIVER.filter((c) => pedidos.has(c));
}


/**
 * Lo que de verdad falta, de entre lo pedido y no contestado (09/12/2026):
 *
 *   · «¿Algo más que debamos saber?» nunca «falta»: es un extra. Se ofrece
 *     aparte, con un botón discreto.
 *   · «Carretera, km y sentido» no falta si ya hay ubicación con coordenadas:
 *     el GPS ya dice dónde está.
 *
 * La misma regla en el servidor (server/driver/campos.ts) y en el portal.
 */
export function faltanDeVerdad(sinDato: readonly CampoDriver[], datos: Partial<Record<string, unknown>>): CampoDriver[] {
  const u = datos.ubicacion as { lat?: unknown; lng?: unknown } | null | undefined;
  const conCoordenadas = u != null && u.lat != null && u.lng != null;
  return sinDato.filter((c) => c !== "observaciones" && !(c === "puntoCarretera" && conCoordenadas));
}

/* ── Límites ─────────────────────────────────────────────────────────────── */

export const MAX_TEXTO_CORTO = 80;
export const MAX_OBSERVACIONES = 1000;
export const MAX_DIRECCION = 300;
export const MAX_FOTOS = 6;
/** Precisión del GPS por encima de la cual no se considera una posición útil. */
export const MAX_PRECISION_M = 5000;

/* ── Matrículas y teléfonos ──────────────────────────────────────────────── */

/**
 * Matrícula en el formato con que se guarda: mayúsculas, sin espacios ni
 * guiones. No se valida contra un país concreto: el conductor puede ser de
 * cualquier sitio y es el operador quien la acepta.
 */
export function normalizarMatricula(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const limpia = v.toUpperCase().replace(/[\s\-·.]/g, "");
  if (!/^[A-Z0-9]{2,12}$/.test(limpia)) return null;
  return limpia;
}

/** Teléfono en E.164 aproximado: «+» y de 8 a 15 cifras. Sin prefijo, se asume España. */
export function normalizarTelefono(v: unknown): string | null {
  if (typeof v !== "string") return null;
  let t = v.replace(/[\s\-().]/g, "");
  if (t.startsWith("00")) t = "+" + t.slice(2);
  if (/^[6789]\d{8}$/.test(t)) t = "+34" + t;
  if (!/^\+\d{8,15}$/.test(t)) return null;
  return t;
}

/** Para el panel: «+34 6•• ••• 412». El número entero solo lo ve quien ya lo tenía. */
export function enmascararTelefono(t: string | null | undefined): string {
  if (!t) return "";
  const s = String(t);
  if (s.length < 7) return "•••";
  return `${s.slice(0, 4)}•• ••• ${s.slice(-3)}`;
}

function textoLimpio(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  // Fuera los caracteres de control (salvo saltos de línea) y los espacios sobrantes.
  const t = v.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, "").trim();
  if (!t) return null;
  return t.slice(0, max);
}

function deLista<T extends string>(v: unknown, lista: readonly T[]): T | null {
  return typeof v === "string" && (lista as readonly string[]).includes(v) ? (v as T) : null;
}

/* ── La respuesta ────────────────────────────────────────────────────────── */

export type Ubicacion = {
  lat: number;
  lng: number;
  /** Metros, si la dio el GPS del móvil. */
  precisionM: number | null;
  /** Lo que escribió el conductor o lo que devolvió el mapa. */
  direccion: string | null;
  /** «gps» si la cogió el móvil, «mapa» si movió el marcador, «texto» si solo escribió. */
  fuente: "gps" | "mapa" | "texto";
};

/** Carretera, punto kilométrico y sentido, como los dice el conductor. */
export type PuntoCarretera = { carretera: string; km: number | null; sentido: string | null };

export type DatosRespuesta = Partial<{
  puntoCarretera: PuntoCarretera;
  /** Uno de TIPOS_VEHICULO o, con «otro», lo que haya escrito el conductor. */
  tipoVehiculo: string;
  ruedaGemela: (typeof RUEDA)[number];
  zonaPeligrosa: (typeof SI_NO_NOSE)[number];
  ubicacion: Ubicacion | { direccion: string; fuente: "texto"; lat: null; lng: null; precisionM: null };
  matricula: string;
  matriculaRemolque: string;
  tipoIncidencia: TipoIncidencia;
  puedeCircular: (typeof SI_NO_NOSE)[number];
  vehiculoCargado: (typeof SI_NO)[number];
  mercanciasPeligrosas: (typeof SI_NO_NOSE)[number];
  posicionNeumatico: (typeof POSICIONES_NEUMATICO)[number];
  medidaNeumatico: string;
  nombreConductor: string;
  telefonoContacto: string;
  /** Ids de `driver_archivos` de ESTA solicitud. */
  fotos: number[];
  observaciones: string;
}>;

export type ResultadoValidacion =
  | { ok: true; datos: DatosRespuesta; ignorados: string[] }
  | { ok: false; errores: Partial<Record<CampoDriver, string>> };

function validarUbicacion(v: any): DatosRespuesta["ubicacion"] | "invalida" | null {
  if (v == null) return null;
  if (typeof v !== "object") return "invalida";
  const direccion = textoLimpio(v.direccion, MAX_DIRECCION);
  const tieneCoords = v.lat != null || v.lng != null;
  if (!tieneCoords) {
    return direccion ? { direccion, fuente: "texto", lat: null, lng: null, precisionM: null } : "invalida";
  }
  const lat = Number(v.lat);
  const lng = Number(v.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return "invalida";
  // 0,0 es lo que devuelven algunos móviles cuando no tienen posición: no es un sitio real.
  if (lat === 0 && lng === 0) return "invalida";
  const p = v.precisionM == null ? null : Number(v.precisionM);
  const precisionM = p != null && Number.isFinite(p) && p >= 0 ? Math.round(p) : null;
  if (precisionM != null && precisionM > MAX_PRECISION_M) return "invalida";
  const fuente = v.fuente === "gps" || v.fuente === "mapa" ? v.fuente : "mapa";
  return {
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    precisionM,
    direccion,
    fuente,
  };
}

/**
 * Valida lo que manda el conductor contra los campos que se le pidieron.
 *
 * Lo que no se le pidió se IGNORA (y se devuelve en `ignorados` para dejarlo
 * en el log de la respuesta), no se guarda: el enlace no da permiso para más.
 * Un campo pedido puede venir vacío —el conductor puede no saberlo—, salvo la
 * ubicación cuando es lo único que se pide.
 *
 * `fotosValidas` son los ids de foto que de verdad pertenecen a esta solicitud;
 * cualquier otro id se rechaza.
 */
export function validarRespuesta(
  pedidos: readonly CampoDriver[],
  entrada: unknown,
  fotosValidas: readonly number[] = [],
): ResultadoValidacion {
  const e = (entrada && typeof entrada === "object" ? entrada : {}) as Record<string, unknown>;
  const errores: Partial<Record<CampoDriver, string>> = {};
  const datos: DatosRespuesta = {};
  const ignorados = Object.keys(e).filter((k) => !(pedidos as readonly string[]).includes(k));

  for (const campo of pedidos) {
    const v = e[campo];
    if (v == null || v === "") continue;
    switch (campo) {
      case "ubicacion": {
        const u = validarUbicacion(v);
        if (u === "invalida") errores.ubicacion = "ubicacion_invalida";
        else if (u) datos.ubicacion = u;
        break;
      }
      case "matricula":
      case "matriculaRemolque": {
        const m = normalizarMatricula(v);
        if (!m) errores[campo] = "matricula_invalida";
        else datos[campo] = m;
        break;
      }
      case "tipoIncidencia": {
        const t = deLista(v, TIPOS_INCIDENCIA);
        if (!t) errores.tipoIncidencia = "valor_invalido";
        else datos.tipoIncidencia = t;
        break;
      }
      case "puedeCircular":
      case "mercanciasPeligrosas": {
        const t = deLista(v, SI_NO_NOSE);
        if (!t) errores[campo] = "valor_invalido";
        else datos[campo] = t;
        break;
      }
      case "vehiculoCargado": {
        const t = deLista(v, SI_NO);
        if (!t) errores[campo] = "valor_invalido";
        else datos[campo] = t;
        break;
      }
      case "puntoCarretera": {
        const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
        const carretera = textoLimpio(o.carretera, 20)?.toUpperCase().replace(/\s+/g, "") ?? null;
        const kmTxt = o.km == null || o.km === "" ? null : String(o.km).replace(",", ".");
        const km = kmTxt == null ? null : Number(kmTxt);
        if (!carretera || !/^[A-Z0-9-]{1,20}$/.test(carretera)) { errores.puntoCarretera = "carretera_invalida"; break; }
        if (km != null && (!Number.isFinite(km) || km < 0 || km > 2000)) { errores.puntoCarretera = "km_invalido"; break; }
        datos.puntoCarretera = {
          carretera,
          km: km == null ? null : Math.round(km * 10) / 10,
          sentido: textoLimpio(o.sentido, 40),
        };
        break;
      }
      case "tipoVehiculo": {
        // Un tipo de la lista, o el texto que escribe con «Otro».
        const t = deLista(v, TIPOS_VEHICULO) ?? textoLimpio(v, 40);
        if (!t) errores.tipoVehiculo = "valor_invalido";
        else datos.tipoVehiculo = t;
        break;
      }
      case "ruedaGemela": {
        const t = deLista(v, RUEDA);
        if (!t) errores.ruedaGemela = "valor_invalido";
        else datos.ruedaGemela = t;
        break;
      }
      case "zonaPeligrosa": {
        const t = deLista(v, SI_NO_NOSE);
        if (!t) errores.zonaPeligrosa = "valor_invalido";
        else datos.zonaPeligrosa = t;
        break;
      }
      case "posicionNeumatico": {
        const t = deLista(v, POSICIONES_NEUMATICO);
        if (!t) errores.posicionNeumatico = "valor_invalido";
        else datos.posicionNeumatico = t;
        break;
      }
      case "medidaNeumatico":
      case "nombreConductor": {
        const t = textoLimpio(v, MAX_TEXTO_CORTO);
        if (t) datos[campo] = t;
        break;
      }
      case "telefonoContacto": {
        const t = normalizarTelefono(v);
        if (!t) errores.telefonoContacto = "telefono_invalido";
        else datos.telefonoContacto = t;
        break;
      }
      case "observaciones": {
        const t = textoLimpio(v, MAX_OBSERVACIONES);
        if (t) datos.observaciones = t;
        break;
      }
      case "fotos": {
        if (!Array.isArray(v)) { errores.fotos = "valor_invalido"; break; }
        const ids = [...new Set(v.map(Number))];
        if (ids.length > MAX_FOTOS) { errores.fotos = "demasiadas_fotos"; break; }
        if (ids.some((id) => !fotosValidas.includes(id))) { errores.fotos = "foto_ajena"; break; }
        if (ids.length) datos.fotos = ids;
        break;
      }
    }
  }

  // Si lo único que se pedía era la ubicación, mandar el formulario vacío no es una respuesta.
  if (pedidos.length === 1 && pedidos[0] === "ubicacion" && !datos.ubicacion && !errores.ubicacion) {
    errores.ubicacion = "obligatorio";
  }

  if (Object.keys(errores).length) return { ok: false, errores };
  if (!Object.keys(datos).length) return { ok: false, errores: { observaciones: "respuesta_vacia" } };
  return { ok: true, datos, ignorados };
}

export function textoPuntoCarretera(p: Partial<PuntoCarretera> | null | undefined): string {
  if (!p || !p.carretera) return "";
  const partes = [p.carretera];
  if (p.km != null) partes.push(`km ${String(p.km).replace(".", ",")}`);
  if (p.sentido) partes.push(`sentido ${p.sentido}`);
  return partes.join(" · ");
}

/** Texto legible de un valor de la respuesta, para el panel y para las notas del expediente. */
export function valorLegible(campo: CampoDriver, v: unknown): string {
  if (v == null || v === "") return "";
  if (campo === "ubicacion") {
    const u = v as Ubicacion;
    const partes: string[] = [];
    if (u.direccion) partes.push(u.direccion);
    if (u.lat != null && u.lng != null) partes.push(`${u.lat.toFixed(5)}, ${u.lng.toFixed(5)}`);
    if (u.fuente === "gps") partes.push(u.precisionM != null ? `GPS ±${u.precisionM} m` : "GPS");
    return partes.join(" · ");
  }
  if (campo === "fotos") return `${(v as unknown[]).length} foto(s)`;
  if (campo === "puntoCarretera") return textoPuntoCarretera(v as PuntoCarretera);
  if (typeof v === "string") return ETIQUETA_VALOR[v] ?? v;
  return String(v);
}
