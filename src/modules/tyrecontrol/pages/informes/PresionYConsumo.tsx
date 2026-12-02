import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { presionConsumo, type PresionConsumo } from "../../services/porDondeRueda";
import { TableWrap, tdCls, thCls } from "../../components/ui";

/**
 * «Presión y consumo» dentro de Informes → Consumos: ¿gasta más un vehículo
 * los días que rueda con los neumáticos bajos? El cálculo y sus reglas, en
 * server/tyrecontrol/porDondeRueda/presionConsumo.ts. Aquí solo se enseña, y
 * el veredicto es el que da el servidor: si faltan datos, lo dice.
 */

const CLAVE_PRECIO = "tc-precio-gasoil";
const coma = (v: number | null, dec = 1) => (v == null ? "—" : v.toFixed(dec).replace(".", ","));
const miles = (v: number | null) => (v == null ? "—" : Math.round(v).toLocaleString("es-ES"));

function leerPrecio(): string {
  try { return localStorage.getItem(CLAVE_PRECIO) ?? ""; } catch { return ""; }
}

export default function PresionYConsumo({ empresaId, desde, hasta }: { empresaId: string; desde: string; hasta: string }) {
  const [d, setD] = useState<PresionConsumo | null>(null);
  const [error, setError] = useState("");
  const [precioTxt, setPrecioTxt] = useState(leerPrecio);
  const precio = Number(precioTxt.replace(",", "."));
  const hayPrecio = Number.isFinite(precio) && precio > 0;

  useEffect(() => {
    let vivo = true;
    presionConsumo({ empresaId, desde, hasta })
      .then((r) => { if (vivo) { setD(r); setError(""); } })
      .catch((e) => { if (vivo) setError(e?.message ?? "No se ha podido calcular"); });
    return () => { vivo = false; };
  }, [empresaId, desde, hasta]);

  const cambiarPrecio = (v: string) => {
    setPrecioTxt(v);
    try { localStorage.setItem(CLAVE_PRECIO, v); } catch { /* sin almacenamiento: se escribe cada vez */ }
  };

  const tono = d?.estado === "efecto" ? "border-amber-500/40 bg-amber-500/10 text-amber-100"
    : d?.estado === "sin_efecto" ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-100"
    : "border-slate-600 bg-slate-900/50 text-slate-300";
  const extraTotal = d?.porVehiculo.reduce((a, v) => a + (v.litrosExtra ?? 0), 0) ?? 0;

  return (
    <div className="rounded-lg border border-slate-700 bg-slate-800 p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="text-[11px] font-bold uppercase text-slate-400">Presión de neumáticos y consumo</div>
        <label className="no-imprimir ml-auto flex items-center gap-1.5 text-[11px] text-slate-300">
          Precio del gasóleo
          <input id="precio-gasoil" value={precioTxt} onChange={(e) => cambiarPrecio(e.target.value)} inputMode="decimal" placeholder="1,45"
            className="w-16 rounded border border-slate-600 bg-slate-900 px-1.5 py-0.5 text-right text-xs text-slate-100" />
          €/L
        </label>
      </div>

      {error && <div className="text-xs text-rose-300">{error}</div>}
      {!error && !d && <div className="text-xs text-slate-400">Cruzando las presiones de las revisiones con el consumo…</div>}
      {d && (
        <div className="space-y-3">
          <div className={`rounded-lg border px-3 py-2 text-[13px] ${tono}`}>
            <b>{d.estado === "efecto" ? "La presión sí se nota en el consumo. " : d.estado === "sin_efecto" ? "No se aprecia efecto. " : "Aún no se puede concluir. "}</b>
            {d.veredicto}
            {d.estado === "efecto" && extraTotal > 0 && (
              <> En el periodo, unos <b>{miles(extraTotal)} L</b> de más{hayPrecio ? <> (<b>{miles(extraTotal * precio)} €</b>)</> : ""} por rodar con presión baja.</>
            )}
          </div>

          <div className="grid gap-3 lg:grid-cols-[1fr_1fr]">
            <div>
              <TableWrap>
                <table className="w-full text-xs">
                  <thead><tr>
                    <th className={thCls}>Presión del día</th><th className={`${thCls} text-right`}>Veh.-días</th><th className={`${thCls} text-right`}>Veh.</th>
                    <th className={`${thCls} text-right`}>Km</th><th className={`${thCls} text-right`}>L/100 km</th><th className={`${thCls} text-right`}>Vs sus días buenos</th>
                  </tr></thead>
                  <tbody>
                    {d.grupos.map((g) => (
                      <tr key={g.grupo}>
                        <td className={tdCls}>{g.nombre}</td>
                        <td className={`${tdCls} text-right tabular-nums`}>{g.tramos}</td>
                        <td className={`${tdCls} text-right tabular-nums`}>{g.vehiculos}</td>
                        <td className={`${tdCls} text-right tabular-nums`}>{miles(g.km)}</td>
                        <td className={`${tdCls} text-right font-bold tabular-nums`}>{coma(g.l100)}</td>
                        <td className={`${tdCls} text-right tabular-nums ${(g.vsSusDiasBuenos ?? 0) > 1 ? "text-rose-300" : ""}`}>
                          {g.grupo === "correcta" ? "referencia" : g.vsSusDiasBuenos == null ? "—" : `${g.vsSusDiasBuenos > 0 ? "+" : ""}${coma(g.vsSusDiasBuenos)} %`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              <div className="mt-1.5 text-[10px] leading-relaxed text-slate-500">
                {d.tramos} vehículo-días de {d.vehiculos} vehículos. Fuera: {d.sinObjetivo} vehículos sin presión objetivo
                (solo autobús y autocar, a 8,0 bar, salvo la configurada) y {d.sinPresion} días sin una revisión de los 7 anteriores.
                «Vs sus días buenos»: cada vehículo comparado consigo mismo cuando llevaba la presión correcta.
              </div>
            </div>
            <Nube d={d} />
          </div>

          {d.porVehiculo.some((v) => v.tramosBajos > 0) && (
            <TableWrap>
              <table className="w-full min-w-[760px] text-xs">
                <thead><tr>
                  <th className={thCls}>Nº unidad</th><th className={thCls}>Matrícula</th><th className={thCls}>Base</th>
                  <th className={`${thCls} text-right`}>Días analizados</th><th className={`${thCls} text-right`}>Con presión baja</th>
                  <th className={`${thCls} text-right`}>Presión media</th><th className={`${thCls} text-right`}>L/100 km días buenos</th>
                  <th className={`${thCls} text-right`}>L/100 km días bajos</th><th className={`${thCls} text-right`}>Litros de más</th>
                  {hayPrecio && <th className={`${thCls} text-right`}>€ de más</th>}
                </tr></thead>
                <tbody>
                  {d.porVehiculo.filter((v) => v.tramosBajos > 0).slice(0, 30).map((v) => (
                    <tr key={v.vehiculoId}>
                      <td className={`${tdCls} tabular-nums`}>{v.unidad ?? "—"}</td>
                      <td className={tdCls}><Link to={`/tyrecontrol/vehiculos/${v.vehiculoId}`} className="font-bold text-sky-300 hover:underline">{v.matricula ?? "—"}</Link></td>
                      <td className={tdCls}>{v.base ?? "—"}</td>
                      <td className={`${tdCls} text-right tabular-nums`}>{v.tramos}</td>
                      <td className={`${tdCls} text-right tabular-nums`}>{v.tramosBajos}</td>
                      <td className={`${tdCls} text-right tabular-nums ${v.desvMedia < -5 ? "text-amber-300" : ""}`}>{v.desvMedia > 0 ? "+" : ""}{coma(v.desvMedia)} %</td>
                      <td className={`${tdCls} text-right tabular-nums`}>{coma(v.l100Buenos)}</td>
                      <td className={`${tdCls} text-right tabular-nums`}>{coma(v.l100Bajos)}</td>
                      <td className={`${tdCls} text-right font-bold tabular-nums`}>{v.litrosExtra == null ? "—" : miles(v.litrosExtra)}</td>
                      {hayPrecio && <td className={`${tdCls} text-right tabular-nums`}>{v.litrosExtra == null ? "—" : `${miles(v.litrosExtra * precio)} €`}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <div className="text-[10px] leading-relaxed text-slate-500">
            Cada día de consumo (lectura de madrugada del contador, 50 km o más, sin avisos) lleva la presión de la última revisión de ese
            vehículo, de como mucho 7 días antes. «Litros de más» solo sale cuando el efecto es claro: con la pendiente de toda la flota
            aplicada a los días de presión baja de cada vehículo. El consumo diario varía mucho más que el efecto de la presión: harán falta
            unos meses de lecturas para que el veredicto sea firme.
          </div>
        </div>
      )}
    </div>
  );
}

/** Nube de puntos: cada vehículo-día, su desviación de presión y su L/100 km. */
function Nube({ d }: { d: PresionConsumo }) {
  if (d.puntos.length === 0) return <div className="text-xs text-slate-500">Todavía no hay días con presión y consumo a la vez.</div>;
  const xs = d.puntos.map((p) => p.desv), ys = d.puntos.map((p) => p.l100);
  const xMin = Math.min(-20, Math.floor(Math.min(...xs) / 5) * 5), xMax = Math.max(15, Math.ceil(Math.max(...xs) / 5) * 5);
  const yMin = Math.floor(Math.min(...ys) / 5) * 5, yMax = Math.ceil(Math.max(...ys) / 5) * 5;
  const x0 = 34, w = 380, top = 10, h = 150;
  const X = (v: number) => x0 + ((v - xMin) / (xMax - xMin)) * w;
  const Y = (v: number) => top + h - ((v - yMin) / Math.max(1, yMax - yMin)) * h;
  const color = (g: string) => (g === "baja" ? "#f43f5e" : g === "algo_baja" ? "#f59e0b" : "#38bdf8");
  const pasoY = Math.max(5, Math.ceil((yMax - yMin) / 4 / 5) * 5);
  return (
    <div>
      <svg viewBox="0 0 430 190" className="block h-auto w-full" role="img" aria-label="Consumo frente a presión">
        {Array.from({ length: Math.floor((yMax - yMin) / pasoY) + 1 }, (_, i) => yMin + i * pasoY).map((v) => (
          <g key={v}>
            <line x1={x0} x2={x0 + w} y1={Y(v)} y2={Y(v)} stroke="#334155" strokeWidth={0.6} />
            <text x={x0 - 5} y={Y(v) + 3} fontSize={9} fill="#94a3b8" textAnchor="end">{v}</text>
          </g>
        ))}
        {Array.from({ length: (xMax - xMin) / 5 + 1 }, (_, i) => xMin + i * 5).map((v) => (
          <text key={v} x={X(v)} y={top + h + 13} fontSize={9} fill="#94a3b8" textAnchor="middle">{v > 0 ? "+" : ""}{v} %</text>
        ))}
        <line x1={X(0)} x2={X(0)} y1={top} y2={top + h} stroke="#64748b" strokeDasharray="3 3" />
        <line x1={X(-10)} x2={X(-10)} y1={top} y2={top + h} stroke="#f43f5e" strokeOpacity={0.5} strokeDasharray="2 3" />
        {d.puntos.map((p, i) => <circle key={i} cx={X(p.desv)} cy={Y(p.l100)} r={2.6} fill={color(p.grupo)} fillOpacity={0.75} />)}
      </svg>
      <div className="text-[10px] text-slate-500">
        Horizontal: presión respecto a la objetivo (0 = justa; la línea roja, −10 %). Vertical: L/100 km de ese día.
        Azul correcta · naranja algo baja · rojo baja.
      </div>
    </div>
  );
}
