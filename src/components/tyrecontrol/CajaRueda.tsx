/**
 * Cómo se ve una rueda en el bloque «Ruedas» de la asistencia (la `decorar`
 * de `PlanoTc`). Aparte del bloque para poder probarla sin red.
 */
import type { Decoracion } from "./PlanoTc";
import { COLOR_GOMA, estadoGoma, formatoMm, nombreCorto, type RuedaPanel } from "./ruedasLogica";

/**
 * Código corto, marca y modelo, medida, profundidad grande con su punto; borde por umbral. `compacta`: solo código y mm.
 * `insignias`: letras de las operaciones vivas de la rueda (R/S/D, F2-4), en la esquina superior izquierda.
 */
export function decorarCaja(p: RuedaPanel, on: boolean, compacta: boolean, insignias: string[] = []): Decoracion {
  const estado = estadoGoma(p);
  const n = p.neumatico;
  const nombre = nombreCorto(p);
  const marca = n ? [n.marca, n.modelo].filter(Boolean).join(" ") : "";
  return {
    className: `relative flex flex-col items-stretch justify-between overflow-visible rounded-lg border-2 bg-slate-900/90 py-1 text-left ${compacta ? "px-1" : "px-1.5"} leading-tight text-slate-100 cursor-pointer transition hover:brightness-125 ${
      estado === "sin_datos" ? "border-dashed" : ""} ${on ? "ring-2 ring-cyan-400" : ""}`,
    etiqueta: `${nombre}${marca ? `, ${marca}` : ", sin neumático"}${n ? `, ${formatoMm(n.profActualMm)}` : ""}${
      insignias.length ? `, con operación ${insignias.join(" y ")}` : ""}${on ? ", seleccionada" : ""}`,
    titulo: [nombre, marca, n?.medida, n?.dot ? `DOT ${n.dot}` : null].filter(Boolean).join(" · "),
    contenido: (
      <>
        {insignias.length > 0 && (
          <span className="absolute left-1 -top-2 flex h-4 items-center gap-px rounded-full bg-amber-400 px-1 text-[9px] font-black text-slate-950" aria-hidden>
            {insignias.join("")}
          </span>
        )}
        {on && (
          <span className="absolute -right-2 -top-2 flex h-4 w-4 items-center justify-center rounded-full bg-cyan-400 text-[10px] font-black text-slate-950" aria-hidden>✓</span>
        )}
        <span className={`block truncate font-black tracking-tight ${compacta ? "text-[9px]" : "text-[10px]"}`}>{nombre}</span>
        {!compacta && (
          <>
            <span className="block truncate text-[9px] text-slate-300">{n ? marca || "Neumático" : "Sin neumático"}</span>
            <span className="block truncate text-[9px] text-slate-400">{n?.medida ?? ""}</span>
          </>
        )}
        <span className="mt-0.5 flex items-center gap-0.5">
          <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: COLOR_GOMA[estado] }} />
          {/* La cifra grande y la unidad pequeña: así cabe «6,5 mm» en la caja más estrecha. */}
          <span className={`truncate font-black ${compacta ? "text-[14px]" : "text-[15px]"}`}>
            {n && n.profActualMm != null ? formatoMm(n.profActualMm).replace(" mm", "") : "—"}
            {n && n.profActualMm != null && <span className="ml-0.5 text-[9px] font-bold text-slate-300">mm</span>}
          </span>
        </span>
      </>
    ),
    // El color del borde, por umbral (inline: es un valor de la paleta de TC).
    estilo: { borderColor: COLOR_GOMA[estado] },
  };
}
