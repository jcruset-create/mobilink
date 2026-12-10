/**
 * Captura WhatsApp v2 · los datos del borrador, campo a campo (lógica pura).
 *
 * Cada campo guarda su VALOR y de dónde sale:
 *
 *   estado      recibido     está literalmente en un mensaje (y se ha comprobado)
 *               interpretado lo ha deducido la IA (no está escrito tal cual)
 *               sugerido     lo propone una regla del sistema
 *               confirmado   lo ha escrito o aceptado el operador
 *               discrepante  hay propuestas que no coinciden: decide el operador
 *   origen      manual | ia_captura | ubicacion_pegada | sistema
 *   evidencia   los MessageSid de los mensajes de donde sale (el mensaje
 *               original nunca se toca: sigue en la captura)
 *
 * Reglas:
 *   · Lo confirmado NUNCA se sobrescribe. Una propuesta distinta lo marca
 *     discrepante y se queda como propuesta al lado.
 *   · Teléfonos, matrículas y ubicación en discrepancia exigen revisión
 *     expresa: el borrador no pasa a alta hasta resolverlo (lo comprueba el
 *     servidor, no la pantalla).
 *   · El destinatario del seguimiento por WhatsApp, el operario y la furgoneta
 *     solo los pone una persona: la IA no los propone nunca.
 */

export type EstadoCampo = "recibido" | "interpretado" | "sugerido" | "confirmado" | "discrepante";
export type OrigenCampo = "manual" | "ia_captura" | "ubicacion_pegada" | "sistema";

/**
 * De dónde salió una ubicación. Se enseña siempre junto al dato:
 *   whatsapp_gps     ubicación nativa de WhatsApp
 *   coordenadas      decimales escritas en un mensaje o en el formulario
 *   dms              grados, minutos y segundos
 *   enlace_maps      enlace de Google Maps (largo o corto, ya expandido)
 *   direccion        dirección buscada (geocodificada)
 *   lugar_conocido   uno de los lugares guardados
 *   gps_operador     el GPS del iPhone del operador, con su confirmación de estar junto al vehículo
 *   manual           escrita a mano sin más
 */
export type FuenteUbicacion = "whatsapp_gps" | "coordenadas" | "dms" | "enlace_maps" | "direccion" | "lugar_conocido" | "gps_operador" | "manual";
export const FUENTES_UBICACION: readonly FuenteUbicacion[] = ["whatsapp_gps", "coordenadas", "dms", "enlace_maps", "direccion", "lugar_conocido", "gps_operador", "manual"];

export type Ubicacion = { lat: number | null; lng: number | null; direccion: string | null; enlace?: string | null; fuente?: FuenteUbicacion | null };

export type Propuesta = {
  valor: unknown;
  estado: "recibido" | "interpretado" | "sugerido";
  origen: OrigenCampo;
  evidencia: string[];
  analisisId?: number | null;
};

export type Campo = {
  valor: unknown;
  estado: EstadoCampo;
  origen: OrigenCampo;
  evidencia: string[];
  /** Con qué estado estaba el valor antes de entrar en discrepancia. */
  base?: Exclude<EstadoCampo, "discrepante">;
  propuestas?: Propuesta[];
  revisionObligatoria?: boolean;
  actualizadoAtMs: number;
};

export type Datos = Record<string, Campo>;

export type TipoCampo = "texto" | "telefono" | "matricula" | "ubicacion" | "sino" | "pais";

/** Los campos del alta que se rellenan desde la captura, y su tipo. */
export const CAMPOS: Record<string, { tipo: TipoCampo; sensible?: boolean; soloManual?: boolean; etiqueta: string }> = {
  solicitanteEmpresa: { tipo: "texto", etiqueta: "Empresa cliente" },
  solicitanteNombre: { tipo: "texto", etiqueta: "Solicitante" },
  solicitanteTelefono: { tipo: "telefono", sensible: true, etiqueta: "Teléfono del solicitante" },
  customerName: { tipo: "texto", etiqueta: "Cliente o flota" },
  conductorNombre: { tipo: "texto", etiqueta: "Conductor" },
  conductorTelefono: { tipo: "telefono", sensible: true, etiqueta: "Teléfono del conductor" },
  // A quién se mandan los WhatsApp de seguimiento: solo una persona lo decide.
  destinatarioSeguimiento: { tipo: "telefono", sensible: true, soloManual: true, etiqueta: "Teléfono para el seguimiento" },
  plate: { tipo: "matricula", sensible: true, etiqueta: "Matrícula del camión" },
  plateRemolque: { tipo: "matricula", sensible: true, etiqueta: "Matrícula del remolque" },
  paisMatricula: { tipo: "pais", etiqueta: "País de la matrícula" },
  vehicleDescription: { tipo: "texto", etiqueta: "Vehículo" },
  ubicacion: { tipo: "ubicacion", sensible: true, etiqueta: "Ubicación" },
  descripcionAveria: { tipo: "texto", etiqueta: "Avería" },
  trabajosARealizar: { tipo: "texto", etiqueta: "Trabajos solicitados" },
  neumaticoMedida: { tipo: "texto", etiqueta: "Medida del neumático" },
  // Texto descriptivo (eje, lado, interior/exterior). NUNCA códigos de posición de TyreControl.
  neumaticoPosicion: { tipo: "texto", etiqueta: "Posición del neumático" },
  estadoVehiculo: { tipo: "texto", etiqueta: "Estado del vehículo" },
  puedeCircular: { tipo: "sino", etiqueta: "¿Puede circular?" },
  carga: { tipo: "texto", etiqueta: "Carga" },
  adr: { tipo: "sino", etiqueta: "Mercancía peligrosa (ADR)" },
  adrDetalle: { tipo: "texto", etiqueta: "ADR: clase o número ONU" },
  referencia: { tipo: "texto", etiqueta: "Referencia o autorización" },
  observaciones: { tipo: "texto", etiqueta: "Observaciones" },
  assignedTechName: { tipo: "texto", soloManual: true, etiqueta: "Operario" },
  assignedVehicleName: { tipo: "texto", soloManual: true, etiqueta: "Furgoneta" },
};

