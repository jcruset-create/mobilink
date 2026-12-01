import { describe, expect, it } from "vitest";
import { ACCIONES_HUMANAS, POLITICA_IMPAGO_DEFECTO, accionesPendientes, diasDeImpago, ordenarPolitica, validarPolitica } from "./impagos.ts";

const dia0 = new Date("2026-12-01T10:00:00Z");
const en = (d: number) => new Date(dia0.getTime() + d * 86_400_000 + 60_000);
const caso = { openedAt: dia0, firstNoticeAt: null, secondNoticeAt: null, suspendedAt: null };
const p = POLITICA_IMPAGO_DEFECTO;

describe("flujo de deuda · qué toca cada día", () => {
  it("los plazos por defecto son 1, 5, 10, 20, 30 y 45, con el bloqueo el día 10", () => {
    expect(p).toEqual({ firstNoticeDays: 1, secondNoticeDays: 5, suspendDays: 10, demandDays: 10, formalNoticeDays: 20, resolutionReviewDays: 30, legalReviewDays: 45 });
  });

  it("cada día, su paso", () => {
    expect(accionesPendientes(caso, en(0), p)).toEqual([]);
    expect(accionesPendientes(caso, en(1), p)).toEqual(["first_notice"]);
    expect(accionesPendientes({ ...caso, firstNoticeAt: en(1) }, en(5), p)).toEqual(["second_notice"]);
    expect(accionesPendientes({ ...caso, firstNoticeAt: en(1), secondNoticeAt: en(5) }, en(10), p)).toEqual(["payment_demand", "suspend"]);
    const hasta10 = { ...caso, firstNoticeAt: en(1), secondNoticeAt: en(5), demandNoticeAt: en(10), suspendedAt: en(10) };
    expect(accionesPendientes(hasta10, en(19), p)).toEqual([]);
    expect(accionesPendientes(hasta10, en(20), p)).toEqual(["formal_notice"]);
    expect(accionesPendientes({ ...hasta10, formalNoticeAt: en(20) }, en(30), p)).toEqual(["resolution_review"]);
    expect(accionesPendientes({ ...hasta10, formalNoticeAt: en(20), resolutionReviewAt: en(30) }, en(45), p)).toEqual(["legal_review"]);
  });

  it("si el motor lleva días sin pasar, se pone al día en orden; y hecho todo, no repite nada", () => {
    expect(accionesPendientes(caso, en(60), p)).toEqual(["first_notice", "second_notice", "payment_demand", "suspend", "formal_notice", "resolution_review", "legal_review"]);
    const todo = { ...caso, firstNoticeAt: en(1), secondNoticeAt: en(5), demandNoticeAt: en(10), suspendedAt: en(10), formalNoticeAt: en(20), resolutionReviewAt: en(30), legalReviewAt: en(45) };
    expect(accionesPendientes(todo, en(400), p)).toEqual([]);
  });

  it("resolver y reclamar son siempre cosa de una persona", () => {
    expect(ACCIONES_HUMANAS).toEqual(["resolution_review", "legal_review"]);
  });

  it("los días se cuentan enteros desde el impago", () => {
    expect(diasDeImpago(dia0, new Date(dia0.getTime() + 86_400_000 - 1))).toBe(0);
    expect(diasDeImpago(dia0, new Date(dia0.getTime() + 86_400_000))).toBe(1);
  });

  it("los plazos tienen que ir en orden", () => {
    expect(() => validarPolitica(p)).not.toThrow();
    expect(() => validarPolitica({ ...p, formalNoticeDays: 50 })).toThrow(); // aviso formal después de la revisión
    expect(() => validarPolitica({ ...p, legalReviewDays: 25 })).toThrow();
    expect(() => validarPolitica({ ...p, demandDays: 3 })).toThrow(); // requerimiento antes del recordatorio
    // El bloqueo va por su cuenta respecto a los avisos posteriores.
    expect(() => validarPolitica({ ...p, suspendDays: 40 })).not.toThrow();
  });

  it("el motor nunca se para por unos plazos antiguos o descolocados: los ordena", () => {
    // Guardado antes del flujo completo: sólo tres campos.
    expect(ordenarPolitica({ firstNoticeDays: 3, secondNoticeDays: 7, suspendDays: 10 })).toEqual({ firstNoticeDays: 3, secondNoticeDays: 7, suspendDays: 10, demandDays: 10, formalNoticeDays: 20, resolutionReviewDays: 30, legalReviewDays: 45 });
    // Un recordatorio tardío empuja lo que viene detrás.
    expect(ordenarPolitica({ firstNoticeDays: 3, secondNoticeDays: 15, suspendDays: 20 })).toMatchObject({ secondNoticeDays: 15, demandDays: 15, formalNoticeDays: 20 });
    expect(() => validarPolitica(ordenarPolitica({ firstNoticeDays: 9, secondNoticeDays: 2, suspendDays: 1, legalReviewDays: 0 }))).not.toThrow();
  });
});
