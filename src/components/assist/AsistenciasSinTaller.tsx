/**
 * Mobilink Assist · revisión y asignación manual de asistencias sin taller.
 *
 * Solo administradores. Nada se guarda sin confirmación expresa y motivo:
 *   · clase A (técnico y furgoneta del mismo taller): salen MARCADAS como
 *     propuesta; se asignan en bloque solo tras confirmar el número y el
 *     taller;
 *   · clases B, C y D: una a una, eligiendo el taller.
 * Cada asignación hecha aquí se puede deshacer. Servidor:
 * `server/assist/asistenciasSinTaller.ts`.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ClipboardList, RotateCcw } from "lucide-react";

import { apiFetch } from "../../modules/apiFetch";
import { API_BASE, getAdminHeaders } from "../../modules/workshopApi";

type Ref = { tallerId: number; taller: string | null } | null;
type Fila = {
  id: number;
  createdAtMs: number | null;
  status: string | null;
  plate: string | null;
  address: string | null;
  origen: string | null;
  tecnico: string | null;
  furgoneta: string | null;
  evidencias: { tecnico: Ref; furgoneta: Ref };
  clase: "A" | "B" | "C" | "D";
  propuesta: Ref;
};
type Asignada = {
  id: number;
  plate: string | null;
  tallerId: number;
  taller: string | null;
  motivo: string | null;
  usuario: string | null;
  fecha: string;
  sePuedeDeshacer: boolean;
};
type Datos = { asistencias: Fila[]; talleres: { id: number; nombre: string; activo: boolean }[]; asignadas: Asignada[] };

const CLASE: Record<Fila["clase"], { nombre: string; color: string }> = {
  A: { nombre: "Alta", color: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40" },
  B: { nombre: "Media", color: "bg-amber-500/15 text-amber-300 border-amber-500/40" },
  C: { nombre: "Conflicto", color: "bg-red-500/15 text-red-300 border-red-500/40" },
  D: { nombre: "Sin evidencia", color: "bg-slate-500/15 text-slate-300 border-slate-500/40" },
};

const fecha = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString("es-ES") : "—");
const ev = (r: Ref) => (r ? r.taller ?? `taller ${r.tallerId}` : "—");

async function llamar(ruta: string, cuerpo?: unknown): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await apiFetch(`${API_BASE}${ruta}`, {
    method: cuerpo === undefined ? "GET" : "POST",
    headers: { ...(getAdminHeaders() as Record<string, string>), "Content-Type": "application/json" },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(j?.error || `Error ${res.status}`), { status: res.status });
  return j;
}

export default function AsistenciasSinTaller() {
  const [datos, setDatos] = useState<Datos | null>(null);
  const [error, setError] = useState("");
  const [sinPermiso, setSinPermiso] = useState(false);
  const [aviso, setAviso] = useState("");
  const [busy, setBusy] = useState(false);
  const [marcadas, setMarcadas] = useState<Set<number>>(new Set());
  const [motivoBloque, setMotivoBloque] = useState("");
  const [confirmandoBloque, setConfirmandoBloque] = useState(false);
  const [revisando, setRevisando] = useState<number | null>(null);
  const [tallerFila, setTallerFila] = useState("");
  const [motivoFila, setMotivoFila] = useState("");
  const [deshaciendo, setDeshaciendo] = useState<number | null>(null);
  const [motivoDeshacer, setMotivoDeshacer] = useState("");

  const aplicar = useCallback((d: Datos) => {
    setError("");
    setDatos(d);
    // Propuesta: las de clase A, marcadas. No se guarda nada todavía.
    setMarcadas(new Set(d.asistencias.filter((a) => a.clase === "A").map((a) => a.id)));
  }, []);
  const fallo = useCallback((e: unknown) => {
    // Un supervisor también entra en Talleres: para él, la sección no existe.
    if ((e as { status?: number }).status === 403) setSinPermiso(true);
    else setError(e instanceof Error ? e.message : String(e));
  }, []);
  const cargar = useCallback(() => llamar("/api/assist-sin-taller").then(aplicar, fallo), [aplicar, fallo]);
  useEffect(() => {
    let vivo = true;
    llamar("/api/assist-sin-taller").then((d) => { if (vivo) aplicar(d); }, (e) => { if (vivo) fallo(e); });
    return () => { vivo = false; };
  }, [aplicar, fallo]);

  const claseA = useMemo(() => datos?.asistencias.filter((a) => a.clase === "A") ?? [], [datos]);
  const resto = useMemo(() => datos?.asistencias.filter((a) => a.clase !== "A") ?? [], [datos]);
  const seleccion = claseA.filter((a) => marcadas.has(a.id));
  const resumenBloque = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of seleccion) m.set(ev(a.propuesta), (m.get(ev(a.propuesta)) ?? 0) + 1);
    return [...m.entries()].map(([t, n]) => `${n} → ${t}`).join(", ");
  }, [seleccion]);

  async function asignarBloque() {
    setBusy(true);
    setAviso("");
    let ok = 0;
    const fallos: string[] = [];
    // Una petición (y una transacción) por asistencia: si una falla, las demás no se deshacen.
    for (const a of seleccion) {
      try {
        await llamar(`/api/assist-sin-taller/${a.id}/asignar`, { tallerId: a.propuesta?.tallerId, motivo: motivoBloque, confirmar: true });
        ok++;
      } catch (e) {
        fallos.push(`#${a.id}: ${e instanceof Error ? e.message : e}`);
      }
    }
    setAviso(`${ok} asignadas.${fallos.length ? ` ${fallos.length} sin asignar: ${fallos.join(" · ")}` : ""}`);
    setConfirmandoBloque(false);
    setMotivoBloque("");
    setBusy(false);
    await cargar();
  }

  async function asignarUna(a: Fila) {
    setBusy(true);
    try {
      await llamar(`/api/assist-sin-taller/${a.id}/asignar`, { tallerId: Number(tallerFila), motivo: motivoFila, confirmar: true });
      setAviso(`Asistencia #${a.id} asignada.`);
      setRevisando(null);
      await cargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function deshacer(id: number) {
    setBusy(true);
    try {
      await llamar(`/api/assist-sin-taller/${id}/deshacer`, { motivo: motivoDeshacer, confirmar: true });
      setAviso(`Asignación de la #${id} deshecha.`);
      setDeshaciendo(null);
      setMotivoDeshacer("");
      await cargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (sinPermiso) return null;

  const input = "rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm placeholder:text-slate-500";
  const boton = "rounded-lg px-3 py-1.5 text-xs font-bold disabled:opacity-40";

  return (
    <section className="rounded-xl border border-slate-700 bg-slate-800/60 p-4" aria-label="Asistencias sin taller">
      <div className="mb-1 flex items-center gap-2 text-sm font-black uppercase tracking-wide text-slate-300">
        <ClipboardList className="h-4 w-4" /> Asistencias sin taller
      </div>
      <p className="mb-3 text-xs text-slate-400">
        Solo administradores. No se asigna nada sin tu confirmación. Cada cambio queda registrado con tu usuario, la fecha y el motivo, y se puede deshacer.
      </p>
      {error && <div className="mb-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs font-bold text-red-300">{error}</div>}
      {aviso && <div className="mb-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-bold text-emerald-300">{aviso}</div>}
      {!datos && !error && <div className="text-xs text-slate-400">Cargando…</div>}

      {datos && (
        <div className="space-y-5">
          <div className="text-xs text-slate-300">
            {datos.asistencias.length} sin taller · {claseA.length} de certeza alta · {resto.length} para revisar una a una
          </div>

          {/* Clase A: propuesta preseleccionada */}
          {claseA.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-bold text-emerald-300">Certeza alta: técnico y furgoneta del mismo taller ({seleccion.length} de {claseA.length} marcadas)</div>
              <div className="max-h-72 overflow-auto rounded-lg border border-slate-700">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-slate-900 text-left text-slate-400">
                    <tr><th className="p-2" /><th className="p-2">#</th><th className="p-2">Fecha</th><th className="p-2">Matrícula</th><th className="p-2">Técnico → taller</th><th className="p-2">Furgoneta → taller</th><th className="p-2">Propuesta</th></tr>
                  </thead>
                  <tbody>
                    {claseA.map((a) => (
                      <tr key={a.id} className="border-t border-slate-700/60">
                        <td className="p-2">
                          <input
                            type="checkbox"
                            aria-label={`Marcar asistencia ${a.id}`}
                            checked={marcadas.has(a.id)}
                            onChange={(e) => {
                              const s = new Set(marcadas);
                              if (e.target.checked) s.add(a.id); else s.delete(a.id);
                              setMarcadas(s);
                            }}
                            className="h-4 w-4 accent-emerald-500"
                          />
                        </td>
                        <td className="p-2 text-slate-400">{a.id}</td>
                        <td className="p-2">{fecha(a.createdAtMs)}</td>
                        <td className="p-2 font-mono">{a.plate || "—"}</td>
                        <td className="p-2">{a.tecnico} → {ev(a.evidencias.tecnico)}</td>
                        <td className="p-2">{a.furgoneta} → {ev(a.evidencias.furgoneta)}</td>
                        <td className="p-2 font-bold">{ev(a.propuesta)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!confirmandoBloque ? (
                <button
                  disabled={busy || seleccion.length === 0}
                  onClick={() => setConfirmandoBloque(true)}
                  className={`${boton} bg-emerald-600 text-white hover:bg-emerald-500`}
                >
                  Revisar y asignar las {seleccion.length} marcadas…
                </button>
              ) : (
                <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
                  <div className="flex items-center gap-2 text-xs font-bold text-amber-200">
                    <AlertTriangle className="h-4 w-4" /> Vas a asignar {seleccion.length} asistencias: {resumenBloque}.
                  </div>
                  <input value={motivoBloque} onChange={(e) => setMotivoBloque(e.target.value)} placeholder="Motivo (obligatorio)" className={`${input} w-full`} />
                  <div className="flex gap-2">
                    <button disabled={busy || motivoBloque.trim().length < 5} onClick={() => void asignarBloque()} className={`${boton} bg-emerald-600 text-white hover:bg-emerald-500`}>
                      Confirmar la asignación de {seleccion.length}
                    </button>
                    <button disabled={busy} onClick={() => setConfirmandoBloque(false)} className={`${boton} border border-slate-600 text-slate-300`}>Cancelar</button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Resto: una a una */}
          {resto.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-bold text-amber-300">Para revisar una a una</div>
              {resto.map((a) => (
                <div key={a.id} className="rounded-lg border border-slate-700 bg-slate-900/40 p-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded border px-1.5 py-0.5 font-bold ${CLASE[a.clase].color}`}>{CLASE[a.clase].nombre}</span>
                    <span className="text-slate-400">#{a.id}</span>
                    <span>{fecha(a.createdAtMs)}</span>
                    <span className="font-mono">{a.plate || "—"}</span>
                    <span className="text-slate-400">{a.address || ""}</span>
                  </div>
                  <div className="mt-1 text-slate-300">
                    Técnico: {a.tecnico || "—"} → {ev(a.evidencias.tecnico)} · Furgoneta: {a.furgoneta || "—"} → {ev(a.evidencias.furgoneta)} · Propuesta: <b>{ev(a.propuesta)}</b>
                  </div>
                  {revisando !== a.id ? (
                    <button
                      disabled={busy}
                      onClick={() => { setRevisando(a.id); setTallerFila(a.propuesta ? String(a.propuesta.tallerId) : ""); setMotivoFila(""); }}
                      className={`${boton} mt-2 border border-slate-600 text-slate-200 hover:bg-slate-700`}
                    >
                      Revisar
                    </button>
                  ) : (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <select value={tallerFila} onChange={(e) => setTallerFila(e.target.value)} className={input} aria-label={`Taller para la asistencia ${a.id}`}>
                        <option value="">— Elige taller —</option>
                        {datos.talleres.filter((t) => t.activo).map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
                      </select>
                      <input value={motivoFila} onChange={(e) => setMotivoFila(e.target.value)} placeholder="Motivo (obligatorio)" className={`${input} min-w-[14rem] flex-1`} />
                      <button
                        disabled={busy || !tallerFila || motivoFila.trim().length < 5}
                        onClick={() => void asignarUna(a)}
                        className={`${boton} bg-emerald-600 text-white hover:bg-emerald-500`}
                      >
                        <CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />Confirmar asignación
                      </button>
                      <button disabled={busy} onClick={() => setRevisando(null)} className={`${boton} border border-slate-600 text-slate-300`}>Cancelar</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Deshacer */}
          {datos.asignadas.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-bold text-slate-300">Asignadas con esta herramienta ({datos.asignadas.length})</div>
              <div className="max-h-60 space-y-1 overflow-auto">
                {datos.asignadas.map((a) => (
                  <div key={a.id} className="flex flex-wrap items-center gap-2 rounded border border-slate-700 px-2 py-1.5 text-xs">
                    <span className="text-slate-400">#{a.id}</span>
                    <span className="font-mono">{a.plate || "—"}</span>
                    <span>→ {a.taller ?? `taller ${a.tallerId}`}</span>
                    <span className="text-slate-400">{new Date(a.fecha).toLocaleString("es-ES")} · {a.usuario ?? "panel"} · {a.motivo}</span>
                    {a.sePuedeDeshacer && deshaciendo !== a.id && (
                      <button disabled={busy} onClick={() => { setDeshaciendo(a.id); setMotivoDeshacer(""); }} className={`${boton} ml-auto border border-slate-600 text-slate-200`}>
                        <RotateCcw className="mr-1 inline h-3.5 w-3.5" />Deshacer
                      </button>
                    )}
                    {deshaciendo === a.id && (
                      <span className="ml-auto flex gap-2">
                        <input value={motivoDeshacer} onChange={(e) => setMotivoDeshacer(e.target.value)} placeholder="Motivo (obligatorio)" className={input} />
                        <button disabled={busy || motivoDeshacer.trim().length < 5} onClick={() => void deshacer(a.id)} className={`${boton} bg-red-600 text-white`}>Confirmar</button>
                        <button disabled={busy} onClick={() => setDeshaciendo(null)} className={`${boton} border border-slate-600 text-slate-300`}>Cancelar</button>
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
