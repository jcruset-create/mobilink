/**
 * F1-1 · «Vehículos en TyreControl» de la ficha de la asistencia.
 *
 * Una tarjeta por vehículo (tractora y remolque) con su estado de vínculo y, si
 * quien mira puede, lo que se puede hacer: vincular un candidato, recordar la
 * flota para el cliente (con confirmación expresa), descartar o recalcular.
 *
 * Lo que enseña lo decide el servidor con los permisos de quien mira
 * (server/tyrecontrol/routerVinculos.ts): aquí no se filtra nada. Si las rutas
 * no existen (llave TC_VINCULO_EMPRESA apagada), el bloque no se pinta.
 */
import { useEffect, useState } from "react";

import { apiFetch } from "../../modules/apiFetch";
import { API_BASE, getAdminHeaders } from "../../modules/workshopApi";

type Vinculo = {
  rol: "tractora" | "remolque"; matricula: string;
  estado: "VINCULADO_AUTO" | "VINCULADO_OFICINA" | "PENDIENTE_OFICINA" | "NO_REGISTRADO" | "DESCARTADO";
  motivo: "varias" | "sin_permiso" | null; permiso: string | null; validadoPor: string | null; validadoAtMs: number | null;
  vehiculo: { matricula: string; marca: string | null; modelo: string | null; tipo: string | null } | null; empresa: string | null;
};
type Candidato = { tcVehiculoId: string; dentroDelAmbito: boolean; puedeRecordar: boolean;
  vehiculo: Vinculo["vehiculo"]; empresa: string | null };

const ESTADO: Record<Vinculo["estado"], { texto: string; clase: string }> = {
  VINCULADO_AUTO: { texto: "Vinculado automático", clase: "bg-emerald-500 text-emerald-950" },
  VINCULADO_OFICINA: { texto: "Vinculado por oficina", clase: "bg-emerald-500 text-emerald-950" },
  PENDIENTE_OFICINA: { texto: "Pendiente de oficina", clase: "bg-amber-400 text-amber-950" },
  NO_REGISTRADO: { texto: "No está en TyreControl", clase: "border border-slate-500 text-slate-300" },
  DESCARTADO: { texto: "Descartado", clase: "border border-slate-500 text-slate-300" },
};
const PERMISO: Record<string, string> = {
  solicitante: "por el solicitante", facturacion: "por el cliente de facturación",
  flota_solicitante: "flota que gestiona el solicitante", flota_facturacion: "flota que gestiona el de facturación",
  oficina: "elegido por la oficina", oficina_con_permiso_tc: "validado con permiso de TyreControl",
};

const llamar = (ruta: string, init?: RequestInit) =>
  apiFetch(`${API_BASE}/api/tyrecontrol${ruta}`, { ...init, headers: getAdminHeaders({ "Content-Type": "application/json" }) });

type Cliente = { id: number; papel: "solicitante" | "facturacion"; nombre: string | null };

