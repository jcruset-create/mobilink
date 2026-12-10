/**
 * Lo que la tarjeta de la asistencia dice de su taller (assist/tallerAutomatico.ts).
 *
 *   · Aviso «por revisar»: técnico y furgoneta de talleres distintos, o que
 *     apuntan juntos a un taller que no es el de la asistencia. No se cambia
 *     nada solo: lo decide la oficina.
 *   · Si no: el taller y, si lo puso la regla, «auto».
 */
import type { RoadsideAssistance } from "./roadsideAssistanceTypes";

export type AvisoTaller = { texto: string; detalle: string; aviso: boolean };

export function avisoTaller(a: Pick<RoadsideAssistance, "tallerId" | "tallerOrigen" | "tallerRevisar" | "tallerRevisarDetalle">,
  nombres: Record<number, string>): AvisoTaller | null {
  const nombre = (id: number | null | undefined) => (id == null ? "—" : nombres[id] ?? `taller ${id}`);
  const d = a.tallerRevisarDetalle ?? null;
  if (a.tallerRevisar === "conflicto") {
    return {
      aviso: true,
      texto: "⚠ Taller por revisar",
      detalle: `Técnico de ${nombre(d?.tecnico)} y furgoneta de ${nombre(d?.furgoneta)}: no se asigna taller solo.`,
    };
  }
  if (a.tallerRevisar === "reasignacion") {
    return {
      aviso: true,
      texto: `⚠ ${nombre(a.tallerId)} · revisar`,
      detalle: `Técnico y furgoneta son de ${nombre(d?.tecnico)}, pero la asistencia es de ${nombre(a.tallerId)}. No se cambia sola.`,
    };
  }
  if (a.tallerId == null) return null;
  const auto = a.tallerOrigen === "auto_tecnico_furgoneta";
  return {
    aviso: false,
    texto: `${nombre(a.tallerId)}${auto ? " · auto" : ""}`,
    detalle: auto ? "Asignado porque el técnico y la furgoneta son de este taller." : "Taller de la asistencia.",
  };
}
