/**
 * A3 · El estado real de los WhatsApp de una asistencia, en su ficha.
 *
 * Sustituye a «WhatsApp seguimiento: enviado 09:02» (en verde aunque no
 * hubiera llegado) solo con `VITE_AVISOS_PANEL=1`. Reglas en
 * `modules/avisosWhatsapp/estados.ts`: verde solo si llegó; un envío incierto
 * se resuelve, no se reenvía; el código de Twilio se enseña sin interpretar.
 */

import { useEffect, useState } from "react";

import { refrescar, resolverIncierto, suscribir, type Decision, type Instantanea } from "../../modules/avisosWhatsapp/api";
import {
  accionesDe, enlaceError, motivoDe, NOMBRE_TIPO, presentacion, presentacionLegado, ultimosPorTipo,
  type AvisoPanel, type Tono,
} from "../../modules/avisosWhatsapp/estados";

const TONO: Record<Tono, string> = {
  gris: "border-slate-600/50 bg-slate-800/60 text-slate-300",
  azul: "border-sky-500/40 bg-sky-500/10 text-sky-300",
  verde: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  rojo: "border-red-500/40 bg-red-500/10 text-red-300",
  ambar: "border-amber-500/40 bg-amber-500/10 text-amber-300",
};

function hora(ms: number | null | undefined): string {
  if (!ms) return "";
  return new Date(ms).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
}

type Props = {
  asistencia: { id: number; trackingWhatsappSentAtMs?: number | null; waStatus?: string | null; waStatusAtMs?: number | null };
  /** «Reenviar seguimiento» de siempre (solo se ofrece cuando es seguro que no llegó). */
  onReenviar: () => Promise<void>;
};

export default function AvisosWhatsapp({ asistencia, onReenviar }: Props) {
  const [datos, setDatos] = useState<Instantanea | null>(null);
  const [abierto, setAbierto] = useState<number | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => suscribir(asistencia.id, setDatos), [asistencia.id]);

  // Modo legado (sin outbox): solo lo que guarda la asistencia, con palabras honestas.
  if (datos && datos.modo === "legado") {
    const p = presentacionLegado(asistencia.trackingWhatsappSentAtMs, asistencia.waStatus);
    return (
      <div className={`rounded-lg border px-3 py-2 text-xs font-bold ${TONO[p.tono]}`}>
        WhatsApp seguimiento: {p.texto}
        {asistencia.trackingWhatsappSentAtMs ? ` · ${hora(asistencia.waStatusAtMs ?? asistencia.trackingWhatsappSentAtMs)}` : ""}
      </div>
    );
  }

  const avisos = datos?.avisos ? ultimosPorTipo(datos.avisos) : null;

  async function decidir(a: AvisoPanel, decision: Decision) {
    setOcupado(true);
    setError("");
    try {
      await resolverIncierto(a.id, decision, null);
      setAbierto(null);
      await refrescar(asistencia.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar la decisión.");
    } finally {
      setOcupado(false);
    }
  }

  async function reenviar() {
    if (!window.confirm("Twilio ha dicho que el seguimiento NO llegó. ¿Enviarlo otra vez?")) return;
    setOcupado(true);
    setError("");
    try {
      await onReenviar();
      await refrescar(asistencia.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo reenviar.");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <div className="min-w-0 max-w-full overflow-hidden [overflow-wrap:anywhere] rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs" data-testid="avisos-whatsapp">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-bold uppercase tracking-wide text-slate-500">WhatsApp</span>
        {datos?.modo === "simulado" && (
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-slate-400">modo simulado · no sale nada</span>
        )}
        {!datos && <span className="text-slate-500">cargando…</span>}
        {datos?.error && <span className="text-amber-300">sin conexión: se muestra lo último conocido</span>}
        {avisos && avisos.length === 0 && !datos?.error && <span className="text-slate-400">sin avisos</span>}
      </div>

      {avisos && avisos.length > 0 && (
        <ul className="mt-1.5 grid gap-1.5">
          {avisos.map((a) => {
            const p = presentacion(a);
            const motivo = motivoDe(a);
            const enlace = enlaceError(a.errorCode);
            const acciones = accionesDe(a);
            return (
              <li key={a.id} className={`min-w-0 rounded-md border px-2 py-1.5 ${TONO[p.tono]}`}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-black">{NOMBRE_TIPO[a.tipo]}:</span>
                  <span className="font-bold">{p.texto}</span>
                  <span className="text-[11px] opacity-70">{hora(a.estadoAtMs ?? a.enviadaAtMs ?? a.creadaAtMs)}</span>
                  {a.telefono && <span className="text-[11px] opacity-70">{a.telefono}</span>}
                  {acciones.includes("resolver") && (
                    <button
                      type="button"
                      onClick={() => setAbierto(abierto === a.id ? null : a.id)}
                      className="ml-auto min-h-[32px] rounded-md bg-amber-500 px-2.5 text-[11px] font-black text-slate-950"
                    >
                      Resolver
                    </button>
                  )}
                  {acciones.includes("reenviar") && (
                    <button
                      type="button"
                      disabled={ocupado}
                      onClick={() => void reenviar()}
                      className="ml-auto min-h-[32px] rounded-md border border-slate-500 px-2.5 text-[11px] font-bold text-slate-200 disabled:opacity-50"
                    >
                      Reenviar
                    </button>
                  )}
                </div>
                {motivo && (
                  <div className="mt-0.5 text-[11px] font-semibold opacity-90">
                    {motivo}
                    {enlace && (
                      <>
                        {" · "}
                        <a href={enlace} target="_blank" rel="noreferrer" className="underline">qué significa</a>
                      </>
                    )}
                  </div>
                )}
                {abierto === a.id && (
                  <div className="mt-2 rounded-md border border-amber-500/30 bg-slate-950 p-2 text-[12px] text-slate-200">
                    <p>
                      No sabemos si este WhatsApp llegó: se pidió el envío y se perdió la respuesta de Twilio.
                      Reenviarlo podría mandar <strong>dos</strong> al cliente, por eso no se ofrece.
                      Compruébalo (pregunta al cliente o mira la consola de Twilio) y decide:
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button type="button" disabled={ocupado} onClick={() => void decidir(a, "dar_por_enviada")}
                        className="min-h-[36px] rounded-md bg-sky-600 px-3 text-[12px] font-bold text-white disabled:opacity-50">
                        Le llegó: darlo por enviado
                      </button>
                      <button type="button" disabled={ocupado} onClick={() => void decidir(a, "descartar")}
                        className="min-h-[36px] rounded-md border border-slate-500 px-3 text-[12px] font-bold text-slate-200 disabled:opacity-50">
                        No le llegó: descartarlo
                      </button>
                    </div>
                    <p className="mt-1.5 text-[11px] text-slate-400">
                      Si lo descartas y quieres mandarlo, usa después «Enviar seguimiento» de la ficha.
                    </p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {error && <div className="mt-1.5 text-[11px] font-bold text-red-300">{error}</div>}
    </div>
  );
}
