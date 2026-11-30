import { useCallback, useEffect, useRef, useState } from "react";
import { Printer } from "lucide-react";
import {
  altaImpresora, bajarPdf, imprimirPdf, latido, listarImpresoras, marcarTrabajo, trabajosDe,
  type Impresora, type TrabajoListado,
} from "../services/impresion";

/**
 * «Puesto de impresión»: se deja abierta en el PC de la base que tiene la
 * impresora. Cada pocos segundos dice que sigue ahí y recoge lo que la tablet
 * le ha mandado; baja el PDF con la sesión de este PC y lo imprime en la
 * impresora predeterminada. Ver server/tyrecontrol/impresion.
 */

const CLAVE = "tc-puesto-impresion";
const CADA_MS = 4000;
const ESTADO: Record<TrabajoListado["estado"], { t: string; c: string }> = {
  pendiente: { t: "en cola", c: "bg-slate-600/40 text-slate-200" },
  imprimiendo: { t: "imprimiendo…", c: "bg-amber-500/20 text-amber-200" },
  impreso: { t: "impreso", c: "bg-emerald-500/20 text-emerald-200" },
  error: { t: "error", c: "bg-rose-500/20 text-rose-200" },
};
const hora = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : "—");

function leerGuardada(): { id: string; nombre: string } | null {
  try { const v = localStorage.getItem(CLAVE); return v ? JSON.parse(v) : null; } catch { return null; }
}
function guardar(v: { id: string; nombre: string } | null) {
  try { if (v) localStorage.setItem(CLAVE, JSON.stringify(v)); else localStorage.removeItem(CLAVE); } catch { /* sin almacenamiento: se elige cada vez */ }
}

