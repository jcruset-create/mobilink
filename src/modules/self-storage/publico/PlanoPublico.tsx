/**
 * Plano PÚBLICO de un centro: lo que ve un visitante de la web (o un iframe en
 * ella). Sin sesión. Sólo «disponible» o «no disponible»: ni clientes, ni
 * precios, ni por qué un box no está libre. El precio y la contratación los
 * da la web de la empresa, a la que lleva el botón (si la empresa lo ha
 * configurado).
 *
 * `?embed=1` quita la cabecera para meterlo en otra página.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import FloorPlan, { type FormaPlano } from "../components/FloorPlan";
import { COLOR_PLANO } from "../types/enums";

type BoxPublico = { shapeId: string; code: string; areaM2: number; volumeM3: number; available: boolean };
type DatosPublicos = {
  center: { name: string; address: string | null; city: string | null };
  plan: { version: number; svg: string };
  units: BoxPublico[];
  contractUrl: string | null;
};

const TALLAS: { nombre: string; entra: (m2: number) => boolean }[] = [
  { nombre: "Todos", entra: () => true },
  { nombre: "Hasta 2 m²", entra: (m) => m <= 2 },
  { nombre: "2–4 m²", entra: (m) => m > 2 && m <= 4 },
  { nombre: "4–7 m²", entra: (m) => m > 4 && m <= 7 },
  { nombre: "Más de 7 m²", entra: (m) => m > 7 },
];

/** Cada minuto: si alguien alquila, el box se apaga sin recargar la página. */
const REFRESCO_MS = 60_000;

const medida = (n: number) => n.toLocaleString("es-ES", { maximumFractionDigits: 2 });

/** Enlace a la web de contratación con el box elegido (`?box=102`), si se puede. */
function enlaceContratar(url: string, code: string): string {
  try {
    const u = new URL(url);
    u.searchParams.set("box", code);
    return u.toString();
  } catch {
    return url;
  }
}

export default function PlanoPublico() {
  const { centerId = "" } = useParams();
  const [params] = useSearchParams();
  const embebido = params.get("embed") === "1";
  const [datos, setDatos] = useState<DatosPublicos | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [talla, setTalla] = useState(0);
  const [sel, setSel] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      const r = await fetch(`/api/self-storage/public/centers/${encodeURIComponent(centerId)}/floor-plan`);
      if (r.status === 404) throw new Error("Este plano no está publicado.");
      if (r.status === 429) throw new Error("Demasiadas consultas seguidas. Prueba dentro de un minuto.");
      if (!r.ok) throw new Error("No se ha podido cargar el plano.");
      setDatos((await r.json()) as DatosPublicos);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se ha podido cargar el plano.");
    }
  }, [centerId]);

  useEffect(() => {
    void cargar();
    const t = window.setInterval(() => void cargar(), REFRESCO_MS);
    return () => window.clearInterval(t);
  }, [cargar]);

  const formas: FormaPlano[] = useMemo(
    () =>
      (datos?.units ?? []).map((u) => ({
        shapeId: u.shapeId,
        // En público sólo hay dos colores: libre o no disponible (sea por lo que sea).
        status: u.available ? "available" : "blocked",
        etiqueta: `Box ${u.code}: ${u.available ? "disponible" : "no disponible"}`,
      })),
    [datos]
  );
  const atenuadas = useMemo(() => new Set((datos?.units ?? []).filter((u) => !TALLAS[talla].entra(u.areaM2)).map((u) => u.shapeId)), [datos, talla]);
  const libres = (datos?.units ?? []).filter((u) => u.available && TALLAS[talla].entra(u.areaM2)).length;
  const elegido = datos?.units.find((u) => u.shapeId === sel && u.available) ?? null;

  if (error && !datos) {
    return <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-center text-slate-700">{error}</div>;
  }
  if (!datos) return <div className="flex min-h-screen items-center justify-center bg-slate-50 text-slate-500">Cargando plano…</div>;

  const direccion = [datos.center.address, datos.center.city].filter(Boolean).join(", ");
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto max-w-6xl space-y-3 px-4 py-4">
        {!embebido && (
          <header>
            <h1 className="text-xl font-bold">{datos.center.name}</h1>
            {direccion && <p className="text-sm text-slate-500">{direccion}</p>}
          </header>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Tamaño">
            {TALLAS.map((t, i) => (
              <button
                key={t.nombre}
                aria-pressed={talla === i}
                onClick={() => {
                  setTalla(i);
                  setSel(null);
                }}
                className={`rounded-full border px-3 py-1 text-sm ${talla === i ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 bg-white hover:border-slate-500"}`}
              >
                {t.nombre}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3 text-sm text-slate-600">
            <span className="flex items-center gap-1.5">
              <i className="inline-block h-3 w-3 rounded-sm border" style={{ background: COLOR_PLANO.available.fill, borderColor: COLOR_PLANO.available.stroke }} />
              Disponible
            </span>
            <span className="flex items-center gap-1.5">
              <i className="inline-block h-3 w-3 rounded-sm border" style={{ background: COLOR_PLANO.blocked.fill, borderColor: COLOR_PLANO.blocked.stroke }} />
              No disponible
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_280px]">
          <FloorPlan svg={datos.plan.svg} formas={formas} seleccionada={elegido?.shapeId ?? null} onSeleccionar={setSel} atenuadas={atenuadas} tema="claro" />
          <aside className="h-fit space-y-2 rounded-xl border border-slate-200 bg-white p-4">
            {elegido ? (
              <>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">Disponible ahora</p>
                <h2 className="text-2xl font-bold">Box {elegido.code}</h2>
                <p className="text-sm text-slate-600">
                  {medida(elegido.areaM2)} m² · {medida(elegido.volumeM3)} m³
                </p>
                {datos.contractUrl ? (
                  <a
                    href={enlaceContratar(datos.contractUrl, elegido.code)}
                    target="_top"
                    rel="noopener"
                    className="block rounded-lg bg-slate-900 px-3 py-2 text-center text-sm font-semibold text-white hover:bg-slate-700"
                  >
                    Ver precio y contratar
                  </a>
                ) : (
                  <p className="text-sm text-slate-600">Pregunta por este box en el centro.</p>
                )}
              </>
            ) : (
              <>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{talla ? TALLAS[talla].nombre : "Todos los tamaños"}</p>
                <h2 className="text-2xl font-bold">
                  {libres} {libres === 1 ? "box libre" : "boxes libres"}
                </h2>
                <p className="text-sm text-slate-600">Pulsa uno verde para ver sus medidas.</p>
              </>
            )}
            {error && <p className="text-[12px] text-amber-700">{error}</p>}
          </aside>
        </div>
      </div>
    </div>
  );
}
