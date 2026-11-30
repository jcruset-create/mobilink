import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, RefreshCw, Send } from "lucide-react";
import {
  MAX_TEXTO_MENSAJE,
  MENSAJES_RAPIDOS,
  PARA_TODOS,
  estadoDeDestino,
  validarMensaje,
  type MensajeOperario,
} from "../mensajesOperario";
import { cargarConApp, cargarMensajesOperario, enviarMensajeOperario } from "../mensajesOperarioApi";
import { loadTechsFromBackend } from "../workshopApi";
import { DEFAULT_WORKSHOP_ID, getWorkshopById, normalizeWorkshopId } from "../workshops";
import type { Tech } from "../workshopTypes";

/**
 * Mensajes de la oficina a la app del taller (Android e iPhone).
 *
 * Se elige a quién (uno, varios o todos los del taller), se escribe o se usa
 * un mensaje rápido, y se marca si es urgente. En la app sale a pantalla
 * completa con sonido; el urgente suena como alarma hasta que pulsan
 * «Recibido». Aquí se ve quién lo ha leído y cuándo. Lógica pura en
 * src/modules/mensajesOperario.ts.
 */

const hora = (ms: number) => new Date(ms).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
const fechaHora = (ms: number) => {
  const d = new Date(ms);
  const hoy = new Date();
  return d.toDateString() === hoy.toDateString() ? hora(ms) : `${d.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit" })} ${hora(ms)}`;
};