const MISMO_SITIO_M = 150;

function distanciaM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function normalizarMatricula(v: unknown): string {
  return String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function normalizarTelefonoSuave(v: unknown): string {
  let s = String(v ?? "").replace(/[^\d+]/g, "");
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  if (/^[6789]\d{8}$/.test(s)) s = `+34${s}`;
  return s;
}

function vacio(v: unknown): boolean {
  if (v == null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (typeof v === "object") {
    const u = v as Ubicacion;
    if ("lat" in u || "direccion" in u) return u.lat == null && !String(u.direccion ?? "").trim();
  }
  return false;
}

/** ¿Dicen lo mismo dos valores de un campo? */
export function equivalentes(campo: string, a: unknown, b: unknown): boolean {
  const tipo = CAMPOS[campo]?.tipo ?? "texto";
  if (vacio(a) || vacio(b)) return vacio(a) && vacio(b);
  switch (tipo) {
    case "telefono": return normalizarTelefonoSuave(a) === normalizarTelefonoSuave(b);
    case "matricula": return normalizarMatricula(a) === normalizarMatricula(b);
    case "pais": return String(a).trim().toUpperCase() === String(b).trim().toUpperCase();
    case "sino": return String(a) === String(b);
    case "ubicacion": {
      const x = a as Ubicacion, y = b as Ubicacion;
      if (x.lat != null && x.lng != null && y.lat != null && y.lng != null) {
        return distanciaM({ lat: x.lat, lng: x.lng }, { lat: y.lat, lng: y.lng }) <= MISMO_SITIO_M;
      }
      return String(x.direccion ?? "").trim().toLowerCase() === String(y.direccion ?? "").trim().toLowerCase();
    }
    default: return String(a).trim().replace(/\s+/g, " ").toLowerCase() === String(b).trim().replace(/\s+/g, " ").toLowerCase();
  }
}

const unir = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])];

/**
 * Mete una propuesta en un campo sin pisar nada. Devuelve el campo nuevo (o
 * el mismo si no cambia nada).
 */
export function fusionarCampo(campo: string, actual: Campo | undefined, p: Propuesta, ahoraMs: number): Campo {
  const def = CAMPOS[campo];
  if (!def || def.soloManual) return actual as Campo;
  if (vacio(p.valor)) return actual as Campo;
  if (!actual || vacio(actual.valor) && actual.estado !== "discrepante") {
    return { valor: p.valor, estado: p.estado, origen: p.origen, evidencia: p.evidencia, actualizadoAtMs: ahoraMs };
  }
  const mismaQueActual = equivalentes(campo, actual.valor, p.valor);
  if (mismaQueActual) {
    // Más evidencia. Una lectura literal mejora a una deducida, pero nada mejora a lo confirmado.
    const estado = actual.estado === "interpretado" && p.estado === "recibido" ? "recibido" : actual.estado;
    return { ...actual, estado, evidencia: unir(actual.evidencia, p.evidencia), actualizadoAtMs: ahoraMs };
  }
  // Copias, no el mismo objeto: el borrador de antes no se toca (así se ve qué ha cambiado).
  const propuestas = (actual.propuestas ?? []).map((q) => ({ ...q }));
  const repetida = propuestas.find((q) => equivalentes(campo, q.valor, p.valor));
  if (repetida) repetida.evidencia = unir(repetida.evidencia, p.evidencia);
  else propuestas.push({ ...p });
  return {
    ...actual,
    estado: "discrepante",
    base: actual.estado === "discrepante" ? actual.base : actual.estado,
    propuestas,
    revisionObligatoria: def.sensible === true || actual.estado === "confirmado" || actual.revisionObligatoria === true,
    actualizadoAtMs: ahoraMs,
  };
}

