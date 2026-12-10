/**
 * Avisos de WhatsApp de Assist · plantillas y variables.
 *
 * Aquí no se redacta ningún mensaje: el texto vive en la plantilla aprobada por
 * Meta y se elige con su Content SID (`HX…`), que sale de una variable de
 * entorno. Este fichero solo decide QUÉ variable de entorno corresponde a cada
 * aviso y QUÉ valores van en `{{1}}`, `{{2}}`…
 *
 * El contrato de variables es el mismo que ya usaba `server/index.ts`, para que
 * las plantillas sirvan igual por el camino antiguo (`legado`) y por el outbox.
 * Los textos propuestos están en `docs/alta-movil-whatsapp/plantillas.md`.
 *
 * Meta no admite variables vacías, así que cada una lleva un valor de reserva.
 */

export const TIPOS_AVISO = ["seguimiento", "asignada", "en_camino", "finalizada"] as const;
export type TipoAviso = (typeof TIPOS_AVISO)[number];

export function esTipoAviso(v: unknown): v is TipoAviso {
  return typeof v === "string" && (TIPOS_AVISO as readonly string[]).includes(v);
}

/** Variable de entorno con el Content SID de cada aviso. */
export const VARIABLE_PLANTILLA: Record<TipoAviso, string> = {
  seguimiento: "TWILIO_ROADSIDE_CONTENT_SID",
  asignada: "TWILIO_TEMPLATE_ASIGNADA",
  en_camino: "TWILIO_TEMPLATE_EN_CAMINO",
  finalizada: "TWILIO_TEMPLATE_FINALIZADA",
};

type Env = Record<string, string | undefined>;

/**
 * El Content SID de un aviso, o `null` si no está configurado.
 *
 * «En camino» usaba la de seguimiento como reserva en el camino antiguo
 * (`index.ts`, `sendRoadsideStatusWhatsApp`). Aquí NO: las dos plantillas dicen
 * cosas distintas y mandar el texto de «registrada» cuando el técnico ya sale
 * confundiría. Sin su plantilla, el aviso queda omitido con el motivo.
 */
export function contentSidDe(tipo: TipoAviso, env: Env = process.env): string | null {
  const v = String(env[VARIABLE_PLANTILLA[tipo]] ?? "").trim();
  return /^HX[0-9a-f]{32}$/i.test(v) ? v : null;
}

/** Lo mínimo que hace falta de la asistencia para rellenar las variables. */
export type DatosAsistencia = {
  customerName?: string | null;
  plate?: string | null;
  vehicleDescription?: string | null;
  assignedTechName?: string | null;
};

const limpio = (v: unknown, max = 60): string =>
  String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export const RESERVA = {
  nombre: "cliente",
  vehiculo: "indicado en la solicitud",
  tecnico: "pendiente de asignar",
} as const;

/**
 * Las variables de cada aviso, con el mismo orden que el camino antiguo:
 *
 *   seguimiento  1 nombre · 2 matrícula · 3 URL de seguimiento · 4 técnico
 *   asignada     1 nombre · 2 matrícula · 3 técnico
 *   en_camino    1 nombre · 2 matrícula · 3 URL de seguimiento · 4 técnico
 *   finalizada   1 nombre · 2 matrícula · 3 URL del informe
 *
 * Devuelve `null` si falta la URL que el aviso necesita: sin enlace, el aviso no
 * tiene sentido y queda omitido en vez de salir cojo.
 */
export function variablesDe(
  tipo: TipoAviso,
  a: DatosAsistencia,
  urls: { seguimiento?: string | null; informe?: string | null },
): Record<string, string> | null {
  const nombre = limpio(a.customerName) || RESERVA.nombre;
  const vehiculo = limpio(a.plate, 20) || limpio(a.vehicleDescription, 40) || RESERVA.vehiculo;
  const tecnico = limpio(a.assignedTechName) || RESERVA.tecnico;
  const seguimiento = String(urls.seguimiento ?? "").trim();
  const informe = String(urls.informe ?? "").trim();

  switch (tipo) {
    case "seguimiento":
      if (!seguimiento) return null;
      return { "1": nombre, "2": vehiculo, "3": seguimiento, "4": tecnico };
    case "asignada":
      return { "1": nombre, "2": vehiculo, "3": tecnico };
    case "en_camino":
      if (!seguimiento) return null;
      return { "1": nombre, "2": vehiculo, "3": seguimiento, "4": tecnico };
    case "finalizada":
      if (!informe) return null;
      return { "1": nombre, "2": vehiculo, "3": informe };
  }
}

/**
 * Teléfono a E.164, o cadena vacía si no es un número que se pueda usar.
 *
 * La misma regla que `aE164` de `core/twilio.ts` (9 dígitos = España), pero más
 * estricta: no se da por bueno algo que no tenga entre 8 y 15 dígitos.
 */
export function telefonoE164(telefono: unknown): string {
  const crudo = String(telefono ?? "").trim().replace(/^whatsapp:/i, "");
  let digitos = crudo.replace(/\D/g, "");
  if (!digitos) return "";
  if (crudo.startsWith("00")) digitos = digitos.slice(2);
  else if (!crudo.startsWith("+") && digitos.length === 9) digitos = `34${digitos}`;
  if (digitos.length < 8 || digitos.length > 15) return "";
  return `+${digitos}`;
}

export function enmascarar(e164: string | null | undefined): string {
  const s = String(e164 ?? "");
  if (s.length < 6) return "***";
  return `${s.slice(0, 4)}${"•".repeat(s.length - 6)}${s.slice(-2)}`;
}
