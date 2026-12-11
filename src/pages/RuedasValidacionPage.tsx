/**
 * F2-5 · Bandeja «Ruedas por validar» (diseño §7.5): las operaciones de
 * neumáticos que quien mira PUEDE validar, con su detalle (rueda en el plano,
 * lo que TC tenía montado frente a lo medido, fotos por URL firmada, avisos e
 * historial) y los botones Validar / Rechazar / Revalidar.
 *
 * Lo que se ve lo decide el servidor (routerValidacion.ts): permiso de
 * validador, ámbito de la asistencia y permiso en TC. Con la llave apagada la
 * ruta no existe y la página lo dice; el menú ni siquiera enseña el enlace.
 *
 * Validar no envía nada a TyreControl: deja la operación validada para la cola.
 */
import { useEffect, useState } from "react";

import AssistSidebar from "../components/AssistSidebar";
import { decorarCaja } from "../components/tyrecontrol/CajaRueda";
import { PlanoTc } from "../components/tyrecontrol/PlanoTc";
import { formatoMm, type RuedaPanel } from "../components/tyrecontrol/ruedasLogica";
import {
  antiguedad, chipEstado, codigoLegible, FILTROS, filasDatos, LETRA_TIPO, mensajeRespuesta, MOTIVO_FACTURACION,
  ROTULO_FACTURACION, ROTULO_FOTO, ROTULO_ROL, ROTULO_TIPO, rotuloAccion, textoBloqueo,
  type Aviso, type Bloqueo, type FiltroBandeja, type OperacionTc,
} from "../components/tyrecontrol/validacionLogica";
import { apiFetch } from "../modules/apiFetch";
import { API_BASE, getAdminHeaders } from "../modules/workshopApi";

type Fotos = { obligatorias: string[]; presentes: string[]; faltan: string[] };
type FilaBandeja = { operacion: OperacionTc; asistencia: { id: number; cliente: string | null; matricula: string | null; tecnico: string | null }; fotos: Fotos };
type Bandeja = {
  estado: FiltroBandeja; pagina: number; porPagina: number; total: number;
  contadores: { PENDIENTE_VALIDAR: number; CONFLICTO: number }; data: FilaBandeja[];
};
type Evidencia = { id: number; kind: string; capturadaAtMs: number | null; createdAtMs: number; subidoPor: string };
type Paso = { accion: string; porQuien: string | null; atMs: number; detalle: Record<string, unknown> };
type Facturacion = { estado: string | null; politica: string; facturable: boolean; motivo: string };
type Detalle = {
  operacion: OperacionTc; asistencia: FilaBandeja["asistencia"]; bloqueos: Bloqueo[]; fotos: Fotos;
  evidencias: Evidencia[]; historial: Paso[]; facturacion: Facturacion;
};
type Plano = { configuracion: string | null; posiciones: RuedaPanel[] };

const POR_PAGINA = 25;
const fechaHora = (ms: number) =>
  new Date(ms).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const json = { "Content-Type": "application/json" };

