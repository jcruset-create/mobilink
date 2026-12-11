/**
 * Alta móvil y WhatsApp · C3b: el bloque de captura de WhatsApp, arriba del alta.
 *
 * Empezar, abrir WhatsApp (sin enviar nada), ver qué va llegando, pausar,
 * reanudar, terminar y analizar con IA, y reabrir. Se refresca solo al volver
 * a Safari: nunca hace falta recargar ni empezar otra captura.
 */

import { useState } from "react";
import { CircleDot, Copy, FileText, Image as ImageIcon, MapPin, MessageCircle, Mic, Pause, Play, RotateCcw, Sparkles, WifiOff } from "lucide-react";

import type { CapturaAlta } from "../../modules/capturaV2/useCapturaAlta";
import { enlaceWhatsapp } from "../../modules/capturaV2/useCapturaAlta";
import { PanelSinAsignar } from "./SinAsignar";

const ESTADO: Record<string, { texto: string; clase: string }> = {
  sin_captura: { texto: "Sin empezar", clase: "border-slate-600 bg-slate-800 text-slate-300" },
  activa: { texto: "Activa: recibiendo", clase: "border-emerald-500/50 bg-emerald-500/15 text-emerald-300" },
  pausada: { texto: "Pausada", clase: "border-amber-500/50 bg-amber-500/15 text-amber-300" },
  cerrada: { texto: "Cerrada", clase: "border-sky-500/50 bg-sky-500/15 text-sky-300" },
  caducada: { texto: "Caducada", clase: "border-red-500/50 bg-red-500/15 text-red-300" },
  convertida: { texto: "Ya es una asistencia", clase: "border-indigo-500/50 bg-indigo-500/15 text-indigo-300" },
};

const TIPO: Record<string, string> = {
  text: "Texto", image: "Foto", video: "Vídeo", audio: "Audio", document: "Documento", location: "Ubicación", contact: "Contacto",
};

function hace(ms: number | null | undefined): string {
  if (!ms) return "";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "hace un momento";
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  return new Date(ms).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
}

const BOTON = "inline-flex min-h-11 whitespace-nowrap items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-bold disabled:opacity-50";

