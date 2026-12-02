import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useInformesFiltros } from "./InformesLayout";
import { informeConsumos, type InformeConsumos as Datos, type VehiculoConsumo } from "../../services/porDondeRueda";
import { KpiCard } from "../../components/informes/KpiCard";
import { TableWrap, tdCls, thCls } from "../../components/ui";
import { descargarCSV } from "../../utils/exportar";

/**
 * Informes → Consumos de gasóleo.
 *
 * El dato sale del contador del aparato de Movertis: una foto cada madrugada
 * (tc_lecturas_aparato) y el consumo de un periodo es la resta de fotos. Cada
 * vehículo lleva su fiabilidad (server/tyrecontrol/porDondeRueda/consumo.ts):
 * las medias de la flota, de cada tipo y la desviación se hacen SOLO con los
 * fiables, porque con los datos reales se vio que un contador parado o mal
 * enlazado tuerce cualquier media.
 */

const dosDec = (v: number | null) => (v == null ? "—" : v.toFixed(1).replace(".", ","));
const miles = (v: number | null) => (v == null ? "—" : Math.round(v).toLocaleString("es-ES"));
const fecha = (iso: string | null) => (iso ? iso.split("-").reverse().join("/") : "—");
const hoyMenos = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
const l100 = (litros: number, km: number) => (km > 0 ? Math.round((1000 * litros) / km) / 10 : null);
const NOMBRE_TIPO = (t: string | null) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : "(sin tipo)");

/** El tipo con su configuración de ejes al lado: «Autobus · 2X4 BUS». */
function TipoConConfig({ tipo, config }: { tipo: string | null; config?: string | null }) {
  return (
    <span className="whitespace-nowrap">
      {NOMBRE_TIPO(tipo)}
      {config && <span className="ml-1.5 rounded border border-slate-600 px-1 text-[10px] text-slate-300">{config}</span>}
    </span>
  );
}

/** Desviación a partir de la que un vehículo se marca para revisar. */
const DESVIO_ALTO = 15;

type Vista = "utiles" | "fiables" | "no_fiables" | "todos";
const VISTAS: Array<{ v: Vista; label: string }> = [
  { v: "utiles", label: "Fiables y orientativos" },
  { v: "fiables", label: "Solo fiables" },
  { v: "no_fiables", label: "No fiables" },
  { v: "todos", label: "Todos" },
];

const PUNTO: Record<string, string> = { alta: "bg-emerald-400", media: "bg-amber-400", no_fiable: "bg-rose-500" };
const TEXTO_FIAB: Record<string, string> = { alta: "fiable", media: "orientativo", no_fiable: "no fiable" };

function suma(vs: VehiculoConsumo[]) {
  const litros = vs.reduce((a, v) => a + (v.consumo.litros ?? 0), 0);
  const km = vs.reduce((a, v) => a + (v.consumo.km ?? 0), 0);
  return { litros, km, l100: l100(litros, km) };
}

