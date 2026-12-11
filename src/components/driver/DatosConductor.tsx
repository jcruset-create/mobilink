/**
 * Mobilink Driver · el bloque «Datos del conductor» de la ficha.
 *
 * Lo usan las dos fichas —Assist y Central Pro— con el mismo componente: solo
 * cambia la ruta base, y cada ruta lleva la guarda y el ámbito de su producto
 * en el servidor.
 *
 *   · «Solicitar información al conductor»: teléfono, idioma, canal, datos a
 *     pedir (con atajos), mensaje opcional y vista previa del texto exacto.
 *   · Historial de solicitudes con su estado.
 *   · Revisión de lo recibido campo a campo: confirmado, aportado,
 *     discrepancia o sin respuesta. Lo que discrepa no se acepta solo.
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { apiFetch } from "../../modules/apiFetch";
import { API_BASE } from "../../modules/workshopApi";
import { DRIVER_UI } from "../../modules/driver/activo";
import {
  type Accion, CAMPOS, type Campo, decisionesParaEnviar, decisionInicial, ENVIO, ESTADO_SOLICITUD, ETIQUETA_CAMPO,
  type Fila, MARCA, PRESETS, presetDe,
} from "../../modules/driver/campos";

type Sistema = "assist" | "central";

const BASE: Record<Sistema, string> = {
  assist: "/api/driver/assist",
  central: "/api/connect/bo/driver",
};

const IDIOMAS = [
  ["es", "Español"], ["ca", "Català"], ["en", "English"], ["fr", "Français"], ["pt", "Português"],
  ["de", "Deutsch"], ["it", "Italiano"], ["ro", "Română"], ["pl", "Polski"], ["ar", "العربية"],
] as const;

type Solicitud = {
  id: number; estado: string; campos: Campo[]; canal: string; idioma: string; telefono: string;
  nombreContacto: string | null; mensaje: string | null; creadaPor: string | null; creadaAtMs: number;
  expiraAtMs: number; abiertaAtMs: number | null; respondidaAtMs: number | null; incorporadaAtMs: number | null;
  envio: { estado: string | null; error: string | null };
};

type Contexto = { referencia: string; firma: string; telefono: string | null; nombreContacto: string | null; cerrado: boolean; idiomasActivos: string[]; envioReal: boolean };

const hora = (ms: number | null) => ms ? new Date(ms).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";

/**
 * En Assist hay quien entra con el token de administrador del panel en vez de
 * con sesión: se manda también, igual que hace el resto de la vista.
 */
function llamar(url: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  try {
    const admin = localStorage.getItem("sea-admin-token");
    if (admin && url.includes("/api/driver/assist") && !headers.has("x-admin-token")) headers.set("x-admin-token", admin);
  } catch { /* sin almacenamiento */ }
  return apiFetch(url, { ...init, headers });
}

async function json<T>(res: Response): Promise<T> {
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j?.error?.message || `Error ${res.status}`);
  return j as T;
}

/* ── Solicitar ───────────────────────────────────────────────────────────── */

