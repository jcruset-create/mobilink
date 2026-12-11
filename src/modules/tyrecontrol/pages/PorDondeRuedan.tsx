import { Fragment, useEffect, useMemo, useState } from "react";
import RalentiFlota from "../components/RalentiFlota";
import ResumenFlota from "../components/ResumenFlota";
import { Link, useSearchParams } from "react-router-dom";
import { Route as IconoRuta } from "lucide-react";
import { useEmpresaActiva } from "../contexts/EmpresaActivaContext";
import {
  cargarMapaRegion, COLOR_TIPO, estadoMapaRegion, NOMBRE_TIPO, porDondeRuedanFlota, TIPOS_VIA, consumoVehiculo,
  type ColaRalenti, type RalentiConfig, type EstadoCargaMapa, type PatronUso, type PorTipo, type TrabajoVias, type VehiculoFlotaVias, type ConsumoVehiculo, type ConsumoPeriodo,
} from "../services/porDondeRueda";
import { BarraTipos, Leyenda } from "../components/PorDondeRueda";
import { useOrdenColumnas } from "../hooks/useOrdenColumnas";
import { CabeceraOrden } from "../components/OrdenColumnas";
import { useTyreAuth } from "../contexts/TyreAuthContext";

/**
 * «Por dónde ruedan»: el reparto de km por tipo de vía de cada vehículo
 * marcado, en un periodo. Para comparar el desgaste: un autobús que hace 60 %
 * de ciudad no gasta la goma como uno de autovía. Los vehículos se marcan en
 * su ficha («Analizar por dónde rueda»).
 */

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const num = (n: number) => Math.round(n).toLocaleString("es-ES");

function periodo(clave: string): { desde: string; hasta: string } {
  const hoy = new Date();
  if (clave === "mes") return { desde: iso(new Date(hoy.getFullYear(), hoy.getMonth(), 1)), hasta: iso(hoy) };
  if (clave === "mes-pasado") {
    return { desde: iso(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)), hasta: iso(new Date(hoy.getFullYear(), hoy.getMonth(), 0)) };
  }
  if (clave === "90") return { desde: iso(new Date(Date.now() - 90 * 86_400_000)), hasta: iso(hoy) };
  if (clave === "ano") return { desde: iso(new Date(hoy.getFullYear(), 0, 1)), hasta: iso(hoy) };
  return { desde: iso(new Date(Date.now() - 30 * 86_400_000)), hasta: iso(hoy) };
}
const PERIODOS = [["30", "Últimos 30 días"], ["mes", "Este mes"], ["mes-pasado", "Mes pasado"], ["90", "90 días"], ["ano", "Este año"]] as const;

/** % de un tipo sobre los km con vía conocida. */
const pctDe = (p: PorTipo | null, tipos: readonly string[]) => {
  if (!p) return null;
  const conVia = TIPOS_VIA.filter((t) => t !== "sin_via").reduce((s, t) => s + p[t].km, 0);
  if (conVia <= 0) return null;
  return Math.round((tipos.reduce((s, t) => s + p[t as keyof PorTipo].km, 0) / conVia) * 100);
};