export default function InformeConsumos() {
  const { filtros } = useInformesFiltros();
  const [d, setD] = useState<Datos | null>(null);
  const [error, setError] = useState("");
  const [base, setBase] = useState("");
  const [tipo, setTipo] = useState("");
  const [vista, setVista] = useState<Vista>("utiles");

  const desde = filtros.desde ?? hoyMenos(30);
  const hasta = filtros.hasta ?? hoyMenos(0);
  const clave = `${filtros.empresaId}|${desde}|${hasta}`;

  useEffect(() => {
    if (!filtros.empresaId) return;
    let vivo = true;
    informeConsumos({ empresaId: filtros.empresaId, desde, hasta })
      .then((r) => { if (vivo) { setD(r); setError(""); } })
      .catch((e) => { if (vivo) setError(e?.message ?? "No se ha podido calcular el consumo"); });
    return () => { vivo = false; };
  }, [filtros.empresaId, desde, hasta]);

  const todos = useMemo(() => d?.vehiculos ?? [], [d]);
  const bases = useMemo(() => [...new Set(todos.map((v) => v.base ?? "(sin base)"))].sort(), [todos]);
  const tipos = useMemo(() => [...new Set(todos.map((v) => v.tipo ?? ""))].sort(), [todos]);
  const vs = useMemo(
    () => todos.filter((v) => (!base || (v.base ?? "(sin base)") === base) && (!tipo || (v.tipo ?? "") === tipo)),
    [todos, base, tipo],
  );
  const fiables = useMemo(() => vs.filter((v) => v.consumo.fiabilidad === "alta"), [vs]);

  // Media de cada tipo, solo con los fiables (de TODAS las bases: la vara de un
  // autobús de Reus es la de los autobuses, no la de los autobuses de Reus).
  const mediaTipo = useMemo(() => {
    const m = new Map<string, number | null>();
    for (const t of new Set(todos.map((v) => v.tipo ?? ""))) {
      m.set(t, suma(todos.filter((v) => (v.tipo ?? "") === t && v.consumo.fiabilidad === "alta")).l100);
    }
    return m;
  }, [todos]);
  const desvio = (v: VehiculoConsumo) => {
    const m = mediaTipo.get(v.tipo ?? "");
    return v.consumo.l100 != null && m ? Math.round((v.consumo.l100 / m - 1) * 100) : null;
  };

  const cuenta = {
    alta: vs.filter((v) => v.consumo.fiabilidad === "alta").length,
    media: vs.filter((v) => v.consumo.fiabilidad === "media").length,
    sin: vs.filter((v) => v.consumo.fiabilidad == null).length,
    no: vs.filter((v) => v.consumo.fiabilidad === "no_fiable").length,
  };
  const flota = suma(fiables);
  const altos = fiables.filter((v) => (desvio(v) ?? 0) >= DESVIO_ALTO).length;

  // Tabla por tipo y base, solo fiables.
  const grupos = useMemo(() => {
    const g = new Map<string, VehiculoConsumo[]>();
    for (const v of fiables) {
      const k = `${v.tipo ?? ""}|${v.config ?? ""}|${v.base ?? "(sin base)"}`;
      g.set(k, [...(g.get(k) ?? []), v]);
    }
    return [...g.entries()].map(([k, l]) => {
      const [t, c, b] = k.split("|");
      return { tipo: t, config: c || null, base: b, n: l.length, ...suma(l) };
    }).sort((a, b) => b.n - a.n);
  }, [fiables]);

  const filas = useMemo(() => {
    const l = vs.filter((v) => vista === "todos" ? true
      : vista === "fiables" ? v.consumo.fiabilidad === "alta"
      : vista === "no_fiables" ? v.consumo.fiabilidad === "no_fiable"
      : v.consumo.fiabilidad === "alta" || v.consumo.fiabilidad === "media");
    // Primero los fiables, luego los orientativos: un orientativo con 90 km
    // puede dar +150 % por un repostaje y taparía lo que de verdad hay que
    // revisar. Dentro de cada grupo, de más a menos desviación.
    const rango = (v: VehiculoConsumo) => ({ alta: 0, media: 1, no_fiable: 3 } as Record<string, number>)[v.consumo.fiabilidad ?? ""] ?? 2;
    return l.sort((a, b) => rango(a) - rango(b) || (desvio(b) ?? -999) - (desvio(a) ?? -999));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vs, vista, mediaTipo]);

  const contadores = useMemo(
    () => (d?.contadores ?? []).filter((c) => (!base || (c.base ?? "(sin base)") === base) && (!tipo || (c.tipo ?? "") === tipo)),
    [d, base, tipo],
  );

  if (!filtros.empresaId) return <div className="text-slate-400">Elige un cliente arriba para ver sus consumos.</div>;
  if (error) return <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-200">{error}</div>;
  if (!d || `${d.empresaId}|${d.desde}|${d.hasta}` !== clave) return <div className="text-slate-400">Calculando los consumos…</div>;

  const exportar = () => descargarCSV(`consumos-${desde}-${hasta}.csv`,
    ["Nº unidad", "Matrícula", "Tipo", "Configuración de ejes", "Base", "Fiabilidad", "Motivo", "Km", "Litros", "L/100 km periodo", "Media de su tipo", "Desviación %", "L/100 km toda la vida", "Días con dato"],
    vs.map((v) => [v.unidad, v.matricula, NOMBRE_TIPO(v.tipo), v.config ?? "", v.base, v.consumo.fiabilidad ? TEXTO_FIAB[v.consumo.fiabilidad] : "sin cifra",
      v.consumo.motivo, v.consumo.km, v.consumo.litros, v.consumo.l100, mediaTipo.get(v.tipo ?? "") ?? null, desvio(v), v.consumo.vida, v.dias]));
  const exportarContadores = () => descargarCSV(`contadores-para-movertis-${hasta}.csv`,
    ["Nº unidad", "Matrícula", "Base", "Problema", "Litros contador", "Km contador", "Daría L/100 km"],
    contadores.map((c) => [c.unidad, c.matricula, c.base, c.motivo, c.litros, c.km, c.daria]));

  return (
    <div className="space-y-3">
      <div className="no-imprimir flex flex-wrap items-center gap-2">
        <h2 className="mr-2 text-base font-black text-slate-100">Consumos de gasóleo</h2>
        <span className="text-[12px] text-slate-400">{fecha(desde)} – {fecha(hasta)}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          <select id="consumo-base" value={base} onChange={(e) => setBase(e.target.value)} aria-label="Base"
            className="rounded-lg border border-slate-600 bg-slate-800 px-2 py-1 text-xs text-slate-200">
            <option value="">Todas las bases</option>
            {bases.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
          <select id="consumo-tipo" value={tipo} onChange={(e) => setTipo(e.target.value)} aria-label="Tipo"
            className="rounded-lg border border-slate-600 bg-slate-800 px-2 py-1 text-xs text-slate-200">
            <option value="">Todos los tipos</option>
            {tipos.map((t) => <option key={t} value={t}>{NOMBRE_TIPO(t || null)}</option>)}
          </select>
          <button onClick={exportar} className="rounded-lg border border-slate-600 px-3 py-1 text-xs font-semibold text-slate-200 hover:bg-slate-700">⬇ Excel</button>
          <button onClick={() => window.print()} className="rounded-lg bg-sky-600 px-3 py-1 text-xs font-bold text-white hover:bg-sky-500">🖨 PDF</button>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <KpiCard title="Consumo medio de la flota" value={flota.l100 != null ? `${dosDec(flota.l100)} L/100 km` : "—"}
          hint={`solo con los ${cuenta.alta} fiables`} tono="info" />
        <KpiCard title="Litros del periodo" value={`${miles(flota.litros)} L`} hint={`en ${miles(flota.km)} km · solo fiables`} />
        <div className="rounded-lg border border-slate-700 bg-slate-800 p-3">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Fiabilidad de los datos</div>
          <div className="my-2 flex h-3 overflow-hidden rounded">
            <span className="bg-emerald-400" style={{ flex: cuenta.alta }} />
            <span className="bg-amber-400" style={{ flex: cuenta.media }} />
            <span className="bg-slate-600" style={{ flex: cuenta.sin }} />
            <span className="bg-rose-500" style={{ flex: cuenta.no }} />
          </div>
          <div className="text-[11px] text-slate-400">
            <b className="text-emerald-300">{cuenta.alta}</b> fiables · <b className="text-amber-300">{cuenta.media}</b> orientativos ·{" "}
            {cuenta.sin} sin km aún · <b className="text-rose-300">{cuenta.no}</b> no fiables
            {d.vehiculosActivos != null && <> · de {d.vehiculosActivos} activos</>}
          </div>
        </div>
        <KpiCard title="Días cubiertos" value={`${d.diasCubiertos} de ${d.diasPeriodo}`} tono={d.diasCubiertos < d.diasPeriodo ? "warn" : "ok"}
          hint={`con la lectura de madrugada completa${d.primeraLectura ? ` · datos desde el ${fecha(d.primeraLectura)}` : ""}`} />
        <KpiCard title="Por encima de lo normal" value={altos} tono={altos ? "danger" : "ok"} hint={`gastan +${DESVIO_ALTO} % que su tipo`} />
      </div>

      <div className="grid gap-3 lg:grid-cols-[1.3fr_1fr]">
        <div className="rounded-lg border border-slate-700 bg-slate-800 p-3">
          <div className="mb-2 text-[11px] font-bold uppercase text-slate-400">Evolución · L/100 km por semana (solo fiables)</div>
          <Evolucion vs={fiables} />
        </div>
        <div className="rounded-lg border border-slate-700 bg-slate-800 p-3">
          <div className="mb-2 text-[11px] font-bold uppercase text-slate-400">Por tipo, ejes y base (solo fiables)</div>
          <TableWrap>
            <table className="w-full text-xs">
              <thead><tr>
                <th className={thCls}>Tipo</th><th className={thCls}>Base</th><th className={`${thCls} text-right`}>Veh.</th>
                <th className={`${thCls} text-right`}>Km</th><th className={`${thCls} text-right`}>Litros</th><th className={`${thCls} text-right`}>L/100 km</th>
              </tr></thead>
              <tbody>
                {grupos.length === 0 && <tr><td colSpan={6} className={`${tdCls} text-slate-500`}>Aún no hay vehículos con dato fiable.</td></tr>}
                {grupos.map((g) => {
                  const m = mediaTipo.get(g.tipo);
                  const c = g.l100 != null && m ? (g.l100 > m * 1.03 ? "text-rose-300" : g.l100 < m * 0.97 ? "text-emerald-300" : "") : "";
                  return (
                    <tr key={`${g.tipo}|${g.config}|${g.base}`}>
                      <td className={tdCls}><TipoConConfig tipo={g.tipo || null} config={g.config} /></td><td className={tdCls}>{g.base}</td>
                      <td className={`${tdCls} text-right tabular-nums`}>{g.n}</td>
                      <td className={`${tdCls} text-right tabular-nums`}>{miles(g.km)}</td>
                      <td className={`${tdCls} text-right tabular-nums`}>{miles(g.litros)}</td>
                      <td className={`${tdCls} text-right font-bold tabular-nums ${c}`}>{dosDec(g.l100)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
          <div className="mt-1 text-[10px] text-slate-500">Rojo/verde: más de un 3 % por encima/debajo de la media de su tipo.</div>
        </div>
      </div>

      <div className="rounded-lg border border-slate-700 bg-slate-800 p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <div className="text-[11px] font-bold uppercase text-slate-400">Vehículo a vehículo · primero los fiables, de más a menos desviación</div>
          <div className="no-imprimir ml-auto flex flex-wrap gap-1.5">
            {VISTAS.map((x) => (
              <button key={x.v} onClick={() => setVista(x.v)}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] ${vista === x.v ? "border-sky-500 bg-sky-500/10 text-sky-300" : "border-slate-600 text-slate-400 hover:bg-slate-700"}`}>
                {x.label}
              </button>
            ))}
          </div>
        </div>
        <TableWrap>
          <table className="w-full min-w-[980px] text-xs">
            <thead><tr>
              <th className={thCls}>Nº unidad</th><th className={thCls}>Matrícula</th><th className={thCls}>Tipo</th><th className={thCls}>Base</th>
              <th className={thCls}>Fiabilidad</th><th className={`${thCls} text-right`}>Km</th><th className={`${thCls} text-right`}>Litros</th>
              <th className={`${thCls} text-right`}>L/100 km periodo</th><th className={`${thCls} text-right`}>Media de su tipo</th>
              <th className={thCls}>Desviación</th><th className={`${thCls} text-right`}>Días con dato</th>
            </tr></thead>
            <tbody>
              {filas.length === 0 && <tr><td colSpan={11} className={`${tdCls} text-slate-500`}>Ningún vehículo en esta vista.</td></tr>}
              {filas.map((v) => {
                const dv = desvio(v);
                const f = v.consumo.fiabilidad;
                return (
                  <tr key={v.id}>
                    <td className={`${tdCls} tabular-nums`}>{v.unidad ?? "—"}</td>
                    <td className={tdCls}><Link to={`/tyrecontrol/vehiculos/${v.id}`} className="font-bold text-sky-300 hover:underline">{v.matricula ?? "—"}</Link></td>
                    <td className={tdCls}><TipoConConfig tipo={v.tipo} config={v.config} /></td>
                    <td className={tdCls}>{v.base ?? "—"}</td>
                    <td className={tdCls} title={v.consumo.motivo ?? undefined}>
                      {f ? <><span className={`mr-1.5 inline-block h-2 w-2 rounded-full ${PUNTO[f]}`} />{TEXTO_FIAB[f]}</> : <span className="text-slate-500">sin cifra</span>}
                      {v.consumo.motivo && f !== "alta" && <span className="ml-1 text-[10px] text-slate-500">({v.consumo.motivo})</span>}
                    </td>
                    <td className={`${tdCls} text-right tabular-nums`}>{miles(v.consumo.km)}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{miles(v.consumo.litros)}</td>
                    <td className={`${tdCls} text-right font-bold tabular-nums`}>{dosDec(v.consumo.l100)}</td>
                    <td className={`${tdCls} text-right tabular-nums text-slate-400`}>{dosDec(mediaTipo.get(v.tipo ?? "") ?? null)}</td>
                    <td className={tdCls}>
                      {dv == null ? "—" : (
                        <span className={dv >= DESVIO_ALTO ? "text-rose-300" : dv <= -10 ? "text-emerald-300" : ""}>
                          {dv > 0 ? "+" : ""}{dv} %
                          <span className="ml-1.5 inline-block h-1.5 rounded align-middle"
                            style={{ width: Math.min(60, Math.abs(dv) * 1.6), background: dv >= DESVIO_ALTO ? "#f43f5e" : dv <= -10 ? "#34d399" : "#64748b" }} />
                        </span>
                      )}
                    </td>
                    <td className={`${tdCls} text-right tabular-nums`}>{v.dias}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
        <div className="mt-2 text-[10px] leading-relaxed text-slate-500">
          <span className="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-400" />Fiable: más de 300 km en el periodo y cifra creíble.{" "}
          <span className="ml-2 mr-1 inline-block h-2 w-2 rounded-full bg-amber-400" />Orientativo: pocos km o algún día descartado; no entra en las medias.{" "}
          <span className="ml-2 mr-1 inline-block h-2 w-2 rounded-full bg-rose-500" />No fiable: contador de litros parado o cifra imposible.
          <br />Medias de la flota, de cada tipo y desviación: solo con los fiables. Desviación en rojo a partir de +{DESVIO_ALTO} %: candidato a revisar
          (conducción, inyectores, presión de neumáticos, ruta con más ciudad…).
        </div>
      </div>

      <div className="rounded-lg border border-slate-700 bg-slate-800 p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <div className="text-[11px] font-bold uppercase text-slate-400">Datos que no cuadran · para pasar a Movertis ({contadores.length})</div>
          <button onClick={exportarContadores} className="no-imprimir ml-auto rounded-lg border border-slate-600 px-2.5 py-0.5 text-[11px] text-slate-200 hover:bg-slate-700">⬇ Excel</button>
        </div>
        <TableWrap>
          <table className="w-full text-xs">
            <thead><tr>
              <th className={thCls}>Nº unidad</th><th className={thCls}>Matrícula</th><th className={thCls}>Base</th><th className={thCls}>Problema</th>
              <th className={`${thCls} text-right`}>Litros contador</th><th className={`${thCls} text-right`}>Km contador</th><th className={`${thCls} text-right`}>Daría</th>
            </tr></thead>
            <tbody>
              {contadores.length === 0 && <tr><td colSpan={7} className={`${tdCls} text-slate-500`}>Ninguno.</td></tr>}
              {contadores.map((c) => (
                <tr key={c.id}>
                  <td className={`${tdCls} tabular-nums`}>{c.unidad ?? "—"}</td>
                  <td className={tdCls}><Link to={`/tyrecontrol/vehiculos/${c.id}`} className="font-bold text-sky-300 hover:underline">{c.matricula ?? "—"}</Link></td>
                  <td className={tdCls}>{c.base ?? "—"}</td>
                  <td className={tdCls}><span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-300">{c.motivo}</span></td>
                  <td className={`${tdCls} text-right tabular-nums`}>{miles(c.litros)}</td>
                  <td className={`${tdCls} text-right tabular-nums`}>{miles(c.km)}</td>
                  <td className={`${tdCls} text-right tabular-nums`}>{c.daria == null ? "—" : `${dosDec(c.daria)} L/100 km`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </div>

      <div className="no-imprimir text-[12px] text-slate-300">
        ¿Gastan más los días que ruedan con los neumáticos bajos? Lo tienes en la pestaña{" "}
        <Link to="/tyrecontrol/informes/presion-consumo" className="font-semibold text-sky-300 hover:underline">Presión y consumo →</Link>
      </div>

      <div className="text-[10px] text-slate-500">
        Litros y km del contador del aparato de Movertis: una lectura cada madrugada; el consumo de un periodo es la resta de lecturas.
        Antes del {fecha(d.primeraLectura)} no se guardaba y no se puede recuperar: Movertis solo da el contador de ahora.
      </div>
    </div>
  );
}

/** L/100 km por semana: la flota y los dos tipos con más vehículos. Solo fiables. */
function Evolucion({ vs }: { vs: VehiculoConsumo[] }) {
  const semanas = [...new Set(vs.flatMap((v) => Object.keys(v.semanas)))].sort();
  if (semanas.length === 0) return <div className="text-xs text-slate-500">Aún no hay semanas con dato fiable.</div>;
  const porTipo = new Map<string, number>();
  vs.forEach((v) => porTipo.set(v.tipo ?? "", (porTipo.get(v.tipo ?? "") ?? 0) + 1));
  const tipos = [...porTipo.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([t]) => t);
  const serie = (filtro: (v: VehiculoConsumo) => boolean) => semanas.map((s) => {
    let l = 0, k = 0;
    vs.filter(filtro).forEach((v) => { l += v.semanas[s]?.litros ?? 0; k += v.semanas[s]?.km ?? 0; });
    return k >= 100 ? l100(l, k) : null;
  });
  const lineas = [
    { nombre: "Flota", datos: serie(() => true), color: "#38bdf8", ancho: 2.4, guion: "" },
    ...tipos.map((t, i) => ({ nombre: NOMBRE_TIPO(t || null), datos: serie((v) => (v.tipo ?? "") === t), color: "#94a3b8", ancho: 1.4, guion: i === 0 ? "5 3" : "1.5 3" })),
  ];
  const valores = lineas.flatMap((l) => l.datos).filter((x): x is number => x != null);
  if (valores.length === 0) return <div className="text-xs text-slate-500">Aún no hay ninguna semana con 100 km o más de vehículos fiables.</div>;
  const min = Math.floor(Math.min(...valores) - 1), max = Math.ceil(Math.max(...valores) + 1);
  const x0 = 34, w = 510, h = 150, top = 12;
  const X = (i: number) => (semanas.length === 1 ? x0 + w / 2 : x0 + (i * w) / (semanas.length - 1));
  const Y = (v: number) => top + h - ((v - min) / Math.max(1, max - min)) * h;
  const marcas = Array.from({ length: 5 }, (_, i) => min + ((max - min) * i) / 4);
  return (
    <div>
      <svg viewBox="0 0 560 190" className="block h-auto w-full" role="img" aria-label="Evolución del consumo por semana">
        {marcas.map((v) => (
          <g key={v}>
            <line x1={x0} x2={x0 + w} y1={Y(v)} y2={Y(v)} stroke="#334155" strokeWidth={0.6} />
            <text x={x0 - 6} y={Y(v) + 3} fontSize={9} fill="#94a3b8" textAnchor="end">{v.toFixed(1).replace(".", ",")}</text>
          </g>
        ))}
        {semanas.map((s, i) => <text key={s} x={X(i)} y={top + h + 14} fontSize={9} fill="#94a3b8" textAnchor="middle">{s.slice(8, 10)}/{s.slice(5, 7)}</text>)}
        {lineas.map((l) => {
          const puntos = l.datos.map((v, i) => (v == null ? null : `${X(i)},${Y(v)}`)).filter(Boolean).join(" ");
          return <polyline key={l.nombre} points={puntos} fill="none" stroke={l.color} strokeWidth={l.ancho} strokeDasharray={l.guion || undefined} />;
        })}
        {lineas[0].datos.map((v, i) => (v == null ? null : <circle key={i} cx={X(i)} cy={Y(v)} r={3} fill="#38bdf8" />))}
      </svg>
      <div className="text-[10px] text-slate-500">
        Cada punto, una semana (de lunes a domingo). Línea azul: flota{tipos.length ? ` · discontinua: ${NOMBRE_TIPO(tipos[0] || null)}` : ""}
        {tipos.length > 1 ? ` · punteada: ${NOMBRE_TIPO(tipos[1] || null)}` : ""}.
      </div>
    </div>
  );
}