export default function MensajesPage() {
  const workshopId = useMemo(
    () => String(normalizeWorkshopId(window.localStorage.getItem("sea-selected-workshop") || DEFAULT_WORKSHOP_ID)),
    []
  );
  const [techs, setTechs] = useState<Tech[]>([]);
  const [para, setPara] = useState<string[]>(() => {
    // Desde Operativo 2 se llega con ?para=José.
    const q = new URLSearchParams(window.location.search).get("para");
    return q ? [q] : [];
  });
  const [texto, setTexto] = useState("");
  const [urgente, setUrgente] = useState(false);
  const [enviados, setEnviados] = useState<MensajeOperario[]>([]);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");
  // Quién tiene la app del taller (null: no se sabe, no se avisa).
  const [conApp, setConApp] = useState<Set<string> | null>(null);

  const recargar = useCallback(async () => {
    try {
      setEnviados(await cargarMensajesOperario(2));
    } catch (e: any) {
      setError(e?.message || "No se pudieron cargar los mensajes.");
    }
  }, []);

  useEffect(() => {
    void loadTechsFromBackend()
      .then((t) => setTechs((t as Tech[]).filter((x) => x?.name && (x as any).activo !== false)))
      .catch(() => setTechs([]));
    void cargarConApp().then((l) => setConApp(l ? new Set(l) : null));
    void recargar();
    // Los «leído» llegan solos: se refresca cada 20 s.
    const t = window.setInterval(() => void recargar(), 20_000);
    return () => window.clearInterval(t);
  }, [recargar]);

  const delTaller = useMemo(
    () =>
      techs
        .filter((t) => !t.workshopId || String(t.workshopId) === workshopId)
        .sort((a, b) => a.name.localeCompare(b.name, "es")),
    [techs, workshopId]
  );

  const todos = para.includes(PARA_TODOS);

  function alternar(nombre: string) {
    setAviso("");
    setPara((prev) => {
      if (nombre === PARA_TODOS) return prev.includes(PARA_TODOS) ? [] : [PARA_TODOS];
      const sin = prev.filter((p) => p !== PARA_TODOS);
      return sin.includes(nombre) ? sin.filter((p) => p !== nombre) : [...sin, nombre];
    });
  }

  async function enviar() {
    setError("");
    setAviso("");
    const v = validarMensaje(texto, para);
    if ("error" in v) {
      setError(v.error);
      return;
    }
    setEnviando(true);
    try {
      const m = await enviarMensajeOperario({ para, texto: v.texto, urgente, workshopId });
      setAviso(`Enviado a ${m.destinos.map((d) => d.techName).join(", ")}.`);
      setTexto("");
      setUrgente(false);
      await recargar();
    } catch (e: any) {
      setError(e?.message || "No se pudo enviar el mensaje.");
    } finally {
      setEnviando(false);
    }
  }

  const cuantos = todos ? delTaller.length : para.length;
  const sinApp = conApp
    ? (todos ? delTaller.map((t) => t.name) : para).filter((n) => !conApp.has(n))
    : [];

  return (
    <div className="min-h-full bg-slate-900 p-4 text-slate-100">
      <div className="mx-auto max-w-6xl">
        <div className="mb-4">
          <h1 className="text-xl font-bold">Mensajes</h1>
          <p className="text-xs text-slate-400">
            Mensajes a la app del taller ({getWorkshopById(workshopId).shortName}). Salen en el móvil a pantalla completa
            con sonido; aquí se ve quién los ha leído.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
          <div className="rounded-2xl border border-slate-700 bg-slate-800 p-4">
            <h2 className="mb-2 text-xs font-black uppercase tracking-wide text-slate-400">Nuevo mensaje</h2>

            <div className="mb-1 text-xs text-slate-400">Para</div>
            <div className="flex flex-wrap gap-1.5">
              {delTaller.map((t) => {
                const on = !todos && para.includes(t.name);
                return (
                  <button
                    key={t.name}
                    type="button"
                    onClick={() => alternar(t.name)}
                    className={`rounded-full border px-3 py-1 text-sm ${
                      on ? "border-blue-500 bg-blue-600 text-white" : "border-slate-600 bg-slate-900 text-slate-200"
                    } ${todos ? "opacity-50" : ""}`}
                  >
                    {t.name}
                    {conApp && !conApp.has(t.name) && <span title="No tiene la app del taller"> 📵</span>}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => alternar(PARA_TODOS)}
                className={`rounded-full border px-3 py-1 text-sm font-semibold ${
                  todos ? "border-blue-500 bg-blue-600 text-white" : "border-slate-600 bg-slate-900 text-slate-200"
                }`}
              >
                Todos los del taller
              </button>
            </div>

            <div className="mb-1 mt-3 text-xs text-slate-400">Mensaje</div>
            <textarea
              id="mensaje-texto"
              value={texto}
              maxLength={MAX_TEXTO_MENSAJE}
              onChange={(e) => {
                setTexto(e.target.value);
                setAviso("");
              }}
              rows={3}
              placeholder="Escribe el mensaje…"
              className="w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-sky-500"
            />
            <div className="text-right text-[11px] text-slate-500">{texto.length}/{MAX_TEXTO_MENSAJE}</div>

            <div className="mb-1 text-xs text-slate-400">Mensajes rápidos</div>
            <div className="flex flex-wrap gap-1.5">
              {MENSAJES_RAPIDOS.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setTexto(r)}
                  className="rounded-full border border-slate-600 bg-slate-900 px-3 py-1 text-xs text-slate-200 hover:bg-slate-700"
                >
                  {r}
                </button>
              ))}
            </div>

            <div className="mb-1 mt-3 text-xs text-slate-400">Tipo</div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setUrgente(false)}
                className={`rounded-full border px-3 py-1 text-sm ${!urgente ? "border-blue-500 bg-blue-600 text-white" : "border-slate-600 bg-slate-900"}`}
              >
                🔔 Normal
              </button>
              <button
                type="button"
                onClick={() => setUrgente(true)}
                className={`rounded-full border px-3 py-1 text-sm ${urgente ? "border-red-500 bg-red-600 text-white" : "border-slate-600 bg-slate-900"}`}
              >
                🚨 Urgente
              </button>
            </div>
            <p className="mt-1 text-[11px] text-slate-500">
              Urgente: suena como alarma, se repite hasta que lo abren y pide «Recibido».
            </p>

            {sinApp.length > 0 && (
              <div className="mt-3 rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-slate-300">
                📵 {sinApp.join(", ")} {sinApp.length === 1 ? "no tiene" : "no tienen"} la app del taller: no le{sinApp.length === 1 ? "" : "s"} llegará.
                Avísale{sinApp.length === 1 ? "" : "s"} de palabra.
              </div>
            )}

            {error && <div className="mt-3 rounded-lg border border-rose-800 bg-rose-950/40 px-3 py-2 text-sm text-rose-300">{error}</div>}
            {aviso && <div className="mt-3 rounded-lg border border-emerald-800 bg-emerald-950/40 px-3 py-2 text-sm text-emerald-300">{aviso}</div>}

            <div className="mt-3 flex justify-end">
              <button
                type="button"
                onClick={() => void enviar()}
                disabled={enviando || cuantos === 0 || !texto.trim()}
                className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {cuantos === 0 ? "Elige a quién" : `Enviar a ${cuantos} ${cuantos === 1 ? "operario" : "operarios"}`}
              </button>
            </div>
          </div>

          <div className="min-w-0 rounded-2xl border border-slate-700 bg-slate-800 p-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-xs font-black uppercase tracking-wide text-slate-400">Enviados (últimos 2 días)</h2>
              <button type="button" onClick={() => void recargar()} className="rounded border border-slate-600 p-1 hover:bg-slate-700" title="Actualizar">
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
            {enviados.length === 0 ? (
              <p className="text-sm text-slate-500">Todavía no se ha enviado ningún mensaje.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-wider text-slate-500">
                      <th className="py-1 pr-2">Hora</th>
                      <th className="py-1 pr-2">Mensaje</th>
                      <th className="py-1">Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {enviados.map((m) => {
                      const leidos = m.destinos.filter((d) => d.leidoAtMs).length;
                      return (
                        <tr key={m.id} className="border-t border-slate-700 align-top">
                          <td className="py-2 pr-2 whitespace-nowrap text-xs text-slate-400 tabular-nums">{fechaHora(m.createdAtMs)}</td>
                          <td className="py-2 pr-2">
                            {m.urgente && <span className="mr-1 rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white">URGENTE</span>}
                            {m.texto}
                            <div className="text-[11px] text-slate-500">{m.autor}</div>
                          </td>
                          <td className="py-2 text-xs">
                            <div className="mb-1 font-semibold text-slate-300">
                              {leidos}/{m.destinos.length} {m.urgente ? "«Recibido»" : "leído"}
                            </div>
                            {m.destinos.map((d) => {
                              const e = estadoDeDestino(d, hora);
                              return (
                                <div key={d.techName} className={e.leido ? "text-emerald-400" : "text-amber-400"}>
                                  {e.texto}
                                </div>
                              );
                            })}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
