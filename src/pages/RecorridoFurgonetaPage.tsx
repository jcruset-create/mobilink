/**
 * El recorrido de una furgoneta en un día, en un mapa que se puede acercar:
 * la lista de paradas, el mapa con el trazado y las paradas numeradas, y la
 * línea del día. Cada parada abre Street View: dentro de la página si hay
 * clave de la Maps Embed API (VITE_GOOGLE_MAPS_EMBED_KEY), si no en Google
 * Maps en otra pestaña.
 *
 * Son los mismos datos que el informe PDF de seguimiento (Webfleet + lugares
 * conocidos), que se sigue pudiendo abrir desde aquí.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { MapContainer, Marker, Polyline, TileLayer, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { apiFetch } from "../modules/apiFetch";
import { abrirPdfConSesion } from "../modules/pdfConSesion";
import { API_BASE, getAdminHeaders } from "../modules/workshopApi";
import { sessionHeaders } from "../modules/sessionHeaders";
import {
  duracion, hora, km, moverDia, paradasDeMovimientos, partirLugar, rangoDelDia,
  urlGoogleMaps, urlStreetView, urlStreetViewIncrustado,
  type Parada, type RespuestaRecorrido,
} from "../modules/recorrido";

const CLAVE_EMBED = import.meta.env.VITE_GOOGLE_MAPS_EMBED_KEY as string | undefined;
const MIN_PARADA = [60, 180, 300, 600, 900];

const hoy = () => {
  const d = new Date();
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

function icono(p: Parada, seleccionada: boolean): L.DivIcon {
  const color = p.n === 0 ? "#16a34a" : p.ultima ? "#dc2626" : seleccionada ? "#f59e0b" : "#1e3a8a";
  const texto = p.n === 0 ? "S" : String(p.n);
  const t = seleccionada ? 34 : 26;
  return L.divIcon({
    className: "",
    html: `<div style="width:${t}px;height:${t}px;border-radius:50%;background:${color};border:3px solid #fff;` +
      `color:#fff;font:700 ${seleccionada ? 14 : 12}px/1 system-ui,sans-serif;display:flex;align-items:center;justify-content:center;` +
      `box-shadow:0 1px 4px rgba(0,0,0,.4)${seleccionada ? ",0 0 0 8px rgba(37,99,235,.2)" : ""}">${texto}</div>`,
    iconSize: [t, t],
    iconAnchor: [t / 2, t / 2],
  });
}

/** Encuadra el día entero al cargar y vuela a la parada elegida. */
function Encuadre({ puntos, sel, version }: { puntos: [number, number][]; sel: Parada | null; version: string }) {
  const map = useMap();
  useEffect(() => {
    if (puntos.length === 0) return;
    // El contenedor cambia de tamaño al llegar la lista: se mide de nuevo
    // antes de encuadrar, o el encuadre se hace con el tamaño viejo.
    const t = setTimeout(() => {
      map.invalidateSize();
      map.fitBounds(L.latLngBounds(puntos), { padding: [40, 40] });
    }, 50);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);
  useEffect(() => {
    if (sel) map.flyTo([sel.lat, sel.lng], Math.max(map.getZoom(), 16), { duration: 0.6 });
  }, [sel, map]);
  return null;
}

export default function RecorridoFurgonetaPage() {
  const { objectno = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const fecha = params.get("fecha") || hoy();
  const minParada = Number(params.get("min")) || 180;

  // Lo cargado y lo elegido van con la consulta de la que salen: al cambiar
  // de día o de furgoneta dejan de valer solos, sin reiniciarlos a mano.
  const clave = `${objectno}|${fecha}|${minParada}`;
  const [carga, setCarga] = useState<{ clave: string; datos: RespuestaRecorrido | null; error: string | null } | null>(null);
  const [eleccion, setEleccion] = useState<{ clave: string; n: number; streetView: boolean } | null>(null);
  const [satelite, setSatelite] = useState(false);
  const [verTodo, setVerTodo] = useState(0);
  const listaRef = useRef<HTMLDivElement>(null);

  const cargando = carga?.clave !== clave;
  const datos = cargando ? null : carga.datos;
  const error = cargando ? null : carga.error;
  const selN = eleccion?.clave === clave ? eleccion.n : null;
  const verStreetView = eleccion?.clave === clave && eleccion.streetView;
  const setSelN = (n: number | null) => setEleccion(n == null ? null : { clave, n, streetView: false });
  const setVerStreetView = (v: boolean) => setEleccion((e) => (e ? { ...e, streetView: v } : e));
  const setVersion = () => setVerTodo((v) => v + 1);
  const version = `${carga?.clave}|${verTodo}`;

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const { from, to } = rangoDelDia(fecha);
        const res = await apiFetch(
          `${API_BASE}/api/webfleet/vehicle/${encodeURIComponent(objectno)}/recorrido?from=${from}&to=${to}&minStop=${minParada}`,
          { headers: await sessionHeaders(getAdminHeaders() as Record<string, string>) },
        );
        const cuerpo = await res.json().catch(() => null);
        if (!res.ok) throw new Error(cuerpo?.error || `Error ${res.status}`);
        if (vivo) setCarga({ clave, datos: cuerpo as RespuestaRecorrido, error: null });
      } catch (e) {
        if (vivo) setCarga({ clave, datos: null, error: e instanceof Error ? e.message : "No se ha podido cargar el recorrido" });
      }
    })();
    return () => { vivo = false; };
  }, [clave, objectno, fecha, minParada]);

  const paradas = useMemo(() => paradasDeMovimientos(datos?.movimientos ?? []), [datos]);
  const sel = paradas.find((p) => p.n === selN) ?? null;
  const trazado: [number, number][] = useMemo(() => {
    if (datos?.track.length) return datos.track;
    // Sin puntos de Webfleet, al menos las rectas entre paradas.
    return paradas.map((p) => [p.lat, p.lng] as [number, number]);
  }, [datos, paradas]);
  const encuadre = useMemo(() => [...trazado, ...paradas.map((p) => [p.lat, p.lng] as [number, number])], [trazado, paradas]);

  // La parada elegida, a la vista en la lista.
  useEffect(() => {
    if (selN == null) return;
    listaRef.current?.querySelector(`[data-parada="${selN}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selN]);

  const cambiar = (cambios: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(cambios)) p.set(k, v);
    setParams(p, { replace: true });
  };

  const abrirPdf = () => {
    const { from, to } = rangoDelDia(fecha);
    void abrirPdfConSesion(
      apiFetch,
      `${API_BASE}/api/webfleet/vehicle/${encodeURIComponent(objectno)}/tracking-report.pdf?from=${from}&to=${to}&minStop=${minParada}`,
      `seguimiento_${objectno}_${fecha}.pdf`,
    ).catch((e) => window.alert(e instanceof Error ? e.message : "No se pudo abrir el informe."));
  };

  const elegir = (n: number) => setSelN(n);
  const indiceSel = sel ? paradas.indexOf(sel) : -1;
  const titulo = datos?.nombre || `Furgoneta ${objectno}`;
  const r = datos?.resumen;
  const incrustado = sel ? urlStreetViewIncrustado(sel.lat, sel.lng, CLAVE_EMBED) : null;

  const abrirStreetView = (p: Parada) => {
    if (urlStreetViewIncrustado(p.lat, p.lng, CLAVE_EMBED)) setVerStreetView(true);
    else window.open(urlStreetView(p.lat, p.lng), "_blank", "noopener");
  };

  // La línea del día: de la primera salida a la última llegada, con margen.
  const inicioLinea = r?.primeraSalidaMs != null ? r.primeraSalidaMs - 30 * 60_000 : 0;
  const finLinea = r?.ultimaLlegadaMs != null ? r.ultimaLlegadaMs + 30 * 60_000 : 1;
  const pct = (ms: number) => ((ms - inicioLinea) / (finLinea - inicioLinea)) * 100;

  return (
    <div className="flex h-screen flex-col bg-slate-100 text-slate-900">
      {/* Cabecera */}
      <div className="flex flex-wrap items-center gap-2 bg-[#0b1f44] px-3 py-2 text-white sm:gap-3 sm:px-4">
        <button onClick={() => navigate("/flota")} className="rounded-lg bg-white/10 px-2.5 py-1.5 text-sm font-bold hover:bg-white/20">←</button>
        <div className="min-w-0">
          <div className="truncate text-base font-black sm:text-lg">Recorrido · {titulo}</div>
          {datos?.matricula && <div className="text-xs text-slate-300">{datos.matricula}</div>}
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-white/10 px-1 py-1 text-sm">
          <button aria-label="Día anterior" onClick={() => cambiar({ fecha: moverDia(fecha, -1) })} className="rounded px-2 py-0.5 hover:bg-white/20">◀</button>
          <input
            type="date" value={fecha} max={hoy()}
            onChange={(e) => e.target.value && cambiar({ fecha: e.target.value })}
            className="rounded bg-transparent px-1 text-sm text-white [color-scheme:dark]"
          />
          <button aria-label="Día siguiente" disabled={fecha >= hoy()} onClick={() => cambiar({ fecha: moverDia(fecha, 1) })} className="rounded px-2 py-0.5 hover:bg-white/20 disabled:opacity-30">▶</button>
        </div>
        <select
          value={minParada} onChange={(e) => cambiar({ min: e.target.value })}
          className="rounded-lg bg-white/10 px-2 py-1.5 text-sm text-white"
          title="Las paradas más cortas no cortan el movimiento"
        >
          {MIN_PARADA.map((s) => <option key={s} value={s} className="text-black">Paradas de ≥ {s / 60} min</option>)}
        </select>
        <button onClick={abrirPdf} className="ml-auto rounded-lg bg-white px-3 py-1.5 text-sm font-bold text-[#0b1f44]">📄 Informe PDF</button>
      </div>

      {/* Resumen */}
      {r && (
        <div className="flex gap-2 overflow-x-auto border-b border-slate-200 bg-white px-3 py-2 text-xs sm:px-4 sm:text-sm">
          {[
            ["🚐", `${r.movimientos}`, "movimientos"],
            ["📏", km(r.km), ""],
            ["⏱", duracion(r.conduccionSec), "conduciendo"],
            ["🅿️", duracion(r.paradoSec), "parado"],
            ...(r.primeraSalidaMs && r.ultimaLlegadaMs ? [["🕗", `${hora(r.primeraSalidaMs)} → ${hora(r.ultimaLlegadaMs)}`, ""]] : []),
            ...(r.velMaxKmh ? [["⚡", `${Math.round(r.velMaxKmh)} km/h`, "máx."]] : []),
          ].map(([ic, v, t], i) => (
            <div key={i} className="flex-shrink-0 rounded-full bg-slate-100 px-3 py-1">
              {ic} <b>{v}</b> {t}
            </div>
          ))}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Lista de paradas */}
        <div ref={listaRef} className={`order-2 min-h-0 flex-1 overflow-y-auto bg-white lg:order-1 ${sel ? "pb-64 lg:pb-0" : ""} lg:w-[380px] lg:flex-none lg:border-r lg:border-slate-200`}>
          {cargando && <div className="p-4 text-sm text-slate-500">Cargando el recorrido de Webfleet…</div>}
          {error && <div className="p-4 text-sm text-red-600">{error}</div>}
          {!cargando && !error && paradas.length === 0 && (
            <div className="p-4 text-sm text-slate-500">Ese día la furgoneta no se movió.</div>
          )}
          {paradas.map((p) => {
            const { titulo: t, detalle } = partirLugar(p.lugar);
            const on = p.n === selN;
            return (
              <div key={p.n}>
                {p.viaje && (
                  <div className="py-0.5 pl-14 text-[11px] text-blue-600">
                    ↓ 🚐 {duracion(p.viaje.sec)} · {km(p.viaje.km)}
                    {p.viaje.paradasCortas > 0 && ` · ${p.viaje.paradasCortas} parada${p.viaje.paradasCortas > 1 ? "s" : ""} corta${p.viaje.paradasCortas > 1 ? "s" : ""}`}
                  </div>
                )}
                <button
                  type="button" data-parada={p.n} onClick={() => elegir(p.n)}
                  className={`flex w-full items-start gap-3 px-4 py-2 text-left ${on ? "border-l-4 border-amber-500 bg-amber-50 pl-3" : "hover:bg-slate-50"}`}
                >
                  <span className={`flex h-7 w-7 flex-none items-center justify-center rounded-full text-xs font-bold text-white ${p.n === 0 ? "bg-green-600" : p.ultima ? "bg-red-600" : on ? "bg-amber-500" : "bg-blue-900"}`}>
                    {p.n === 0 ? "S" : p.n}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold">
                      {t}
                      {p.conocido && <span className="ml-1.5 rounded bg-green-100 px-1.5 py-px text-[10px] font-semibold text-green-800">conocido</span>}
                    </span>
                    {detalle && <span className="block text-xs text-slate-500">{detalle}</span>}
                    <span className="mt-0.5 block text-xs">
                      {p.llegaMs != null ? hora(p.llegaMs) : "Sale"}
                      {p.saleMs != null && ` → ${hora(p.saleMs)}`}
                      {p.paradoSec != null && <b className="text-amber-700"> · parado {duracion(p.paradoSec)}</b>}
                      {p.ultima && <span className="text-slate-500"> · fin del periodo</span>}
                    </span>
                  </span>
                </button>
              </div>
            );
          })}
        </div>

        {/* Mapa */}
        <div className="relative order-1 h-[42vh] flex-none lg:order-2 lg:h-auto lg:flex-1">
          <MapContainer center={[41.12, 1.25]} zoom={11} style={{ height: "100%", width: "100%" }} scrollWheelZoom>
            {satelite ? (
              <TileLayer
                attribution="Imágenes &copy; Esri"
                url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
                maxZoom={19}
              />
            ) : (
              <TileLayer
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                maxZoom={19}
              />
            )}
            {trazado.length > 1 && (
              <>
                <Polyline positions={trazado} pathOptions={{ color: "#ffffff", weight: 8, opacity: 0.9 }} />
                <Polyline positions={trazado} pathOptions={{ color: "#2563eb", weight: 4 }} />
              </>
            )}
            {paradas.map((p) => (
              <Marker
                key={p.n}
                position={[p.lat, p.lng]}
                icon={icono(p, p.n === selN)}
                zIndexOffset={p.n === selN ? 1000 : p.n === 0 || p.ultima ? 500 : 0}
                eventHandlers={{ click: () => elegir(p.n) }}
              />
            ))}
            <Encuadre puntos={encuadre} sel={sel} version={version} />
          </MapContainer>

          <div className="absolute right-3 top-3 z-[1000] flex overflow-hidden rounded-lg bg-white text-sm shadow">
            <button onClick={() => setSatelite(false)} className={`px-3 py-1.5 ${!satelite ? "bg-[#0b1f44] text-white" : ""}`}>Mapa</button>
            <button onClick={() => setSatelite(true)} className={`px-3 py-1.5 ${satelite ? "bg-[#0b1f44] text-white" : ""}`}>Satélite</button>
          </div>
          {paradas.length > 0 && (
            <button
              onClick={() => { setSelN(null); setVersion(); }}
              className="absolute bottom-3 left-3 z-[1000] rounded-lg bg-white px-3 py-1.5 text-sm font-semibold shadow"
            >
              ⤢ Ver el día entero
            </button>
          )}

          {/* Ficha de la parada elegida */}
          {sel && (
            // En el móvil, panel fijo abajo (sobre la lista) para no tapar el mapa.
            <div className="fixed inset-x-0 bottom-0 z-[1000] overflow-hidden rounded-t-2xl bg-white shadow-[0_-4px_16px_rgba(0,0,0,.15)] lg:absolute lg:inset-x-auto lg:bottom-3 lg:right-3 lg:w-[360px] lg:rounded-xl lg:shadow-xl">
              {verStreetView && incrustado && (
                <iframe
                  title="Street View" src={incrustado} className="h-52 w-full border-0"
                  loading="lazy" referrerPolicy="no-referrer-when-downgrade" allowFullScreen
                />
              )}
              <div className="p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-bold">{sel.n === 0 ? "Salida" : `${sel.n}.`} {partirLugar(sel.lugar).titulo}</div>
                    <div className="text-xs text-slate-500">{partirLugar(sel.lugar).detalle}</div>
                  </div>
                  <button aria-label="Cerrar" onClick={() => setSelN(null)} className="text-slate-400 hover:text-slate-700">✕</button>
                </div>
                <div className="my-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
                  {sel.llegaMs != null && (<><span className="text-slate-500">Llegada</span><b>{hora(sel.llegaMs)}</b></>)}
                  {sel.saleMs != null && (<><span className="text-slate-500">Salida</span><b>{hora(sel.saleMs)}</b></>)}
                  {sel.paradoSec != null && (<><span className="text-slate-500">Parado</span><b>{duracion(sel.paradoSec)}</b></>)}
                  {sel.viaje && (<><span className="text-slate-500">Trayecto</span><span>{duracion(sel.viaje.sec)} · {km(sel.viaje.km)}</span></>)}
                </div>
                <div className="flex gap-1.5 text-xs font-semibold">
                  <button onClick={() => abrirStreetView(sel)} className="flex-1 rounded-lg bg-amber-500 px-2 py-2 text-white">👁 Street View</button>
                  <a href={urlGoogleMaps(sel.lat, sel.lng)} target="_blank" rel="noopener noreferrer" className="flex-1 rounded-lg bg-slate-100 px-2 py-2 text-center">🗺 Google Maps</a>
                </div>
                <div className="mt-2 flex justify-between text-xs font-semibold text-blue-600">
                  <button disabled={indiceSel <= 0} onClick={() => elegir(paradas[indiceSel - 1].n)} className="disabled:opacity-30">◀ Anterior</button>
                  <span className="text-slate-500">{indiceSel + 1} / {paradas.length}</span>
                  <button disabled={indiceSel >= paradas.length - 1} onClick={() => elegir(paradas[indiceSel + 1].n)} className="disabled:opacity-30">Siguiente ▶</button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Línea del día */}
      {r?.primeraSalidaMs != null && datos && datos.movimientos.length > 0 && (
        <div className="hidden border-t border-slate-200 bg-white px-4 py-2 lg:block">
          <div className="text-[11px] text-slate-500">
            Línea del día: <span className="inline-block h-2 w-3 bg-blue-600 align-middle" /> conduciendo ·{" "}
            <span className="inline-block h-2 w-3 bg-slate-200 align-middle" /> parado · toca un tramo para ir a esa parada
          </div>
          <div className="relative mt-1 h-4 rounded bg-slate-200">
            {datos.movimientos.map((m) => (
              <button
                key={m.n} title={`${m.n}: ${hora(m.salidaMs)} → ${hora(m.llegadaMs)}`}
                onClick={() => elegir(m.n)}
                className={`absolute top-0 h-4 rounded-sm ${m.n === selN ? "bg-amber-500" : "bg-blue-600 hover:bg-blue-500"}`}
                style={{ left: `${pct(m.salidaMs)}%`, width: `${Math.max(0.4, pct(m.llegadaMs) - pct(m.salidaMs))}%` }}
              />
            ))}
          </div>
          <div className="mt-0.5 flex justify-between text-[11px] text-slate-500">
            <span>{hora(inicioLinea)}</span><span>{hora((inicioLinea + finLinea) / 2)}</span><span>{hora(finLinea)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
