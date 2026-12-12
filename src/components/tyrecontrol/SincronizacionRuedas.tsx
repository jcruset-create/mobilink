/**
 * F2-8 · «Sincronización con TyreControl» en la ficha de la asistencia (panel).
 *
 * Por operación de ruedas: estado (Borrador, Pendiente de validar, Validada,
 * Pendiente de envío, Enviada, Confirmada, Conflicto, Error, Anulada), fecha
 * del último cambio, intentos, motivo del error, historial y las acciones que
 * permiten su estado y los permisos de quien mira (Recomprobar, Encolar y
 * Reintentar para el superadmin de TC, Resolver rectificación). El servidor
 * vuelve a comprobar cada permiso.
 *
 * Simulacro frente a escritura real: una operación SIMULADA (escrituras
 * apagadas) lleva etiqueta y color propios, borde discontinuo y la frase
 * «Simulacro: no se ha enviado nada a TyreControl». Enviada y Confirmada
 * llevan la marca «Escritura real».
 *
 * Rutas (server/tyrecontrol/operacionesRuedas/router.ts, `TC_RUEDAS_COLA=1`):
 *   GET  …/ruedas/sincronizacion · GET …/operaciones/:opId/historial
 *   POST …/operaciones/:opId/encolar · …/reintentar · …/recomprobar
 *   POST …/ruedas/rectificaciones/:rid/resolver
 * Si la de sincronización da 404 (cola apagada) o no hay operaciones, no se pinta.
 */
import { useCallback, useEffect, useState } from "react";

import { apiFetch } from "../../modules/apiFetch";
import { API_BASE, getAdminHeaders } from "../../modules/workshopApi";
import { ROTULO_TIPO } from "../../../shared/hojaRuedas";
import {
  FRASE_SIMULACRO, accionesSync, estadoVisible, eventoEnClaro, fechaHora, motivoEnClaro, todoSimulacro,
  ETIQUETA_ESTADO, TONO_ESTADO,
  type Accion, type ClaveEstado, type DatosSync, type EntradaHistorial, type OpSync, type Tono,
} from "./sincronizacionLogica";

const TONO: Record<Tono, string> = {
  slate: "border-slate-500 bg-slate-800 text-slate-200", amber: "border-amber-500/70 bg-amber-950/60 text-amber-100",
  cyan: "border-cyan-500/70 bg-cyan-950/60 text-cyan-100", sky: "border-sky-500/70 bg-sky-950/60 text-sky-100",
  violet: "border-dashed border-violet-400/80 bg-violet-950/60 text-violet-100", emerald: "border-emerald-500/70 bg-emerald-950/60 text-emerald-100",
  rose: "border-rose-500/70 bg-rose-950/60 text-rose-100", orange: "border-orange-500/70 bg-orange-950/60 text-orange-100",
};

type Llamada = { ok: boolean; status: number; body: Record<string, unknown> };