export default function PorDondeRuedan() {
  const [params, setParams] = useSearchParams();
  // La empresa es la activa de la sesión: se elige al entrar y se cambia en la
  // cabecera. Antes, sin nada en la URL, esta pantalla cogía la primera de la
  // lista. El periodo sí sigue en la URL.
  const { empresaId } = useEmpresaActiva();
  const [datos, setDatos] = useState<{
    empresaId: string; clave: string; vehiculos: VehiculoFlotaVias[]; trabajo?: TrabajoVias; litrosHoraRalenti?: number; patron?: PatronUso;
    ralentiConfig?: RalentiConfig; colaRalenti?: ColaRalenti[];
  } | null>(null);
  /** Se sube al cambiar ajustes o tandas del ralentí, para volver a pedir los datos. */
  const [recarga, setRecarga] = useState(0);
  const [error, setError] = useState("");
  /** El vehículo con el consumo día a día desplegado. */
  const [abierto, setAbierto] = useState<string | null>(null);
  const clave = params.get("periodo") || "30";
  /** Pestaña: el reparto por vías (la de siempre) o el ralentí. */
  const vista = params.get("vista") === "ralenti" ? "ralenti" : params.get("vista") === "resumen" ? "resumen" : "vias";
  const poner = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); n.set(k, v); return n; }, { replace: true });

  useEffect(() => {
    if (!empresaId) return;
    let vivo = true;
    porDondeRuedanFlota({ empresaId, ...periodo(clave) })
      .then((r) => { if (vivo) { setDatos({ empresaId, clave, vehiculos: r.vehiculos, trabajo: r.trabajo, litrosHoraRalenti: r.litrosHoraRalenti, patron: r.patron, ralentiConfig: r.ralentiConfig, colaRalenti: r.colaRalenti }); setError(""); } })
      .catch((e) => { if (vivo) setError(e?.message ?? "No se pudo cargar"); });
    return () => { vivo = false; };
  }, [empresaId, clave, recarga]);
  const cargando = !error && (datos?.empresaId !== empresaId || datos?.clave !== clave);

  // Por defecto, los que más ciudad hacen arriba.
  const base = useMemo(
    () => [...(datos?.vehiculos ?? [])].sort((a, b) => (b.pctUrbana ?? -1) - (a.pctUrbana ?? -1)),
    [datos],
  );
  const orden = useOrdenColumnas(base, { matricula: (v) => v.matricula, unidad: (v) => v.numero_unidad });

  const flota = useMemo(() => {
    const p = Object.fromEntries(TIPOS_VIA.map((t) => [t, { km: 0, segundos: 0 }])) as PorTipo;
    for (const v of base) for (const t of TIPOS_VIA) { p[t].km += v.porTipo?.[t].km ?? 0; p[t].segundos += v.porTipo?.[t].segundos ?? 0; }
    return p;
  }, [base]);
  const kmFlota = TIPOS_VIA.reduce((s, t) => s + flota[t].km, 0);

  return (
    <div className="p-4 text-slate-200">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="flex items-center gap-2 text-lg font-bold"><IconoRuta className="h-5 w-5" /> Por dónde ruedan</h1>
        <div className="flex flex-wrap gap-1.5">
          {PERIODOS.map(([k, t]) => (
            <button key={k} onClick={() => poner("periodo", k)}
              className={`rounded-full border px-3 py-1 text-xs font-bold ${clave === k ? "border-sky-500 bg-sky-500/15 text-sky-300" : "border-slate-600 text-slate-400"}`}>
              {t}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-3 flex gap-1 border-b border-slate-700">
        {([["vias", "Por dónde ruedan"], ["resumen", "Resumen"], ["ralenti", "Ralentí"]] as const).map(([k, t]) => (
          <button key={k} id={`vista-${k}`} onClick={() => poner("vista", k)}
            className={`-mb-px border-b-2 px-3 py-1.5 text-sm font-bold ${vista === k ? "border-sky-400 text-sky-300" : "border-transparent text-slate-400 hover:text-slate-200"}`}>
            {t}
          </button>
        ))}
      </div>

      {error && <div className="mb-3 rounded-lg bg-red-500/10 p-3 text-sm text-red-300">{error}</div>}
      {cargando && <div className="text-sm text-slate-400">Cargando…</div>}

      {!cargando && base.length === 0 && vista !== "ralenti" && (
        <div className="rounded-lg border border-slate-700 bg-slate-800/50 p-4 text-sm text-slate-400">
          Ningún vehículo de esta empresa está marcado. Se marca en la ficha del vehículo: «Analizar por dónde rueda».
        </div>
      )}

      {!cargando && base.length > 0 && vista === "resumen" && (
        <ResumenFlota vehiculos={base} patron={datos?.patron} litrosHoraDefecto={datos?.litrosHoraRalenti ?? 2.5} />
      )}

      {/* El ralentí se enseña aunque no haya ninguno marcado: desde aquí se planifican las tandas que los marcan. */}
      {!cargando && vista === "ralenti" && empresaId && (
        <RalentiFlota vehiculos={base} config={datos?.ralentiConfig} cola={datos?.colaRalenti ?? []} empresaId={empresaId}
          onCambiado={() => setRecarga((n) => n + 1)} />
      )}

      {!cargando && base.length > 0 && vista === "vias" && (
        <div className="grid gap-4">
          <div className="rounded-lg bg-slate-800 p-3">
            <div className="mb-2 flex flex-wrap items-baseline gap-2">
              <span className="text-[11px] font-bold uppercase text-slate-400">Todos los marcados</span>
              <span className="text-sm font-black tabular-nums">{num(kmFlota)} km</span>
              <span className="text-xs text-slate-500">{base.length} vehículos</span>
            </div>
            <BarraTipos porTipo={flota} alto="h-4" />
            <div className="mt-2"><Leyenda /></div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-700">
            <table className="w-full text-xs">
              <thead className="bg-slate-800 text-[10px] uppercase text-slate-400">
                <tr>
                  <th className="px-2 py-2 text-left"><CabeceraOrden col="unidad" orden={orden}>Nº unidad</CabeceraOrden></th>
                  <th className="px-2 py-2 text-left"><CabeceraOrden col="matricula" orden={orden}>Matrícula</CabeceraOrden></th>
                  <th className="px-2 py-2 text-right">Días</th>
                  <th className="px-2 py-2 text-right">Km</th>
                  <th className="min-w-[180px] px-2 py-2 text-left">Reparto</th>
                  <th className="px-2 py-2 text-right" style={{ color: COLOR_TIPO.urbana }}>% {NOMBRE_TIPO.urbana}</th>
                  <th className="px-2 py-2 text-right">% Autopista + autovía</th>
                  <th className="px-2 py-2 text-right">% Carretera</th>
                  <th className="px-2 py-2 text-right" title="Litros ÷ km del periodo, del contador del aparato de Movertis">Consumo</th>
                </tr>
              </thead>
              <tbody>
                {orden.filas.map((v) => (
                  <Fragment key={v.vehiculoId}>
                  <tr className="border-t border-slate-700/60 hover:bg-slate-800/60">
                    <td className="px-2 py-1.5 tabular-nums text-slate-300">{v.numero_unidad ?? "—"}</td>
                    <td className="px-2 py-1.5">
                      <Link to={`/tyrecontrol/vehiculos/${v.vehiculoId}`} className="font-bold text-sky-300 hover:underline">{v.matricula ?? "—"}</Link>
                      {!v.activo && <span className="ml-1 text-[10px] text-slate-500">(desmarcado)</span>}
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{v.dias}</td>
                    <td className="px-2 py-1.5 text-right font-bold tabular-nums">{num(v.km)}</td>
                    <td className="px-2 py-1.5">{v.porTipo ? <BarraTipos porTipo={v.porTipo} /> : <EstadoSinDatos estado={v.estado} />}</td>
                    <td className="px-2 py-1.5 text-right font-bold tabular-nums">{v.pctUrbana == null ? "—" : `${Math.round(v.pctUrbana)} %`}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{pctDe(v.porTipo, ["autopista", "autovia"]) ?? "—"}{v.porTipo ? " %" : ""}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{pctDe(v.porTipo, ["nacional", "autonomica", "local"]) ?? "—"}{v.porTipo ? " %" : ""}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      <CeldaConsumo c={v.consumo ?? null} abierto={abierto === v.vehiculoId}
                        onClick={() => setAbierto(abierto === v.vehiculoId ? null : v.vehiculoId)} />
                    </td>
                  </tr>
                  {abierto === v.vehiculoId && (
                    <tr><td colSpan={9} className="bg-slate-900/60 px-3 py-3">
                      <ConsumoDiaADia vehiculoId={v.vehiculoId} titulo={`${v.matricula ?? "—"}${v.numero_unidad ? ` · Nº ${v.numero_unidad}` : ""}`} {...periodo(clave)} />
                    </td></tr>
                  )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {datos.trabajo && <LineaTrabajo t={datos.trabajo} />}
          <CargaMapaRegion />
          <div className="text-[11px] text-slate-500">
            Calculado cada mañana con el GPS de Movertis (un punto cada ~10 s) pegado al mapa de OpenStreetMap.
            Los % son sobre los km con vía conocida; «sin vía» (cocheras, saltos del GPS) no cuenta.
            <br />
            Consumo: litros ÷ km del periodo según el contador del aparato de Movertis (una lectura cada madrugada, desde el 27/11/2026).{" "}
            <span className="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-400" />fiable (más de 300 km){" "}
            <span className="ml-2 mr-1 inline-block h-2 w-2 rounded-full bg-amber-400" />orientativo (pocos km o algún día descartado){" "}
            <span className="ml-2 mr-1 inline-block h-2 w-2 rounded-full bg-rose-500" />no fiable (contador de litros parado o cifra imposible).
          </div>
        </div>
      )}
    </div>
  );
}

/** Por qué un vehículo marcado aún no tiene reparto. */
function EstadoSinDatos({ estado }: { estado?: VehiculoFlotaVias["estado"] }) {
  if (!estado) return <span className="text-slate-500">sin datos todavía</span>;
  const cls = estado.tono === "error" ? "text-rose-300" : estado.tono === "aviso" ? "text-amber-300" : "text-slate-400";
  return <span className={`text-[11px] ${cls}`} title={estado.texto}>{estado.texto.length > 90 ? `${estado.texto.slice(0, 90)}…` : estado.texto}</span>;
}

/** Cómo va el trabajo de cada mañana y el mapa, para no tener que adivinarlo. */
function LineaTrabajo({ t }: { t: TrabajoVias }) {
  const fecha = (s: string) => new Date(s).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const v = t.ultimaVuelta;
  return (
    <div className={`rounded-lg px-3 py-2 text-[11px] ${t.mapa.teselas === 0 ? "bg-amber-500/10 text-amber-200" : "bg-slate-800/60 text-slate-400"}`}>
      <div>
        <b>Trabajo de cada mañana</b> ({t.ventana.desde}:00–{t.ventana.hasta}:00):{" "}
        {v ? <>última vuelta el {fecha(v.at)} · {v.resumen}</> : "todavía no ha hecho ninguna vuelta desde que se reinició el servidor."}
      </div>
      <div>
        <b>Mapa de carreteras:</b>{" "}
        {t.mapa.teselas === 0
          ? "no se ha cargado ningún trozo todavía. Sin mapa no se puede clasificar ningún día."
          : `${t.mapa.teselas.toLocaleString("es-ES")} trozos cargados${t.mapa.ultimaCarga ? `, el último el ${fecha(t.mapa.ultimaCarga)}` : ""}.`}
      </div>
    </div>
  );
}

/**
 * Cargar de una vez el mapa de carreteras de Cataluña desde Geofabrik, para no
 * depender de Overpass (que a ratos no contesta al servidor). Solo super-admin.
 */
function CargaMapaRegion() {
  const { perfil } = useTyreAuth();
  const [estado, setEstado] = useState<EstadoCargaMapa | null>(null);
  const [error, setError] = useState("");
  const enMarcha = !!estado && !["hecho", "error"].includes(estado.fase);

  useEffect(() => {
    if (!perfil?.es_superadmin) return;
    let vivo = true;
    const leer = () => estadoMapaRegion().then((r) => { if (vivo) setEstado(r.estado); }).catch(() => undefined);
    void leer();
    const t = setInterval(() => { if (enMarcha) void leer(); }, 5_000);
    return () => { vivo = false; clearInterval(t); };
  }, [perfil?.es_superadmin, enMarcha]);

  if (!perfil?.es_superadmin) return null;

  async function cargar() {
    if (!window.confirm("Se descarga el mapa de carreteras de Cataluña (unos 250 MB) y se guarda en la base. Tarda unos minutos y solo hace falta una vez. ¿Seguir?")) return;
    setError("");
    try { setEstado(await cargarMapaRegion("cataluna")); } catch (e) { setError(e instanceof Error ? e.message : "Error"); }
  }

  const cls = estado?.fase === "error" ? "text-rose-300" : estado?.fase === "hecho" ? "text-emerald-300" : "text-sky-300";
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-800/60 px-3 py-2 text-[11px] text-slate-400">
      <span><b>Mapa de Cataluña de una vez</b> (sin depender de Overpass):</span>
      {estado && (
        <span className={cls}>
          {estado.fase === "error" ? `error: ${estado.error}` : estado.detalle}
          {enMarcha && " …"}
        </span>
      )}
      {error && <span className="text-rose-300">{error}</span>}
      <button onClick={() => void cargar()} disabled={enMarcha}
        className="ml-auto rounded-lg border border-sky-600 px-2.5 py-1 font-bold text-sky-300 hover:bg-sky-500/10 disabled:opacity-40">
        {estado?.fase === "hecho" ? "Volver a cargar" : "Cargar mapa de Cataluña"}
      </button>
    </div>
  );
}


/** La cifra del periodo con su fiabilidad. Se pulsa para ver el día a día. */
function CeldaConsumo({ c, abierto, onClick }: { c: ConsumoPeriodo | null; abierto: boolean; onClick: () => void }) {
  if (!c) return <span className="text-slate-500" title="El aparato no da el gasóleo">—</span>;
  const vida = c.vida != null ? ` · toda la vida: ${coma(c.vida)} L/100 km` : "";
  const punto = c.fiabilidad === "alta" ? "bg-emerald-400" : c.fiabilidad === "media" ? "bg-amber-400" : "bg-rose-500";
  const titulo = c.fiabilidad === "alta" ? `Fiabilidad alta${vida}`
    : `${c.fiabilidad === "media" ? "Fiabilidad media" : c.fiabilidad === "no_fiable" ? "No fiable" : "Sin cifra"}${c.motivo ? `: ${c.motivo}` : ""}${vida}`;
  return (
    <button onClick={onClick} aria-expanded={abierto} title={titulo}
      className="inline-flex items-center gap-1.5 border-b border-dashed border-sky-500 text-right hover:text-sky-300">
      {c.fiabilidad && <span className={`inline-block h-2 w-2 rounded-full ${punto}`} />}
      {c.l100 != null ? (
        <span className={`font-bold ${c.fiabilidad === "alta" ? "text-slate-100" : "text-slate-300"}`}>
          {coma(c.l100)} <span className="font-semibold text-slate-400">L/100 km</span>
        </span>
      ) : (
        <span className={`text-[11px] ${c.fiabilidad === "no_fiable" ? "text-rose-300" : "text-slate-400"}`}>{c.motivo ?? "—"}</span>
      )}
      <span className="text-[9px] text-sky-400">{abierto ? "▲" : "▼"}</span>
    </button>
  );
}

const coma = (v: number | null, dec = 1) => (v == null ? "—" : v.toFixed(dec).replace(".", ","));
const diaMes = (iso: string) => iso.slice(0, 10).split("-").reverse().slice(0, 2).join("/");

/** Lo que se despliega al pulsar el consumo medio: km y litros de cada día del periodo. */
function ConsumoDiaADia({ vehiculoId, titulo, desde, hasta }: { vehiculoId: string; titulo: string; desde: string; hasta: string }) {
  const [d, setD] = useState<ConsumoVehiculo | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let vivo = true;
    consumoVehiculo(vehiculoId, { desde, hasta })
      .then((r) => { if (vivo) { setD(r); setError(""); } })
      .catch((e) => { if (vivo) setError(e?.message ?? "No se pudo cargar"); });
    return () => { vivo = false; };
  }, [vehiculoId, desde, hasta]);
  if (error) return <div className="text-xs text-red-300">{error}</div>;
  if (!d || d.desde !== desde || d.hasta !== hasta) return <div className="text-xs text-slate-400">Cargando…</div>;
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-baseline gap-3">
        <b className="text-[13px] text-slate-100">{titulo} · día a día</b>
        <span className="text-[11px] text-slate-400">
          contador del aparato · lectura cada madrugada a las 04:00{d.primeraFoto ? ` · datos desde el ${d.primeraFoto.split("-").reverse().join("/")}` : ""}
        </span>
      </div>
      {d.dias.length === 0 ? (
        <div className="text-xs text-slate-400">No hay dos lecturas seguidas del contador en este periodo.</div>
      ) : (
        <table className="w-full max-w-[560px] text-xs">
          <thead className="text-[10px] uppercase text-slate-500">
            <tr>
              <th className="py-1 text-left font-semibold">Día</th>
              <th className="py-1 text-right font-semibold">Km</th>
              <th className="py-1 text-right font-semibold">Litros</th>
              <th className="py-1 text-right font-semibold">L/100 km</th>
            </tr>
          </thead>
          <tbody>
            {d.dias.map((x) => (
              <tr key={x.fecha} className="border-t border-slate-700/60" title={x.aviso ?? undefined}>
                <td className="py-1 text-slate-300">
                  {diaMes(x.fecha)}{x.aviso && <span className="ml-1 text-amber-400">⚠</span>}
                  {(x.horas ?? 0) > 36 && (
                    <span className="ml-1.5 rounded bg-amber-500/15 px-1 text-[10px] text-amber-300" title="Faltó la lectura de madrugada: este tramo junta varios días">
                      {Math.round((x.horas ?? 0) / 24)} días
                    </span>
                  )}
                </td>
                <td className="py-1 text-right tabular-nums">{coma(x.km, 0)}</td>
                <td className="py-1 text-right tabular-nums">{coma(x.litros, 0)}</td>
                <td className="py-1 text-right font-bold tabular-nums">{coma(x.l100)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-500 font-bold">
              <td className="py-1">Periodo</td>
              <td className="py-1 text-right tabular-nums">{coma(d.total.km, 0)}</td>
              <td className="py-1 text-right tabular-nums">{coma(d.total.litros, 0)}</td>
              <td className="py-1 text-right tabular-nums">{coma(d.total.l100)}</td>
            </tr>
          </tfoot>
        </table>
      )}
      <div className="mt-1.5 text-[10px] text-slate-500">
        Los días de menos de 50 km salen sin L/100 km. Un día sin moverse sale con 0. ⚠ = el contador bajó o dio un salto imposible: ese dato no se cuenta. «2 días» = faltó una lectura de madrugada y el tramo junta los dos.
      </div>
    </div>
  );
}
