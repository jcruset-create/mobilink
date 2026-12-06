import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Fuel } from "lucide-react";

import { ColumnChart } from "../components/informes/charts";
import ParametrosRalenti from "../components/ParametrosRalenti";
import { useEmpresaActiva } from "../contexts/EmpresaActivaContext";
import { useTyreAuth } from "../contexts/TyreAuthContext";
import {
  ahorroConseguido, evitable, precioVigente, resumenRalenti, variacionPct,
  type FiabilidadRalenti, type RalentiVehiculo, type ResumenRalenti,
} from "../services/ralenti";
import { descargarCSV } from "../utils/exportar";

/**
 * «Ralentí y eficiencia energética».
 *
 * Cuánto tiempo pasa la flota con el motor en marcha y parada, y lo que eso
 * cuesta en gasóleo, euros y CO₂.
 *
 * Tres clases de cifra, y la pantalla no las mezcla:
 *   · REAL — horas de motor, km y litros totales: del contador del aparato.
 *   · MEDIDO — horas al ralentí: motor menos marcha del GPS. Solo de los
 *     vehículos con el GPS analizado (se marcan en su ficha).
 *   · ESTIMADO (≈) — litros, euros y CO₂ al ralentí: horas × litros por hora.
 *
 * Del resto de la flota no se da ralentí: se da «km por hora de motor», que
 * es real y orienta, pero no es lo mismo y se enseña aparte.
 */

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const ayer = () => new Date(Date.now() - 86_400_000);
function periodo(clave: string): { desde: string; hasta: string } {
  const hoy = new Date();
  // Hasta AYER: el día de hoy no se cierra hasta la foto de mañana.
  if (clave === "7") return { desde: iso(new Date(Date.now() - 7 * 86_400_000)), hasta: iso(ayer()) };
  if (clave === "mes") return { desde: iso(new Date(hoy.getFullYear(), hoy.getMonth(), 1)), hasta: iso(hoy.getDate() === 1 ? hoy : ayer()) };
  if (clave === "mes-pasado") return { desde: iso(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)), hasta: iso(new Date(hoy.getFullYear(), hoy.getMonth(), 0)) };
  if (clave === "90") return { desde: iso(new Date(Date.now() - 90 * 86_400_000)), hasta: iso(ayer()) };
  return { desde: iso(new Date(Date.now() - 30 * 86_400_000)), hasta: iso(ayer()) };
}
const PERIODOS = [["7", "7 días"], ["30", "30 días"], ["mes", "Este mes"], ["mes-pasado", "Mes pasado"], ["90", "90 días"]] as const;

