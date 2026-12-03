import { useState, type ReactNode } from "react";
import { llantaPorPasos } from "../services/data";
import type { TipoLlanta } from "../types";
import {
  AGUJEROS_LLANTA, MATERIALES_LLANTA, MEDIDAS_LLANTA, buscarCombinacion, cambiarPaso,
  etiquetaLlanta, faltaEnLlanta, pasosDeLlanta, pideCentrado, pideTapacubo, type PasosLlanta,
} from "../utils/llanta";

/*
 * La llanta por pasos: hierro o aluminio → (con o sin tapacubo) → medida →
 * (centrada o desplazada) → agujeros. Solo salen las preguntas que tocan.
 *
 * Cuando la combinación está completa se busca su fila en el catálogo; si no
 * existe, la crea la base (tc_llanta_por_pasos) y se avisa con `onCreada`
 * para que el editor la tenga en su lista.
 */

function Botones<T extends string | number | boolean>({ opciones, valor, onChange, compacto }: {
  opciones: { v: T; t: string }[]; valor: T | null; onChange: (v: T) => void; compacto?: boolean;
}) {
  return (
    <div className="inline-flex flex-wrap gap-1">
      {opciones.map((o) => (
        <button key={String(o.v)} type="button" onClick={() => onChange(o.v)}
          className={`rounded-md border font-bold ${compacto ? "px-2 py-0.5 text-[11px]" : "px-3 py-1 text-[12px]"} ${
            valor === o.v ? "border-sky-500 bg-sky-700 text-white" : "border-slate-600 bg-slate-900 text-slate-400 hover:text-slate-200"}`}>
          {o.t}
        </button>
      ))}
    </div>
  );
}

export default function SelectorLlanta({ valor, tiposLlanta, onChange, onCreada, compacto }: {
  /** El tipo_llanta_id guardado. */
  valor: string | null;
  tiposLlanta: TipoLlanta[];
  onChange: (id: string | null) => void;
  onCreada?: (l: TipoLlanta) => void;
  /** En una línea, para el desglose por eje. */
  compacto?: boolean;
}) {
  const actual = valor ? tiposLlanta.find((l) => l.id === valor) ?? null : null;
  const [pasos, setPasos] = useState<PasosLlanta>(() => pasosDeLlanta(actual));
  const [error, setError] = useState("");
  const [buscando, setBuscando] = useState(false);

  // Si el valor cambia desde fuera (cargar el vehículo, «copiar a todos») se
  // rehacen los pasos; sin valor se respeta lo que se esté eligiendo a medias.
  // (También cuando llega el catálogo después: el editor lo carga a la vez.)
  const clave = `${valor ?? ""}|${actual ? "1" : "0"}`;
  const [visto, setVisto] = useState(clave);
  if (clave !== visto) {
    setVisto(clave);
    if (actual && !buscarCombinacion([actual], pasos)) setPasos(pasosDeLlanta(actual));
  }

  async function cambiar(c: Partial<PasosLlanta>) {
    const n = cambiarPaso(pasos, c);
    setPasos(n); setError("");
    if (faltaEnLlanta(n).length) return; // a medias: no se toca lo guardado
    const ya = buscarCombinacion(tiposLlanta, n);
    if (ya) { onChange(ya.id); return; }
    setBuscando(true);
    try {
      const id = await llantaPorPasos({ material: n.material!, medida: n.medida!, tapacubo: n.tapacubo, centrado: n.centrado, agujeros: n.agujeros });
      onCreada?.({ id, material: n.material!, medida: n.medida!, tapacubo: n.tapacubo ?? false, centrado: n.centrado, agujeros: n.agujeros, orden: 0, activo: true });
      onChange(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar la llanta");
    } finally { setBuscando(false); }
  }

  const falta = faltaEnLlanta(pasos);
  const material = <Botones compacto={compacto} valor={pasos.material} onChange={(v) => cambiar({ material: v })}
    opciones={MATERIALES_LLANTA.map((m) => ({ v: m, t: m === "hierro" ? "Hierro" : "Aluminio" }))} />;
  const tapacubo = pideTapacubo(pasos) ? <Botones compacto={compacto} valor={pasos.tapacubo} onChange={(v) => cambiar({ tapacubo: v })}
    opciones={[{ v: true, t: compacto ? "Con tapa" : "Con tapacubo" }, { v: false, t: compacto ? "Sin tapa" : "Sin tapacubo" }]} /> : null;
  const medida = <Botones compacto={compacto} valor={pasos.medida} onChange={(v) => cambiar({ medida: v })}
    opciones={MEDIDAS_LLANTA.map((m) => ({ v: m as string, t: compacto ? m.replace("x22.5", "") : m }))} />;
  const centrado = pideCentrado(pasos) ? <Botones compacto={compacto} valor={pasos.centrado} onChange={(v) => cambiar({ centrado: v })}
    opciones={[{ v: "centrada" as const, t: "Centrada" }, { v: "desplazada" as const, t: "Desplazada" }]} /> : null;
  const agujeros = <Botones compacto={compacto} valor={pasos.agujeros} onChange={(v) => cambiar({ agujeros: v })}
    opciones={AGUJEROS_LLANTA.map((n) => ({ v: n as number, t: String(n) }))} />;

  const estado = (
    <div className="text-[11px]">
      {buscando ? <span className="text-slate-400">Guardando…</span>
        : error ? <span className="text-rose-300">{error}</span>
        : falta.length ? <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-bold text-amber-300">Falta: {falta.join(", ")}</span>
        : <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-bold text-emerald-300">{etiquetaLlanta(pasos)}</span>}
    </div>
  );

  if (compacto) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {material}{tapacubo}{medida}{centrado}
        <span className="flex items-center gap-1 text-[10px] text-slate-500">aguj. {agujeros}</span>
        {estado}
      </div>
    );
  }
  const fila = (l: string, c: ReactNode, sub = false) => (
    <div className={`grid grid-cols-[110px_1fr] items-center gap-2 py-1 ${sub ? "pl-3" : ""}`}>
      <span className="text-[10px] font-bold uppercase text-slate-500">{sub ? "↳ " : ""}{l}</span>{c}
    </div>
  );
  return (
    <div className="rounded-lg border border-slate-700 p-2">
      {fila("Tipo", material)}
      {tapacubo && fila("Tapacubo", tapacubo, true)}
      {fila("Medida", medida)}
      {centrado && fila("Offset", centrado, true)}
      {fila("Agujeros", agujeros)}
      <div className="pt-1">{estado}</div>
    </div>
  );
}

