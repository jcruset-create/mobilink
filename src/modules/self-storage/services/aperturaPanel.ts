/**
 * Lógica pura del botón «Abrir» del panel (sin React, para poder probarla).
 *
 * INC-01: el mensaje de confirmación usa el MODO QUE DEVUELVE LA OPERACIÓN
 * (`executionMode`), nunca el modo que tenía la página al cargarse. Si la
 * pasarela pasó de SIMULACIÓN a REAL (o al revés) entre medias, el mensaje
 * dice lo que de verdad se ejecutó; una repetición (`repeated`) trae el modo
 * ORIGINAL, guardado con el evento.
 *
 * INC-09: lo que se sabe, sin adornos. Nunca «puerta abierta»: sin sensor, la
 * apertura física no se puede verificar.
 *
 * INC-07: `EnvioUnico` impide la segunda llamada mientras la primera está en
 * curso. El estado de React (`enviando`) se actualiza en el siguiente render,
 * así que dos clics en el mismo instante lo verían libre: esta guarda es
 * síncrona. Además, la misma pulsación lleva siempre el mismo `requestId`, y
 * el servidor no manda nunca una segunda orden por él.
 */

import type { ResultadoApertura } from "../types";

export type ModoMostrado = "simulacion" | "real" | "desconocido";

/** El modo que enseñar tras una apertura: el de la operación. Sin él, «desconocido» (nunca el de la página). */
export function modoDeLaOperacion(r: Pick<ResultadoApertura, "executionMode" | "decision">): ModoMostrado | null {
  if (r.decision === "denied") return null;
  return r.executionMode ?? "desconocido";
}

const TEXTO_FASE: Record<NonNullable<ResultadoApertura["phase"]>, string> = {
  requested: "Solicitud registrada, aún sin resultado del equipo.",
  denied: "Acceso denegado: no se ha mandado ninguna orden.",
  not_sent: "La orden NO ha salido hacia el equipo: no se ha activado nada.",
  impulse_confirmed: "Orden de apertura confirmada por el dispositivo. Impulso confirmado. Apertura física no verificada.",
  impulse_not_confirmed: "El equipo aceptó la orden pero NO confirmó el impulso: no se sabe si la salida se activó.",
  rejected: "El equipo o la pasarela rechazaron la orden: no se ha activado la salida.",
  interrupted: "La orden se interrumpió a mitad (reinicio): no se sabe si llegó. No se repite sola.",
  unknown: "Sin respuesta del equipo: la orden puede haber llegado o no. No se repite sola.",
};

/** Mensaje del aviso tras pulsar «Abrir» en el panel. */
export function mensajeAperturaPanel(
  nombrePuerta: string,
  r: Pick<ResultadoApertura, "outcome" | "decision" | "executionMode" | "phase" | "repeated" | "message" | "executionStatus">,
  o: { etapa?: "lab" | "production" | null; etiquetaResultado: string; etiquetaMotivo?: string | null }
): { texto: string; bien: boolean } {
  const modo = modoDeLaOperacion(r);
  const repetida = r.repeated ? " (era la misma pulsación: no se ha mandado otra orden; resultado y modo son los de entonces)" : "";
  const lab = o.etapa === "lab" ? " Equipo en LABORATORIO: no está conectado a ninguna puerta." : "";
  if (r.decision === "denied") {
    return { texto: `${nombrePuerta}: ${o.etiquetaResultado}${o.etiquetaMotivo ? ` (${o.etiquetaMotivo})` : ""}${repetida}. ${r.message}`, bien: false };
  }
  const etiquetaModo = modo === "simulacion" ? "SIMULACIÓN" : modo === "real" ? "REAL" : "MODO DESCONOCIDO";
  if (r.outcome === "sent") {
    const cuerpo =
      modo === "simulacion"
        ? "SIMULACIÓN: el simulador ha confirmado la orden. No se ha generado ningún impulso eléctrico real y ninguna puerta se ha movido."
        : modo === "real"
          ? TEXTO_FASE.impulse_confirmed
          : "Orden confirmada por el dispositivo, pero la pasarela no ha dicho si fue REAL o SIMULACIÓN. Apertura física no verificada.";
    return { texto: `${nombrePuerta} [${etiquetaModo}]${repetida}: ${cuerpo}${lab}`, bien: true };
  }
  const fase = r.phase ? TEXTO_FASE[r.phase] : r.message;
  const noRepetir = r.executionStatus === "timeout" ? " Comprueba el equipo antes de volver a pulsar." : "";
  return { texto: `${nombrePuerta} [${etiquetaModo}]: ${o.etiquetaResultado}${repetida}. ${fase}${noRepetir}`, bien: false };
}

/** Guarda SÍNCRONA contra el doble clic: mientras hay un envío en curso, los demás no salen. */
export class EnvioUnico {
  private enCurso = false;
  get ocupado(): boolean {
    return this.enCurso;
  }
  /** Ejecuta `fn` si no hay otro envío en curso; si lo hay, devuelve `null` sin llamar a nada. */
  async ejecutar<T>(fn: () => Promise<T>): Promise<T | null> {
    if (this.enCurso) return null;
    this.enCurso = true;
    try {
      return await fn();
    } finally {
      this.enCurso = false;
    }
  }
}