const n0 = (v: number) => Math.round(v).toLocaleString("es-ES");
const n1 = (v: number | null | undefined) => (v == null ? "—" : v.toLocaleString("es-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const horas = (v: number | null | undefined) => (v == null ? "—" : `${n1(v)} h`);
const euros = (v: number | null | undefined) => (v == null ? "—" : `≈ ${n0(v)} €`);
const eurL = (v: number, dec: number) => v.toLocaleString("es-ES", { minimumFractionDigits: dec, maximumFractionDigits: dec });
const dm = (f: string) => f.split("-").reverse().slice(0, 2).join("/");
const dma = (f: string) => f.split("-").reverse().join("/");

const FIAB: Record<FiabilidadRalenti, { texto: string; cls: string }> = {
  alta: { texto: "Alta", cls: "bg-emerald-500/15 text-emerald-300" },
  media: { texto: "Media", cls: "bg-amber-500/15 text-amber-300" },
  no_fiable: { texto: "No fiable", cls: "bg-rose-500/15 text-rose-300" },
  sin_horas_motor: { texto: "Sin horas de motor", cls: "bg-slate-600/40 text-slate-300" },
  sin_datos: { texto: "Sin dos lecturas", cls: "bg-slate-600/40 text-slate-300" },
};

/** «▲ 12 %» en rojo si sube (peor) o «▼ 8 %» en verde si baja. */
function Variacion({ pct }: { pct: number | null }) {
  if (pct == null) return <span className="text-slate-500">sin periodo anterior</span>;
  if (pct === 0) return <span className="text-slate-400">igual que el periodo anterior</span>;
  return (
    <span className={pct > 0 ? "text-rose-300" : "text-emerald-300"}>
      {pct > 0 ? "▲" : "▼"} {n1(Math.abs(pct))} % sobre el periodo anterior
    </span>
  );
}

function Cifra({ id, titulo, valor, pie, tono = "" }: { id?: string; titulo: string; valor: string; pie?: React.ReactNode; tono?: string }) {
  return (
    <div id={id} className="rounded-lg bg-slate-800 p-3">
      <div className="text-[10px] font-bold uppercase text-slate-400">{titulo}</div>
      <div className={`text-xl font-black tabular-nums ${tono}`}>{valor}</div>
      {pie && <div className="mt-0.5 text-[11px] text-slate-400">{pie}</div>}
    </div>
  );
}

export default function RalentiEficiencia() {
  const [params, setParams] = useSearchParams();
  const { empresaId } = useEmpresaActiva();
  const { perfil } = useTyreAuth();
  const puedeEditar = perfil?.rol === "administrador";
  const clave = params.get("periodo") || "30";
  const [datos, setDatos] = useState<{ empresaId: string; clave: string; r: ResumenRalenti } | null>(null);
  const [error, setError] = useState("");
  const [recarga, setRecarga] = useState(0);
  const [grafico, setGrafico] = useState<"horas" | "coste">("horas");
  const [verParametros, setVerParametros] = useState(false);
  const [fTipo, setFTipo] = useState("");
  const [fBase, setFBase] = useState("");
  const [exportando, setExportando] = useState(false);
  const poner = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); n.set(k, v); return n; }, { replace: true });

  useEffect(() => {
    if (!empresaId) return;
    let vivo = true;
    resumenRalenti({ empresaId, ...periodo(clave) })
      .then((r) => { if (vivo) { setDatos({ empresaId, clave, r }); setError(""); } })
      .catch((e) => { if (vivo) setError(e?.message ?? "No se pudo cargar"); });
    return () => { vivo = false; };
  }, [empresaId, clave, recarga]);
  const cargando = !error && (datos?.empresaId !== empresaId || datos?.clave !== clave);
  const r = cargando ? null : datos?.r ?? null;

  const tipos = useMemo(() => [...new Set((r?.vehiculos ?? []).map((v) => v.tipo).filter(Boolean) as string[])].sort(), [r]);
  const bases = useMemo(() => [...new Set((r?.vehiculos ?? []).map((v) => v.base).filter(Boolean) as string[])].sort(), [r]);
  const pasa = (v: RalentiVehiculo) => (!fTipo || v.tipo === fTipo) && (!fBase || v.base === fBase);
  const medidos = useMemo(() => (r?.vehiculos ?? []).filter((v) => v.conGps).filter(pasa)
    .sort((a, b) => (b.pctRalenti ?? -1) - (a.pctRalenti ?? -1)), [r, fTipo, fBase]); // eslint-disable-line react-hooks/exhaustive-deps
  const resto = useMemo(() => (r?.vehiculos ?? []).filter((v) => !v.conGps && v.kmPorHoraMotor != null).filter(pasa)
    .sort((a, b) => (a.kmPorHoraMotor ?? 0) - (b.kmPorHoraMotor ?? 0)), [r, fTipo, fBase]); // eslint-disable-line react-hooks/exhaustive-deps

  const t = r?.totales;
  const ev = r && t ? evitable(t, r.config.objetivoPct) : null;
  const ah = r && t ? ahorroConseguido(t, r.anterior) : null;
  const vigente = r ? precioVigente(r.precios, iso(new Date())) : null;

  const CABECERAS = ["Matrícula", "Unidad", "Tipo", "Base", "Ralentí medido", "Horas de motor (real)", "Km (real)", "Litros totales (real)", "Km por hora de motor",
    "Horas en marcha (GPS)", "Horas al ralentí (medido)", "% ralentí", "Fiabilidad", "L/h aplicados", "Litros al ralentí (estimado)", "Coste al ralentí € (estimado)", "CO₂ al ralentí kg (estimado)"];
  const fila = (v: RalentiVehiculo) => [v.matricula ?? "", v.numeroUnidad ?? "", v.tipo ?? "", v.base ?? "", v.horasRalenti != null ? "Sí" : "No",
    v.horasMotor, v.km, v.litros, v.kmPorHoraMotor, v.horasMarcha, v.horasRalenti, v.pctRalenti, v.fiabilidad ? FIAB[v.fiabilidad].texto : "",
    v.litrosHora, v.litrosRalenti, v.costeRalenti, v.kgCo2Ralenti];
  const paraExportar = () => (r?.vehiculos ?? []).filter(pasa).filter((v) => v.horasMotor > 0 || v.conGps);

  function exportarCSV() {
    if (!r) return;
    descargarCSV(`ralenti_${r.desde}_${r.hasta}`, CABECERAS, paraExportar().map(fila));
  }
  async function exportarExcel() {
    if (!r || !t) return;
    setExportando(true);
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.utils.book_new();
      const resumen: (string | number | null)[][] = [
        ["Ralentí y eficiencia energética"], [`Del ${dma(r.desde)} al ${dma(r.hasta)}`], [],
        ["Vehículos activos", t.vehiculos], ["Con horas de motor", t.conHorasMotor], ["Con ralentí medido (GPS analizado)", t.conRalentiMedido], [],
        ["REAL (contador del aparato)"], ["Horas de motor de la flota", t.horasMotorFlota], ["Km de la flota", t.kmFlota], ["Litros totales de la flota", t.litrosFlota], [],
        ["MEDIDO (solo vehículos con GPS analizado)"], ["Horas de motor", t.horasMotorMedidos], ["Horas en marcha", t.horasMarcha], ["Horas al ralentí", t.horasRalenti], ["% ralentí", t.pctRalenti], [],
        ["ESTIMADO (horas al ralentí × litros por hora)"], ["Litros al ralentí", t.litrosRalenti], ["Coste €", t.costeRalenti], ["CO₂ kg", t.kgCo2Ralenti],
        ["Litros por hora aplicados (general)", r.config.litrosHora], ["kg de CO₂ por litro", r.config.kgCo2Litro],
        ["Precio del gasóleo", r.precios.length ? "Según histórico (hoja Precios)" : `${r.precioPorDefectoEurLitro} €/L (por defecto)`], [],
        ["Objetivo de % ralentí", r.config.objetivoPct], ["Coste potencialmente evitable €", ev?.coste ?? null], ["Ahorro conseguido sobre el periodo anterior €", ah?.coste ?? null],
      ];
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(resumen), "Resumen");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([CABECERAS, ...paraExportar().map(fila)]), "Vehículos");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ["Día", "Horas de motor (real)", "Horas al ralentí (medido)", "Litros al ralentí (estimado)", "Coste € (estimado)"],
        ...r.dias.map((d) => [d.fecha, d.horasMotor, d.horasRalenti, d.litrosRalenti, d.costeRalenti]),
      ]), "Días");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Desde", "€/L"], ...r.precios.map((p) => [p.desde, p.eurLitro])]), "Precios");
      XLSX.writeFile(wb, `ralenti_${r.desde}_${r.hasta}.xlsx`);
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo exportar"); } finally { setExportando(false); }
  }

  const boton = "rounded-lg border border-slate-600 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50";
  const sel = "rounded border border-slate-600 bg-slate-900 px-2 py-1 text-xs text-slate-200";

  return (
    <div className="p-4 text-slate-200">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="flex items-center gap-2 text-lg font-bold"><Fuel className="h-5 w-5" /> Ralentí y eficiencia energética</h1>
        <div className="no-imprimir flex flex-wrap gap-1.5">
          {PERIODOS.map(([k, txt]) => (
            <button key={k} id={`periodo-${k}`} onClick={() => poner("periodo", k)}
              className={`rounded-full border px-3 py-1 text-xs font-bold ${clave === k ? "border-sky-500 bg-sky-500/15 text-sky-300" : "border-slate-600 text-slate-400"}`}>
              {txt}
            </button>
          ))}
        </div>
        <div className="no-imprimir ml-auto flex flex-wrap gap-1.5">
          <button id="ralenti-csv" className={boton} disabled={!r} onClick={exportarCSV}>CSV</button>
          <button id="ralenti-excel" className={boton} disabled={!r || exportando} onClick={exportarExcel}>{exportando ? "Exportando…" : "Excel"}</button>
          <button id="ralenti-pdf" className={boton} disabled={!r} onClick={() => window.print()} title="Imprimir o guardar como PDF">Imprimir / PDF</button>
          <button id="ralenti-parametros" className={boton} disabled={!r} onClick={() => setVerParametros((v) => !v)}>{verParametros ? "Cerrar parámetros" : "Parámetros"}</button>
        </div>
      </div>

      {error && <div className="mb-3 rounded-lg bg-red-500/10 p-3 text-sm text-red-300">{error}</div>}
      {cargando && <div className="text-sm text-slate-400">Cargando…</div>}

      {r && t && (
        <div className="grid gap-4">
          <div className="text-xs text-slate-400">
            Del {dma(r.desde)} al {dma(r.hasta)}
            {r.recortado && <span className="ml-2 text-amber-300">· recortado a los últimos {r.diasMax} días, que es lo máximo de una vez</span>}
          </div>

          {r.faltaMigracion && (
            <div id="aviso-migracion" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
              Los parámetros todavía no se pueden guardar: falta aplicar la migración <b>tyrecontrol_ralenti_config.sql</b>.
              Mientras tanto se calcula con los valores por defecto ({n1(r.configPorDefecto.litrosHora)} L/h, {eurL(r.precioPorDefectoEurLitro, 2)} €/L).
            </div>
          )}

          {verParametros && (
            <ParametrosRalenti empresaId={r.empresaId} resumen={r} puedeEditar={puedeEditar && !r.faltaMigracion}
              alGuardar={() => setRecarga((n) => n + 1)} />
          )}

          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <Cifra id="kpi-pct" titulo="Ralentí sobre horas de motor" tono="text-amber-300"
              valor={t.pctRalenti == null ? "—" : `${n1(t.pctRalenti)} %`}
              pie={<>
                {r.config.objetivoPct != null && <div>objetivo: {n1(r.config.objetivoPct)} %</div>}
                {r.anterior?.pctRalenti != null && t.pctRalenti != null
                  ? <div>antes {n1(r.anterior.pctRalenti)} % ({t.pctRalenti > r.anterior.pctRalenti ? "peor" : t.pctRalenti < r.anterior.pctRalenti ? "mejor" : "igual"})</div>
                  : <div>sin periodo anterior</div>}
              </>} />
            <Cifra id="kpi-horas" titulo="Horas al ralentí (medido)" valor={horas(t.horasRalenti)}
              pie={<>de {horas(t.horasMotorMedidos)} de motor · <Variacion pct={variacionPct(t.horasRalenti, r.anterior?.horasRalenti)} /></>} />
            <Cifra id="kpi-coste" titulo="Coste del ralentí (estimado)" valor={euros(t.costeRalenti)}
              pie={<>≈ {n0(t.litrosRalenti)} L · <Variacion pct={variacionPct(t.costeRalenti, r.anterior?.costeRalenti)} /></>} />
            <Cifra id="kpi-co2" titulo="CO₂ del ralentí (estimado)" valor={`≈ ${n0(t.kgCo2Ralenti)} kg`}
              pie={`${r.config.kgCo2Litro.toLocaleString("es-ES")} kg por litro de gasóleo`} />
          </div>

          <div className="grid grid-cols-1 gap-2 lg:grid-cols-3">
            <Cifra id="kpi-total" titulo="Coste total del ralentí" valor={euros(t.costeRalenti)} pie="Todo el ralentí medido, valorado. Parte es inevitable (paradas, semáforos, puertas)." />
            <Cifra id="kpi-evitable" titulo="Potencialmente evitable" valor={ev ? euros(ev.coste) : "—"} tono={ev && ev.coste > 0 ? "text-rose-300" : ""}
              pie={ev ? `${horas(ev.horas)} por encima del objetivo del ${n1(r.config.objetivoPct)} %. No es ahorro: es lo que se iría cumpliéndolo.`
                : "Pon un objetivo de % de ralentí en Parámetros para calcularlo."} />
            <Cifra id="kpi-ahorro" titulo="Ahorro conseguido" valor={ah ? `${ah.coste < 0 ? "−" : ""}≈ ${n0(Math.abs(ah.coste))} €` : "—"}
              tono={ah ? (ah.coste > 0 ? "text-emerald-300" : ah.coste < 0 ? "text-rose-300" : "") : ""}
              pie={ah ? (ah.coste >= 0 ? `${horas(ah.horas)} menos que con el % del periodo anterior.` : `${horas(Math.abs(ah.horas))} MÁS que con el % del periodo anterior: ha ido a peor.`)
                : "Hace falta un periodo anterior con ralentí medido para comparar."} />
          </div>

          <div id="cobertura" className="rounded-lg border border-slate-700 bg-slate-800/60 p-3 text-xs text-slate-300">
            <b>De dónde salen las cifras.</b> El ralentí está medido en <b>{t.conRalentiMedido}</b> de {t.vehiculos} vehículos activos: los que tienen el GPS analizado
            (se marcan en su ficha, «Analizar por dónde rueda»). Las horas son <b>medidas</b> (horas de motor del aparato menos tiempo en marcha del GPS);
            los litros, los euros y el CO₂ son <b>estimados</b> (≈): horas × {n1(r.config.litrosHora)} L/h
            {r.litrosPorTipo.length > 0 && " (o los del tipo de vehículo)"} × el precio del gasóleo de cada día
            {r.precioPorDefecto ? <> (<span className="text-amber-300">sin precio puesto: {eurL(r.precioPorDefectoEurLitro, 2)} €/L por defecto</span>)</> : vigente ? ` (hoy ${eurL(vigente.eurLitro, 3)} €/L)` : ""}.
            Los días sin GPS o con un contador que no cuadra <b>no se cuentan</b>. Movertis no da el consumo al ralentí.
          </div>

          <div className="rounded-lg bg-slate-800 p-3">
            <div className="mb-2 flex items-center gap-2">
              <div className="text-sm font-bold">Evolución diaria</div>
              <div className="no-imprimir ml-auto flex gap-1">
                {([["horas", "Horas al ralentí"], ["coste", "Coste ≈ €"]] as const).map(([k, txt]) => (
                  <button key={k} id={`grafico-${k}`} onClick={() => setGrafico(k)}
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${grafico === k ? "border-amber-400 bg-amber-400/15 text-amber-300" : "border-slate-600 text-slate-400"}`}>{txt}</button>
                ))}
              </div>
            </div>
            {r.dias.some((d) => d.horasRalenti > 0)
              ? <ColumnChart color="#fbbf24" height={150}
                  items={r.dias.map((d) => ({ etiqueta: r.dias.length > 45 ? "" : dm(d.fecha), valor: Math.round(grafico === "horas" ? d.horasRalenti : d.costeRalenti) }))} />
              : <div className="text-sm text-slate-500">No hay ralentí medido en este periodo.</div>}
          </div>

          {(tipos.length > 1 || bases.length > 1) && (
            <div className="no-imprimir flex flex-wrap items-center gap-2 text-xs text-slate-400">
              Filtrar las tablas:
              {tipos.length > 1 && <select id="filtro-tipo" className={sel} value={fTipo} onChange={(e) => setFTipo(e.target.value)}><option value="">Todos los tipos</option>{tipos.map((x) => <option key={x}>{x}</option>)}</select>}
              {bases.length > 1 && <select id="filtro-base" className={sel} value={fBase} onChange={(e) => setFBase(e.target.value)}><option value="">Todas las bases</option>{bases.map((x) => <option key={x}>{x}</option>)}</select>}
            </div>
          )}

          <div>
            <div className="mb-1 text-sm font-bold">Vehículos con el ralentí medido <span className="font-normal text-slate-400">· de más a menos %</span></div>
            <div className="overflow-x-auto rounded-lg border border-slate-700">
              <table id="tabla-medidos" className="w-full text-xs">
                <thead className="bg-slate-800 text-left text-[10px] uppercase text-slate-400">
                  <tr>
                    <th className="p-2">Vehículo</th><th className="p-2">Tipo</th><th className="p-2">Base</th>
                    <th className="p-2 text-right">Motor</th><th className="p-2 text-right">En marcha</th><th className="p-2 text-right">Ralentí</th><th className="p-2 text-right">%</th>
                    <th className="p-2 text-right">≈ Litros</th><th className="p-2 text-right">≈ Coste</th><th className="p-2 text-right">≈ CO₂</th><th className="p-2">Fiabilidad</th>
                  </tr>
                </thead>
                <tbody>
                  {medidos.length === 0 && <tr><td colSpan={11} className="p-3 text-slate-500">Ningún vehículo con el GPS analizado{fTipo || fBase ? " con ese filtro" : ""}.</td></tr>}
                  {medidos.map((v) => (
                    <tr key={v.vehiculoId} className="border-t border-slate-700/60">
                      <td className="p-2 font-bold"><Link className="text-sky-300 hover:underline" to={`/tyrecontrol/vehiculos/${v.vehiculoId}`}>{v.matricula ?? "—"}</Link>{v.numeroUnidad && <span className="ml-1 font-normal text-slate-400">· {v.numeroUnidad}</span>}</td>
                      <td className="p-2 text-slate-300">{v.tipo ?? "—"}</td><td className="p-2 text-slate-300">{v.base ?? "—"}</td>
                      <td className="p-2 text-right tabular-nums">{horas(v.horasRalenti != null ? (v.horasMarcha ?? 0) + v.horasRalenti : null)}</td>
                      <td className="p-2 text-right tabular-nums">{horas(v.horasMarcha)}</td>
                      <td className="p-2 text-right font-bold tabular-nums text-amber-300">{horas(v.horasRalenti)}</td>
                      <td className={`p-2 text-right font-bold tabular-nums ${r.config.objetivoPct != null && v.pctRalenti != null && v.pctRalenti > r.config.objetivoPct ? "text-rose-300" : ""}`}>{v.pctRalenti == null ? "—" : `${n1(v.pctRalenti)} %`}</td>
                      <td className="p-2 text-right tabular-nums">{v.litrosRalenti == null ? "—" : n0(v.litrosRalenti)}</td>
                      <td className="p-2 text-right tabular-nums">{v.costeRalenti == null ? "—" : `${n0(v.costeRalenti)} €`}</td>
                      <td className="p-2 text-right tabular-nums">{v.kgCo2Ralenti == null ? "—" : `${n0(v.kgCo2Ralenti)} kg`}</td>
                      <td className="p-2">{v.fiabilidad && <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${FIAB[v.fiabilidad].cls}`} title={v.tramosMalos ? `${v.tramosMalos} día(s) sin contar` : undefined}>{FIAB[v.fiabilidad].texto}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="no-imprimir mt-1 text-[11px] text-slate-500">El detalle día a día de cada uno está en <Link className="text-sky-300 hover:underline" to="/tyrecontrol/por-donde-ruedan?vista=ralenti">Por dónde ruedan → Ralentí</Link>.</div>
          </div>

          <div>
            <div className="mb-1 text-sm font-bold">Resto de la flota: km por hora de motor <span className="font-normal text-slate-400">· los más bajos primero</span></div>
            <div className="mb-2 text-[11px] text-slate-400">
              De estos {resto.length} vehículos no hay GPS analizado, así que <b>no se sabe su ralentí</b> y no entran en ninguna cifra de arriba. Lo que sí es real es cuántos km hacen por cada hora de motor:
              cuanto más bajo, más rato con el motor en marcha sin avanzar. El tráfico de ciudad también lo baja, así que es un indicio para saber a cuál marcar el GPS, no una medida.
            </div>
            <div className="overflow-x-auto rounded-lg border border-slate-700">
              <table id="tabla-resto" className="w-full text-xs">
                <thead className="bg-slate-800 text-left text-[10px] uppercase text-slate-400">
                  <tr><th className="p-2">Vehículo</th><th className="p-2">Tipo</th><th className="p-2">Base</th><th className="p-2 text-right">Horas de motor</th><th className="p-2 text-right">Km</th><th className="p-2 text-right">Litros</th><th className="p-2 text-right">Km / hora de motor</th></tr>
                </thead>
                <tbody>
                  {resto.length === 0 && <tr><td colSpan={7} className="p-3 text-slate-500">Ningún vehículo con horas de motor bastantes en este periodo.</td></tr>}
                  {resto.slice(0, 50).map((v) => (
                    <tr key={v.vehiculoId} className="border-t border-slate-700/60">
                      <td className="p-2 font-bold"><Link className="text-sky-300 hover:underline" to={`/tyrecontrol/vehiculos/${v.vehiculoId}`}>{v.matricula ?? "—"}</Link>{v.numeroUnidad && <span className="ml-1 font-normal text-slate-400">· {v.numeroUnidad}</span>}</td>
                      <td className="p-2 text-slate-300">{v.tipo ?? "—"}</td><td className="p-2 text-slate-300">{v.base ?? "—"}</td>
                      <td className="p-2 text-right tabular-nums">{horas(v.horasMotor)}</td>
                      <td className="p-2 text-right tabular-nums">{v.km == null ? "—" : n0(v.km)}</td>
                      <td className="p-2 text-right tabular-nums">{v.litros == null ? "—" : n0(v.litros)}</td>
                      <td className="p-2 text-right font-bold tabular-nums">{n1(v.kmPorHoraMotor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {resto.length > 50 && <div className="mt-1 text-[11px] text-slate-500">Se enseñan los 50 más bajos de {resto.length}. El CSV y el Excel los llevan todos.</div>}
          </div>
        </div>
      )}
    </div>
  );
}