export default function VinculosTyreControl(p: { assistanceId: number }) {
  const [vinculos, setVinculos] = useState<Vinculo[] | null>(null);
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [abierto, setAbierto] = useState<string | null>(null);
  const [candidatos, setCandidatos] = useState<Candidato[]>([]);
  const [error, setError] = useState("");
  const [confirmar, setConfirmar] = useState<{ cand: Candidato; rol: Vinculo["rol"]; clienteId: number } | null>(null);
  const [descartando, setDescartando] = useState<{ rol: Vinculo["rol"]; motivo: string } | null>(null);

  useEffect(() => {
    let vivo = true;
    llamar(`/asistencias/${p.assistanceId}/vinculos`)
      .then(async (r) => (r.ok ? await r.json() : null))
      .catch(() => null)
      .then((x) => { if (vivo) { setVinculos(x ? x.vinculos ?? [] : null); setClientes(x?.clientes ?? []); } });
    return () => { vivo = false; };
  }, [p.assistanceId]);

  const abrir = async (rol: Vinculo["rol"]) => {
    setError(""); setAbierto(rol); setCandidatos([]);
    const r = await llamar(`/asistencias/${p.assistanceId}/vinculos/${rol}/candidatos`);
    setCandidatos(r.ok ? (await r.json()).candidatos ?? [] : []);
  };
  const vincular = async (rol: Vinculo["rol"], cand: Candidato, recordar?: { clienteId: number }) => {
    setError("");
    const r = await llamar(`/asistencias/${p.assistanceId}/vinculos/${rol}`, {
      method: "PUT", body: JSON.stringify({ tcVehiculoId: cand.tcVehiculoId, ...(recordar ? { recordar: { ...recordar, confirmar: true } } : {}) }),
    });
    if (!r.ok) { setError(r.status === 403 ? "No tienes permiso para recordar esta flota." : "No se ha podido vincular."); return; }
    setVinculos((await r.json()).vinculos); setAbierto(null); setConfirmar(null);
  };
  const descartar = async (rol: Vinculo["rol"], motivo: string) => {
    const r = await llamar(`/asistencias/${p.assistanceId}/vinculos/${rol}`, { method: "DELETE", body: JSON.stringify({ motivo }) });
    if (r.ok) { setVinculos((await r.json()).vinculos); setDescartando(null); } else setError("No se ha podido descartar.");
  };
  const recalcular = async () => {
    const r = await llamar(`/asistencias/${p.assistanceId}/vinculos/recalcular`, { method: "POST" });
    if (r.ok) setVinculos((await r.json()).vinculos);
  };

  if (!vinculos) return null;
  const nombreCliente = (c: Cliente | undefined) => c ? `${c.nombre ?? `cliente ${c.id}`} (${c.papel === "solicitante" ? "solicitante" : "facturación"})` : "el cliente";

  return (
    <section className="rounded-xl border border-cyan-500/30 bg-slate-900/60 p-3 text-sm text-slate-100">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="font-black text-cyan-200">🛞 Vehículos en TyreControl</h4>
        <button type="button" onClick={() => void recalcular()} className="rounded-md border border-slate-600 px-2 py-1 text-xs font-bold hover:bg-slate-800">Recalcular</button>
      </div>
      {vinculos.length === 0 && <p className="text-slate-400">Sin matrícula que buscar.</p>}
      <div className="grid gap-2 md:grid-cols-2">
        {vinculos.map((v) => {
          const e = ESTADO[v.estado];
          const pendiente = v.estado === "PENDIENTE_OFICINA";
          return (
            <div key={v.rol} className="min-w-0 rounded-lg border border-slate-700 bg-slate-800/70 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-black uppercase tracking-wide text-slate-400">{v.rol === "tractora" ? "Tractora" : "Remolque"}</span>
                <span className="font-mono font-black">{v.matricula}</span>
              </div>
              <span className={`mt-1 inline-flex rounded-md px-2 py-0.5 text-[11px] font-black uppercase ${e.clase}`}>
                {e.texto}{pendiente ? (v.motivo === "varias" ? " · varias coincidencias" : " · sin permiso") : ""}
              </span>
              {v.empresa && (
                <p className="mt-1 text-slate-200">{v.empresa}{v.vehiculo ? ` · ${[v.vehiculo.tipo, v.vehiculo.marca, v.vehiculo.modelo].filter(Boolean).join(" ")}` : ""}
                  {v.permiso && <span className="text-slate-400"> · {PERMISO[v.permiso] ?? v.permiso}</span>}</p>
              )}
              {pendiente && v.motivo === "sin_permiso" && (
                <p className="mt-1 text-xs text-amber-200/90">Pendiente de validación por alguien con permiso en TyreControl sobre la empresa del vehículo.</p>
              )}
              {v.estado === "NO_REGISTRADO" && <p className="mt-1 text-xs text-slate-400">No se da de alta sola: alta guiada desde TyreControl.</p>}
              {v.validadoPor && <p className="mt-1 text-xs text-slate-400">Decidido por {v.validadoPor}</p>}
              {(pendiente || v.estado === "VINCULADO_AUTO") && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {pendiente && <button type="button" onClick={() => void abrir(v.rol)} className="rounded-md bg-amber-400 px-2.5 py-1 text-xs font-black text-slate-900">Ver candidatos</button>}
                  <button type="button" onClick={() => setDescartando({ rol: v.rol, motivo: "" })} className="rounded-md border border-slate-600 px-2.5 py-1 text-xs font-bold">No es este</button>
                </div>
              )}
              {descartando?.rol === v.rol && (
                <form className="mt-2 flex flex-wrap gap-2" onSubmit={(ev) => { ev.preventDefault(); if (descartando.motivo.trim()) void descartar(v.rol, descartando.motivo.trim()); }}>
                  <input id={`motivo-descarte-${v.rol}`} value={descartando.motivo} onChange={(ev) => setDescartando({ rol: v.rol, motivo: ev.target.value })}
                    placeholder="Motivo (obligatorio)" maxLength={300} className="min-w-0 flex-1 rounded-md border border-slate-600 bg-slate-950 px-2 py-1 text-sm" />
                  <button type="submit" disabled={!descartando.motivo.trim()} className="rounded-md bg-slate-200 px-2.5 py-1 text-xs font-black text-slate-900 disabled:opacity-40">Descartar</button>
                </form>
              )}
              {abierto === v.rol && (
                <div className="mt-2 rounded-md border border-slate-700 bg-slate-900 p-2">
                  {candidatos.length === 0 && <p className="text-xs text-slate-400">No tienes candidatos que puedas ver para esta matrícula.</p>}
                  {candidatos.map((c) => (
                    <div key={c.tcVehiculoId} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 py-1.5 last:border-0">
                      <span className="min-w-0">{c.empresa} · {[c.vehiculo?.tipo, c.vehiculo?.marca, c.vehiculo?.modelo].filter(Boolean).join(" ")}
                        {!c.dentroDelAmbito && <span className="text-amber-300"> · fuera del ámbito</span>}</span>
                      <span className="flex gap-1.5">
                        <button type="button" onClick={() => void vincular(v.rol, c)} className="rounded-md bg-emerald-500 px-2 py-1 text-xs font-black text-emerald-950">Vincular</button>
                        {c.puedeRecordar && clientes.map((cl) => (
                          <button key={cl.id} type="button" onClick={() => setConfirmar({ cand: c, rol: v.rol, clienteId: cl.id! })}
                            className="rounded-md border border-cyan-400/60 px-2 py-1 text-xs font-bold text-cyan-200">Vincular y recordar para {nombreCliente(cl)}</button>
                        ))}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {confirmar && (
        <div role="alertdialog" className="mt-3 rounded-lg border border-cyan-400/60 bg-slate-950 p-3">
          <p className="font-black text-cyan-100">¿Recordar esta flota para el cliente?</p>
          <p className="mt-1 text-xs text-slate-300">
            A partir de ahora, los vehículos de <b>{confirmar.cand.empresa}</b> se vincularán solos en las asistencias de
            <b> {nombreCliente(clientes.find((c) => c.id === confirmar.clienteId))}</b>.
            Queda registrado en la auditoría y se puede revocar en Clientes de facturación → TyreControl · flotas.
          </p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => void vincular(confirmar.rol, confirmar.cand, { clienteId: confirmar.clienteId })}
              className="rounded-md bg-cyan-400 px-3 py-1.5 text-xs font-black text-slate-900">Sí, recordar</button>
            <button type="button" onClick={() => setConfirmar(null)} className="rounded-md border border-slate-600 px-3 py-1.5 text-xs font-bold">Cancelar</button>
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-red-300">{error}</p>}
    </section>
  );
}
