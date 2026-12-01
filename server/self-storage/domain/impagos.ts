/**
 * Flujo de deuda, con plazos configurables por empresa/centro. Puro.
 *
 *   día 0   → la factura falla (o vence sin cobrar si es manual): caso abierto
 *   día 1   → aviso de impago            (correo)
 *   día 5   → recordatorio               (correo)
 *   día 10  → requerimiento de pago      (correo)
 *   día 10  → bloqueo del acceso         (automático; bloqueo `payment`)
 *   día 20  → aviso formal               (correo)
 *   día 30  → revisión para posible resolución del contrato   (TAREA humana)
 *   día 45  → valoración de reclamación legal                 (TAREA humana)
 *
 * Cada paso se hace UNA vez (el caso guarda cuándo se hizo) y el motor puede
 * pasar tantas veces como quiera: es reentrante. Los dos últimos no hacen
 * nada por sí mismos: crean una tarea para que decida una persona.
 */

import { ErrorSelfStorage } from "../errors.ts";

export type PoliticaImpago = {
  /** Aviso de impago. */
  firstNoticeDays: number;
  /** Recordatorio. */
  secondNoticeDays: number;
  /** Bloqueo automático del acceso. */
  suspendDays: number;
  /** Requerimiento de pago. */
  demandDays?: number;
  /** Aviso formal. */
  formalNoticeDays?: number;
  /** Revisión administrativa para posible resolución (tarea). */
  resolutionReviewDays?: number;
  /** Valoración de reclamación legal (tarea). */
  legalReviewDays?: number;
};

export const POLITICA_IMPAGO_DEFECTO: Required<PoliticaImpago> = {
  firstNoticeDays: 1,
  secondNoticeDays: 5,
  suspendDays: 10,
  demandDays: 10,
  formalNoticeDays: 20,
  resolutionReviewDays: 30,
  legalReviewDays: 45,
};

export function validarPolitica(p: PoliticaImpago): PoliticaImpago {
  if (!(p.firstNoticeDays >= 0 && p.firstNoticeDays <= p.secondNoticeDays && p.secondNoticeDays <= p.suspendDays)) {
    throw new ErrorSelfStorage("POLITICA_IMPAGO_NO_VALIDA", "Los plazos tienen que ir en orden: aviso ≤ recordatorio ≤ bloqueo.", 422);
  }
  // Los pasos que estén definidos, también en orden entre sí.
  const cadena = [p.secondNoticeDays, p.demandDays, p.formalNoticeDays, p.resolutionReviewDays, p.legalReviewDays].filter((d): d is number => d != null);
  for (let i = 1; i < cadena.length; i++) {
    if (cadena[i] < cadena[i - 1]) {
      throw new ErrorSelfStorage(
        "POLITICA_IMPAGO_NO_VALIDA",
        "Los plazos tienen que ir en orden: recordatorio ≤ requerimiento ≤ aviso formal ≤ revisión de resolución ≤ valoración legal.",
        422
      );
    }
  }
  return p;
}

/**
 * Deja los plazos en orden sin rechazar nada: lo que usa el motor. Un valor
 * guardado antes del flujo completo (o descolocado) no puede parar los
 * impagos de toda la empresa: cada paso se lleva, como pronto, al día del
 * anterior.
 */
export function ordenarPolitica(p: PoliticaImpago): Required<PoliticaImpago> {
  const d = { ...POLITICA_IMPAGO_DEFECTO, ...p };
  const firstNoticeDays = Math.max(0, d.firstNoticeDays);
  const secondNoticeDays = Math.max(firstNoticeDays, d.secondNoticeDays);
  const demandDays = Math.max(secondNoticeDays, d.demandDays);
  const formalNoticeDays = Math.max(demandDays, d.formalNoticeDays);
  const resolutionReviewDays = Math.max(formalNoticeDays, d.resolutionReviewDays);
  const legalReviewDays = Math.max(resolutionReviewDays, d.legalReviewDays);
  // El bloqueo va por su cuenta, pero nunca antes del primer aviso.
  return { firstNoticeDays, secondNoticeDays, suspendDays: Math.max(firstNoticeDays, d.suspendDays), demandDays, formalNoticeDays, resolutionReviewDays, legalReviewDays };
}

export type CasoImpago = {
  openedAt: Date;
  firstNoticeAt: Date | null;
  secondNoticeAt: Date | null;
  suspendedAt: Date | null;
  demandNoticeAt?: Date | null;
  formalNoticeAt?: Date | null;
  resolutionReviewAt?: Date | null;
  legalReviewAt?: Date | null;
};

export type AccionImpago = "first_notice" | "second_notice" | "payment_demand" | "suspend" | "formal_notice" | "resolution_review" | "legal_review";

/** Los pasos que son una tarea para una persona (no hacen nada por sí mismos). */
export const ACCIONES_HUMANAS: readonly AccionImpago[] = ["resolution_review", "legal_review"];

const DIA = 86_400_000;

export const diasDeImpago = (openedAt: Date, ahora: Date) => Math.floor((ahora.getTime() - openedAt.getTime()) / DIA);

/** Lo que toca hacer ahora y aún no se ha hecho, en orden. Un paso sin plazo definido no se hace. */
export function accionesPendientes(caso: CasoImpago, ahora: Date, p: PoliticaImpago): AccionImpago[] {
  const dias = diasDeImpago(caso.openedAt, ahora);
  const toca = (plazo: number | undefined, hecho: Date | null | undefined) => plazo != null && dias >= plazo && !hecho;
  const out: AccionImpago[] = [];
  if (toca(p.firstNoticeDays, caso.firstNoticeAt)) out.push("first_notice");
  if (toca(p.secondNoticeDays, caso.secondNoticeAt)) out.push("second_notice");
  if (toca(p.demandDays, caso.demandNoticeAt)) out.push("payment_demand");
  if (toca(p.suspendDays, caso.suspendedAt)) out.push("suspend");
  if (toca(p.formalNoticeDays, caso.formalNoticeAt)) out.push("formal_notice");
  if (toca(p.resolutionReviewDays, caso.resolutionReviewAt)) out.push("resolution_review");
  if (toca(p.legalReviewDays, caso.legalReviewAt)) out.push("legal_review");
  return out;
}
