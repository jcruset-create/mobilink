/**
 * Alta móvil y WhatsApp · C2/C3b: lo que ha sacado la captura, campo a campo.
 *
 * Cada campo enseña si está recibido, interpretado por la IA, confirmado,
 * pendiente o en discrepancia, y el mensaje original del que sale. En una
 * discrepancia se ven los valores en conflicto y se elige, se corrige o se
 * descarta. Solo bloquean el alta las discrepancias de matrícula, teléfono o
 * ubicación (y el servidor lo vuelve a comprobar).
 */

import { useState } from "react";
import { AlertTriangle, Check, ChevronDown, Pencil, X } from "lucide-react";

import type { CampoBorrador, MensajeCaptura } from "../../modules/capturaV2/api";
import { CRITICOS, ETIQUETAS, insigniaDe, TEXTO_INSIGNIA, textoDe, type Insignia } from "../../modules/capturaV2/campos";
import type { CapturaAlta } from "../../modules/capturaV2/useCapturaAlta";

const CLASE: Record<Insignia, string> = {
  recibido: "border-sky-500/50 bg-sky-500/15 text-sky-300",
  ia: "border-violet-500/50 bg-violet-500/15 text-violet-300",
  confirmado: "border-emerald-500/50 bg-emerald-500/15 text-emerald-300",
  pendiente: "border-slate-600 bg-slate-800 text-slate-400",
  discrepancia: "border-red-500/50 bg-red-500/15 text-red-300",
};

export function InsigniaCampo({ campo }: { campo: CampoBorrador | undefined }) {
  const i = insigniaDe(campo);
  return (
    <span className={`inline-flex items-center rounded-full border px-1.5 py-0 text-[10px] font-bold ${CLASE[i]}`} data-insignia={i}>
      {TEXTO_INSIGNIA[i]}
    </span>
  );
}

function MensajeOriginal({ sids, mensajes }: { sids: string[]; mensajes: MensajeCaptura[] }) {
  const ms = mensajes.filter((m) => sids.includes(m.message_sid));
  if (!ms.length) return <div className="text-xs text-slate-500">El mensaje original está en la captura.</div>;
  return (
    <div className="space-y-1">
      {ms.map((m) => (
        <blockquote key={m.message_sid} className="rounded border-l-2 border-slate-500 bg-slate-950/60 px-2 py-1 text-xs text-slate-300" data-testid="mensaje-original">
          {m.reenviado && <span className="mr-1 font-bold text-slate-400">Reenviado{m.remitenteOriginal ? ` de ${m.remitenteOriginal}` : ""} ·</span>}
          {m.text_content || m.transcript || m.address || (m.latitude != null ? `${m.latitude}, ${m.longitude}` : `(${m.message_type})`)}
        </blockquote>
      ))}
    </div>
  );
}

