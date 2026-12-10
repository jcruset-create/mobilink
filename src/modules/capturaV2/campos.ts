/**
 * Alta móvil y WhatsApp · C2/C3b: del borrador de la captura al formulario.
 *
 * Lógica pura (probada en `campos.test.ts`). El formulario de siempre sigue
 * siendo lo que se envía al crear: la captura PROPONE y el operador decide.
 *
 * Reglas:
 *   · Un campo vacío del formulario se rellena con lo recibido o interpretado
 *     de la captura. Lo que el operador ya ha escrito NO se pisa.
 *   · Una discrepancia no se rellena nunca: se enseña con los valores en
 *     conflicto y el operador elige, corrige o descarta.
 *   · Discrepancias en matrícula, teléfonos o ubicación BLOQUEAN el alta
 *     (también lo comprueba el servidor). El resto, no.
 *   · Un teléfono de reenvío del operador nunca va al teléfono del conductor.
 *   · El destinatario del seguimiento no lo pone la IA: si el teléfono del
 *     conductor viene de la captura, enviar el seguimiento pide confirmación.
 *   · Unas coordenadas ya escritas no se cambian sin autorización.
 */

import type { RoadsideAssistanceDraft } from "../roadsideAssistanceTypes";
import type { CampoBorrador, EstadoCampo } from "./api";

/** Campo del borrador → campo del formulario. La ubicación va aparte (son cuatro). */
export const AL_FORMULARIO = {
  solicitanteEmpresa: "solicitanteEmpresa",
  solicitanteNombre: "solicitanteNombre",
  solicitanteTelefono: "solicitanteTelefono",
  customerName: "customerName",
  conductorNombre: "conductorNombre",
  conductorTelefono: "customerPhone",
  plate: "plate",
  plateRemolque: "plateRemolque",
  paisMatricula: "paisMatricula",
  vehicleDescription: "vehicleDescription",
  descripcionAveria: "descripcionAveria",
  trabajosARealizar: "trabajosARealizar",
  referencia: "solicitanteAutorizacion",
} as const satisfies Record<string, keyof RoadsideAssistanceDraft>;

export type CampoCaptura = keyof typeof AL_FORMULARIO;

/** Lo que la captura puede traer y el formulario no tiene: va a las observaciones al aceptarlo. */
export const A_OBSERVACIONES: Record<string, string> = {
  neumaticoMedida: "Medida del neumático",
  neumaticoPosicion: "Posición del neumático",
  estadoVehiculo: "Estado del vehículo",
  puedeCircular: "¿Puede circular?",
  carga: "Carga",
  adr: "Mercancía peligrosa (ADR)",
  adrDetalle: "ADR: clase o número ONU",
};

export const ETIQUETAS: Record<string, string> = {
  solicitanteEmpresa: "Empresa que solicita",
  solicitanteNombre: "Persona que solicita",
  solicitanteTelefono: "Teléfono del solicitante",
  customerName: "Cliente (empresa del servicio)",
  conductorNombre: "Conductor",
  conductorTelefono: "Teléfono del conductor",
  plate: "Matrícula del camión",
  plateRemolque: "Matrícula del remolque",
  paisMatricula: "País de la matrícula",
  vehicleDescription: "Vehículo",
  descripcionAveria: "Avería",
  trabajosARealizar: "Trabajos a realizar",
  referencia: "Autorización o cita",
  ubicacion: "Ubicación",
  observaciones: "Observaciones",
  ...A_OBSERVACIONES,
};

/** Discrepancias que bloquean el alta hasta resolverlas. */
export const CRITICOS = new Set(["plate", "plateRemolque", "solicitanteTelefono", "conductorTelefono", "destinatarioSeguimiento", "ubicacion"]);

export type Ubicacion = { lat: number | null; lng: number | null; direccion: string | null; enlace?: string | null; fuente?: string | null };

export const NOMBRE_FUENTE_UBICACION: Record<string, string> = {
  whatsapp_gps: "ubicación enviada por WhatsApp",
  coordenadas: "coordenadas de un mensaje",
  dms: "coordenadas en grados de un mensaje",
  enlace_maps: "enlace de Google Maps de un mensaje",
  direccion: "dirección buscada",
  lugar_conocido: "lugar conocido",
  gps_operador: "GPS de tu iPhone (junto al vehículo)",
  manual: "escrita a mano",
};

/** Cómo se enseña cada campo junto a su valor. */
export type Insignia = "recibido" | "ia" | "confirmado" | "pendiente" | "discrepancia";

