/**
 * Alta móvil y WhatsApp · mensajes sin asignar, resueltos desde el iPhone.
 *
 * Son mensajes de los teléfonos del operador que llegaron sin una captura
 * clara (después de cerrarla, con dos abiertas a la vez, o con la captura en
 * pausa). Nada de esto se asigna solo: el operador mira el mensaje y decide,
 * uno a uno, si va a la captura de ESTE alta, si lo deja como está o si lo
 * descarta (con confirmación). El servidor solo enseña los suyos, registra cada
 * decisión y no duplica un mensaje que ya esté en una captura.
 */

import { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, FileText, MapPin, Plus, Trash2 } from "lucide-react";

import type { MensajeSinAsignar } from "../../modules/capturaV2/api";
import type { CapturaAlta } from "../../modules/capturaV2/useCapturaAlta";

const MOTIVO: Record<string, string> = {
  tras_cierre: "Llegó justo después de cerrar o pausar la captura.",
  ambiguo: "Había más de una captura abierta en ese momento.",
  captura_no_activa: "Su captura ya no estaba recibiendo (pausada o cerrada).",
};

const TIPO: Record<string, string> = {
  text: "Texto", image: "Foto", video: "Vídeo", audio: "Audio", document: "Documento", location: "Ubicación", contact: "Contacto",
};

const BOTON = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-bold disabled:opacity-50";

function horaRecepcion(ms: number, ahora = Date.now()): string {
  const d = new Date(ms);
  const hora = d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
  const hoy = new Date(ahora);
  if (d.toDateString() === hoy.toDateString()) return `hoy a las ${hora}`;
  return `${d.toLocaleDateString("es-ES", { day: "numeric", month: "short" })} a las ${hora}`;
}

export function PanelSinAsignar({ c }: { c: CapturaAlta }) {
  const [abierto, setAbierto] = useState(false);
  const n = c.pendientesAsignar.length;
  if (n === 0) return null;
  const sesionActual = c.captura?.sesionId ?? null;
  // Solo se añade a una captura de este alta que aún no es asistencia.
  const puedeAnadir = sesionActual != null && c.estadoVisible !== "convertida" && c.estadoVisible !== "caducada";

  return (
    <div className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10" data-testid="sin-asignar">
      <button
        type="button"
        className="flex min-h-11 w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs font-bold text-amber-300"
        onClick={() => setAbierto((v) => !v)}
        aria-expanded={abierto}
        data-testid="abrir-sin-asignar"
      >
        <span>{n === 1 ? "1 mensaje pendiente de asignar" : `${n} mensajes pendientes de asignar`} · Revisar</span>
        {abierto ? <ChevronUp className="h-4 w-4 shrink-0" /> : <ChevronDown className="h-4 w-4 shrink-0" />}
      </button>
      {abierto && (
        <div className="space-y-2 px-2 pb-2" data-testid="lista-sin-asignar">
          <p className="text-[11px] text-amber-200/80">
            No se asignan solos. Añade a este alta solo los que sean de este caso.
            {!puedeAnadir && " Para añadir, empieza o abre la captura de este alta."}
          </p>
          {c.pendientesAsignar.map((m) => (
            <MensajePendiente key={m.messageSid} m={m} c={c} sesionActual={sesionActual} puedeAnadir={puedeAnadir} />
          ))}
        </div>
      )}
    </div>
  );
}

