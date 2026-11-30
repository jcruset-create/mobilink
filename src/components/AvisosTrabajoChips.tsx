import { useEffect, useState } from "react";
import { API_BASE } from "../modules/workshopApi";
import { getAdminHeaders } from "../modules/adminHeaders";
import { avisosDelTrabajo, estadoDeAviso, type AvisoTrabajo } from "../modules/avisoTrabajo";

/**
 * «📱 José visto 16:43» / «⏳ Alejandro sin ver · hace 2 min» en cada trabajo
 * activo, con «🔔 Volver a avisar» para quien no lo ha visto. Los datos se
 * comparten entre todas las tarjetas: una sola consulta cada 20 s.
 */

let cache: AvisoTrabajo[] = [];
const oyentes = new Set<(a: AvisoTrabajo[]) => void>();
let timer: number | null = null;

async function refrescar() {
  try {
    const res = await fetch(`${API_BASE}/api/avisos-trabajo`, { headers: getAdminHeaders() });
    if (!res.ok) return;
    const body = await res.json();
    if (!Array.isArray(body)) return;
    cache = body;
    for (const f of oyentes) f(cache);
  } catch {
    /* sin red se deja lo último */
  }
}

function useAvisosTrabajo(): AvisoTrabajo[] {
  const [a, setA] = useState<AvisoTrabajo[]>(cache);
  const [, setTick] = useState(0);
  useEffect(() => {
    oyentes.add(setA);
    if (timer == null) {
      void refrescar();
      timer = window.setInterval(() => void refrescar(), 20_000);
    }
    // Para que «hace X min» avance aunque no cambien los datos.
    const reloj = window.setInterval(() => setTick((t) => t + 1), 30_000);
    return () => {
      oyentes.delete(setA);
      window.clearInterval(reloj);
      if (oyentes.size === 0 && timer != null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
  }, []);
  return a;
}

const TONO: Record<string, string> = {
  visto: "border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  espera: "border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-300",
  tarde: "border-red-500/60 bg-red-500/15 text-red-700 dark:text-red-300",
  sinapp: "border-slate-400/60 bg-slate-400/15 text-slate-600 dark:text-slate-300",
};

const AYUDA: Record<string, string> = {
  visto: "Pulsó «Ver la tarea» en la app",
  espera: "La app está sonando hasta que pulse «Ver la tarea»",
  tarde: "Lleva más de 10 minutos sin verlo en la app",
  sinapp: "No tiene la app del taller en ningún móvil: hay que avisarle de palabra",
};

export default function AvisosTrabajoChips({
  jobId,
  nombres,
  grande = false,
  conBoton = true,
}: {
  jobId: number;
  nombres: string[];
  grande?: boolean;
  conBoton?: boolean;
}) {
  const avisos = avisosDelTrabajo(useAvisosTrabajo(), jobId, nombres);
  const [enviando, setEnviando] = useState<string | null>(null);
  if (avisos.length === 0) return null;
  const ahora = Date.now();

  async function reavisar(techName: string) {
    setEnviando(techName);
    try {
      await fetch(`${API_BASE}/api/avisos-trabajo/${jobId}/reavisar`, {
        method: "POST",
        headers: getAdminHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ techName }),
      });
      await refrescar();
    } finally {
      setEnviando(null);
    }
  }

  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {avisos.map((a) => {
        const e = estadoDeAviso(a, ahora);
        return (
          <span key={a.techName} className="inline-flex items-center gap-1">
            <span
              className={`rounded-full border px-2 py-0.5 font-semibold ${grande ? "text-sm" : "text-[11px]"} ${TONO[e.tono]}`}
              title={AYUDA[e.tono]}
            >
              {e.texto}
            </span>
            {conBoton && !a.vistoAtMs && a.tieneApp !== false && (
              <button
                type="button"
                disabled={enviando === a.techName}
                onClick={() => void reavisar(a.techName)}
                className={`rounded border border-slate-300 bg-white px-1.5 py-0.5 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 ${grande ? "text-sm" : "text-[11px]"}`}
                title={`Volver a avisar a ${a.techName}`}
              >
                🔔 Volver a avisar
              </button>
            )}
          </span>
        );
      })}
    </div>
  );
}
