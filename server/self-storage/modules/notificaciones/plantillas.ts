/**
 * Textos de las notificaciones al cliente. Puros: reciben los datos y
 * devuelven asunto y cuerpo. El envío lo hace `service.ts` por el canal común
 * de correo de Mobilink (`server/mail.ts`), sin un sistema paralelo.
 */

export const PLANTILLAS = [
  "contract.generated",
  "contract.accepted",
  "invoice.issued",
  "payment.succeeded",
  "payment.failed",
  "invoice.overdue",
  "dunning.first_notice",
  "dunning.second_notice",
  "dunning.suspended",
  "dunning.payment_demand",
  "dunning.formal_notice",
  "staff.task_created",
  "staff.device_offline",
  "staff.subscription_cancelled",
  "staff.stripe_event_failed",
  "contract.cancellation_scheduled",
  "contract.cancellation_withdrawn",
  "staff.cancellation_requested",
  "staff.return_pending",
] as const;
export type Plantilla = (typeof PLANTILLAS)[number];

export type DatosPlantilla = {
  cliente?: string;
  contrato?: string;
  trastero?: string;
  factura?: string;
  importe?: string;
  vencimiento?: string;
  motivo?: string;
  empresa?: string;
  /** Una fecha ya escrita para leer (dd/mm/aaaa). */
  fecha?: string;
  /** Título de una tarea (avisos internos). */
  tarea?: string;
  /** Días que lleva abierto un impago. */
  dias?: number;
  /** Id de un evento de Stripe (avisos internos). */
  evento?: string;
};