export default function RuedasValidacionPage() {
  const [filtro, setFiltro] = useState<FiltroBandeja>("PENDIENTE_VALIDAR");
  const [pagina, setPagina] = useState(1);
  const [bandeja, setBandeja] = useState<Bandeja | null>(null);
  const [problema, setProblema] = useState<"" | "apagada" | "sin_permiso" | "error">("");
  const [abierta, setAbierta] = useState<{ assistanceId: number; id: number } | null>(() => {
    const m = /^(\d+):(\d+)$/.exec(new URLSearchParams(window.location.search).get("op") ?? "");
    return m ? { assistanceId: Number(m[1]), id: Number(m[2]) } : null;
  });
  const [recarga, setRecarga] = useState(0);

  useEffect(() => {
    let vivo = true;
    const q = new URLSearchParams({ estado: filtro, pagina: String(pagina), porPagina: String(POR_PAGINA) });
    apiFetch(`${API_BASE}/api/tyrecontrol/ruedas/bandeja?${q}`, { headers: getAdminHeaders() })
      .then(async (r) => {
        if (!vivo) return;
        if (r.status === 404) { setProblema("apagada"); setBandeja(null); return; }
        if (r.status === 403) { setProblema("sin_permiso"); setBandeja(null); return; }
        if (!r.ok) throw new Error(String(r.status));
        setProblema(""); setBandeja((await r.json()) as Bandeja);
      })
      .catch(() => { if (vivo) setProblema("error"); });
    return () => { vivo = false; };
  }, [filtro, pagina, recarga]);

  const abrir = (f: FilaBandeja | null) => {
    const sel = f ? { assistanceId: f.asistencia.id, id: f.operacion.id } : null;
    setAbierta(sel);
    const u = new URL(window.location.href);
    if (sel) u.searchParams.set("op", `${sel.assistanceId}:${sel.id}`); else u.searchParams.delete("op");
    window.history.replaceState(null, "", u);
  };
  const paginas = Math.max(1, Math.ceil((bandeja?.total ?? 0) / POR_PAGINA));

  return (
    <div className="flex min-h-screen bg-slate-950 text-slate-100">
      <AssistSidebar active="ruedas" />
      <main className="min-w-0 flex-1 p-4 pt-16 md:pt-4">
        <header className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="text-lg font-black">🛞 Ruedas por validar</h1>
          {bandeja && (
            <div className="flex gap-2 text-xs">
              <span className="rounded-full border border-amber-400/50 bg-amber-500/10 px-2 py-0.5 font-bold text-amber-200">{bandeja.contadores.PENDIENTE_VALIDAR} por validar</span>
              {bandeja.contadores.CONFLICTO > 0 && (
                <span className="rounded-full border border-rose-400/50 bg-rose-500/10 px-2 py-0.5 font-bold text-rose-200">{bandeja.contadores.CONFLICTO} en conflicto</span>
              )}
            </div>
          )}
        </header>
        <p className="mb-3 max-w-3xl text-xs text-slate-400">
          Validar deja la operación lista para TyreControl; ahora no se envía nada. Antes de validar se vuelve a comprobar en
          TyreControl que en esa rueda sigue el mismo neumático.
        </p>

        {problema === "apagada" && <Caja tono="info">La validación de ruedas de TyreControl no está activada.</Caja>}
        {problema === "sin_permiso" && <Caja tono="info">Necesitas el permiso «Validador de neumáticos». Lo asigna un administrador en Talleres → Usuarios del panel.</Caja>}
        {problema === "error" && <Caja tono="error">No se ha podido cargar la bandeja. Prueba de nuevo en un momento.</Caja>}

        {!problema && (
          <>
            <div role="tablist" className="mb-3 grid grid-cols-2 gap-1 rounded-lg bg-slate-900 p-1 sm:inline-grid sm:grid-cols-4">
              {FILTROS.map((f) => (
                <button key={f.id} type="button" role="tab" aria-selected={filtro === f.id}
                  onClick={() => { setFiltro(f.id); setPagina(1); }}
                  className={`min-h-[40px] rounded-md px-3 text-sm font-bold ${filtro === f.id ? "bg-slate-700 text-white" : "text-slate-400 hover:bg-slate-800"}`}>
                  {f.texto}
                </button>
              ))}
            </div>

            {!bandeja ? <p className="text-sm text-slate-500">Cargando…</p>
              : !bandeja.data.length ? <Caja tono="info">No hay operaciones en esta bandeja.</Caja>
              : (
                <>
                  <ListaEscritorio filas={bandeja.data} abierta={abierta?.id ?? null} onAbrir={abrir} />
                  <ListaMovil filas={bandeja.data} onAbrir={abrir} />
                  {paginas > 1 && (
                    <div className="mt-3 flex items-center gap-2 text-sm">
                      <button type="button" disabled={pagina <= 1} onClick={() => setPagina(pagina - 1)} className="rounded-lg border border-slate-700 px-3 py-1.5 disabled:opacity-40">Anterior</button>
                      <span className="text-slate-400">Página {pagina} de {paginas} · {bandeja.total} operaciones</span>
                      <button type="button" disabled={pagina >= paginas} onClick={() => setPagina(pagina + 1)} className="rounded-lg border border-slate-700 px-3 py-1.5 disabled:opacity-40">Siguiente</button>
                    </div>
                  )}
                </>
              )}
          </>
        )}
      </main>

      {abierta && (
        <DetalleOperacion
          key={`${abierta.assistanceId}:${abierta.id}`}
          assistanceId={abierta.assistanceId} opId={abierta.id}
          onCerrar={() => abrir(null)} onCambio={() => setRecarga((x) => x + 1)}
        />
      )}
    </div>
  );
}