function ModalSolicitar(p: {
  base: string; expedienteId: number; ctx: Contexto; onClose: () => void;
  onCreada: (r: { enlace: string; envio: { estado: string; error?: string | null } }) => void;
}) {
  const [telefono, setTelefono] = useState(p.ctx.telefono ?? "");
  const [nombre, setNombre] = useState(p.ctx.nombreContacto ?? "");
  const [idioma, setIdioma] = useState("es");
  const [canal, setCanal] = useState<"whatsapp" | "sms" | "copiar">("whatsapp");
  const [campos, setCampos] = useState<Campo[]>(PRESETS[2].campos!);
  const [mensaje, setMensaje] = useState("");
  const [horas, setHoras] = useState(12);
  const [previa, setPrevia] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState("");
  const preset = presetDe(campos);

  useEffect(() => {
    const t = setTimeout(() => {
      llamar(`${API_BASE}${p.base}/expedientes/${p.expedienteId}/vista-previa`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idioma, mensaje, horas }),
      }).then((r) => json<{ texto: string }>(r)).then((r) => setPrevia(r.texto)).catch(() => setPrevia(""));
    }, 300);
    return () => clearTimeout(t);
  }, [idioma, mensaje, horas, p.base, p.expedienteId]);

  const conmutar = (c: Campo) => setCampos((prev) => prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]);

  const enviar = async () => {
    setEnviando(true); setError("");
    try {
      const r = await llamar(`${API_BASE}${p.base}/expedientes/${p.expedienteId}/solicitudes`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campos, telefono, nombreContacto: nombre, idioma, canal, mensaje, horas }),
      });
      p.onCreada(await json(r));
    } catch (e: any) {
      setError(e?.message || "No se ha podido crear la solicitud");
    } finally {
      setEnviando(false);
    }
  };

  const etiqueta = "text-xs font-bold uppercase tracking-wide text-slate-400";
  const input = "mt-1 w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-slate-100";

  return (
    <div className="fixed inset-0 z-[1200] flex items-start justify-center overflow-y-auto bg-black/70 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-3xl rounded-2xl border border-slate-700 bg-slate-900 p-5 text-slate-100 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-black">Solicitar información al conductor</h3>
            <p className="text-sm text-slate-400">{p.ctx.referencia} · el conductor recibe un enlace y solo ve lo que marques aquí.</p>
          </div>
          <button type="button" onClick={p.onClose} className="rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-800" aria-label="Cerrar">✕</button>
        </div>

        {!p.ctx.envioReal && (
          <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
            Modo simulación: no saldrá ningún WhatsApp ni SMS. Se crea el enlace y lo puedes copiar para probarlo.
          </div>
        )}

        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <label className="block"><span className={etiqueta}>Teléfono del conductor</span>
            <input className={input} value={telefono} onChange={(e) => setTelefono(e.target.value)} inputMode="tel" placeholder="+34 600 000 000" />
          </label>
          <label className="block"><span className={etiqueta}>Persona de contacto</span>
            <input className={input} value={nombre} onChange={(e) => setNombre(e.target.value)} maxLength={80} />
          </label>
          <label className="block"><span className={etiqueta}>Idioma del conductor</span>
            <select className={input} value={idioma} onChange={(e) => setIdioma(e.target.value)}>
              {/* Solo los idiomas con el portal traducido de verdad. */}
              {IDIOMAS.filter(([v]) => p.ctx.idiomasActivos.includes(v)).map(([v, n]) => (
                <option key={v} value={v}>{n}</option>
              ))}
            </select>
          </label>
          <div>
            <span className={etiqueta}>Canal</span>
            <div className="mt-1 flex gap-2">
              {([["whatsapp", "WhatsApp"], ["sms", "SMS"], ["copiar", "Solo copiar enlace"]] as const).map(([v, n]) => (
                <button key={v} type="button" onClick={() => setCanal(v)}
                  className={`flex-1 rounded-lg border px-2 py-2 text-sm font-bold ${canal === v ? "border-amber-400 bg-amber-400/15 text-amber-200" : "border-slate-600 bg-slate-800 text-slate-200"}`}>
                  {n}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-4">
          <span className={etiqueta}>Qué pedir</span>
          <div className="mt-1 flex flex-wrap gap-2">
            {PRESETS.map((pr) => (
              <button key={pr.id} type="button" onClick={() => pr.campos && setCampos(pr.campos)}
                className={`rounded-full border px-3 py-1.5 text-xs font-bold ${preset === pr.id ? "border-amber-400 bg-amber-400 text-slate-900" : "border-slate-600 bg-slate-800 text-slate-200"}`}>
                {pr.nombre}
              </button>
            ))}
          </div>
          <div className="mt-2 grid grid-cols-2 gap-1.5 md:grid-cols-3">
            {CAMPOS.map((c) => (
              <label key={c} className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/60 px-2 py-1.5 text-sm">
                <input type="checkbox" checked={campos.includes(c)} onChange={() => conmutar(c)} />
                {ETIQUETA_CAMPO[c]}
              </label>
            ))}
          </div>
        </div>

        <div className="mt-4 grid gap-3 md:grid-cols-[1fr_160px]">
          <label className="block"><span className={etiqueta}>Mensaje para el conductor (opcional)</span>
            <input className={input} value={mensaje} onChange={(e) => setMensaje(e.target.value)} maxLength={300} placeholder="Ej.: Hola Juan, soy Ana de la central…" />
          </label>
          <label className="block"><span className={etiqueta}>Caduca en</span>
            <select className={input} value={horas} onChange={(e) => setHoras(Number(e.target.value))}>
              {[2, 6, 12, 24, 48, 72].map((h) => <option key={h} value={h}>{h} horas</option>)}
            </select>
          </label>
        </div>

        <div className="mt-4">
          <span className={etiqueta}>Vista previa del mensaje</span>
          <pre className="mt-1 whitespace-pre-wrap rounded-lg border border-slate-700 bg-slate-950 p-3 text-sm text-slate-200">{previa || "…"}</pre>
          <p className="mt-1 text-xs text-slate-500">El enlace va oculto en la vista previa. El mensaje no lleva matrícula, dirección ni datos del cliente.</p>
        </div>

        {error && <div className="mt-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">{error}</div>}

        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={p.onClose} className="rounded-lg border border-slate-600 px-4 py-2 text-sm font-bold text-slate-200">Cancelar</button>
          <button type="button" disabled={enviando || !campos.length} onClick={() => void enviar()}
            className="rounded-lg bg-amber-400 px-4 py-2 text-sm font-black text-slate-900 disabled:opacity-50">
            {enviando ? "Creando…" : canal === "copiar" ? "Crear enlace" : `Enviar por ${canal === "sms" ? "SMS" : "WhatsApp"}`}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Revisar ─────────────────────────────────────────────────────────────── */

type Revision = {
  solicitud: Solicitud;
  referencia: string;
  respuesta: {
    recibidaAtMs: number; datos: any; decisiones: any[] | null; incorporadaPor: string | null; incorporadaAtMs: number | null;
    /** Veces que el conductor ha añadido datos; se devuelve al incorporar. */
    version?: number;
    complementos?: { campos: string[]; atMs: number }[];
  } | null;
  filas: Fila[];
  ubicacionActual: { lat: number | null; lng: number | null; direccion: string | null } | null;
  fotos: { id: number; mime: string }[];
  eventos: { tipo: string; actor: string | null; atMs: number }[];
};

function Foto({ url }: { url: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let vivo = true; let obj = "";
    llamar(url).then((r) => r.ok ? r.blob() : null).then((b) => {
      if (b && vivo) { obj = URL.createObjectURL(b); setSrc(obj); }
    }).catch(() => {});
    return () => { vivo = false; if (obj) URL.revokeObjectURL(obj); };
  }, [url]);
  return src
    ? <a href={src} target="_blank" rel="noreferrer"><img src={src} alt="Foto del conductor" className="h-28 w-full rounded-lg object-cover" /></a>
    : <div className="flex h-28 items-center justify-center rounded-lg bg-slate-800 text-xs text-slate-500">Cargando…</div>;
}

function ModalRevision(p: { base: string; solicitudId: number; onClose: () => void; onIncorporado: () => void }) {
  const [rev, setRev] = useState<Revision | null>(null);
  const [acciones, setAcciones] = useState<Partial<Record<Campo, Accion | null>>>({});
  const [valores, setValores] = useState<Partial<Record<Campo, string>>>({});
  const [error, setError] = useState("");
  const [guardando, setGuardando] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const r = await json<Revision>(await llamar(`${API_BASE}${p.base}/solicitudes/${p.solicitudId}/revision`));
      setRev(r);
      setAcciones(Object.fromEntries(r.filas.map((f) => [f.campo, decisionInicial(f)])));
      setValores({});
    } catch (e: any) {
      setError(e?.message || "No se ha podido cargar");
    }
  }, [p.base, p.solicitudId]);
  useEffect(() => { void cargar(); }, [cargar]);

  const incorporada = rev?.solicitud.estado === "incorporada";
  const decisiones = rev ? decisionesParaEnviar(rev.filas, acciones, valores) : null;
  const faltan = rev ? rev.filas.filter((f) => !acciones[f.campo]).length : 0;

  const incorporar = async () => {
    if (!decisiones) return;
    setGuardando(true); setError("");
    try {
      const r = await llamar(`${API_BASE}${p.base}/solicitudes/${p.solicitudId}/incorporar`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decisiones, version: rev?.respuesta?.version ?? 0 }),
      });
      if (r.status === 409) {
        const j = await r.json().catch(() => ({}));
        setError(j?.error?.message || "La asistencia ha cambiado. Se ha recargado la revisión.");
        await cargar();
        return;
      }
      setRev(await json<Revision>(r));
      p.onIncorporado();
    } catch (e: any) {
      setError(e?.message || "No se ha podido incorporar");
    } finally {
      setGuardando(false);
    }
  };

  const ub = rev?.respuesta?.datos?.ubicacion;

  return (
    <div className="fixed inset-0 z-[1200] flex items-start justify-center overflow-y-auto bg-black/70 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-4xl rounded-2xl border border-slate-700 bg-slate-900 p-5 text-slate-100 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-black">Lo que ha enviado el conductor</h3>
            <p className="text-sm text-slate-400">
              {rev ? `${rev.referencia} · solicitud #${rev.solicitud.id} · recibido ${hora(rev.respuesta?.recibidaAtMs ?? null)}` : "Cargando…"}
            </p>
            {(rev?.respuesta?.complementos ?? []).map((c, i) => (
              <p key={i} className="text-sm text-amber-300">
                El conductor añadió después ({hora(c.atMs)}): {c.campos.map((x) => ETIQUETA_CAMPO[x as Campo] ?? x).join(", ")}
              </p>
            ))}
          </div>
          <button type="button" onClick={p.onClose} className="rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-800" aria-label="Cerrar">✕</button>
        </div>

        {rev && !rev.respuesta && <p className="mt-4 text-sm text-slate-400">El conductor todavía no ha contestado.</p>}

        {rev?.respuesta && (
          <>
            <div className="mt-4 overflow-x-auto rounded-xl border border-slate-700">
              <table className="w-full text-sm">
                <thead className="bg-slate-800/70 text-left text-xs uppercase text-slate-400">
                  <tr><th className="px-3 py-2">Dato</th><th className="px-3 py-2">En la asistencia</th><th className="px-3 py-2">Dice el conductor</th><th className="px-3 py-2"></th><th className="px-3 py-2">Qué hacer</th></tr>
                </thead>
                <tbody>
                  {rev.filas.map((f) => {
                    const a = acciones[f.campo];
                    const m = MARCA[f.marca] ?? MARCA.pendiente;
                    const corregible = f.campo !== "ubicacion" && f.campo !== "fotos";
                    return (
                      <tr key={f.campo} className={`border-t border-slate-800 ${f.marca === "discrepancia" && !a ? "bg-red-500/5" : ""}`}>
                        <td className="px-3 py-2 font-bold">{ETIQUETA_CAMPO[f.campo]}</td>
                        <td className="px-3 py-2 text-slate-300">{f.tieneColumna ? (f.actual || <span className="text-slate-500">vacío</span>) : <span className="text-slate-500">va a las notas</span>}</td>
                        <td className="px-3 py-2 font-semibold text-amber-200">{f.aportado || <span className="text-slate-500">—</span>}</td>
                        <td className="px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${m.clase}`}>{m.texto}</span></td>
                        <td className="px-3 py-2">
                          {incorporada ? (
                            <span className="text-xs text-slate-400">{(rev.respuesta?.decisiones ?? []).find((d: any) => d.campo === f.campo)?.accion ?? "—"}</span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-1">
                              {(["aceptar", ...(corregible ? ["corregir"] : []), "descartar"] as Accion[]).map((op) => (
                                <button key={op} type="button" disabled={op === "aceptar" && f.marca === "pendiente"}
                                  onClick={() => setAcciones((x) => ({ ...x, [f.campo]: op }))}
                                  className={`rounded-md border px-2 py-1 text-xs font-bold disabled:opacity-30 ${a === op ? "border-amber-400 bg-amber-400/20 text-amber-200" : "border-slate-600 text-slate-300"}`}>
                                  {op === "aceptar" ? "Aceptar" : op === "corregir" ? "Corregir" : "Descartar"}
                                </button>
                              ))}
                              {a === "corregir" && (
                                <input className="w-36 rounded-md border border-slate-600 bg-slate-950 px-2 py-1 text-xs"
                                  value={valores[f.campo] ?? ""} onChange={(e) => setValores((v) => ({ ...v, [f.campo]: e.target.value }))} placeholder="Valor correcto" />
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {ub?.lat != null && (
              <p className="mt-3 text-sm">
                <a className="text-cyan-300 hover:underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${ub.lat},${ub.lng}`}>
                  Ver en Google Maps la ubicación del conductor ↗
                </a>
                {rev.ubicacionActual?.lat != null && (
                  <> · <a className="text-slate-400 hover:underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/dir/${rev.ubicacionActual.lat},${rev.ubicacionActual.lng}/${ub.lat},${ub.lng}`}>comparar con la de la asistencia ↗</a></>
                )}
              </p>
            )}

            {rev.fotos.length > 0 && (
              <div className="mt-3 grid grid-cols-3 gap-2 md:grid-cols-6">
                {rev.fotos.map((f) => <Foto key={f.id} url={`${API_BASE}${p.base}/solicitudes/${p.solicitudId}/fotos/${f.id}`} />)}
              </div>
            )}

            {incorporada ? (
              <p className="mt-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">
                Incorporada por {rev.respuesta.incorporadaPor ?? "—"} el {hora(rev.respuesta.incorporadaAtMs)}.
              </p>
            ) : (
              <p className="mt-3 text-xs text-slate-500">
                Nada se aplica hasta que pulses «Incorporar». Lo que discrepa de la asistencia hay que decidirlo a mano; lo que no tiene campo propio se añade a las notas.
              </p>
            )}
          </>
        )}

        {error && <div className="mt-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">{error}</div>}

        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={p.onClose} className="rounded-lg border border-slate-600 px-4 py-2 text-sm font-bold text-slate-200">Cerrar</button>
          {rev?.respuesta && !incorporada && (
            <button type="button" disabled={!decisiones || guardando} onClick={() => void incorporar()}
              title={faltan ? `Faltan ${faltan} decisiones` : undefined}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-black text-slate-900 disabled:opacity-40">
              {guardando ? "Incorporando…" : faltan ? `Decide ${faltan} dato(s) más` : "Incorporar a la asistencia"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── Bloque de la ficha ──────────────────────────────────────────────────── */

export default function DatosConductor(p: { sistema: Sistema; expedienteId: number; puedeOperar?: boolean; onIncorporado?: () => void }) {
  const base = BASE[p.sistema];
  const [ctx, setCtx] = useState<Contexto | null>(null);
  const [lista, setLista] = useState<Solicitud[]>([]);
  const [error, setError] = useState("");
  const [solicitando, setSolicitando] = useState(false);
  const [revisando, setRevisando] = useState<number | null>(null);
  const [ultimo, setUltimo] = useState<{ enlace: string; envio: { estado: string; error?: string | null } } | null>(null);
  const [copiado, setCopiado] = useState(false);
  // 404 del contexto = el módulo no está activo para este taller o central: no se pinta nada.
  const [oculto, setOculto] = useState(false);
  const puedeOperar = p.puedeOperar !== false;

  const cargar = useCallback(async () => {
    if (!DRIVER_UI) return; // apagado: ni una petición
    try {
      const rc = await llamar(`${API_BASE}${base}/expedientes/${p.expedienteId}/contexto`);
      if (rc.status === 404 || !(rc.headers.get("content-type") ?? "").includes("json")) { setOculto(true); return; }
      const [c, l] = await Promise.all([
        json<Contexto>(rc),
        llamar(`${API_BASE}${base}/expedientes/${p.expedienteId}/solicitudes`).then((r) => json<{ data: Solicitud[] }>(r)),
      ]);
      setCtx(c); setLista(l.data); setError("");
    } catch (e: any) {
      setError(e?.message || "No se ha podido cargar");
    }
  }, [base, p.expedienteId]);
  useEffect(() => { void cargar(); }, [cargar]);

  const accion = async (sid: number, que: "revocar" | "reenviar") => {
    try {
      const r = await llamar(`${API_BASE}${base}/solicitudes/${sid}/${que}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const j = await json<any>(r);
      if (que === "reenviar") { setUltimo({ enlace: j.enlace, envio: j.envio }); setCopiado(false); }
      await cargar();
    } catch (e: any) {
      setError(e?.message || "No se ha podido completar");
    }
  };

  const porRevisar = useMemo(() => lista.filter((s) => s.estado === "respondida").length, [lista]);

  if (!DRIVER_UI || oculto) return null;

  return (
    <div className="rounded-2xl border border-slate-700 bg-slate-900/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2 text-base font-black text-slate-100">
            📲 Datos del conductor
            {porRevisar > 0 && <span className="rounded-full bg-amber-400 px-2 py-0.5 text-xs font-black text-slate-900">{porRevisar} por revisar</span>}
          </div>
          <div className="text-xs text-slate-400">El conductor rellena lo que le pidas desde su móvil (Mobilink Driver).</div>
        </div>
        {puedeOperar && ctx && !ctx.cerrado && (
          <button type="button" onClick={() => { setSolicitando(true); setUltimo(null); }}
            className="rounded-lg bg-amber-400 px-3 py-2 text-sm font-black text-slate-900 hover:bg-amber-300">
            Solicitar información al conductor
          </button>
        )}
      </div>

      {error && <div className="mt-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">{error}</div>}

      {ultimo && (
        <div className={`mt-3 rounded-xl border px-3 py-2 text-sm ${ultimo.envio.estado === "fallido" ? "border-red-500/40 bg-red-500/10" : "border-emerald-500/40 bg-emerald-500/10"}`}>
          <div className="font-bold">{ENVIO[ultimo.envio.estado] ?? ultimo.envio.estado}{ultimo.envio.error ? ` · ${ultimo.envio.error}` : ""}</div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <code className="max-w-full truncate rounded bg-slate-950 px-2 py-1 text-xs text-slate-300">{ultimo.enlace}</code>
            <button type="button" className="rounded-md border border-slate-600 px-2 py-1 text-xs font-bold"
              onClick={() => { void navigator.clipboard?.writeText(ultimo.enlace).then(() => setCopiado(true)); }}>
              {copiado ? "Copiado ✓" : "Copiar enlace"}
            </button>
          </div>
          <div className="mt-1 text-xs text-slate-400">Este enlace solo se enseña ahora. Si lo pierdes, usa «Reenviar» y se generará otro (el anterior deja de valer).</div>
        </div>
      )}

      {lista.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-2">
          {lista.map((s) => {
            const e = ESTADO_SOLICITUD[s.estado] ?? { texto: s.estado, clase: "bg-slate-700 text-slate-200" };
            const vivo = s.estado === "pendiente" || s.estado === "abierta";
            return (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-700 bg-slate-950/50 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${e.clase}`}>{e.texto}</span>
                    <span className="text-slate-300">#{s.id} · {s.campos.length} dato(s) · {s.canal === "copiar" ? "enlace" : s.canal} {s.telefono && `· ${s.telefono}`}</span>
                  </div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    Creada {hora(s.creadaAtMs)}{s.creadaPor ? ` por ${s.creadaPor}` : ""} · abierta {hora(s.abiertaAtMs)} · respondida {hora(s.respondidaAtMs)}
                    {vivo && ` · caduca ${hora(s.expiraAtMs)}`}
                    {s.envio?.estado && ` · ${ENVIO[s.envio.estado] ?? s.envio.estado}`}
                  </div>
                </div>
                <div className="flex gap-1.5">
                  {(s.estado === "respondida" || s.estado === "incorporada") && (
                    <button type="button" onClick={() => setRevisando(s.id)} className="rounded-md bg-amber-400 px-2.5 py-1 text-xs font-black text-slate-900">
                      {s.estado === "respondida" ? "Revisar" : "Ver"}
                    </button>
                  )}
                  {puedeOperar && (vivo || s.estado === "caducada") && (
                    <button type="button" onClick={() => void accion(s.id, "reenviar")} className="rounded-md border border-slate-600 px-2.5 py-1 text-xs font-bold text-slate-200">Reenviar</button>
                  )}
                  {puedeOperar && vivo && (
                    <button type="button" onClick={() => void accion(s.id, "revocar")} className="rounded-md border border-red-500/50 px-2.5 py-1 text-xs font-bold text-red-300">Revocar</button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        !error && <p className="mt-3 text-sm text-slate-500">Todavía no se le ha pedido nada al conductor.</p>
      )}

      {solicitando && ctx && (
        <ModalSolicitar base={base} expedienteId={p.expedienteId} ctx={ctx} onClose={() => setSolicitando(false)}
          onCreada={(r) => { setSolicitando(false); setUltimo(r); setCopiado(false); void cargar(); }} />
      )}
      {revisando != null && (
        <ModalRevision base={base} solicitudId={revisando} onClose={() => { setRevisando(null); void cargar(); }}
          onIncorporado={() => { void cargar(); p.onIncorporado?.(); }} />
      )}
    </div>
  );
}