export function BloqueCaptura({ c }: { c: CapturaAlta }) {
  const ev = c.estadoVisible;
  const cap = c.captura;
  const wa = enlaceWhatsapp(c.numeroWhatsapp);
  const sinTelefono = c.telefonosVerificados.length === 0;
  const e = ESTADO[ev];
  const analisis = c.detalle?.analisis?.[0] ?? null;

  return (
    <section className="rounded-xl border border-emerald-600/40 bg-slate-900 p-3" data-testid="bloque-captura" aria-label="Captura de WhatsApp">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-black text-slate-100">
          <MessageCircle className="h-4 w-4 text-emerald-400" /> Captura WhatsApp
        </h3>
        <span className={`rounded-full border px-2 py-0.5 text-xs font-bold ${e.clase}`} data-testid="estado-captura">{e.texto}</span>
      </div>

      {!c.conexion && (
        <div className="mt-2 flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs font-bold text-amber-300" role="status">
          <WifiOff className="h-4 w-4 shrink-0" /> Sin cobertura. Lo recibido sigue guardado; se actualizará al volver la conexión.
        </div>
      )}

      {sinTelefono && <RegistroTelefono c={c} wa={wa} />}

      {cap && (
        <div className="mt-2 grid grid-cols-4 gap-1.5 text-center text-xs" data-testid="contadores-captura">
          <div className="rounded-lg bg-slate-800 px-1 py-1.5"><div className="text-base font-black text-slate-100">{cap.mensajes}</div>{cap.mensajes === 1 ? "mensaje" : "mensajes"}</div>
          <div className="rounded-lg bg-slate-800 px-1 py-1.5"><div className="flex items-center justify-center gap-1 text-base font-black text-slate-100"><ImageIcon className="h-3.5 w-3.5" />{cap.fotos}</div>{cap.fotos === 1 ? "foto" : "fotos"}</div>
          <div className="rounded-lg bg-slate-800 px-1 py-1.5"><div className="flex items-center justify-center gap-1 text-base font-black text-slate-100"><FileText className="h-3.5 w-3.5" />{cap.documentos}</div>{cap.documentos === 1 ? "doc." : "docs"}</div>
          <div className="rounded-lg bg-slate-800 px-1 py-1.5"><div className="flex items-center justify-center gap-1 text-base font-black text-slate-100"><MapPin className="h-3.5 w-3.5" />{cap.ubicaciones}</div>ubic.</div>
        </div>
      )}

      {cap?.ultimo && (
        <div className="mt-2 truncate rounded-lg bg-slate-800/60 px-2 py-1.5 text-xs text-slate-300" data-testid="ultimo-mensaje">
          <span className="font-bold text-slate-200">{TIPO[cap.ultimo.tipo] ?? cap.ultimo.tipo}</span>
          {cap.ultimo.tipo === "audio" && <Mic className="ml-1 inline h-3 w-3" />}
          {" · "}{hace(cap.ultimoMensajeAtMs)}{cap.ultimo.extracto ? ` · ${cap.ultimo.extracto}` : ""}
        </div>
      )}

      <PanelSinAsignar c={c} />

      {analisis && (
        <div className="mt-2 flex items-center gap-2 text-xs text-slate-400" data-testid="estado-analisis">
          <Sparkles className="h-3.5 w-3.5 text-violet-400" />
          {analisis.estado === "pendiente" ? "Analizando con IA…" : analisis.estado === "error" ? `El análisis ha fallado: ${analisis.error ?? "inténtalo otra vez"}` : `Analizado ${hace(analisis.terminadoAtMs)}`}
        </div>
      )}

      {c.error && <div className="mt-2 text-xs font-bold text-red-400" role="alert">{c.error}</div>}

      <div className="mt-3 grid grid-cols-2 gap-2">
        {(ev === "sin_captura" || ev === "caducada") && (
          <button type="button" className={`${BOTON} col-span-2 border-emerald-500/50 bg-emerald-600 text-white`} disabled={c.ocupado || sinTelefono} onClick={() => void c.empezar().catch(() => {})} data-testid="empezar-captura">
            <CircleDot className="h-4 w-4" /> Empezar captura
          </button>
        )}
        {!wa && c.simulador && ev !== "convertida" && ev !== "caducada" && (
          // Staging: no hay número de WhatsApp; los mensajes se simulan desde esta página.
          <a href={c.simulador} target="_blank" rel="noopener" className={`${BOTON} ${ev === "activa" || ev === "pausada" || ev === "cerrada" ? "" : "col-span-2"} border-orange-500/50 bg-orange-500/10 text-orange-300`} data-testid="abrir-simulador">
            <MessageCircle className="h-4 w-4" /> Abrir simulador (pruebas)
          </a>
        )}
        {wa && ev !== "convertida" && ev !== "caducada" && (
          // Solo abre la conversación. No lleva texto: nada se envía sin que la persona lo haga.
          <a href={wa} target="_blank" rel="noopener noreferrer" className={`${BOTON} ${ev === "activa" || ev === "pausada" || ev === "cerrada" ? "" : "col-span-2"} border-emerald-500/40 bg-emerald-500/10 text-emerald-300`} data-testid="abrir-whatsapp">
            <MessageCircle className="h-4 w-4" /> Abrir WhatsApp
          </a>
        )}
        {ev === "activa" && (
          <button type="button" className={`${BOTON} border-amber-500/40 bg-amber-500/10 text-amber-300`} disabled={c.ocupado} onClick={() => void c.pausar().catch(() => {})} data-testid="pausar-captura">
            <Pause className="h-4 w-4" /> Pausar
          </button>
        )}
        {ev === "pausada" && (
          <button type="button" className={`${BOTON} border-emerald-500/40 bg-emerald-500/10 text-emerald-300`} disabled={c.ocupado} onClick={() => void c.reanudar().catch(() => {})} data-testid="reanudar-captura">
            <Play className="h-4 w-4" /> Reanudar
          </button>
        )}
        {(ev === "activa" || ev === "pausada") && (
          <button type="button" className={`${BOTON} col-span-2 border-violet-500/50 bg-violet-600 text-white`} disabled={c.ocupado || !cap?.mensajes} onClick={() => void c.terminarYAnalizar().catch(() => {})} data-testid="terminar-analizar">
            <Sparkles className="h-4 w-4" /> Terminar y analizar con IA
          </button>
        )}
        {ev === "cerrada" && (
          <>
            <button type="button" className={`${BOTON} border-slate-600 bg-slate-800 text-slate-200`} disabled={c.ocupado} onClick={() => void c.reanudar().catch(() => {})} data-testid="reabrir-captura">
              <RotateCcw className="h-4 w-4" /> Reabrir
            </button>
            <button type="button" className={`${BOTON} col-span-2 border-violet-500/40 bg-violet-500/10 text-violet-300`} disabled={c.ocupado} onClick={() => void c.analizar().catch(() => {})} data-testid="reanalizar">
              <Sparkles className="h-4 w-4" /> Analizar otra vez
            </button>
          </>
        )}
      </div>
    </section>
  );
}