export function componer(p: Plantilla, d: DatosPlantilla): { subject: string; body: string } {
  const hola = `Hola${d.cliente ? ` ${d.cliente}` : ""},`;
  const firma = `\n\n${d.empresa ?? "Mobilink Self Storage"}`;
  switch (p) {
    case "contract.generated":
      return { subject: `Tu contrato ${d.contrato} está listo para revisar`, body: `${hola}\n\nHemos preparado el contrato ${d.contrato} del trastero ${d.trastero}. Puedes revisarlo y aceptarlo desde tu portal de cliente.${firma}` };
    case "contract.accepted":
      return { subject: `Contrato ${d.contrato} aceptado`, body: `${hola}\n\nHemos registrado la aceptación del contrato ${d.contrato}. Encontrarás una copia en tu portal de cliente.${firma}` };
    case "invoice.issued":
      return { subject: `Factura ${d.factura}`, body: `${hola}\n\nSe ha emitido la factura ${d.factura} por ${d.importe}${d.vencimiento ? `, con vencimiento el ${d.vencimiento}` : ""}. Puedes descargarla desde tu portal de cliente.${firma}` };
    case "payment.succeeded":
      return { subject: `Pago recibido · ${d.factura}`, body: `${hola}\n\nHemos recibido el pago de ${d.importe} de la factura ${d.factura}. Gracias.${firma}` };
    case "payment.failed":
      return { subject: `No hemos podido cobrar la factura ${d.factura}`, body: `${hola}\n\nEl cobro de ${d.importe} de la factura ${d.factura} no se ha podido completar${d.motivo ? ` (${d.motivo})` : ""}. Puedes pagarla desde tu portal de cliente.${firma}` };
    case "invoice.overdue":
      return { subject: `Factura ${d.factura} vencida`, body: `${hola}\n\nLa factura ${d.factura} por ${d.importe} está vencida y pendiente de pago.${firma}` };
    case "dunning.first_notice":
      return { subject: `Aviso de impago: factura ${d.factura}`, body: `${hola}\n\nLa factura ${d.factura} por ${d.importe} está pendiente de pago. Puedes pagarla desde tu portal de cliente; si ya lo has hecho, no tengas en cuenta este mensaje.${firma}` };
    case "dunning.second_notice":
      return { subject: `Recordatorio: factura ${d.factura} pendiente`, body: `${hola}\n\nLa factura ${d.factura} por ${d.importe} sigue pendiente. Si no se regulariza, el acceso al trastero quedará suspendido.${firma}` };
    case "dunning.payment_demand":
      return {
        subject: `Requerimiento de pago: factura ${d.factura}`,
        body: `${hola}\n\nTe requerimos el pago de la factura ${d.factura} por ${d.importe}${d.contrato ? `, del contrato ${d.contrato}` : ""}, que sigue sin abonarse pese a los avisos anteriores. Puedes pagarla desde tu portal de cliente o ponerte en contacto con nosotros si hay algún problema.${firma}`,
      };
    case "dunning.formal_notice":
      return {
        subject: `Aviso formal: deuda pendiente de la factura ${d.factura}`,
        body: `${hola}\n\nLa factura ${d.factura} por ${d.importe}${d.contrato ? `, del contrato ${d.contrato}` : ""}, continúa impagada. De no regularizarse, revisaremos la situación del contrato conforme a lo pactado en él. Si quieres resolverlo o necesitas hablar con nosotros, contesta a este correo.${firma}`,
      };
    case "staff.device_offline":
      return {
        subject: `Dispositivo de acceso sin conexión: ${d.trastero}`,
        body: `El dispositivo «${d.trastero}» del centro ${d.empresa ?? ""} ha dejado de responder (${d.motivo ?? "sin detalle"}). Mientras tanto no se puede abrir desde la aplicación y los cambios de teléfonos quedan pendientes; las llamadas de los teléfonos ya autorizados siguen abriendo si el router tiene cobertura. Revisa la VPN y el router.`,
      };
    case "staff.task_created":
      return {
        subject: `Tarea pendiente: ${d.tarea}`,
        body: `Hay una tarea nueva que tiene que revisar una persona: ${d.tarea}.${d.cliente ? ` Cliente: ${d.cliente}.` : ""}${d.contrato ? ` Contrato: ${d.contrato}.` : ""}${d.factura ? ` Factura: ${d.factura} (${d.importe}).` : ""}${d.dias != null ? ` Lleva ${d.dias} días de impago.` : ""} El sistema no ha tomado ninguna decisión: entra en Tareas para verla.`,
      };
    case "dunning.suspended":
      return { subject: `Acceso suspendido · contrato ${d.contrato}`, body: `${hola}\n\nPor el impago de la factura ${d.factura}, el contrato ${d.contrato} ha quedado suspendido. En cuanto se pague, se restablecerá.${firma}` };
    case "staff.subscription_cancelled":
      return { subject: `Stripe ha cancelado la suscripción del contrato ${d.contrato}`, body: `La suscripción de Stripe del contrato ${d.contrato} se ha cancelado sin que Mobilink lo pidiera. El contrato NO se ha finalizado: revísalo y decide qué hacer.` };
    case "contract.cancellation_scheduled":
      return {
        subject: `Baja del contrato ${d.contrato} registrada`,
        body: `${hola}\n\nHemos registrado la baja del contrato ${d.contrato} (trastero ${d.trastero}). El último día del contrato es el ${d.fecha}: ese día el trastero tiene que quedar vacío y limpio. Si cambias de idea antes de esa fecha, dínoslo y la retiramos.${firma}`,
      };
    case "contract.cancellation_withdrawn":
      return { subject: `Baja del contrato ${d.contrato} retirada`, body: `${hola}\n\nHemos retirado la baja del contrato ${d.contrato} (trastero ${d.trastero}): el contrato sigue en vigor como hasta ahora.${firma}` };
    case "staff.cancellation_requested":
      return {
        subject: `Baja pedida desde el portal · contrato ${d.contrato}`,
        body: `${d.cliente ?? "El cliente"} ha pedido desde el portal la baja del contrato ${d.contrato} (trastero ${d.trastero}). Último día: ${d.fecha}.${d.motivo ? ` Motivo: ${d.motivo}.` : ""}`,
      };
    case "staff.return_pending":
      return {
        subject: `Trastero ${d.trastero} pendiente de devolución · contrato ${d.contrato}`,
        body: `El contrato ${d.contrato} de ${d.cliente ?? "un cliente"} terminó el ${d.fecha} y no consta la devolución del trastero ${d.trastero}. Comprueba el trastero y confirma la devolución en la ficha del contrato, o retira la baja si el cliente sigue.`,
      };
    case "staff.stripe_event_failed":
      return {
        subject: `Un aviso de Stripe no se ha podido procesar (${d.motivo})`,
        body: `Mobilink ha intentado procesar varias veces un aviso de Stripe (${d.motivo}) y no lo ha conseguido, así que ha dejado de reintentarlo. Puede que un cobro, una factura o un contrato no estén al día en Mobilink: revisa en Stripe el evento ${d.evento} y avisa a soporte.`,
      };
  }
}