function Caja({ tono, children }: { tono: "info" | "error"; children: React.ReactNode }) {
  return (
    <div className={`mb-3 rounded-xl border p-3 text-sm ${tono === "error" ? "border-rose-500/40 bg-rose-500/10 text-rose-200" : "border-slate-700 bg-slate-900 text-slate-300"}`}>
      {children}
    </div>
  );
}

function Chip({ op }: { op: Pick<OperacionTc, "estado" | "estadoSync" | "aviso"> }) {
  const c = chipEstado(op);
  return <span className={`inline-flex h-5 items-center whitespace-nowrap rounded-full border px-2 text-[11px] font-bold ${c.clase}`}>{c.texto}</span>;
}

function FotosNm({ f }: { f: Fotos }) {
  const n = f.obligatorias.length - f.faltan.length;
  return (
    <span className={`whitespace-nowrap font-bold ${f.faltan.length ? "text-rose-300" : "text-emerald-300"}`} title={f.faltan.length ? `Faltan: ${f.faltan.map((k) => ROTULO_FOTO[k] ?? k).join(", ")}` : "Fotos completas"}>
      📷 {n}/{f.obligatorias.length}
    </span>
  );
}

function ListaEscritorio({ filas, abierta, onAbrir }: { filas: FilaBandeja[]; abierta: number | null; onAbrir: (f: FilaBandeja) => void }) {
  return (
    <div className="hidden overflow-x-auto rounded-xl border border-slate-800 md:block">
      <table className="w-full text-left text-sm">
        <thead className="bg-slate-900 text-[11px] uppercase tracking-wide text-slate-400">
          <tr>
            {["Asistencia", "Cliente", "Técnico", "Vehículo", "Rueda", "Operación", "Fotos", "Antigüedad", "Estado"].map((h) => (
              <th key={h} className="px-3 py-2 font-bold">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800">
          {filas.map((f) => {
            const o = f.operacion;
            return (
              <tr key={o.id} onClick={() => onAbrir(f)}
                className={`cursor-pointer hover:bg-slate-900 ${abierta === o.id ? "bg-cyan-950/40" : ""}`}>
                <td className="px-3 py-2 font-mono text-xs text-slate-300">#{f.asistencia.id}</td>
                <td className="max-w-[180px] truncate px-3 py-2">{f.asistencia.cliente ?? "—"}</td>
                <td className="max-w-[140px] truncate px-3 py-2 text-slate-300">{f.asistencia.tecnico ?? "—"}</td>
                <td className="whitespace-nowrap px-3 py-2"><span className="text-slate-400">{ROTULO_ROL[o.rol]}</span> <span className="font-mono">{f.asistencia.matricula ?? ""}</span></td>
                <td className="whitespace-nowrap px-3 py-2 font-bold text-cyan-100">{codigoLegible(o.codigoPosicion)}</td>
                <td className="whitespace-nowrap px-3 py-2">{ROTULO_TIPO[o.tipo]}</td>
                <td className="px-3 py-2"><FotosNm f={f.fotos} /></td>
                <td className="whitespace-nowrap px-3 py-2 text-slate-400">{antiguedad(o.enviadoValidarAtMs ?? o.updatedAtMs)}</td>
                <td className="px-3 py-2"><Chip op={o} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ListaMovil({ filas, onAbrir }: { filas: FilaBandeja[]; onAbrir: (f: FilaBandeja) => void }) {
  return (
    <ul className="space-y-2 md:hidden">
      {filas.map((f) => {
        const o = f.operacion;
        return (
          <li key={o.id}>
            <button type="button" onClick={() => onAbrir(f)} className="w-full rounded-xl border border-slate-800 bg-slate-900 p-3 text-left active:bg-slate-800">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-black text-cyan-100">{codigoLegible(o.codigoPosicion)} · {ROTULO_TIPO[o.tipo]}</div>
                  <div className="truncate text-xs text-slate-400">{ROTULO_ROL[o.rol]} <span className="font-mono">{f.asistencia.matricula ?? ""}</span> · #{f.asistencia.id}</div>
                </div>
                <Chip op={o} />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-300">
                <span className="truncate">{f.asistencia.cliente ?? "—"}</span>
                {f.asistencia.tecnico && <span className="text-slate-400">{f.asistencia.tecnico}</span>}
                <FotosNm f={f.fotos} />
                <span className="text-slate-500">{antiguedad(o.enviadoValidarAtMs ?? o.updatedAtMs)}</span>
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/* ── Detalle ─────────────────────────────────────────────────────────────── */

function DetalleOperacion({ assistanceId, opId, onCerrar, onCambio }: {
  assistanceId: number; opId: number; onCerrar: () => void; onCambio: () => void;
}) {
  const [d, setD] = useState<Detalle | null>(null);
  const [fallo, setFallo] = useState("");
  const [plano, setPlano] = useState<Plano | null | "sin">(null);
  const [aviso, setAviso] = useState<Aviso | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [rechazando, setRechazando] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [recarga, setRecarga] = useState(0);
  const base = `${API_BASE}/api/tyrecontrol/asistencias/${assistanceId}`;

  useEffect(() => {
    let vivo = true;
    apiFetch(`${base}/ruedas/operaciones/${opId}/validacion`, { headers: getAdminHeaders() })
      .then(async (r) => {
        if (!vivo) return;
        if (!r.ok) { setFallo(mensajeRespuesta(r.status, await r.json().catch(() => null), "validar").titulo); return; }
        setFallo(""); setD((await r.json()) as Detalle);
      })
      .catch(() => { if (vivo) setFallo("No se ha podido cargar la operación."); });
    return () => { vivo = false; };
  }, [base, opId, recarga]);

  const rol = d?.operacion.rol;
  useEffect(() => {
    if (!rol) return;
    let vivo = true;
    apiFetch(`${base}/ruedas`, { headers: getAdminHeaders() })
      .then(async (r) => (r.ok ? await r.json() : null))
      .catch(() => null)
      .then((x) => {
        if (!vivo) return;
        const v = x?.vehiculos?.find((y: { rol: string }) => y.rol === rol);
        setPlano(v?.plano ? { configuracion: v.plano.configuracion, posiciones: v.plano.posiciones } : "sin");
      });
    return () => { vivo = false; };
  }, [base, rol]);

  async function accion(nombre: "validar" | "rechazar" | "revalidar") {
    if (!d) return;
    setOcupado(true); setAviso(null);
    try {
      const r = await apiFetch(`${base}/ruedas/operaciones/${opId}/${nombre}`, {
        method: "POST", headers: getAdminHeaders(json),
        body: JSON.stringify({ version: d.operacion.version, ...(nombre === "rechazar" ? { motivo } : {}) }),
      });
      const body = await r.json().catch(() => null);
      setAviso(mensajeRespuesta(r.status, body, nombre));
      if (r.ok || r.status === 409) { setRechazando(false); setMotivo(""); onCambio(); setRecarga((x) => x + 1); }
    } catch {
      setAviso({ tono: "error", titulo: "No se ha podido completar la operación." });
    } finally { setOcupado(false); }
  }

  const o = d?.operacion;
  const enConflicto = o?.estado === "VALIDADA" && o.estadoSync === "CONFLICTO";
  const rueda = plano && plano !== "sin" ? plano.posiciones.find((p) => p.codigo === o?.codigoPosicion) ?? null : null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onCerrar}>
      <aside role="dialog" aria-label="Detalle de la operación" onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full flex-col bg-slate-900 text-slate-100 shadow-2xl md:w-[480px] md:border-l md:border-slate-700">
        <div className="flex items-start gap-2 border-b border-slate-800 p-3">
          <div className="min-w-0 flex-1">
            {o ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-md bg-cyan-500/20 text-xs font-black text-cyan-200">{LETRA_TIPO[o.tipo]}</span>
                  <h2 className="text-base font-black">{codigoLegible(o.codigoPosicion)} · {ROTULO_TIPO[o.tipo]}</h2>
                  <Chip op={o} />
                </div>
                <p className="mt-0.5 truncate text-xs text-slate-400">
                  {ROTULO_ROL[o.rol]} <span className="font-mono">{d.asistencia.matricula ?? ""}</span> · Asistencia #{assistanceId}
                  {d.asistencia.cliente ? ` · ${d.asistencia.cliente}` : ""}
                </p>
              </>
            ) : <h2 className="text-base font-black">Operación</h2>}
          </div>
          <button type="button" onClick={onCerrar} aria-label="Cerrar" className="min-h-[40px] min-w-[40px] rounded-lg border border-slate-700 text-lg font-black hover:bg-slate-800">✕</button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-3 text-sm">
          {aviso && <AvisoCaja a={aviso} />}
          {fallo && <Caja tono="error">{fallo}</Caja>}
          {!d && !fallo && <p className="text-slate-500">Cargando…</p>}
          {d && o && (
            <>
              {d.bloqueos.length > 0 && o.estado === "PENDIENTE_VALIDAR" && (
                <div className="rounded-lg border border-amber-500/50 bg-amber-950/40 p-3 text-xs text-amber-100">
                  <div className="mb-1 font-black">Todavía no se puede validar</div>
                  <ul className="list-disc space-y-0.5 pl-4">{d.bloqueos.map((b, i) => <li key={i}>{textoBloqueo(b)}</li>)}</ul>
                </div>
              )}
              {o.estado === "RECHAZADA" && o.motivoRechazo && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-100"><b>Motivo del rechazo:</b> {o.motivoRechazo}</div>
              )}
              {enConflicto && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-100">
                  Al preparar el envío, la rueda ya no era la validada. Revalidar vuelve a comprobarla en TyreControl: si sigue cambiada, la operación vuelve a revisión.
                </div>
              )}

              <Seccion titulo="Rueda en el plano">
                {plano === null ? <p className="text-xs text-slate-500">Cargando plano…</p>
                  : plano === "sin" || !plano.posiciones.length ? (
                    <p className="rounded-lg bg-slate-950 px-3 py-2 text-xs text-slate-400">Plano no disponible. Rueda <b className="text-cyan-100">{codigoLegible(o.codigoPosicion)}</b> del {ROTULO_ROL[o.rol].toLowerCase()}.</p>
                  ) : (
                    <div className="mx-auto max-w-[360px]">
                      <PlanoTc
                        posiciones={plano.posiciones} seleccion={[o.codigoPosicion]} modo="rejilla" maxWidth={360}
                        cajaRejilla={{ width: 70, minHeight: 60 }}
                        claseRejilla="flex flex-col items-center gap-1.5 rounded-lg bg-slate-950/70 p-2"
                        cabeceraRejilla={<div className="rounded border border-dashed border-slate-600 px-4 text-[10px] text-slate-400">{o.rol === "tractora" ? "cabina" : "enganche"}</div>}
                        centroEje={(eje) => <div className="flex flex-col items-center text-[10px] text-slate-500">E{eje}<span className="h-1 w-full rounded-full bg-slate-700" /></div>}
                        decorar={(p, on) => decorarCaja(p, on, true)}
                      />
                    </div>
                  )}
              </Seccion>

              <Seccion titulo="Montado según TyreControl · medido en carretera">
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg bg-slate-950 p-2">
                    <div className="mb-1 text-[10px] font-bold uppercase text-slate-500">TyreControl (al preparar)</div>
                    {o.saliente ? (
                      <>
                        <div className="font-bold">{[o.saliente.marca, o.saliente.modelo].filter(Boolean).join(" ") || "Neumático"}</div>
                        <div className="text-slate-400">{o.saliente.medida ?? ""}</div>
                        {o.saliente.dot && <div className="text-slate-400">DOT {o.saliente.dot}</div>}
                        {o.saliente.serie && <div className="text-slate-400">Serie {o.saliente.serie}</div>}
                        <div className="mt-1">TC {formatoMm(Number(o.saliente.profActualMm ?? NaN))}</div>
                        {o.saliente.profRevisionMm != null && <div className="text-slate-400">Revisión {formatoMm(Number(o.saliente.profRevisionMm))}</div>}
                      </>
                    ) : <div className="text-slate-500">Sin datos</div>}
                    {rueda && rueda.montajeActualId !== o.montajeEsperado && (
                      <div className="mt-1 rounded bg-rose-500/20 px-1 text-rose-200">Ahora hay otro montaje en TC</div>
                    )}
                  </div>
                  <div className="rounded-lg bg-slate-950 p-2">
                    <div className="mb-1 text-[10px] font-bold uppercase text-slate-500">Medido</div>
                    <div className="text-lg font-black">{formatoMm(o.profundidadMm)}</div>
                    {o.km && <div className="text-slate-400">{o.km.valor.toLocaleString("es-ES")} km ({o.km.origen === "foto_cuadro" ? "foto del cuadro" : "manual"})</div>}
                    <div className="mt-1 text-slate-500">Por {o.creadoPor} · {o.origen === "apk" ? "APK" : "panel"}</div>
                  </div>
                </div>
                {filasDatos(o.tipo, o.datos).length > 0 && (
                  <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
                    {filasDatos(o.tipo, o.datos).map(([k, v]) => (<div key={k} className="contents"><dt className="text-slate-500">{k}</dt><dd className="capitalize">{v}</dd></div>))}
                  </dl>
                )}
                {o.observaciones && <p className="mt-2 rounded bg-slate-950 p-2 text-xs text-slate-300">{o.observaciones}</p>}
              </Seccion>

              <Seccion titulo={`Fotos · ${d.fotos.obligatorias.length - d.fotos.faltan.length}/${d.fotos.obligatorias.length} obligatorias`}>
                <div className="mb-2 flex flex-wrap gap-1">
                  {d.fotos.obligatorias.map((k) => {
                    const hay = !d.fotos.faltan.includes(k);
                    return <span key={k} className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${hay ? "border-emerald-500/50 text-emerald-200" : "border-rose-500/60 bg-rose-500/10 text-rose-200"}`}>{hay ? "✓" : "✕"} {ROTULO_FOTO[k] ?? k}</span>;
                  })}
                </div>
                {d.evidencias.length ? (
                  <div className="grid grid-cols-3 gap-2">{d.evidencias.map((e) => <Foto key={e.id} base={base} e={e} />)}</div>
                ) : <p className="text-xs text-slate-500">Sin fotos.</p>}
              </Seccion>

              <Seccion titulo="Facturación (informativo)">
                <p className="text-xs">
                  <b>{d.facturacion.estado ? ROTULO_FACTURACION[d.facturacion.estado] ?? d.facturacion.estado : "Sin operaciones"}</b>
                  <span className="text-slate-400"> · {MOTIVO_FACTURACION[d.facturacion.motivo] ?? d.facturacion.motivo}</span>
                  {d.facturacion.politica === "requiere_confirmada" && <span className="text-slate-400"> La empresa exige confirmación de TC.</span>}
                </p>
              </Seccion>

              <Seccion titulo="Historial">
                <ol className="space-y-1 text-xs">
                  {d.historial.map((h, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="w-[86px] shrink-0 text-slate-500">{fechaHora(h.atMs)}</span>
                      <span className="min-w-0"><b>{rotuloAccion(h.accion)}</b>{h.porQuien ? <span className="text-slate-400"> · {h.porQuien}</span> : null}
                        {typeof h.detalle.motivo === "string" && <span className="text-slate-400"> · {String(h.detalle.motivo).replace(/_/g, " ")}</span>}</span>
                    </li>
                  ))}
                </ol>
              </Seccion>
            </>
          )}
        </div>

        {o && (o.estado === "PENDIENTE_VALIDAR" || enConflicto) && (
          <div className="border-t border-slate-800 bg-slate-900 p-3">
            {rechazando ? (
              <div className="space-y-2">
                <textarea value={motivo} onChange={(e) => setMotivo(e.target.value)} rows={2} maxLength={500} autoFocus
                  placeholder="Motivo del rechazo (obligatorio)" className="w-full rounded-lg border border-slate-600 bg-slate-950 p-2 text-sm" />
                <div className="flex gap-2">
                  <button type="button" onClick={() => setRechazando(false)} className="min-h-[44px] flex-1 rounded-lg border border-slate-600 font-bold">Cancelar</button>
                  <button type="button" disabled={ocupado || !motivo.trim()} onClick={() => void accion("rechazar")}
                    className="min-h-[44px] flex-1 rounded-lg bg-rose-600 font-black text-white disabled:opacity-40">Rechazar</button>
                </div>
              </div>
            ) : enConflicto ? (
              <button type="button" disabled={ocupado} onClick={() => void accion("revalidar")}
                className="min-h-[44px] w-full rounded-lg bg-emerald-600 font-black text-white disabled:opacity-40">Revalidar (comprobar de nuevo en TC)</button>
            ) : (
              <div className="flex gap-2">
                <button type="button" disabled={ocupado} onClick={() => setRechazando(true)}
                  className="min-h-[44px] flex-1 rounded-lg border border-rose-500/60 font-black text-rose-200 disabled:opacity-40">Rechazar</button>
                <button type="button" disabled={ocupado || d!.bloqueos.length > 0} onClick={() => void accion("validar")}
                  title={d!.bloqueos.length ? "Resuelve primero lo que falta" : undefined}
                  className="min-h-[44px] flex-[2] rounded-lg bg-emerald-600 font-black text-white disabled:opacity-40">Validar</button>
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}

function Seccion({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
      <h3 className="mb-2 text-[11px] font-black uppercase tracking-wide text-slate-400">{titulo}</h3>
      {children}
    </section>
  );
}

function AvisoCaja({ a }: { a: Aviso }) {
  const clase = a.tono === "ok" ? "border-emerald-500/50 bg-emerald-950/50 text-emerald-100"
    : a.tono === "conflicto" ? "border-amber-500/60 bg-amber-950/60 text-amber-100" : "border-rose-500/50 bg-rose-950/50 text-rose-100";
  return (
    <div role="status" className={`rounded-lg border p-3 text-sm ${clase}`}>
      <div className="font-black">{a.tono === "conflicto" ? "⚠ " : a.tono === "ok" ? "✓ " : ""}{a.titulo}</div>
      {a.detalle && <p className="mt-1 text-xs opacity-90">{a.detalle}</p>}
    </div>
  );
}

/** Miniatura con URL firmada de vida corta: se pide al pintarla y se abre en otra pestaña. */
function Foto({ base, e }: { base: string; e: Evidencia }) {
  const [url, setUrl] = useState<string | null | "error">(null);
  useEffect(() => {
    let vivo = true;
    apiFetch(`${base}/evidencias/${e.id}/url`, { headers: getAdminHeaders() })
      .then(async (r) => (r.ok ? ((await r.json()).url as string) : "error"))
      .catch(() => "error" as const)
      .then((u) => { if (vivo) setUrl(u); });
    return () => { vivo = false; };
  }, [base, e.id]);
  return (
    <figure className="overflow-hidden rounded-lg border border-slate-800 bg-slate-950">
      {url && url !== "error" ? (
        <a href={url} target="_blank" rel="noopener noreferrer"><img src={url} alt={ROTULO_FOTO[e.kind] ?? e.kind} className="aspect-square w-full object-cover" /></a>
      ) : <div className="flex aspect-square items-center justify-center text-[10px] text-slate-500">{url === "error" ? "Sin acceso" : "…"}</div>}
      <figcaption className="truncate px-1 py-0.5 text-[10px] text-slate-300">{ROTULO_FOTO[e.kind] ?? e.kind} · {fechaHora(e.capturadaAtMs ?? e.createdAtMs)}</figcaption>
    </figure>
  );
}
