/**
 * El diálogo de «¿con qué empresa vas a trabajar?».
 *
 * Se usa en dos sitios y es el mismo:
 *
 *  · AL ENTRAR en TyreControl, sin forma de cerrarlo: sin empresa no se
 *    entra. Es lo que evita trabajar sobre la empresa equivocada.
 *  · DESDE LA CABECERA, para cambiar: ahí sí se puede cancelar, porque ya
 *    hay una empresa y cancelar es quedarse en ella.
 *
 * La última usada sale arriba y marcada, así que nueve de cada diez veces el
 * diálogo es un Intro. No se entra sin él a propósito: quien lleva ocho
 * clientes tiene que VER en cuál está antes de tocar nada.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Building2, Check, Search } from "lucide-react";
import { filtrarEmpresas, ordenarParaElegir } from "../services/empresaActiva";
import type { Empresa } from "../types";

export default function ElegirEmpresa({ empresas, marcada, actual, onElegir, onCancelar }: {
  empresas: Empresa[];
  /** La que sale preseleccionada: la última usada o la actual. */
  marcada: string | null;
  /** La activa ahora mismo, si se está cambiando desde la cabecera. */
  actual?: string;
  onElegir: (empresaId: string) => void;
  /** Si viene, hay botón de cancelar. Al entrar no viene. */
  onCancelar?: () => void;
}) {
  const [texto, setTexto] = useState("");
  const [sel, setSel] = useState<string | null>(marcada);
  const buscador = useRef<HTMLInputElement>(null);

  const visibles = useMemo(
    () => filtrarEmpresas(ordenarParaElegir(empresas, marcada), texto),
    [empresas, marcada, texto],
  );
  // Si lo tecleado deja fuera a la seleccionada, pasa a serlo la primera que
  // queda: así, escribir «mob» e Intro entra en lo que se está viendo.
  //
  // Pero SIN teclear nada y sin una última usada, no hay ninguna marcada. La
  // primera versión marcaba la primera de la lista, y un Intro despistado
  // entraba en ella: exactamente el «coge la primera por orden alfabético»
  // que este diálogo existe para quitar, con otro disfraz.
  const elegida = visibles.some((e) => e.id === sel)
    ? sel
    : texto.trim() ? visibles[0]?.id ?? null : null;

  useEffect(() => { buscador.current?.focus(); }, []);

  const confirmar = () => { if (elegida) onElegir(elegida); };

  return (
    <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-600 bg-slate-800 text-slate-100 shadow-2xl">
      <div className="border-b border-slate-700 px-5 pb-3 pt-4">
        <h2 className="text-lg font-extrabold">¿Con qué empresa vas a trabajar?</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-slate-400">
          Las pantallas enseñarán esta empresa hasta que la cambies arriba, en la cabecera.
        </p>
      </div>

      <div className="px-5 pt-3">
        <label htmlFor="elegir-empresa-buscar" className="sr-only">Buscar empresa</label>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            id="elegir-empresa-buscar"
            ref={buscador}
            type="search"
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); confirmar(); }
              if (e.key === "Escape" && onCancelar) onCancelar();
            }}
            placeholder="Escribe para filtrar…"
            className="w-full rounded-lg border border-slate-600 bg-slate-900 py-2.5 pl-9 pr-3 text-base text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none sm:text-sm"
          />
        </div>
      </div>

      <div className="mt-3 grid max-h-[46vh] gap-1.5 overflow-y-auto px-5 pb-1">
        {visibles.length === 0 && (
          <div className="rounded-lg border border-slate-700 bg-slate-900/50 p-3 text-[13px] text-slate-400">
            Ninguna empresa coincide con «{texto}».
          </div>
        )}
        {visibles.map((e) => {
          const marcadaEsta = e.id === elegida;
          return (
            <button
              key={e.id}
              type="button"
              aria-pressed={marcadaEsta}
              onClick={() => setSel(e.id)}
              onDoubleClick={() => onElegir(e.id)}
              className={`flex min-h-[44px] w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left ${
                marcadaEsta
                  ? "border-sky-500 bg-sky-500/15"
                  : "border-slate-700 bg-slate-900/50 hover:border-slate-500"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Building2 className={`h-4 w-4 shrink-0 ${marcadaEsta ? "text-sky-300" : "text-slate-500"}`} />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-bold">{e.nombre}</span>
                  <span className="block truncate text-[11px] text-slate-400">
                    {[e.ciudad, e.id === actual ? "la actual" : e.id === marcada ? "la última que usaste" : null]
                      .filter(Boolean).join(" · ") || " "}
                  </span>
                </span>
              </span>
              {marcadaEsta && <Check className="h-4 w-4 shrink-0 text-sky-300" />}
            </button>
          );
        })}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-700 px-5 py-3">
        <span className="text-[11px] text-slate-500">
          {onCancelar
            ? "El cambio vale para todas las pantallas."
            : "Sin elegir no se entra: evita trabajar sobre la empresa equivocada."}
        </span>
        <div className="flex gap-2">
          {onCancelar && (
            <button type="button" onClick={onCancelar}
              className="min-h-[44px] rounded-lg border border-slate-600 px-4 py-2 text-sm text-slate-200 hover:bg-slate-700">
              Cancelar
            </button>
          )}
          <button type="button" onClick={confirmar} disabled={!elegida}
            className="min-h-[44px] rounded-lg bg-sky-600 px-5 py-2 text-sm font-bold text-white hover:bg-sky-500 disabled:opacity-40">
            {onCancelar ? "Cambiar" : "Entrar"}
          </button>
        </div>
      </div>
    </div>
  );
}
