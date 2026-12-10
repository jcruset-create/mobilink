/**
 * Alta móvil y WhatsApp · C3b: cliente de `/api/assist/captura-v2`.
 *
 * Solo transporte. La autorización la hace el servidor: aquí no se decide
 * nada que no pueda rehacer una persona con otro navegador.
 */

import { API_BASE, fetchWithTimeout, getAdminHeaders } from "../workshopApi";

const BASE = `${API_BASE}/api/assist/captura-v2`;

export type EstadoCampo = "recibido" | "interpretado" | "sugerido" | "confirmado" | "discrepante";
export type OrigenCampo = "manual" | "ia_captura" | "ubicacion_pegada" | "sistema";

export type PropuestaCampo = { valor: unknown; estado: EstadoCampo; origen: OrigenCampo; evidencia: string[] };

export type CampoBorrador = {
  valor: unknown;
  estado: EstadoCampo;
  origen: OrigenCampo;
  evidencia: string[];
  /** Con discrepancia: el estado del valor que había antes (p. ej. «confirmado»). */
  base?: EstadoCampo;
  propuestas?: PropuestaCampo[];
  revisionObligatoria?: boolean;
  actualizadoAtMs: number;
};

export type Borrador = {
  id: string;
  claveAlta: string;
  estado: "abierto" | "enviando" | "convertido" | "caducado" | "descartado" | "purgado";
  revision: number;
  datos: Record<string, CampoBorrador>;
  asistenciaId: number | null;
  creadoAtMs: number;
  actualizadoAtMs: number;
  caducaAtMs: number;
  finAtMs: number | null;
  pendientesDeRevision: string[];
  faltan: string[];
};

export type CapturaDeBorrador = { sesionId: number; estado: "activa" | "pausada" | "cerrada"; archivado: string; asistenciaId: number | null };

export type Analisis = {
  id: number;
  huella: string;
  estado: "pendiente" | "hecho" | "error";
  resultado: { resumen?: string | null; cambiados?: string[]; descartados?: { campo: string; motivo: string }[] } | null;
  error: string | null;
  creadoAtMs: number;
  terminadoAtMs: number | null;
};

export type DetalleBorrador = {
  borrador: Borrador;
  faltan: string[];
  revisar: string[];
  capturas: CapturaDeBorrador[];
  analisis: Analisis[];
};

/** Un mensaje de un teléfono del operador que llegó sin captura clara. */
export type MensajeSinAsignar = {
  messageSid: string;
  telefono: string;
  recibidoAtMs: number;
  motivo: "tras_cierre" | "ambiguo" | "captura_no_activa" | string;
  /** Capturas a las que podría pertenecer. Es una pista: nunca se asigna sola. */
  candidatas: number[];
  tipo: string;
  texto: string | null;
  latitud: number | null;
  longitud: number | null;
  direccion: string | null;
  contacto: string | null;
  media_stored_url: string | null;
  mediaError: string | null;
};

export type MensajeCaptura = {
  id: number;
  message_sid: string;
  message_type: string;
  text_content: string | null;
  media_stored_url: string | null;
  latitude: number | null;
  longitude: number | null;
  address: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  transcript: string | null;
  received_at: number;
  telefonoReenvio?: string | null;
  remitenteOriginal?: string | null;
  reenviado?: boolean;
};

export type ResumenCaptura = {
  sesionId: number;
  borradorId: string | null;
  asistenciaId: number | null;
  estado: "activa" | "pausada" | "cerrada";
  archivado: string;
  archivadoError: string | null;
  mensajes: number;
  archivos: number;
  fotos: number;
  documentos: number;
  audios: number;
  ubicaciones: number;
  ultimoMensajeAtMs: number | null;
  ultimo: { tipo: string; extracto: string | null } | null;
  telefonos: { telefono: string; desdeMs: number; hastaMs: number | null; motivoFin: string | null }[];
  nuevos: MensajeCaptura[];
};

export type EstadoCapturaV2 =
  | { activa: false }
  | { activa: true; sesionPersonal: boolean; supervisor: boolean; margenMs: number; inactividadMs: number; numeroWhatsapp: string | null; simulador?: string | null };

export type TelefonoReenvio = { id: number; telefono: string; etiqueta: string | null; estado: "pendiente" | "verificado" | "revocado"; codigoCaducaAtMs?: number | null };

export type Accion =
  | { accion: "escribir"; valor: unknown }
  | { accion: "confirmar" }
  | { accion: "elegir"; indice: number }
  | { accion: "vaciar" };

/** Error con el código del servidor (BORRADOR_CAMBIADO, REVISION_PENDIENTE…). Sin red: `codigo` = "SIN_CONEXION". */
export class ErrorCaptura extends Error {
  readonly status: number;
  readonly codigo: string;
  readonly extra: Record<string, unknown>;
  constructor(status: number, codigo: string, mensaje: string, extra: Record<string, unknown> = {}) {
    super(mensaje);
    this.status = status;
    this.codigo = codigo;
    this.extra = extra;
  }
}

