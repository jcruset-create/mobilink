/**
 * Mobilink Assist — Historial de Órdenes de Trabajo de Flota (OTF).
 * Tabla al estilo del historial de asistencias: búsqueda por texto, filtro
 * por estado y por operario, con acceso a la ficha y al informe PDF.
 */

import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, FileText, History, RefreshCw, Search } from "lucide-react";
import { Boton, Chip, Tarjeta } from "../components/otf/ui";
import { COLOR, estadoVisibleOtf } from "../components/otf/estados";
import "../components/otf/otfV2.css";
import AssistSidebar from "../components/AssistSidebar";
import { fetchOtfList } from "../modules/roadsideAssistanceApi";
import { apiFetch } from "../modules/apiFetch";
import { abrirPdfConSesion } from "../modules/pdfConSesion";

const STATUS_LABELS: Record<string, string> = {
  planificada: "Planificada",
  en_curso: "En curso",
  finalizada: "Completada",
  cancelada: "Cancelada",
};

function formatFecha(ms: number | null | undefined): { dia: string; hora: string } {
  if (!ms) return { dia: "—", hora: "" };
  const d = new Date(ms);
  return {
    dia: d.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "2-digit" }),
    hora: d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }),
  };
}

export default function OtfHistorialPage() {
  const [list, setList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [estado, setEstado] = useState("");
  const [operario, setOperario] = useState("");

  async function load() {
    setLoading(true);
    try {
      setList(await fetchOtfList());
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(); }, []);

  const operarios = useMemo(
    () => Array.from(new Set(list.map((o) => o.assignedTechName).filter(Boolean))).sort() as string[],
    [list]
  );

  const visibles = useMemo(() => {
    const t = q.trim().toLowerCase();
    return list.filter((o) => {
      if (estado && o.status !== estado) return false;
      if (operario && o.assignedTechName !== operario) return false;
      if (t) {
        const campos = [o.clientName, o.baseName, o.direccion, o.assignedTechName, o.assignedVehicleName]
          .filter(Boolean)
          .map((s: any) => String(s).toLowerCase());
        if (!campos.some((s: string) => s.includes(t))) return false;
      }
      return true;
    });
  }, [list, q, estado, operario]);

  function abrirPdf(id: number) {
    // Por `apiFetch`, que lleva la sesión en la cabecera: el token clásico que
    // iba en la URL ya no existe para quien entra por el hub.
    void abrirPdfConSesion(apiFetch, `/api/otf/${id}/report.pdf`, `otf_${id}.pdf`).catch(
      (e) => window.alert(e instanceof Error ? e.message : "No se pudo abrir el informe.")
    );
  }

  return (
    <div className={`otf-v2 flex min-h-screen ${COLOR.fondo} text-slate-100`}>
      <AssistSidebar otf="historial" variante="v2" />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className={`sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b ${COLOR.borde} bg-[#0b1224]/95 px-4 py-3 pl-14 backdrop-blur md:pl-6 lg:px-6`}>
          <div className="flex min-w-0 items-center gap-3">
            <History className="hidden h-8 w-8 shrink-0 text-slate-300 sm:block" />
            <div className="min-w-0">
              <h1 className="truncate text-xl font-bold tracking-tight md:text-[28px]">Historial de OTF</h1>
              <div className="text-sm text-slate-400">{visibles.length} de {list.length} órdenes</div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Boton onClick={() => void load()} title="Actualizar" className="px-3"><RefreshCw className={loading ? "animate-spin" : ""} /><span className="sr-only">Actualizar</span></Boton>
            <a href="/otf" className="inline-flex items-center gap-2 rounded-xl bg-orange-600 px-4 py-2.5 text-[15px] font-semibold text-white shadow-lg shadow-orange-950/40 hover:bg-orange-500">
              <ArrowLeft className="h-5 w-5" /> Volver a OTF
            </a>
          </div>
        </header>

        <main className="w-full space-y-4 p-3 md:p-5">
          {/* Filtros */}
          <Tarjeta className="flex flex-wrap items-center gap-2 p-3">
            <div className="relative min-w-[240px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-500" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Buscar cliente, base, operario, furgoneta…"
                className={`${campo} w-full pl-10`}
              />
            </div>
            <select value={estado} onChange={(e) => setEstado(e.target.value)} className={campo}>
              <option value="">Todos los estados</option>
              {Object.entries(STATUS_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <select value={operario} onChange={(e) => setOperario(e.target.value)} className={campo}>
              <option value="">Todos los operarios</option>
              {operarios.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </Tarjeta>

          {/* Escritorio: tabla. Móvil: tarjetas, sin desplazamiento horizontal. */}
          <Tarjeta className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[880px] text-left text-[15px]">
              <thead>
                <tr className="border-b border-white/10 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  <th className="px-5 py-3.5">Fecha</th>
                  <th className="px-5 py-3.5">Cliente</th>
                  <th className="px-5 py-3.5">Base</th>
                  <th className="px-5 py-3.5">Operario</th>
                  <th className="px-5 py-3.5">Trabajos</th>
                  <th className="px-5 py-3.5">Estado</th>
                  <th className="px-5 py-3.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {loading ? (
                  <tr><td colSpan={7} className="px-5 py-10 text-center text-slate-500">Cargando…</td></tr>
                ) : visibles.length === 0 ? (
                  <tr><td colSpan={7} className="px-5 py-10 text-center text-slate-500">Sin resultados.</td></tr>
                ) : (
                  visibles.map((o) => {
                    const f = formatFecha(o.createdAtMs);
                    const est = estadoVisibleOtf(o);
                    return (
                      <tr key={o.id} className="transition hover:bg-white/[0.04]">
                        <td className="px-5 py-3.5">
                          <div className="font-semibold text-slate-100">{f.dia}</div>
                          <div className="text-xs text-slate-500">{f.hora}</div>
                        </td>
                        <td className="px-5 py-3.5 text-base font-bold text-white">{o.clientName || "—"}</td>
                        <td className="px-5 py-3.5 text-slate-300">{o.baseName || o.direccion || "—"}</td>
                        <td className="px-5 py-3.5 text-slate-300">{o.assignedTechName || "—"}</td>
                        <td className="px-5 py-3.5 font-semibold text-orange-300">
                          {o.progreso?.hechos ?? 0} de {o.progreso?.total ?? 0}
                        </td>
                        <td className="px-5 py-3.5"><Chip tono={est.tono} className="!py-0.5 !text-xs">{est.texto}</Chip></td>
                        <td className="px-5 py-3.5">
                          <div className="flex justify-end gap-2">
                            <a href={`/otf?id=${o.id}`} className="rounded-lg border border-white/10 px-3 py-1.5 text-sm font-semibold text-slate-100 hover:border-orange-400">Ver</a>
                            <button onClick={() => abrirPdf(o.id)} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-sm font-semibold text-slate-100 hover:border-orange-400">
                              <FileText className="h-4 w-4" /> PDF
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </Tarjeta>

          <div className="space-y-2 md:hidden">
            {loading ? (
              <Tarjeta className="p-6 text-center text-slate-500">Cargando…</Tarjeta>
            ) : visibles.length === 0 ? (
              <Tarjeta className="p-6 text-center text-slate-500">Sin resultados.</Tarjeta>
            ) : visibles.map((o) => {
              const f = formatFecha(o.createdAtMs);
              const est = estadoVisibleOtf(o);
              return (
                <Tarjeta key={o.id} className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-lg font-bold text-white">{o.clientName || "—"}</div>
                      <div className="text-sm text-slate-400">{f.dia}{f.hora ? ` · ${f.hora}` : ""}</div>
                    </div>
                    <Chip tono={est.tono} className="!py-0.5 !text-xs">{est.texto}</Chip>
                  </div>
                  <div className="mt-2 text-sm text-slate-300">{o.baseName || o.direccion || "—"} · {o.assignedTechName || "Sin operario"}</div>
                  <div className="mt-3 flex items-center justify-between">
                    <span className="font-semibold text-orange-300">{o.progreso?.hechos ?? 0} de {o.progreso?.total ?? 0} trabajos</span>
                    <div className="flex gap-2">
                      <a href={`/otf?id=${o.id}`} className="rounded-lg border border-white/10 px-3 py-1.5 text-sm font-semibold">Ver</a>
                      <button onClick={() => abrirPdf(o.id)} className="rounded-lg border border-white/10 px-3 py-1.5 text-sm font-semibold">PDF</button>
                    </div>
                  </div>
                </Tarjeta>
              );
            })}
          </div>
        </main>
      </div>
    </div>
  );
}

const campo = "rounded-xl border border-white/10 bg-[#0b1224] px-3 py-2.5 text-[15px] text-slate-100 placeholder:text-slate-500 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/30";