export function fusionarPropuestas(datos: Datos, propuestas: Record<string, Propuesta>, ahoraMs: number): { datos: Datos; cambiados: string[] } {
  const nuevo: Datos = { ...datos };
  const cambiados: string[] = [];
  for (const [campo, p] of Object.entries(propuestas)) {
    const antes = nuevo[campo];
    const despues = fusionarCampo(campo, antes, p, ahoraMs);
    if (despues && despues !== antes && JSON.stringify({ ...despues, actualizadoAtMs: 0 }) !== JSON.stringify({ ...(antes ?? {}), actualizadoAtMs: 0 })) {
      nuevo[campo] = despues;
      cambiados.push(campo);
    }
  }
  return { datos: nuevo, cambiados };
}

export type Accion =
  | { accion: "escribir"; valor: unknown }
  | { accion: "confirmar" }
  | { accion: "elegir"; indice: number }
  | { accion: "vaciar" };

export class ErrorCampo extends Error {
  constructor(readonly codigo: string, mensaje: string) {
    super(mensaje);
  }
}

/** Lo que hace el operador con un campo. Todo lo que hace queda confirmado. */
export function aplicarAccion(campo: string, actual: Campo | undefined, a: Accion, ahoraMs: number): Campo | null {
  if (!CAMPOS[campo]) throw new ErrorCampo("CAMPO_DESCONOCIDO", `Campo desconocido: ${campo}`);
  if (a.accion === "vaciar") return null;
  if (a.accion === "escribir") {
    return { valor: limpiarValor(campo, a.valor), estado: "confirmado", origen: "manual", evidencia: [], actualizadoAtMs: ahoraMs };
  }
  if (!actual) throw new ErrorCampo("CAMPO_VACIO", "Ese campo no tiene nada que confirmar.");
  if (a.accion === "confirmar") {
    // Confirmar lo que hay, descartando las propuestas que no coinciden.
    return { valor: actual.valor, estado: "confirmado", origen: actual.origen, evidencia: actual.evidencia, actualizadoAtMs: ahoraMs };
  }
  const p = actual.propuestas?.[a.indice];
  if (!p) throw new ErrorCampo("PROPUESTA_NO_EXISTE", "Esa propuesta ya no existe: recarga el borrador.");
  return { valor: p.valor, estado: "confirmado", origen: p.origen, evidencia: p.evidencia, actualizadoAtMs: ahoraMs };
}

function limpiarValor(campo: string, v: unknown): unknown {
  const tipo = CAMPOS[campo].tipo;
  if (tipo === "ubicacion") {
    const u = (v ?? {}) as Ubicacion;
    const lat = u.lat == null || u.lat === ("" as unknown) ? null : Number(u.lat);
    const lng = u.lng == null || u.lng === ("" as unknown) ? null : Number(u.lng);
    if ((lat != null && (!Number.isFinite(lat) || Math.abs(lat) > 90)) || (lng != null && (!Number.isFinite(lng) || Math.abs(lng) > 180))) {
      throw new ErrorCampo("UBICACION_NO_VALIDA", "Las coordenadas no son válidas.");
    }
    const fuente = FUENTES_UBICACION.includes(u.fuente as FuenteUbicacion) ? (u.fuente as FuenteUbicacion) : null;
    if (fuente === "gps_operador" && (u as { junto?: unknown }).junto !== true) {
      // El GPS del iPhone del operador solo vale si confirma que está junto al vehículo.
      throw new ErrorCampo("GPS_SIN_CONFIRMAR", "Confirma que estás junto al vehículo antes de usar la ubicación de tu iPhone.");
    }
    return { lat, lng, direccion: u.direccion ? String(u.direccion).slice(0, 300) : null, enlace: u.enlace ? String(u.enlace).slice(0, 500) : null, fuente };
  }
  if (tipo === "sino") {
    if (v === true || v === "si" || v === "sí") return "si";
    if (v === false || v === "no") return "no";
    return "no_consta";
  }
  if (tipo === "matricula") return normalizarMatricula(v).slice(0, 15);
  if (tipo === "telefono") return normalizarTelefonoSuave(v).slice(0, 20);
  return String(v ?? "").slice(0, 2000);
}

/** Lo que impide pasar a alta: discrepancias que exigen revisión expresa. */
export function pendientesDeRevision(datos: Datos): string[] {
  return Object.entries(datos).filter(([, c]) => c?.estado === "discrepante" && c.revisionObligatoria).map(([k]) => k);
}

/** Campos que faltan para un alta completa (no impiden crearla: se avisan). */
export const CAMPOS_RECOMENDADOS = ["plate", "ubicacion", "descripcionAveria", "conductorTelefono"] as const;

export function faltan(datos: Datos): string[] {
  return CAMPOS_RECOMENDADOS.filter((k) => vacio(datos[k]?.valor));
}