async function pedir<T>(ruta: string, opciones: { metodo?: string; cuerpo?: unknown } = {}): Promise<T> {
  let r: Response;
  try {
    r = await fetchWithTimeout(`${BASE}${ruta}`, {
      method: opciones.metodo ?? "GET",
      headers: getAdminHeaders(opciones.cuerpo === undefined ? undefined : { "Content-Type": "application/json" }),
      body: opciones.cuerpo === undefined ? undefined : JSON.stringify(opciones.cuerpo),
    });
  } catch {
    throw new ErrorCaptura(0, "SIN_CONEXION", "Sin conexión. Lo que ya estaba guardado sigue en el servidor.");
  }
  const j = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  if (!r.ok) {
    const { error, codigo, ...extra } = j ?? {};
    throw new ErrorCaptura(r.status, typeof codigo === "string" ? codigo : `HTTP_${r.status}`, typeof error === "string" ? error : "No se ha podido completar.", extra);
  }
  return j as T;
}

export const capturaV2Api = {
  estado: () => pedir<EstadoCapturaV2>("/estado"),
  telefonos: () => pedir<{ telefonos: TelefonoReenvio[] }>("/telefonos").then((r) => r.telefonos),
  altaTelefono: (telefono: string, etiqueta?: string) =>
    pedir<{ telefono: TelefonoReenvio; codigoVerificacion: string; mensajeVerificacion: string }>("/telefonos", { metodo: "POST", cuerpo: { telefono, etiqueta } }),
  crearBorrador: () => pedir<{ borrador: Borrador }>("/borradores", { metodo: "POST" }).then((r) => r.borrador),
  borradores: () => pedir<{ borradores: Borrador[] }>("/borradores").then((r) => r.borradores),
  borrador: (id: string) => pedir<DetalleBorrador>(`/borradores/${encodeURIComponent(id)}`),
  cambiar: (id: string, revision: number, cambios: { campo: string; accion: Accion }[]) =>
    pedir<{ borrador: Borrador }>(`/borradores/${encodeURIComponent(id)}`, { metodo: "PATCH", cuerpo: { revision, cambios } }).then((r) => r.borrador),
  enviar: (id: string) => pedir<{ claveAlta: string; borrador: Borrador }>(`/borradores/${encodeURIComponent(id)}/enviar`, { metodo: "POST" }),
  volverAEditar: (id: string) => pedir<{ borrador: Borrador }>(`/borradores/${encodeURIComponent(id)}/editar`, { metodo: "POST" }).then((r) => r.borrador),
  descartar: (id: string) => pedir<{ borrador: Borrador }>(`/borradores/${encodeURIComponent(id)}/descartar`, { metodo: "POST" }).then((r) => r.borrador),
  analizar: (id: string) => pedir<{ analisis: { id: number; estado: string; repetido: boolean } }>(`/borradores/${encodeURIComponent(id)}/analizar`, { metodo: "POST" }),
  iniciarCaptura: (borradorId: string, pausarOtra = false) =>
    pedir<{ sesionId: number; nueva: boolean; capturaTradicionalActiva: boolean }>(`/borradores/${encodeURIComponent(borradorId)}/capturas`, { metodo: "POST", cuerpo: { pausarOtra } }),
  captura: (sesionId: number, desdeMs = 0) =>
    pedir<{ captura: ResumenCaptura }>(`/capturas/${sesionId}${desdeMs > 0 ? `?desde=${desdeMs}` : ""}`).then((r) => r.captura),
  pausar: (sesionId: number) => pedir<{ ok: true }>(`/capturas/${sesionId}/pausar`, { metodo: "POST" }),
  reanudar: (sesionId: number, pausarOtra = false) => pedir<{ ok: true }>(`/capturas/${sesionId}/reanudar`, { metodo: "POST", cuerpo: { pausarOtra } }),
  cerrar: (sesionId: number) => pedir<{ ok: true }>(`/capturas/${sesionId}/cerrar`, { metodo: "POST" }),
  sinAsignar: () => pedir<{ mensajes: MensajeSinAsignar[] }>("/sin-asignar").then((r) => r.mensajes),
  asignarSinAsignar: (messageSid: string, sesionId: number) =>
    pedir<{ ok: true; mensajeId: number }>(`/sin-asignar/${encodeURIComponent(messageSid)}/asignar`, { metodo: "POST", cuerpo: { captura: sesionId } }),
  descartarSinAsignar: (messageSid: string) =>
    pedir<{ ok: true }>(`/sin-asignar/${encodeURIComponent(messageSid)}/descartar`, { metodo: "POST" }),
};