export default function PuestoImpresion() {
  const [puesto, setPuesto] = useState<{ id: string; nombre: string } | null>(leerGuardada);
  const [lista, setLista] = useState<Impresora[]>([]);
  const [nombre, setNombre] = useState("");
  const [trabajos, setTrabajos] = useState<TrabajoListado[]>([]);
  const [estado, setEstado] = useState<"escuchando" | "sin_conexion">("escuchando");
  const [error, setError] = useState("");
  const ocupado = useRef(false);

  useEffect(() => { listarImpresoras().then(setLista).catch((e) => setError(e.message)); }, []);

  const refrescar = useCallback(async (id: string) => {
    try { setTrabajos((await trabajosDe(id)).trabajos); } catch { /* la lista no es crítica */ }
  }, []);

  const vuelta = useCallback(async (id: string) => {
    if (ocupado.current) return;
    ocupado.current = true;
    try {
      const nuevos = await latido(id);
      setEstado("escuchando");
      for (const t of nuevos) {
        try {
          if (!t.ruta) throw new Error("Trabajo sin informe");
          await imprimirPdf(await bajarPdf(t.ruta));
          await marcarTrabajo(t.id, "impreso");
        } catch (e) {
          await marcarTrabajo(t.id, "error", e instanceof Error ? e.message : String(e)).catch(() => undefined);
        }
      }
      if (nuevos.length) await refrescar(id);
    } catch {
      setEstado("sin_conexion");
    } finally {
      ocupado.current = false;
    }
  }, [refrescar]);

  useEffect(() => {
    if (!puesto) return;
    const id = puesto.id;
    const primera = setTimeout(() => { void refrescar(id); void vuelta(id); }, 0);
    const t = setInterval(() => void vuelta(id), CADA_MS);
    const r = setInterval(() => void refrescar(id), 20_000);
    return () => { clearTimeout(primera); clearInterval(t); clearInterval(r); };
  }, [puesto, vuelta, refrescar]);

  async function darDeAlta() {
    setError("");
    try {
      const p = await altaImpresora(nombre.trim());
      guardar(p); setPuesto(p);
    } catch (e) { setError(e instanceof Error ? e.message : "No se ha podido dar de alta"); }
  }

  const url = `${window.location.origin}/tyrecontrol/puesto-impresion`;
  const acceso = `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --kiosk-printing --app=${url}`;

  if (!puesto) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 p-4 text-slate-200">
        <h1 className="flex items-center gap-2 text-lg font-bold"><Printer className="h-5 w-5" /> Puesto de impresión</h1>
        <p className="text-sm text-slate-400">
          Abre esta pantalla en el PC que tiene la impresora y déjala abierta. Las tablets podrán mandarle los informes de revisión
          y saldrán por la impresora predeterminada de este PC.
        </p>
        {error && <div className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-200">{error}</div>}
        {lista.length > 0 && (
          <div className="rounded-lg border border-slate-700 bg-slate-800/60 p-3">
            <div className="mb-2 text-[11px] font-bold uppercase text-slate-400">Este PC ya está dado de alta como…</div>
            <div className="flex flex-wrap gap-2">
              {lista.map((i) => (
                <button key={i.id} onClick={() => { const p = { id: i.id, nombre: i.nombre }; guardar(p); setPuesto(p); }}
                  className="rounded-lg border border-slate-600 px-3 py-1.5 text-sm hover:bg-slate-700">
                  {i.nombre}{i.enLinea && <span className="ml-1 text-[10px] text-emerald-300">(abierto en otro PC)</span>}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="rounded-lg border border-slate-700 bg-slate-800/60 p-3">
          <div className="mb-2 text-[11px] font-bold uppercase text-slate-400">O dalo de alta</div>
          <div className="flex flex-wrap gap-2">
            <input id="nombre-puesto" value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="PC Taller Tarragona"
              className="min-w-0 flex-1 rounded-lg border border-slate-600 bg-slate-900 px-3 py-1.5 text-sm" />
            <button onClick={() => void darDeAlta()} disabled={!nombre.trim()}
              className="rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-bold text-white disabled:opacity-50">Dar de alta</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 text-slate-200">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="flex items-center gap-2 text-lg font-bold"><Printer className="h-5 w-5" /> Puesto de impresión · {puesto.nombre}</h1>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${estado === "escuchando" ? "bg-emerald-500/20 text-emerald-200" : "bg-rose-500/20 text-rose-200"}`}>
          {estado === "escuchando" ? "escuchando" : "sin conexión"}
        </span>
        <button onClick={() => { guardar(null); setPuesto(null); }} className="ml-auto text-[12px] text-slate-400 hover:text-slate-200">Cambiar de puesto</button>
      </div>
      <p className="text-sm text-slate-400">
        Deja esta pantalla abierta. Lo que manden las tablets a «{puesto.nombre}» sale por la impresora predeterminada de este PC.
      </p>

      <div className="overflow-x-auto rounded-lg border border-slate-700">
        <table className="w-full text-sm">
          <thead className="bg-slate-800 text-[11px] uppercase text-slate-400">
            <tr><th className="px-3 py-2 text-left">Hora</th><th className="px-3 py-2 text-left">Qué</th><th className="px-3 py-2 text-left">Desde</th><th className="px-3 py-2 text-left">Estado</th></tr>
          </thead>
          <tbody>
            {trabajos.length === 0 && <tr><td colSpan={4} className="px-3 py-4 text-center text-slate-500">Todavía no ha llegado nada.</td></tr>}
            {trabajos.map((t) => (
              <tr key={t.id} className="border-t border-slate-700/60">
                <td className="px-3 py-2 tabular-nums">{hora(t.created_at)}</td>
                <td className="px-3 py-2">{t.descripcion ?? t.tipo}</td>
                <td className="px-3 py-2 text-slate-400">{t.pedido_desde ?? "—"}</td>
                <td className="px-3 py-2">
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${ESTADO[t.estado].c}`}>{ESTADO[t.estado].t}</span>
                  {t.error && <span className="ml-2 text-[11px] text-rose-300">{t.error}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="rounded-lg border border-slate-700 bg-slate-800/60 p-3 text-[13px] text-slate-300">
        <div className="mb-1 font-bold">Para que imprima sin preguntar</div>
        <p className="mb-2 text-slate-400">
          Crea en el escritorio de este PC un acceso directo con este destino y ábrelo siempre desde ahí (Chrome se abre en modo
          «impresión directa», sin el diálogo de imprimir):
        </p>
        <code className="block select-all break-all rounded bg-slate-900 p-2 text-[12px] text-sky-200">{acceso}</code>
        <p className="mt-2 text-slate-500">La impresora que se usa es la predeterminada de Windows. Si Chrome está en otra carpeta, cambia la ruta.</p>
      </div>
    </div>
  );
}
