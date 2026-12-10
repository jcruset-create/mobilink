/**
 * Captura WhatsApp v2 · ¿a qué captura va un mensaje? (lógica pura)
 *
 * Datos de entrada: la HISTORIA de autorizaciones del teléfono que reenvía
 * (qué captura alimentaba, desde y hasta cuándo) y la hora a la que llegó el
 * mensaje. Con eso solo, la hora de llegada NO basta para afirmar a qué
 * captura pertenece cuando hay un cambio cerca: WhatsApp entrega con retraso,
 * y un mensaje reenviado para la captura A puede llegar cuando ya está abierta
 * la B. Por eso la regla es conservadora:
 *
 *   · Candidatas: las capturas cuya ventana [desde, hasta + margen] contiene
 *     la hora de llegada. El margen alarga cada cierre, pausa o cambio.
 *   · Asignación AUTOMÁTICA solo si se cumplen las tres:
 *       1. hay una sola captura candidata (contando reaperturas de la misma
 *          como la misma),
 *       2. el mensaje llegó con una autorización de esa captura abierta en
 *          ese instante (no después de cerrar o pausar),
 *       3. la captura sigue activa.
 *   · En cualquier otro caso con candidatas → SIN ASIGNAR, con las candidatas
 *     y el motivo. Una persona decide. Nunca se adivina.
 *   · Sin candidatas → no es de la v2: sigue el camino de siempre.
 *
 * El resultado depende solo de la historia guardada y de la hora de llegada
 * guardada, así que reprocesar el mismo mensaje más tarde (el reconciliador)
 * da exactamente lo mismo.
 */

export type Autorizacion = { sesionId: number; desdeMs: number; hastaMs: number | null };

export type Destino =
  | { tipo: "ninguno" }
  | { tipo: "captura"; sesionId: number }
  | { tipo: "sin_asignar"; motivo: MotivoSinAsignar; candidatas: number[] };

export type MotivoSinAsignar =
  /** Llegó después de cerrar o pausar su única candidata, dentro del margen. */
  | "tras_cierre"
  /** Dos o más capturas posibles (cambio de captura dentro del margen). */
  | "ambiguo"
  /** La única candidata ya no está activa (pausada o cerrada después). */
  | "captura_no_activa";

export function decidirDestino(opts: {
  recibidoMs: number;
  autorizaciones: readonly Autorizacion[];
  margenMs: number;
  /** Estado actual de cada captura candidata. */
  activa: (sesionId: number) => boolean;
}): Destino {
  const { recibidoMs: t, margenMs } = opts;
  const enVentana = opts.autorizaciones.filter(
    (a) => a.desdeMs <= t && (a.hastaMs == null || t <= a.hastaMs + margenMs),
  );
  const candidatas = [...new Set(enVentana.map((a) => a.sesionId))].sort((x, y) => x - y);
  if (!candidatas.length) return { tipo: "ninguno" };
  if (candidatas.length > 1) return { tipo: "sin_asignar", motivo: "ambiguo", candidatas };

  const sesionId = candidatas[0];
  const cubierto = enVentana.some((a) => a.desdeMs <= t && (a.hastaMs == null || t < a.hastaMs));
  if (!cubierto) return { tipo: "sin_asignar", motivo: "tras_cierre", candidatas };
  /*
   * Cubierto, pero ¿hubo un hueco justo antes (pausa y reanudación de la
   * MISMA captura)? No importa: es la misma captura. Lo que sí importa es que
   * siga activa: si se cerró después, el mensaje llega a una captura ya
   * revisada y no se le añade nada sin que alguien lo vea.
   */
  if (!opts.activa(sesionId)) return { tipo: "sin_asignar", motivo: "captura_no_activa", candidatas };
  return { tipo: "captura", sesionId };
}
