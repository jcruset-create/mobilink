/**
 * Avisos de WhatsApp de Assist · ¿sale este aviso o no? (lógica pura)
 *
 * Se decide JUSTO antes de enviar, no al encolar, porque entre una cosa y otra
 * puede cambiar el teléfono de la asistencia o la lista de prueba.
 */

import type { ListaPrueba } from "./config.ts";

export type Decision =
  | { enviar: true; contentSid: string }
  | { enviar: false; motivo: string };

export function decidirEnvio(p: {
  telefonoAutorizado: string | null;
  /** El teléfono que tiene AHORA la asistencia, normalizado. `null` si ya no existe. */
  telefonoActual: string | null | undefined;
  asistenciaExiste: boolean;
  contentSid: string | null;
  tieneVariables: boolean;
  lista: ListaPrueba;
}): Decision {
  if (!p.asistenciaExiste) return { enviar: false, motivo: "la asistencia ya no existe" };
  if (!p.telefonoAutorizado) return { enviar: false, motivo: "sin teléfono válido del conductor" };
  /*
   * El aviso va al número que había cuando alguien lo autorizó. Si después se
   * ha corregido el teléfono de la asistencia, no se manda a ninguno de los
   * dos: al viejo porque ya se sabe que no es, y al nuevo porque nadie ha
   * autorizado ese envío. Se vuelve a pedir desde la ficha.
   */
  if (p.telefonoActual !== p.telefonoAutorizado) {
    return { enviar: false, motivo: "el teléfono de la asistencia ha cambiado desde que se pidió el aviso" };
  }
  if (!p.contentSid) return { enviar: false, motivo: "falta la plantilla de WhatsApp aprobada" };
  if (!p.tieneVariables) return { enviar: false, motivo: "falta el enlace que necesita el aviso" };
  // `in` y no `.todos`: el typecheck del servidor va sin `strict` y no estrecha por booleano.
  const telefonos = "telefonos" in p.lista ? p.lista.telefonos : null;
  if (telefonos && !telefonos.has(p.telefonoAutorizado)) {
    return {
      enviar: false,
      motivo: telefonos.size === 0
        ? "modo real sin teléfonos de prueba autorizados"
        : "el teléfono no está en la lista de prueba autorizada",
    };
  }
  return { enviar: true, contentSid: p.contentSid };
}