async function llamar(ruta: string, init: { method?: string; body?: unknown } = {}): Promise<Llamada> {
  try {
    const r = await apiFetch(`${API_BASE}${ruta}`, {
      method: init.method ?? "GET",
      headers: getAdminHeaders(init.body !== undefined ? { "Content-Type": "application/json" } : undefined),
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    return { ok: r.ok, status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
  } catch {
    return { ok: false, status: 0, body: { error: "sin_conexion" } };
  }
}

export function ChipSync({ op }: { op: Pick<OpSync, "estado" | "estadoSync" | "syncDetalle"> }) {
  const e = estadoVisible(op);
  return (
    <span data-estado={e.clave} className={`inline-flex h-5 items-center whitespace-nowrap rounded-full border px-2 text-[11px] font-bold ${TONO[e.tono]} ${e.tachado ? "line-through" : ""}`}>
      {e.escritura === "simulacro" ? "◌ " : ""}{e.texto}
    </span>
  );
}

/** Lo que se ve, sin red: se prueba con `renderToStaticMarkup`. */
export function PanelSincronizacion({ datos, historiales = {}, ocupada = null, error = null, onAccion, onHistorial }: {
  datos: DatosSync;
  historiales?: Record<number, EntradaHistorial[] | "cargando" | "error">;
  ocupada?: number | null;
  error?: { id: number; texto: string } | null;
  onAccion?: (op: OpSync, accion: Accion, extra?: { rectificacionId?: number; decision?: string; nota?: string }) => void;
  onHistorial?: (op: OpSync) => void;
}) {
  const [resolviendo, setResolviendo] = useState<{ opId: number; rid: number; decision: "RESUELTA" | "DESCARTADA"; nota: string } | null>(null);
  const simulacroGlobal = todoSimulacro(datos.escrituras);
  const activos = Object.entries(datos.escrituras ?? {}).filter(([, v]) => v).map(([t]) => ROTULO_TIPO[t as keyof typeof ROTULO_TIPO] ?? t);
  const cuenta = new Map<ClaveEstado, number>();
  for (const op of datos.operaciones) {
    const k = estadoVisible(op).clave;
    cuenta.set(k, (cuenta.get(k) ?? 0) + 1);
  }
  const boton = "min-h-[36px] rounded-md border px-2.5 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <section className="min-w-0 max-w-full overflow-x-clip rounded-xl border border-cyan-500/30 bg-slate-900/60 p-3 text-sm text-slate-100" aria-label="Sincronización con TyreControl">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 className="font-black text-cyan-200">🔄 Sincronización con TyreControl</h4>
        <span className="text-xs text-slate-400">
          {datos.operaciones.length} {datos.operaciones.length === 1 ? "operación" : "operaciones"}
          {datos.rectificacionesPendientes ? ` · ${datos.rectificacionesPendientes} por rectificar` : ""}
        </span>
      </div>

      {simulacroGlobal ? (
        <p data-modo="simulacro" className="mb-3 rounded-lg border-2 border-dashed border-violet-400/80 bg-violet-950/50 px-3 py-2 text-xs text-violet-100">
          <b className="mr-1 rounded bg-violet-400 px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wide text-slate-950">Simulacro</b>
          Escrituras apagadas. {FRASE_SIMULACRO} Lo validado queda como «Simulada» y no sale solo cuando se enciendan.
        </p>
      ) : (
        <p data-modo="real" className="mb-3 rounded-lg border border-emerald-500/70 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-100">
          <b className="mr-1 rounded bg-emerald-400 px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wide text-slate-950">Escritura real</b>
          Lo validado se envía de verdad a TyreControl para: {activos.join(", ")}.
        </p>
      )}

      {cuenta.size > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5" aria-label="Resumen por estado">
          {(Object.keys(ETIQUETA_ESTADO) as ClaveEstado[]).filter((k) => cuenta.has(k)).map((k) => (
            <span key={k} className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-bold ${TONO[TONO_ESTADO[k]]}`}>
              {ETIQUETA_ESTADO[k]} <span className="font-black">{cuenta.get(k)}</span>
            </span>
          ))}
        </div>
      )}

      <ul className="divide-y divide-slate-800 rounded-lg border border-slate-700 bg-slate-950/60">
        {datos.operaciones.map((op) => {
          const e = estadoVisible(op);
          const motivo = motivoEnClaro(op);
          const acciones = accionesSync(op, datos.permisos, datos.rectificaciones);
          const hist = historiales[op.id];
          return (
            <li key={op.id} data-op={op.id} className={`min-w-0 px-3 py-2 ${e.clave === "ANULADA" || e.clave === "RECHAZADA" ? "opacity-60" : ""} ${
              e.escritura === "simulacro" ? "border-l-4 border-dashed border-l-violet-400" : e.escritura === "real" ? "border-l-4 border-l-emerald-400" : ""}`}>
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-mono text-xs font-black text-cyan-100">{op.codigoPosicion}</span>
                <span className="text-xs text-slate-300">{op.rol === "tractora" ? "Tractora" : "Remolque"} · {ROTULO_TIPO[op.tipo] ?? op.tipo}</span>
                <ChipSync op={op} />
                {e.escritura === "real" && (
                  <span className="rounded bg-emerald-400 px-1.5 text-[10px] font-black uppercase text-slate-950">Escritura real</span>
                )}
                <span className="ml-auto text-[11px] text-slate-500">nº {op.id}</span>
              </div>
              {e.escritura === "simulacro" && (
                <p className="mt-1 text-[11px] font-bold text-violet-200">{FRASE_SIMULACRO}</p>
              )}
              <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
                <dt>Último cambio</dt><dd className="text-slate-200">{fechaHora(op.updatedAtMs ?? op.ultimoEvento?.momentoMs)}</dd>
                <dt>Intentos</dt><dd className="text-slate-200">{op.intentos ?? (op.estadoSync && e.escritura !== "simulacro" ? 0 : "—")}</dd>
                {op.enviadoAtMs != null && <><dt>Enviada</dt><dd className="text-slate-200">{fechaHora(op.enviadoAtMs)}</dd></>}
                {op.confirmadoAtMs != null && <><dt>Confirmada</dt><dd className="text-slate-200">{fechaHora(op.confirmadoAtMs)}</dd></>}
                {op.ultimoEvento && <><dt>Último evento</dt><dd className="break-words text-slate-200">{eventoEnClaro(op.ultimoEvento.evento)}</dd></>}
              </dl>
              {motivo && (
                <p data-motivo className="mt-1 break-words rounded-md border border-orange-500/60 bg-orange-950/40 px-2 py-1 text-[11px] text-orange-100">Motivo: {motivo}</p>
              )}
              {op.requiereRectificacion && (
                <p className="mt-1 rounded-md border border-rose-500/60 bg-rose-950/40 px-2 py-1 text-[11px] text-rose-100">Ya aplicada en TC y el vehículo cambió: requiere rectificación.</p>
              )}
              {error?.id === op.id && <p role="alert" className="mt-1 rounded-md border border-rose-500/70 bg-rose-950/60 px-2 py-1 text-[11px] text-rose-100">{error.texto}</p>}

              {resolviendo?.opId === op.id ? (
                <div className="mt-2 space-y-2 rounded-md border border-slate-700 p-2">
                  <div className="flex gap-1.5">
                    {(["RESUELTA", "DESCARTADA"] as const).map((d) => (
                      <button key={d} type="button" aria-pressed={resolviendo.decision === d} onClick={() => setResolviendo({ ...resolviendo, decision: d })}
                        className={`${boton} flex-1 ${resolviendo.decision === d ? "border-cyan-400 bg-cyan-500/20 text-cyan-100" : "border-slate-600 text-slate-300"}`}>
                        {d === "RESUELTA" ? "Resuelta en TC" : "Descartar"}
                      </button>
                    ))}
                  </div>
                  <input value={resolviendo.nota} onChange={(ev) => setResolviendo({ ...resolviendo, nota: ev.target.value })} placeholder="Nota (obligatoria)" aria-label="Nota de la rectificación"
                    className="min-h-[36px] w-full min-w-0 rounded-md border border-slate-600 bg-slate-900 px-2 text-xs text-slate-100" />
                  <div className="flex gap-1.5">
                    <button type="button" disabled={!resolviendo.nota.trim() || ocupada === op.id}
                      onClick={() => { onAccion?.(op, "resolver", { rectificacionId: resolviendo.rid, decision: resolviendo.decision, nota: resolviendo.nota.trim() }); setResolviendo(null); }}
                      className={`${boton} border-cyan-500 bg-cyan-950 text-cyan-100`}>Guardar</button>
                    <button type="button" onClick={() => setResolviendo(null)} className={`${boton} border-slate-600 text-slate-300`}>Cancelar</button>
                  </div>
                </div>
              ) : (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {acciones.map((a) => (
                    <button key={`${a.accion}-${a.rectificacionId ?? ""}`} type="button" disabled={!a.habilitada || ocupada === op.id} title={a.motivo}
                      onClick={() => (a.accion === "resolver"
                        ? setResolviendo({ opId: op.id, rid: a.rectificacionId!, decision: "RESUELTA", nota: "" })
                        : onAccion?.(op, a.accion))}
                      className={`${boton} ${a.accion === "reintentar" || a.accion === "encolar" ? "border-cyan-500 bg-cyan-950 text-cyan-100" : a.accion === "resolver" ? "border-rose-400 bg-rose-950 text-rose-100" : "border-slate-500 bg-slate-800 text-slate-100"}`}>
                      {a.texto}
                    </button>
                  ))}
                  <button type="button" onClick={() => onHistorial?.(op)} aria-expanded={Array.isArray(hist)} className={`${boton} border-slate-600 text-slate-300`}>
                    {Array.isArray(hist) ? "Ocultar historial" : hist === "cargando" ? "Cargando…" : "Historial"}
                  </button>
                </div>
              )}
              {acciones.some((a) => !a.habilitada && a.motivo) && (
                <p className="mt-1 text-[11px] text-slate-400">{acciones.find((a) => !a.habilitada && a.motivo)!.motivo}.</p>
              )}

              {hist === "error" && <p className="mt-1 text-[11px] text-rose-200">No se ha podido cargar el historial.</p>}
              {Array.isArray(hist) && (
                <ol className="mt-2 space-y-1 border-l border-slate-700 pl-3 text-[11px]" aria-label={`Historial de la operación ${op.id}`}>
                  {hist.length === 0 && <li className="text-slate-400">Sin eventos.</li>}
                  {hist.map((x, i) => (
                    <li key={i} className="min-w-0 break-words text-slate-300">
                      <span className="text-slate-500">{fechaHora(x.momentoMs)}</span> · <b className="text-slate-100">{eventoEnClaro(x.evento)}</b>
                      {x.quien ? <span className="text-slate-400"> · {x.quien}</span> : null}
                      {(x.estadoSyncAntes || x.estadoSyncDespues) && x.estadoSyncAntes !== x.estadoSyncDespues && (
                        <span className="text-slate-400"> · {x.estadoSyncAntes ?? "—"} → {x.estadoSyncDespues ?? "—"}</span>
                      )}
                      {x.intento != null && <span className="text-slate-400"> · intento {x.intento}</span>}
                    </li>
                  ))}
                </ol>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const ERRORES: Record<string, string> = {
  sin_permiso: "No tienes permiso para esta acción (solo superadmin de TyreControl).",
  no_reintentable: "Ya no está en error: recarga la ficha.",
  escrituras_apagadas: "Escrituras apagadas: se queda en simulacro.",
  ya_en_cola: "Ya estaba en la cola.",
  version_obsoleta: "Otra persona la cambió: recarga la ficha.",
};
const textoError = (r: Llamada) => {
  const c = String(r.body.motivo ?? r.body.error ?? "");
  return ERRORES[c] ?? (r.status === 0 ? "Sin conexión." : c ? `No se ha podido: ${c.replace(/_/g, " ")}.` : "No se ha podido completar.");
};

export default function SincronizacionRuedas({ assistanceId }: { assistanceId: number }) {
  const [carga, setCarga] = useState<{ id: number; datos: DatosSync | null } | null>(null);
  const [historiales, setHistoriales] = useState<Record<number, EntradaHistorial[] | "cargando" | "error">>({});
  const [ocupada, setOcupada] = useState<number | null>(null);
  const [error, setError] = useState<{ id: number; texto: string } | null>(null);
  const base = `/api/tyrecontrol/asistencias/${assistanceId}/ruedas`;

  const recargar = useCallback(async () => {
    const r = await llamar(`${base}/sincronizacion`);
    setCarga({ id: assistanceId, datos: r.ok ? (r.body as unknown as DatosSync) : null });
  }, [assistanceId, base]);
  useEffect(() => { setHistoriales({}); setError(null); void recargar(); }, [recargar]);

  const datos = carga?.id === assistanceId ? carga.datos : null;
  if (!datos || datos.fueraDePiloto || !datos.operaciones?.length) return null;

  async function accion(op: OpSync, a: Accion, extra: { rectificacionId?: number; decision?: string; nota?: string } = {}) {
    setOcupada(op.id); setError(null);
    let r: Llamada;
    if (a === "recomprobar") {
      // La versión la tiene la operación: se lee antes (no viene en el resumen).
      const leida = await llamar(`${base}/operaciones/${op.id}`);
      const version = (leida.body.operacion as { version?: number } | undefined)?.version;
      r = leida.ok ? await llamar(`${base}/operaciones/${op.id}/recomprobar`, { method: "POST", body: { version } }) : leida;
    } else if (a === "resolver") {
      r = await llamar(`${base}/rectificaciones/${extra.rectificacionId}/resolver`, { method: "POST", body: { decision: extra.decision, nota: extra.nota } });
    } else {
      r = await llamar(`${base}/operaciones/${op.id}/${a}`, { method: "POST" });
    }
    setOcupada(null);
    if (!r.ok || r.body.encolada === false || r.body.ok === false) setError({ id: op.id, texto: textoError(r) });
    setHistoriales((h) => { const { [op.id]: _quitado, ...resto } = h; return resto; });
    await recargar();
  }

  async function historial(op: OpSync) {
    if (Array.isArray(historiales[op.id])) {
      setHistoriales((h) => { const { [op.id]: _quitado, ...resto } = h; return resto; });
      return;
    }
    setHistoriales((h) => ({ ...h, [op.id]: "cargando" }));
    const r = await llamar(`${base}/operaciones/${op.id}/historial`);
    setHistoriales((h) => ({ ...h, [op.id]: r.ok ? ((r.body.historial as EntradaHistorial[]) ?? []) : "error" }));
  }

  return (
    <PanelSincronizacion datos={datos} historiales={historiales} ocupada={ocupada} error={error}
      onAccion={(op, a, extra) => void accion(op, a, extra)} onHistorial={(op) => void historial(op)} />
  );
}