/**
 * Alta del WhatsApp del operador. El sistema no manda nada: enseña el texto
 * «MOBILINK VERIFICAR 123456» para que la persona lo envíe DESDE ese teléfono.
 * El código solo vive en pantalla; si se pierde, se pide otro.
 */
function RegistroTelefono({ c, wa }: { c: CapturaAlta; wa: string | null }) {
  const [telefono, setTelefono] = useState("");
  const [mensaje, setMensaje] = useState<{ texto: string; caducaAtMs: number | null } | null>(null);
  const [copiado, setCopiado] = useState(false);
  const pendiente = c.telefonos.find((t) => t.estado === "pendiente");

  async function pedir() {
    const r = await c.registrarTelefono(telefono.trim()).catch(() => null);
    if (r) { setMensaje({ texto: r.mensaje, caducaAtMs: r.caducaAtMs }); setCopiado(false); }
  }
  async function copiar() {
    if (!mensaje) return;
    try { await navigator.clipboard.writeText(mensaje.texto); setCopiado(true); } catch { setCopiado(false); }
  }

  return (
    <div className="mt-2 space-y-2 rounded-lg border border-slate-700 bg-slate-800/60 p-2" data-testid="registro-telefono">
      <p className="text-xs text-slate-300">
        Para capturar, registra el WhatsApp desde el que vas a reenviar. Mientras, puedes rellenar el alta a mano.
      </p>
      {!mensaje && (
        <div className="flex gap-2">
          <input
            type="tel" inputMode="tel" autoComplete="tel" placeholder={pendiente ? pendiente.telefono : "+34 600 000 000"}
            value={telefono} onChange={(e) => setTelefono(e.target.value)}
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-600 bg-slate-950 px-3 text-base text-white"
            data-testid="telefono-reenvio"
          />
          <button type="button" className={`${BOTON} border-emerald-500/50 bg-emerald-600 text-white`} disabled={c.ocupado || telefono.replace(/\D/g, "").length < 9} onClick={() => void pedir()} data-testid="pedir-codigo">
            Pedir código
          </button>
        </div>
      )}
      {mensaje && (
        <div className="space-y-2" data-testid="codigo-verificacion">
          <p className="text-xs text-slate-300">Manda este mensaje <b>desde ese teléfono</b> por WhatsApp a Mobilink. Nada se envía solo.</p>
          <div className="select-all rounded-lg border border-emerald-500/40 bg-slate-950 px-3 py-2 text-center font-mono text-base font-bold text-emerald-300">{mensaje.texto}</div>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className={`${BOTON} border-slate-600 bg-slate-800 text-slate-200`} onClick={() => void copiar()} data-testid="copiar-codigo">
              <Copy className="h-4 w-4" /> {copiado ? "Copiado" : "Copiar"}
            </button>
            {wa && (
              <a href={wa} target="_blank" rel="noopener noreferrer" className={`${BOTON} border-emerald-500/40 bg-emerald-500/10 text-emerald-300`}>
                <MessageCircle className="h-4 w-4" /> Abrir WhatsApp
              </a>
            )}
            {!wa && c.simulador && (
              <a href={c.simulador} target="_blank" rel="noopener" className={`${BOTON} border-orange-500/50 bg-orange-500/10 text-orange-300`} data-testid="abrir-simulador-codigo">
                <MessageCircle className="h-4 w-4" /> Simulador
              </a>
            )}
          </div>
          <p className="text-[11px] text-slate-400">
            {mensaje.caducaAtMs ? `Caduca a las ${new Date(mensaje.caducaAtMs).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}. ` : ""}
            Esta pantalla se actualiza sola cuando llegue.{" "}
            <button type="button" className="font-bold text-sky-300 underline" onClick={() => setMensaje(null)}>Pedir otro</button>
          </p>
        </div>
      )}
    </div>
  );
}
