import { ETIQUETAS, etiquetasDe, type ContenidoIntervencion, type Etiqueta } from "../services/etiquetasIntervencion";

/** Color de cada etiqueta: el mismo en el historial del vehículo y en Intervenciones. */
const COLOR: Record<Etiqueta, string> = {
  neumaticos: "border-sky-400/60 text-sky-300",
  equilibrado: "border-amber-300/60 text-amber-200",
  pinchazo: "border-rose-300/60 text-rose-200",
  alineacion: "border-teal-400/60 text-teal-300",
  tacografo: "border-violet-400/60 text-violet-200",
};

export function ChipEtiqueta({ e }: { e: Etiqueta }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full border px-1.5 text-[10px] font-bold uppercase tracking-wide ${COLOR[e]}`}>
      {ETIQUETAS[e].nombre}
    </span>
  );
}

/** Lo que se hizo en la intervención, en etiquetas (puede llevar varias). */
export default function EtiquetasIntervencion({ i }: { i: ContenidoIntervencion }) {
  const es = etiquetasDe(i);
  if (!es.length) return null;
  return <span className="inline-flex flex-wrap gap-1 align-middle">{es.map((e) => <ChipEtiqueta key={e} e={e} />)}</span>;
}
