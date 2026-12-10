/**
 * F1-1 · Administración de las flotas que gestiona cada cliente.
 *
 * Las relaciones nacen de «Vincular y recordar para este cliente» en la ficha
 * de una asistencia (con confirmación y auditoría). Aquí se ven y se revocan,
 * con motivo. Solo aparecen las de empresas de TyreControl sobre las que quien
 * mira tiene permiso; sin permiso de flota, el bloque no se pinta.
 */
import { useCallback, useEffect, useState } from "react";

import { apiFetch } from "../../modules/apiFetch";
import { API_BASE, getAdminHeaders } from "../../modules/workshopApi";

type Relacion = { id: number; clienteId: number; cliente: string | null; empresaId: string; empresa: string | null;
  activa: boolean; creadaPor: string | null; creadaAtMs: number | null; puedeRevocar: boolean };

const llamar = (ruta: string, init?: RequestInit) =>
  apiFetch(`${API_BASE}/api/tyrecontrol${ruta}`, { ...init, headers: getAdminHeaders({ "Content-Type": "application/json" }) });

export default function FlotasTyreControl() {
  const [relaciones, setRelaciones] = useState<Relacion[] | null>(null);
  const [revocando, setRevocando] = useState<{ id: number; motivo: string } | null>(null);
  const [error, setError] = useState("");

  const pedir = () => llamar("/flotas").then(async (r) => (r.ok ? ((await r.json()).relaciones ?? []) as Relacion[] : null)).catch(() => null);
  const cargar = useCallback(async () => setRelaciones(await pedir()), []);
  useEffect(() => {
    let vivo = true;
    void pedir().then((x) => { if (vivo) setRelaciones(x); });
    return () => { vivo = false; };
  }, []);

  const revocar = async (id: number, motivo: string) => {
    setError("");
    const r = await llamar(`/flotas/${id}`, { method: "DELETE", body: JSON.stringify({ motivo }) });
    if (!r.ok) { setError("No se ha podido revocar."); return; }
    setRevocando(null); await cargar();
  };

  if (!relaciones) return null;
  return (
    <section className="rounded-xl border border-cyan-500/30 bg-slate-900/60 p-4 text-sm text-slate-100">
      <h3 className="text-base font-black text-cyan-200">TyreControl · flotas que gestiona cada cliente</h3>
      <p className="mt-1 text-xs text-slate-400">Cada relación autoriza la FLOTA COMPLETA de esa empresa (no un vehículo): sus vehículos se vinculan solos en las asistencias del cliente. Revocar no borra (queda en la auditoría) y recalcula al momento las asistencias abiertas del cliente; las cerradas se quedan como estaban.</p>
      {relaciones.length === 0 && <p className="mt-3 text-slate-400">No hay relaciones que puedas ver.</p>}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-slate-400"><tr><th className="py-1 pr-3">Cliente</th><th className="py-1 pr-3">Empresa en TyreControl</th><th className="py-1 pr-3">Estado</th><th className="py-1 pr-3">Creada por</th><th /></tr></thead>
          <tbody>
            {relaciones.map((x) => (
              <tr key={x.id} className="border-t border-slate-800 align-top">
                <td className="py-2 pr-3">{x.cliente ?? `Cliente ${x.clienteId}`}</td>
                <td className="py-2 pr-3">{x.empresa ?? "—"}</td>
                <td className="py-2 pr-3">{x.activa ? <span className="rounded bg-emerald-500 px-1.5 py-0.5 text-[11px] font-black text-emerald-950">ACTIVA</span> : <span className="text-slate-400">Revocada</span>}</td>
                <td className="py-2 pr-3 whitespace-nowrap">{x.creadaPor ?? "—"}{x.creadaAtMs ? ` · ${new Date(x.creadaAtMs).toLocaleDateString("es-ES")}` : ""}</td>
                <td className="py-2">
                  {x.activa && x.puedeRevocar && revocando?.id !== x.id && (
                    <button type="button" onClick={() => setRevocando({ id: x.id, motivo: "" })} className="rounded-md border border-slate-600 px-2 py-1 text-xs font-bold">Revocar</button>
                  )}
                  {revocando?.id === x.id && (
                    <form className="flex flex-wrap gap-1.5" onSubmit={(e) => { e.preventDefault(); if (revocando.motivo.trim()) void revocar(x.id, revocando.motivo.trim()); }}>
                      <input id={`motivo-revocar-${x.id}`} value={revocando.motivo} onChange={(e) => setRevocando({ id: x.id, motivo: e.target.value })}
                        placeholder="Motivo" maxLength={300} className="min-w-0 rounded-md border border-slate-600 bg-slate-950 px-2 py-1 text-sm" />
                      <button type="submit" disabled={!revocando.motivo.trim()} className="rounded-md bg-red-500 px-2 py-1 text-xs font-black text-white disabled:opacity-40">Revocar</button>
                      <button type="button" onClick={() => setRevocando(null)} className="rounded-md border border-slate-600 px-2 py-1 text-xs">Cancelar</button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && <p className="mt-2 text-xs text-red-300">{error}</p>}
    </section>
  );
}
