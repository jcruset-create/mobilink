import { CalendarClock, CheckCircle2, Clock3, FileText, Plus } from "lucide-react";

/*
 * La sección «OTF» del menú lateral, igual que la de asistencias: Nueva OTF,
 * Programadas, Activas, Últimas cerradas e Historial. Va debajo de las
 * asistencias y antes de Herramientas, en los tres menús laterales que hay
 * (AssistSidebar, RoadsideAssistanceView y RoadsideAssistanceAdminView): por
 * eso es un componente y no tres copias.
 *
 * Qué entra en cada pestaña lo decide `OtfPage` (`otfDeLaPestana`).
 */

export type PestanaOtf = "nueva" | "programadas" | "activas" | "cerradas" | "historial";

const claseItemV1 = (activo: boolean) =>
  `flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium transition-colors ${
    activo ? "bg-orange-600 text-white" : "text-slate-300 hover:bg-slate-800"
  }`;

const claseItemV2 = (activo: boolean) =>
  `flex min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 text-[15px] font-medium leading-snug break-words transition-colors [&>svg]:h-5 [&>svg]:w-5 [&>svg]:shrink-0 ${
    activo ? "bg-orange-600 text-white shadow-lg shadow-orange-900/30" : "text-slate-200 hover:bg-white/5"
  }`;

export default function MenuOtf({ activa, variante = "v1", contraido = false }: { activa?: PestanaOtf | null; variante?: "v1" | "v2"; contraido?: boolean }) {
  const v2 = variante === "v2";
  const claseItem = v2 ? claseItemV2 : claseItemV1;
  return (
    <>
      <div className={`my-2 border-t ${v2 ? "border-white/5" : "border-slate-800"}`} />
      {v2 ? (
        <div className={`px-3 pb-1.5 pt-1 text-[11px] font-bold uppercase tracking-[0.14em] text-slate-500 ${contraido ? "md:hidden" : ""}`}>OTF</div>
      ) : (
        <div className="px-3 pb-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">OTF</div>
      )}
      <a href="/otf?tab=nueva" className={claseItem(activa === "nueva")}>
        <Plus className="h-4 w-4 shrink-0" /> Nueva OTF
      </a>
      <a href="/otf?tab=programadas" className={claseItem(activa === "programadas")}>
        <CalendarClock className="h-4 w-4 shrink-0" /> Programadas
      </a>
      <a href="/otf?tab=activas" className={claseItem(activa === "activas")}>
        <Clock3 className="h-4 w-4 shrink-0" /> Activas
      </a>
      <a href="/otf?tab=cerradas" className={claseItem(activa === "cerradas")}>
        <CheckCircle2 className="h-4 w-4 shrink-0" /> Últimas cerradas
      </a>
      <a href="/otf/historial" className={claseItem(activa === "historial")}>
        <FileText className="h-4 w-4 shrink-0" /> Historial
      </a>
    </>
  );
}
