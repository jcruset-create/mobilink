import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";

import { CLASE_TONO, COLOR, type Tono } from "./estados";

/**
 * Piezas reutilizables del diseño nuevo de OTF. Pensadas para llevarlas luego
 * al resto de Mobilink Assist: no saben nada de OTF.
 */


export function Chip({ tono, children, className = "", icono }: { tono: Tono; children: ReactNode; className?: string; icono?: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 text-sm font-semibold ${CLASE_TONO[tono]} ${className}`}>
      {icono}
      {children}
    </span>
  );
}

export function Tarjeta({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl border ${COLOR.borde} ${COLOR.tarjeta} ${className}`}>{children}</section>;
}

/** Botón de cabecera: con borde, o «primario» naranja. */
export function Boton({
  children, onClick, primario = false, peligro = false, className = "", title, disabled, type = "button", testId,
}: {
  children: ReactNode; onClick?: () => void; primario?: boolean; peligro?: boolean; className?: string; title?: string;
  disabled?: boolean; type?: "button" | "submit"; testId?: string;
}) {
  const base = "inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[15px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 [&>svg]:h-5 [&>svg]:w-5";
  const estilo = primario
    ? "bg-orange-600 text-white shadow-lg shadow-orange-950/40 hover:bg-orange-500"
    : peligro
      ? "border border-red-500/50 bg-red-500/10 text-red-300 hover:bg-red-500/20"
      : "border border-white/10 bg-white/[0.03] text-slate-100 hover:border-white/20 hover:bg-white/[0.07]";
  return (
    <button type={type} onClick={onClick} title={title} disabled={disabled} data-testid={testId} className={`${base} ${estilo} ${className}`}>
      {children}
    </button>
  );
}

/**
 * Panel lateral deslizante (derecha). En el móvil ocupa toda la pantalla.
 * Escape o el fondo lo cierran, salvo que `bloqueado` (p. ej. guardando).
 */
export function PanelLateral({
  abierto, titulo, subtitulo, onCerrar, children, pie, ancho = "max-w-3xl", bloqueado = false, testId,
}: {
  abierto: boolean; titulo: ReactNode; subtitulo?: ReactNode; onCerrar: () => void; children: ReactNode; pie?: ReactNode;
  ancho?: string; bloqueado?: boolean; testId?: string;
}) {
  useEffect(() => {
    if (!abierto) return;
    const tecla = (e: KeyboardEvent) => { if (e.key === "Escape" && !bloqueado) onCerrar(); };
    window.addEventListener("keydown", tecla);
    return () => window.removeEventListener("keydown", tecla);
  }, [abierto, bloqueado, onCerrar]);
  if (!abierto) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end" data-testid={testId}>
      <div className="absolute inset-0 bg-black/60 backdrop-blur-[2px]" onClick={() => { if (!bloqueado) onCerrar(); }} />
      <aside
        role="dialog"
        aria-modal="true"
        className={`otf-v2 relative flex h-full w-full ${ancho} flex-col border-l ${COLOR.borde} bg-[#0d1529] text-slate-100 shadow-2xl animate-[otfDesliza_180ms_ease-out]`}
      >
        <header className={`flex items-start justify-between gap-3 border-b ${COLOR.borde} px-5 py-4`}>
          <div className="min-w-0">
            <h2 className="text-xl font-bold">{titulo}</h2>
            {subtitulo && <div className="mt-0.5 text-sm text-slate-400">{subtitulo}</div>}
          </div>
          <button type="button" onClick={onCerrar} disabled={bloqueado} aria-label="Cerrar" className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-slate-100 disabled:opacity-40">
            <X className="h-5 w-5" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {pie && <footer className={`border-t ${COLOR.borde} bg-[#0b1224] px-5 py-3`}>{pie}</footer>}
      </aside>
    </div>
  );
}

/** Confirmación obligatoria (p. ej. cancelar la OTF). */
export function Confirmacion({
  abierta, titulo, texto, confirmar, onConfirmar, onCancelar, ocupado = false, peligro = true,
}: {
  abierta: boolean; titulo: string; texto: ReactNode; confirmar: string; onConfirmar: () => void; onCancelar: () => void;
  ocupado?: boolean; peligro?: boolean;
}) {
  useEffect(() => {
    if (!abierta) return;
    const tecla = (e: KeyboardEvent) => { if (e.key === "Escape" && !ocupado) onCancelar(); };
    window.addEventListener("keydown", tecla);
    return () => window.removeEventListener("keydown", tecla);
  }, [abierta, ocupado, onCancelar]);
  if (!abierta) return null;
  return (
    <div className="otf-v2 fixed inset-0 z-[60] flex items-center justify-center p-4" role="alertdialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/70" onClick={() => { if (!ocupado) onCancelar(); }} />
      <div className={`relative w-full max-w-md rounded-2xl border ${COLOR.borde} bg-[#111a2e] p-6 text-slate-100 shadow-2xl`}>
        <h3 className="text-xl font-bold">{titulo}</h3>
        <div className="mt-2 text-[15px] text-slate-300">{texto}</div>
        <div className="mt-6 flex justify-end gap-2">
          <Boton onClick={onCancelar} disabled={ocupado}>Volver</Boton>
          <Boton onClick={onConfirmar} disabled={ocupado} peligro={peligro} primario={!peligro} testId="confirmar-accion">
            {ocupado ? "Un momento…" : confirmar}
          </Boton>
        </div>
      </div>
    </div>
  );
}
