import { useState, type CSSProperties, type ReactNode } from "react";

import { MARGEN_PLANO_X, MARGEN_PLANO_Y, aspectoPlano, coordAVista } from "../../../shared/planoMargen";
import { ladoDe, ordenEnLado } from "./ruedasLogica";

/**
 * El plano de ruedas de un vehículo de TyreControl, PURO: sin fetch ni estado
 * de negocio. Lo usan la OTF (cambio de neumáticos) y el bloque «Ruedas» de la
 * asistencia; cada uno decide con `decorar` qué lleva cada caja y cómo se ve.
 *
 *  · Calibrado: la imagen del chasis y una caja por rueda en sus coordenadas
 *    (`coordAVista`, mismo margen que TC y la APK).
 *  · Rejilla: una fila por eje, de delante hacia atrás. Sin `centroEje`, las
 *    cajas del eje en una fila (lo de siempre de la OTF); con él, izquierda ·
 *    centro · derecha, de fuera hacia dentro (`[ext][int] ═chasis═ [int][ext]`).
 *
 * Tocar una caja llama a `onToggle(codigo)`: la selección (simple o múltiple)
 * la lleva quien lo usa.
 */

export type PosicionPlanoTc = {
  codigo: string; nombre?: string | null; eje: number | null; lado: string | null; interiorExterior: string | null;
  x: number | null; y: number | null; w: number | null; h: number | null;
};

/** Lo que lleva una caja. `estilo` se suma a la posición (p. ej. el color del borde por estado). */
export type Decoracion = { className: string; contenido: ReactNode; titulo?: string; etiqueta?: string; estilo?: CSSProperties };

export function PlanoTc<P extends PosicionPlanoTc>({
  posiciones, imagenUrl = null, seleccion, onToggle, decorar,
  modo = "auto", maxWidth = 420, cajaRejilla = { width: 76, height: 52 }, centroEje, claseRejilla, cabeceraRejilla, huecoPx = 0, escalaCaja = 1,
}: {
  posiciones: P[];
  imagenUrl?: string | null;
  seleccion: string[];
  onToggle?: (codigo: string) => void;
  decorar: (p: P, seleccionada: boolean) => Decoracion;
  /** «auto»: sobre la imagen si todas las posiciones tienen coordenadas; «rejilla»: siempre por ejes. */
  modo?: "auto" | "rejilla";
  maxWidth?: number;
  cajaRejilla?: CSSProperties;
  /** Lo que va entre los dos lados de cada eje en la rejilla (etiqueta, chasis…). */
  centroEje?: (eje: number) => ReactNode;
  claseRejilla?: string;
  cabeceraRejilla?: ReactNode;
  /** Sobre la imagen: aire (px) alrededor de cada caja, para que las gemelas no se toquen. */
  huecoPx?: number;
  /** Sobre la imagen: encoge cada caja alrededor de su centro (1 = tamaño guardado). */
  escalaCaja?: number;
}) {
  const [aspecto, setAspecto] = useState(0.6);
  const calibrado = modo === "auto" && posiciones.length > 0 && posiciones.every((p) => p.x != null && p.y != null);

  const caja = (p: P, estilo?: CSSProperties) => {
    const on = seleccion.includes(p.codigo);
    const d = decorar(p, on);
    return (
      <button
        key={p.codigo}
        type="button"
        disabled={!onToggle}
        onClick={() => onToggle?.(p.codigo)}
        aria-pressed={on}
        aria-label={d.etiqueta}
        title={d.titulo ?? p.nombre ?? p.codigo}
        style={d.estilo ? { ...estilo, ...d.estilo } : estilo}
        className={d.className}
      >
        {d.contenido}
      </button>
    );
  };

  if (!calibrado) {
    const ejes = [...new Set(posiciones.map((p) => p.eje ?? 0))].sort((a, b) => a - b);
    return (
      <div className={claseRejilla ?? "flex flex-col items-center gap-2 rounded-lg bg-slate-950 p-3"} data-modo="rejilla">
        {cabeceraRejilla ?? <span className="text-[10px] tracking-widest text-slate-500">DELANTE</span>}
        {ejes.map((e) => {
          const delEje = posiciones.filter((p) => (p.eje ?? 0) === e);
          if (!centroEje) {
            return <div key={e} className="flex items-center gap-1">{delEje.map((p) => caja(p, cajaRejilla))}</div>;
          }
          const lado = (l: "izq" | "der") => delEje.filter((p) => ladoDe(p) === l).sort((a, b) => ordenEnLado(a) - ordenEnLado(b));
          return (
            <div key={e} className="flex w-full items-center gap-1.5" data-eje={e}>
              <div className="flex shrink-0 gap-1">{lado("izq").map((p) => caja(p, cajaRejilla))}</div>
              <div className="min-w-0 flex-1">{centroEje(e)}</div>
              <div className="flex shrink-0 gap-1">{lado("der").map((p) => caja(p, cajaRejilla))}</div>
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div className="relative mx-auto w-full select-none overflow-hidden rounded-lg bg-slate-950" style={{ aspectRatio: String(aspecto), maxWidth }} data-modo="imagen">
      {imagenUrl && (
        <img
          src={imagenUrl}
          alt="Plano del vehículo"
          draggable={false}
          className="absolute object-contain"
          style={{
            left: `${MARGEN_PLANO_X * 100}%`, top: `${MARGEN_PLANO_Y * 100}%`,
            width: `${(1 - 2 * MARGEN_PLANO_X) * 100}%`, height: `${(1 - 2 * MARGEN_PLANO_Y) * 100}%`,
          }}
          onLoad={(e) => {
            const { naturalWidth, naturalHeight } = e.currentTarget;
            if (naturalWidth && naturalHeight) setAspecto(aspectoPlano(naturalWidth / naturalHeight));
          }}
        />
      )}
      {posiciones.map((p) => {
        const g = coordAVista({ x: p.x!, y: p.y!, w: p.w ?? 14, h: p.h ?? 14 });
        const c = escalaCaja === 1 ? g
          : { x: g.x + (g.w * (1 - escalaCaja)) / 2, y: g.y + (g.h * (1 - escalaCaja)) / 2, w: g.w * escalaCaja, h: g.h * escalaCaja };
        if (!huecoPx) return caja(p, { position: "absolute", left: `${c.x}%`, top: `${c.y}%`, width: `${c.w}%`, height: `${c.h}%` });
        return caja(p, {
          position: "absolute", left: `calc(${c.x}% + ${huecoPx}px)`, top: `calc(${c.y}% + ${huecoPx}px)`,
          width: `calc(${c.w}% - ${2 * huecoPx}px)`, height: `calc(${c.h}% - ${2 * huecoPx}px)`,
        });
      })}
    </div>
  );
}