function FilaCampo({ campo, dato, c }: { campo: string; dato: CampoBorrador; c: CapturaAlta }) {
  // Sin tocar: abierto si hay discrepancia (también si aparece al reanalizar
  // con la fila ya en pantalla). En cuanto la persona lo pliega o despliega, manda ella.
  const [abiertoManual, setAbierto] = useState<boolean | null>(null);
  const [corrigiendo, setCorrigiendo] = useState(false);
  const [texto, setTexto] = useState("");
  const critico = CRITICOS.has(campo) || dato.revisionObligatoria;
  const discrepante = dato.estado === "discrepante";
  const abierto = abiertoManual ?? discrepante;

  return (
    <li className={`rounded-lg border px-2 py-1.5 ${discrepante && critico ? "border-red-500/50 bg-red-500/5" : "border-slate-700 bg-slate-900/60"}`} data-campo={campo}>
      <button type="button" className="flex w-full min-h-9 items-center justify-between gap-2 text-left" onClick={() => setAbierto(!abierto)}>
        <span className="min-w-0">
          <span className="block text-[11px] font-bold text-slate-400">{ETIQUETAS[campo] ?? campo}</span>
          <span className="block truncate text-sm font-semibold text-slate-100">{textoDe(campo, dato.valor)}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <InsigniaCampo campo={dato} />
          <ChevronDown className={`h-4 w-4 text-slate-500 transition ${abierto ? "rotate-180" : ""}`} />
        </span>
      </button>
      {abierto && (
        <div className="mt-1.5 space-y-2">
          <MensajeOriginal sids={dato.evidencia} mensajes={c.mensajes} />
          {discrepante && (
            <div className="space-y-1.5" data-testid="discrepancia">
              <div className="flex items-center gap-1 text-xs font-bold text-red-300">
                <AlertTriangle className="h-3.5 w-3.5" />
                {critico ? "Valores distintos: hay que elegir antes de crear." : "Valores distintos: elige si quieres (no bloquea)."}
              </div>
              <button type="button" className="flex w-full min-h-10 items-center justify-between rounded-lg border border-slate-600 bg-slate-800 px-2 text-left text-sm text-slate-100" disabled={c.ocupado} onClick={() => void c.cambiar(campo, { accion: "confirmar" }).catch(() => {})}>
                <span>{textoDe(campo, dato.valor)} <span className="text-xs text-slate-400">(el que había)</span></span><Check className="h-4 w-4 text-emerald-400" />
              </button>
              {(dato.propuestas ?? []).map((p, i) => (
                <div key={i} className="space-y-1">
                  <button type="button" className="flex w-full min-h-10 items-center justify-between rounded-lg border border-slate-600 bg-slate-800 px-2 text-left text-sm text-slate-100" disabled={c.ocupado} onClick={() => void c.cambiar(campo, { accion: "elegir", indice: i }).catch(() => {})} data-testid="elegir-propuesta">
                    <span>{textoDe(campo, p.valor)} <span className="text-xs text-slate-400">({p.estado === "interpretado" ? "IA" : "recibido"})</span></span><Check className="h-4 w-4 text-emerald-400" />
                  </button>
                  <MensajeOriginal sids={p.evidencia} mensajes={c.mensajes} />
                </div>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            {!discrepante && dato.estado !== "confirmado" && (
              <button type="button" className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-emerald-500/40 px-2 text-xs font-bold text-emerald-300" disabled={c.ocupado} onClick={() => void c.cambiar(campo, { accion: "confirmar" }).catch(() => {})}>
                <Check className="h-3.5 w-3.5" /> Confirmar
              </button>
            )}
            {campo !== "ubicacion" && (
              <button type="button" className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-600 px-2 text-xs font-bold text-slate-300" onClick={() => { setCorrigiendo((x) => !x); setTexto(String(dato.valor ?? "")); }}>
                <Pencil className="h-3.5 w-3.5" /> Corregir
              </button>
            )}
            <button type="button" className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-600 px-2 text-xs font-bold text-slate-300" disabled={c.ocupado} onClick={() => void c.cambiar(campo, { accion: "vaciar" }).catch(() => {})} data-testid="descartar-campo">
              <X className="h-3.5 w-3.5" /> Descartar
            </button>
          </div>
          {corrigiendo && (
            <div className="flex gap-2">
              <input value={texto} onChange={(e) => setTexto(e.target.value)} className="min-w-0 flex-1 rounded-lg border border-slate-600 bg-slate-950 px-2 py-2 text-base text-slate-100"
                inputMode={campo.toLowerCase().includes("telefono") ? "tel" : "text"} autoCapitalize={campo.startsWith("plate") ? "characters" : "sentences"} />
              <button type="button" className="min-h-10 rounded-lg bg-orange-600 px-3 text-sm font-bold text-white" disabled={c.ocupado}
                onClick={() => void c.cambiar(campo, { accion: "escribir", valor: texto }).then(() => setCorrigiendo(false)).catch(() => {})}>
                Guardar
              </button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export function ResultadoIA({ c, distintos }: { c: CapturaAlta; distintos: { campo: string; formulario: string; captura: string }[] }) {
  const datos = c.detalle?.borrador.datos ?? {};
  const campos = Object.keys(datos).filter((k) => ETIQUETAS[k]);
  if (!c.detalle || (!campos.length && !distintos.length)) return null;
  const criticos = c.detalle.revisar;
  return (
    <section className="rounded-xl border border-violet-600/40 bg-slate-900 p-3" data-testid="resultado-ia" aria-label="Resultado de la IA">
      <h3 className="mb-2 text-sm font-black text-slate-100">Resultado de la captura</h3>
      {criticos.length > 0 && (
        <div className="mb-2 rounded-lg border border-red-500/50 bg-red-500/10 px-2 py-1.5 text-xs font-bold text-red-300" role="alert" data-testid="bloqueo-discrepancia">
          Revisa {criticos.map((k) => ETIQUETAS[k] ?? k).join(", ")} antes de crear la asistencia.
        </div>
      )}
      {c.detalle.faltan.length > 0 && (
        <p className="mb-2 text-xs text-slate-400">
          Faltan: {c.detalle.faltan.map((k) => ETIQUETAS[k] ?? k).join(", ")}. No bloquea: puedes pedírselo al conductor después.
        </p>
      )}
      <ul className="space-y-1.5">
        {campos.map((k) => <FilaCampo key={k} campo={k} dato={datos[k]} c={c} />)}
      </ul>
      {distintos.length > 0 && (
        <div className="mt-2 space-y-1 text-xs text-amber-300" data-testid="distintos">
          {distintos.map((d) => (
            <div key={d.campo}>
              {ETIQUETAS[d.campo] ?? d.campo}: en el formulario «{d.formulario}», en la captura «{d.captura}». Se queda lo del formulario.
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