export function insigniaDe(c: CampoBorrador | undefined): Insignia {
  if (!c || vacio(c.valor)) return "pendiente";
  const porEstado: Record<EstadoCampo, Insignia> = {
    recibido: "recibido",
    interpretado: "ia",
    sugerido: "ia",
    confirmado: "confirmado",
    discrepante: "discrepancia",
  };
  return porEstado[c.estado] ?? "pendiente";
}

export const TEXTO_INSIGNIA: Record<Insignia, string> = {
  recibido: "Recibido",
  ia: "Interpretado por IA",
  confirmado: "Confirmado",
  pendiente: "Pendiente",
  discrepancia: "Discrepancia",
};

export function vacio(v: unknown): boolean {
  if (v == null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (typeof v === "object") {
    const u = v as Ubicacion;
    if ("lat" in u || "direccion" in u) return u.lat == null && u.lng == null && !String(u.direccion ?? "").trim();
  }
  return false;
}

/** Un valor del borrador, en palabras (para la pantalla). */
export function textoDe(campo: string, v: unknown): string {
  if (vacio(v)) return "—";
  if (campo === "ubicacion") {
    const u = v as Ubicacion;
    const coords = u.lat != null && u.lng != null ? `${u.lat.toFixed(5)}, ${u.lng.toFixed(5)}` : "";
    return [u.direccion, coords].filter(Boolean).join(" · ");
  }
  if (v === "si") return "Sí";
  if (v === "no") return "No";
  if (v === "no_consta") return "No consta";
  return String(v);
}

export function normalizarTelefono(v: unknown): string {
  let s = String(v ?? "").replace(/[^\d+]/g, "");
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  if (/^[6789]\d{8}$/.test(s)) s = `+34${s}`;
  return s;
}

function mismoValor(campo: string, a: unknown, b: unknown): boolean {
  if (campo.toLowerCase().includes("telefono")) return normalizarTelefono(a) === normalizarTelefono(b);
  if (campo.startsWith("plate")) return String(a ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "") === String(b ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
}

export type Relleno = {
  /** Lo que se pone en el formulario. */
  cambios: Partial<RoadsideAssistanceDraft>;
  /** Campos del borrador que se han pasado al formulario. */
  aplicados: string[];
  /** Con valor en los dos lados y distinto: se enseña, no se pisa. */
  distintos: { campo: string; formulario: string; captura: string }[];
  /** Propuestas que no se han aplicado por una regla de seguridad. */
  rechazados: { campo: string; motivo: string }[];
  /** Valor que la captura ha puesto en cada campo (para saber si alguien lo ha tocado después). */
  puestos: Record<string, string>;
  /** De dónde salen las coordenadas puestas (si se han puesto). */
  fuenteUbicacion: string | null;
};

/**
 * Lo que la captura puede rellenar en el formulario sin preguntar.
 *
 * `telefonosOperador`: los teléfonos de reenvío del operador (nunca van al
 * conductor). `ya`: campos aplicados antes; uno aplicado y luego vaciado por
 * el operador no se vuelve a rellenar.
 */
export function rellenoDesdeCaptura(
  form: RoadsideAssistanceDraft,
  datos: Record<string, CampoBorrador>,
  telefonosOperador: string[],
  ya: ReadonlySet<string> = new Set(),
  puestos: Readonly<Record<string, string>> = {},
): Relleno {
  const r: Relleno = { cambios: {}, aplicados: [], distintos: [], rechazados: [], fuenteUbicacion: null, puestos: {} };
  // El formulario sigue con lo que puso la captura (nadie lo ha tocado) y la
  // captura ahora dice otra cosa: es porque el operador ha decidido en el
  // bloque de la captura (elegir, corregir). Eso manda; lo escrito a mano, no.
  const sinTocar = (campo: string, actual: string) => puestos[campo] != null && mismoValor(campo, actual, puestos[campo]);
  const delOperador = new Set(telefonosOperador.map(normalizarTelefono));
  for (const [campo, destino] of Object.entries(AL_FORMULARIO) as [CampoCaptura, keyof RoadsideAssistanceDraft][]) {
    const c = datos[campo];
    if (!c || vacio(c.valor) || c.estado === "discrepante") continue;
    const actual = String(form[destino] ?? "");
    const decidido = actual.trim() !== "" && sinTocar(campo, actual) && !mismoValor(campo, actual, c.valor);
    if (actual.trim() && !decidido) {
      if (!mismoValor(campo, actual, c.valor)) r.distintos.push({ campo, formulario: actual, captura: textoDe(campo, c.valor) });
      continue;
    }
    if (ya.has(campo) && !decidido) continue;
    if (campo === "conductorTelefono" && delOperador.has(normalizarTelefono(c.valor))) {
      r.rechazados.push({ campo, motivo: "Es uno de tus teléfonos de reenvío, no el del conductor." });
      continue;
    }
    (r.cambios as Record<string, unknown>)[destino] = String(c.valor);
    r.aplicados.push(campo);
    r.puestos[campo] = String(c.valor);
  }
  const u = datos.ubicacion;
  if (u && !vacio(u.valor) && u.estado !== "discrepante") {
    const v = u.valor as Ubicacion;
    const conCoords = v.lat != null && v.lng != null;
    const coordsForm = `${form.latitude.trim()},${form.longitude.trim()}`;
    const hayCoords = form.latitude.trim() !== "" || form.longitude.trim() !== "";
    const iguales = conCoords && hayCoords && distanciaAprox(Number(form.latitude), Number(form.longitude), v.lat as number, v.lng as number) <= 30;
    // Las coordenadas que puso la captura siguen ahí y la captura ahora dice otras: decidió el operador.
    const decidida = conCoords && hayCoords && !iguales && puestos.ubicacion === coordsForm;
    let aplicada = false;
    if (conCoords && (decidida || (!hayCoords && !ya.has("ubicacion")))) {
      r.puestos.ubicacion = `${v.lat},${v.lng}`;
      r.cambios.latitude = String(v.lat);
      r.cambios.longitude = String(v.lng);
      r.fuenteUbicacion = NOMBRE_FUENTE_UBICACION[v.fuente ?? ""] ?? "captura de WhatsApp";
      aplicada = true;
    } else if (conCoords && hayCoords && !iguales) {
      r.distintos.push({ campo: "ubicacion", formulario: `${form.latitude}, ${form.longitude}`, captura: textoDe("ubicacion", v) });
    }
    const direccionSinTocar = decidida && puestos["ubicacion.direccion"] != null && form.address.trim() === puestos["ubicacion.direccion"];
    if (v.direccion && ((!form.address.trim() && !ya.has("ubicacion")) || direccionSinTocar)) {
      r.cambios.address = v.direccion; r.puestos["ubicacion.direccion"] = v.direccion; aplicada = true;
    }
    if (v.enlace && !form.googleMapsUrl.trim() && !ya.has("ubicacion")) { r.cambios.googleMapsUrl = v.enlace; aplicada = true; }
    if (aplicada) r.aplicados.push("ubicacion");
  }
  return r;
}

/** Distancia aproximada en metros (suficiente para «es el mismo punto»). */
function distanciaAprox(lat1: number, lng1: number, lat2: number, lng2: number): number {
  if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return Infinity;
  const k = 111_320;
  const dy = (lat2 - lat1) * k;
  const dx = (lng2 - lng1) * k * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  return Math.hypot(dx, dy);
}

/** Discrepancias críticas sin resolver (bloquean «Crear asistencia»). */
export function bloqueantes(datos: Record<string, CampoBorrador>): string[] {
  return Object.entries(datos)
    .filter(([campo, c]) => c.estado === "discrepante" && (c.revisionObligatoria || CRITICOS.has(campo)))
    .map(([campo]) => campo);
}

/** Línea para las observaciones con un dato que el formulario no tiene. */
export function lineaObservacion(campo: string, valor: unknown): string | null {
  const etiqueta = A_OBSERVACIONES[campo];
  if (!etiqueta || vacio(valor)) return null;
  return `${etiqueta}: ${textoDe(campo, valor)}`;
}

/**
 * ¿Hay que confirmar a quién va el seguimiento? Sí, si se va a enviar y el
 * teléfono del conductor lo ha puesto la captura y nadie lo ha confirmado.
 */
export function seguimientoPideConfirmacion(
  form: Pick<RoadsideAssistanceDraft, "customerPhone" | "sendTrackingWhatsapp">,
  aplicados: ReadonlySet<string>,
  confirmadoPara: string | null,
): boolean {
  if (!form.sendTrackingWhatsapp || !form.customerPhone.trim()) return false;
  if (!aplicados.has("conductorTelefono")) return false;
  return normalizarTelefono(confirmadoPara) !== normalizarTelefono(form.customerPhone);
}