function MensajePendiente({ m, c, sesionActual, puedeAnadir }: { m: MensajeSinAsignar; c: CapturaAlta; sesionActual: number | null; puedeAnadir: boolean }) {
  const [confirmar, setConfirmar] = useState<"anadir" | "descartar" | null>(null);
  const pista = sesionActual != null && m.candidatas.includes(sesionActual);
  const esImagen = m.tipo === "image" && m.media_stored_url;

  return (
    <article className="rounded-lg border border-slate-700 bg-slate-900 p-2 text-sm text-slate-200" data-testid="mensaje-sin-asignar" data-sid={m.messageSid}>
      <header className="flex flex-wrap items-center justify-between gap-1 text-xs text-slate-400">
        <span><b className="text-slate-200">{TIPO[m.tipo] ?? m.tipo}</b> · {horaRecepcion(m.recibidoAtMs)} · {m.telefono}</span>
        {pista && <span className="rounded-full border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 font-bold text-sky-300">Posible de esta captura</span>}
      </header>
      <p className="mt-1 text-xs text-amber-200/80">{MOTIVO[m.motivo] ?? "Llegó sin una captura clara."}</p>

      {m.texto && m.tipo !== "location" && (
        <p className="mt-1 whitespace-pre-wrap break-words rounded bg-slate-950 px-2 py-1.5 text-sm" data-testid="texto-original">{m.texto}</p>
      )}
      {m.contacto && <p className="mt-1 text-xs">Contacto: <b>{m.contacto}</b></p>}
      {m.latitud != null && m.longitud != null && (
        <p className="mt-1 flex items-center gap-1 text-xs"><MapPin className="h-3.5 w-3.5 text-emerald-400" />{m.direccion ? `${m.direccion} · ` : ""}{m.latitud.toFixed(5)}, {m.longitud.toFixed(5)}</p>
      )}
      {esImagen && (
        <a href={m.media_stored_url!} target="_blank" rel="noopener noreferrer" className="mt-1 block" data-testid="foto-sin-asignar">
          <img src={m.media_stored_url!} alt="Foto recibida" className="max-h-48 w-full rounded object-contain bg-black" loading="lazy" />
        </a>
      )}
      {m.media_stored_url && !esImagen && (
        <a href={m.media_stored_url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs font-bold text-sky-300 underline" data-testid="documento-sin-asignar">
          <FileText className="h-3.5 w-3.5" /> Abrir {m.tipo === "document" ? "documento" : "adjunto"}
        </a>
      )}
      {!m.media_stored_url && m.mediaError && (
        <p className="mt-1 flex items-center gap-1 text-xs text-red-300"><AlertTriangle className="h-3.5 w-3.5" />El adjunto no se ha podido guardar.</p>
      )}

      {confirmar === null && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button type="button" className={`${BOTON} border-emerald-500/50 bg-emerald-600 text-white`} disabled={c.ocupado || !puedeAnadir} onClick={() => setConfirmar("anadir")} data-testid="anadir-sin-asignar">
            <Plus className="h-4 w-4" /> A este alta
          </button>
          <button type="button" className={`${BOTON} border-red-500/40 bg-red-500/10 text-red-300`} disabled={c.ocupado} onClick={() => setConfirmar("descartar")} data-testid="descartar-sin-asignar">
            <Trash2 className="h-4 w-4" /> Descartar
          </button>
        </div>
      )}
      {confirmar && (
        <div className="mt-2 space-y-2 rounded-lg border border-slate-600 bg-slate-800 p-2" data-testid="confirmar-sin-asignar">
          <p className="text-xs">
            {confirmar === "anadir"
              ? "¿Añadir este mensaje a la captura de este alta? Después, pulsa «Analizar otra vez» para que cuente en el resultado."
              : "¿Descartar este mensaje? No se borra: queda registrado como descartado y ya no aparecerá aquí."}
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className={`${BOTON} border-slate-600 bg-slate-900 text-slate-200`} onClick={() => setConfirmar(null)} data-testid="cancelar-sin-asignar">
              Dejar sin asignar
            </button>
            <button
              type="button"
              className={`${BOTON} ${confirmar === "anadir" ? "border-emerald-500/50 bg-emerald-600" : "border-red-500/50 bg-red-600"} text-white`}
              disabled={c.ocupado}
              onClick={() => {
                const sid = m.messageSid;
                const hacer = confirmar === "anadir" ? c.asignarPendiente(sid) : c.descartarPendiente(sid);
                void hacer.catch(() => {}).finally(() => setConfirmar(null));
              }}
              data-testid="confirmar-accion-sin-asignar"
            >
              {confirmar === "anadir" ? "Sí, añadir" : "Sí, descartar"}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}
