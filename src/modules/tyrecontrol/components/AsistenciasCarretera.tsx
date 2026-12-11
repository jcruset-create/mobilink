import { useEffect, useState } from "react";
import { ExternalLink, LifeBuoy, Loader2 } from "lucide-react";

import { ROADSIDE_ASSISTANCE_STATUS_LABELS } from "../../roadsideAssistanceTypes";
import { historialAsistenciasVehiculo, type AsistenciaDelVehiculo } from "../services/historialAsistencias";

/**
 * «Asistencias en carretera» en la ficha de un vehículo de TyreControl.
 *
 * Las asistencias de Assist en las que el vehículo fue la tractora o el
 * remolque, con el vínculo confirmado. Solo lectura y sin nada económico ni
 * del cliente: lo decide el servidor, aquí solo se pinta.
 *
 * Si el servidor contesta 404 (llave apagada, o sin permiso sobre el
 * vehículo) la sección no aparece. Mientras carga, tampoco: así no parpadea
 * en las fichas donde no va a salir.
 */

const POR_PAGINA = 10;

const fecha = (ms: number) =>
  new Date(ms).toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric" });

const TIPO: Record<string, string> = { asistencia: "Asistencia", salida: "Salida" };
const tipoTexto = (t: string | null) => (t ? TIPO[t] ?? t.charAt(0).toUpperCase() + t.slice(1) : null);
const estadoTexto = (e: string | null) =>
  e ? (ROADSIDE_ASSISTANCE_STATUS_LABELS as Record<string, string>)[e] ?? e : null;

const TONO_ESTADO: Record<string, string> = {
  cancelada: "bg-rose-500/15 text-rose-300",
  redirigida: "bg-amber-500/15 text-amber-300",
  llegada_taller: "bg-emerald-500/15 text-emerald-300",
  finalizada: "bg-emerald-500/15 text-emerald-300",
};

function Fila({ a }: { a: AsistenciaDelVehiculo }) {
  const estado = estadoTexto(a.estado);
  const detalle = [tipoTexto(a.tipoServicio), a.ubicacion, a.taller].filter(Boolean).join(" · ");
  return (
    <li className="border-t border-slate-700/70 py-2 first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm font-semibold tabular-nums text-slate-100">{fecha(a.fechaMs)}</span>
        <span className="rounded bg-slate-700 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-200">
          {a.rol === "tractora" ? "Tractora" : "Remolque"}
        </span>
        {estado && (
          <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${TONO_ESTADO[a.estado ?? ""] ?? "bg-sky-500/15 text-sky-300"}`}>
            {estado}
          </span>
        )}
        <span className="text-[11px] text-slate-500">nº {a.asistenciaId}</span>
        {a.enlaceAssist && (
          <a href={a.enlaceAssist} target="_blank" rel="noreferrer"
            className="ml-auto inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-300 hover:underline">
            Ver en Assist <ExternalLink className="h-3 w-3" aria-hidden />
          </a>
        )}
      </div>
      {detalle && <div className="mt-0.5 text-xs text-slate-300">{detalle}</div>}
      {(a.descripcion || a.trabajos) && (
        <div className="mt-1 space-y-0.5 text-xs text-slate-400">
          {a.descripcion && <p className="line-clamp-2 break-words"><span className="text-slate-500">Avería: </span>{a.descripcion}</p>}
          {a.trabajos && <p className="line-clamp-2 break-words"><span className="text-slate-500">Trabajos: </span>{a.trabajos}</p>}
        </div>
      )}
    </li>
  );
}

export default function AsistenciasCarretera({ vehiculoId }: { vehiculoId: string }) {
  const [lista, setLista] = useState<AsistenciaDelVehiculo[]>([]);
  const [total, setTotal] = useState(0);
  const [pagina, setPagina] = useState(1);
  const [visible, setVisible] = useState(false);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    // Otro vehículo = otra instancia (la ficha la monta con key={vehiculoId}).
    let vivo = true;
    historialAsistenciasVehiculo(vehiculoId, 1, POR_PAGINA)
      .then((h) => {
        if (!vivo || !h) return;
        setLista(h.asistencias); setTotal(h.total); setVisible(true);
      })
      .catch(() => { /* Sin la sección: un fallo aquí no puede romper la ficha. */ });
    return () => { vivo = false; };
  }, [vehiculoId]);

  async function verMas() {
    setCargando(true); setError("");
    try {
      const h = await historialAsistenciasVehiculo(vehiculoId, pagina + 1, POR_PAGINA);
      if (h) { setLista((l) => [...l, ...h.asistencias]); setTotal(h.total); setPagina(pagina + 1); }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }

  if (!visible) return null;
  return (
    <section className="mt-3 rounded-lg bg-slate-800 p-3" aria-labelledby="asistencias-carretera">
      <div className="mb-1 flex items-center gap-2">
        <LifeBuoy className="h-3.5 w-3.5 text-slate-400" aria-hidden />
        <h3 id="asistencias-carretera" className="text-[11px] font-bold uppercase text-slate-400">Asistencias en carretera</h3>
        {total > 0 && <span className="text-[11px] text-slate-500">{total}</span>}
      </div>
      {lista.length === 0 ? (
        <p className="py-2 text-sm text-slate-400">Este vehículo no tiene asistencias en carretera registradas.</p>
      ) : (
        <ul>{lista.map((a) => <Fila key={`${a.asistenciaId}-${a.rol}`} a={a} />)}</ul>
      )}
      {lista.length < total && (
        <button type="button" onClick={verMas} disabled={cargando}
          className="mt-2 inline-flex items-center gap-1 rounded border border-slate-600 px-2 py-1 text-emerald-300 hover:bg-slate-700 disabled:opacity-60">
          {cargando && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
          {/* El texto en un span: el estilo global de los botones del panel agranda la letra. */}
          <span className="text-xs font-semibold">Ver más ({total - lista.length})</span>
        </button>
      )}
      {error && <p className="mt-1 text-xs text-rose-300">{error}</p>}
    </section>
  );
}
