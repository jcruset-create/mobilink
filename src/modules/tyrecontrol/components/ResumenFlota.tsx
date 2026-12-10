import { useState } from "react";

import { COLOR_TIPO, NOMBRE_TIPO, TIPOS_VIA, type PatronUso, type PorTipo, type TipoVia, type VehiculoFlotaVias } from "../services/porDondeRueda";
import { PRECIO_GASOLEO_DEFECTO, resumenGlobal } from "../services/resumenPorDondeRuedan";
import { guardarPreferencia, leerPreferencia } from "../services/preferenciasConsumo";
import { BarList, ColumnChart } from "./informes/charts";

/**
 * «Por dónde ruedan» → Resumen (Jordi, 06/12/2026): la flota marcada en
 * conjunto, sin nada por vehículo. Arriba el cuadro de mando (cifras, km por
 * tipo de vía, km frente a tiempo, motor en marcha y al ralentí); debajo, el
 * patrón de uso (horas del día, días de la semana, velocidad por vía y
 * carreteras). Las cuentas, en resumenPorDondeRuedan.ts y patronUso.ts.
 */

const num = (n: number) => Math.round(n).toLocaleString("es-ES");
const dec = (n: number) => n.toLocaleString("es-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const DIAS = ["lu", "ma", "mi", "ju", "vi", "sá", "do"];
const RALENTI = "#fbbf24", MARCHA = "#38bdf8";

function Cifra({ titulo, valor, pie, tono = "", children }: { titulo: string; valor: string; pie?: string; tono?: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-slate-800 p-3">
      <div className="text-[10px] font-bold uppercase text-slate-400">{titulo}</div>
      <div className={`text-2xl font-black tabular-nums ${tono}`}>{valor}</div>
      {pie && <div className="text-[11px] text-slate-500">{pie}</div>}
      {children}
    </div>
  );
}

/** Donut de km por tipo de vía, con el total en el centro. */
function DonutVias({ porTipo, km }: { porTipo: PorTipo; km: number }) {
  const R = 54, c = 2 * Math.PI * R;
  let acum = 0;
  return (
    <div className="flex flex-wrap items-center gap-4">
      <svg viewBox="0 0 140 140" className="h-40 w-40 shrink-0" role="img" aria-label="Km por tipo de vía">
        <g transform="rotate(-90 70 70)">
          <circle cx="70" cy="70" r={R} fill="none" stroke="#1e293b" strokeWidth="18" />
          {km > 0 && TIPOS_VIA.map((t) => {
            const d = (porTipo[t].km / km) * c;
            const el = <circle key={t} cx="70" cy="70" r={R} fill="none" stroke={COLOR_TIPO[t]} strokeWidth="18"
              strokeDasharray={`${d} ${c - d}`} strokeDashoffset={-acum}><title>{`${NOMBRE_TIPO[t]}: ${num(porTipo[t].km)} km`}</title></circle>;
            acum += d;
            return el;
          })}
        </g>
        <text x="70" y="68" textAnchor="middle" className="fill-slate-100 text-[20px] font-black">{num(km)}</text>
        <text x="70" y="86" textAnchor="middle" className="fill-slate-400 text-[10px]">km</text>
      </svg>
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-[12px]">
        {TIPOS_VIA.filter((t) => porTipo[t].km > 0).map((t) => (
          <div key={t} className="flex items-center gap-2">
            <span className="inline-block h-3 w-3 shrink-0 rounded-sm" style={{ background: COLOR_TIPO[t] }} />
            <span className="truncate text-slate-300">{NOMBRE_TIPO[t]}</span>
            <span className="ml-auto tabular-nums text-slate-100">{num(porTipo[t].km)} km</span>
            <span className="w-10 text-right tabular-nums text-slate-400">{km > 0 ? Math.round((100 * porTipo[t].km) / km) : 0} %</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Una barra al 100 % con sus trozos y el % dentro si cabe. */
function Barra100({ etiqueta, trozos }: { etiqueta: string; trozos: { clave: string; valor: number; color: string; nombre: string }[] }) {
  const total = trozos.reduce((s, t) => s + t.valor, 0);
  return (
    <div className="flex items-center gap-2">
      <div className="w-16 shrink-0 text-right text-[11px] text-slate-400">{etiqueta}</div>
      <div className="flex h-5 flex-1 overflow-hidden rounded border border-slate-700 bg-slate-900">
        {total > 0 && trozos.map((t) => {
          const pct = (100 * t.valor) / total;
          return (
            <div key={t.clave} className="flex h-full items-center justify-center text-[10px] font-bold text-slate-900"
              style={{ width: `${pct}%`, background: t.color }} title={`${t.nombre}: ${Math.round(pct)} %`}>
              {pct >= 8 ? `${Math.round(pct)} %` : ""}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function ResumenFlota({ vehiculos, patron, litrosHoraDefecto = 2.5 }: {
  vehiculos: VehiculoFlotaVias[]; patron?: PatronUso | null; litrosHoraDefecto?: number;
}) {
  const [precio, setPrecio] = useState(() => leerPreferencia("precio", PRECIO_GASOLEO_DEFECTO));
  const lh = leerPreferencia("litrosHora", litrosHoraDefecto);
  const r = resumenGlobal(vehiculos);
  const litrosRalenti = r.ralenti.horasRalenti * lh;
  const porVia = (campo: "km" | "segundos") => TIPOS_VIA.map((t: TipoVia) => ({ clave: t, valor: r.porTipo[t][campo], color: COLOR_TIPO[t], nombre: NOMBRE_TIPO[t] }));
  const velocidades = TIPOS_VIA.filter((t) => t !== "sin_via" && r.porTipo[t].segundos > 0)
    .map((t) => ({ etiqueta: NOMBRE_TIPO[t], valor: Math.round(r.porTipo[t].km / (r.porTipo[t].segundos / 3600)) }))
    .sort((a, b) => b.valor - a.valor);

  return (
    <div className="grid gap-4">
      {/* ── Cuadro de mando ── */}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        <Cifra titulo="Km recorridos" valor={num(r.km)} pie={`${r.vehiculos} vehículos marcados`} />
        <Cifra titulo="Horas en marcha" valor={`${num(r.horasMarcha)} h`} pie={r.velocidadMedia != null ? `velocidad media ${r.velocidadMedia} km/h` : undefined} />
        <Cifra titulo="Consumo medio" valor={r.consumo.l100 != null ? dec(r.consumo.l100) : "—"}
          pie={r.consumo.l100 != null ? `L/100 km · ${num(r.consumo.litros)} L · ${r.consumo.vehiculos} vehículos` : "sin consumo fiable en el periodo"} />
        <Cifra titulo="Al ralentí" valor={r.ralenti.pct != null ? `${r.ralenti.pct} %` : "—"} tono="text-amber-300"
          pie={r.ralenti.pct != null ? `${dec(r.ralenti.horasRalenti)} h de ${dec(r.ralenti.horasMotor)} h de motor` : "ningún aparato da horas de motor"} />
        <Cifra titulo="Gasóleo al ralentí" valor={`≈ ${num(litrosRalenti * precio)} €`} pie={`≈ ${num(litrosRalenti)} L a ${dec(lh)} L/h`}>
          <label className="mt-1 flex items-center gap-1 text-[11px] text-slate-400">
            a
            <input id="resumen-precio-gasoleo" type="number" min={0.1} max={10} step={0.01} value={precio}
              onChange={(e) => { const v = Number(e.target.value); if (guardarPreferencia("precio", v)) setPrecio(v); }}
              className="w-16 rounded border border-slate-600 bg-slate-900 px-1 py-0.5 text-right text-xs text-slate-200" />
            €/L
          </label>
        </Cifra>
        <Cifra titulo="Km por ciudad" valor={r.ciudad.pctKm != null ? `${r.ciudad.pctKm} %` : "—"} tono="text-rose-400"
          pie={r.ciudad.pctTiempo != null ? `pero el ${r.ciudad.pctTiempo} % del tiempo` : undefined} />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-lg bg-slate-800 p-3">
          <div className="mb-2 text-[11px] font-bold uppercase text-slate-400">Km por tipo de vía</div>
          <DonutVias porTipo={r.porTipo} km={r.km} />
        </div>
        <div className="grid content-start gap-3 rounded-lg bg-slate-800 p-3">
          <div>
            <div className="text-[11px] font-bold uppercase text-slate-400">Km frente a tiempo</div>
            <div className="mb-2 text-[11px] text-slate-500">La misma flota en el mismo periodo: la ciudad pesa poco en km y mucho en horas.</div>
            <div className="grid gap-1.5">
              <Barra100 etiqueta="Km" trozos={porVia("km")} />
              <Barra100 etiqueta="Tiempo" trozos={porVia("segundos")} />
            </div>
          </div>
          <div>
            <div className="mb-1 text-[11px] font-bold uppercase text-slate-400">Motor encendido</div>
            {r.ralenti.horasMotor > 0 ? (
              <>
                <Barra100 etiqueta="Motor" trozos={[
                  { clave: "m", valor: r.ralenti.horasMarcha, color: MARCHA, nombre: "En marcha" },
                  { clave: "r", valor: r.ralenti.horasRalenti, color: RALENTI, nombre: "Al ralentí" },
                ]} />
                <div className="mt-1 flex gap-3 text-[11px] text-slate-400">
                  <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm align-[-1px]" style={{ background: MARCHA }} />En marcha {dec(r.ralenti.horasMarcha)} h</span>
                  <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm align-[-1px]" style={{ background: RALENTI }} />Al ralentí {dec(r.ralenti.horasRalenti)} h</span>
                  <span className="text-slate-500">({r.ralenti.vehiculos} vehículos con horas de motor)</span>
                </div>
              </>
            ) : <div className="text-[12px] text-slate-500">Ningún aparato de la flota marcada da horas de motor en este periodo.</div>}
          </div>
        </div>
      </div>

      {/* ── Cuándo y cómo ruedan ── */}
      {patron && (
        <>
          <div className="rounded-lg bg-slate-800 p-3">
            <div className="text-[11px] font-bold uppercase text-slate-400">Horas en marcha según la hora del día</div>
            <div className="mb-2 text-[11px] text-slate-500">Suma de toda la flota marcada, en hora de Madrid. Las horas con menos movimiento son las mejores para revisar.</div>
            <ColumnChart height={170} items={patron.porHora.map((v, h) => ({ etiqueta: String(h).padStart(2, "0"), valor: Math.round(v) }))} />
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="rounded-lg bg-slate-800 p-3">
              <div className="mb-2 text-[11px] font-bold uppercase text-slate-400">Horas en marcha por día de la semana</div>
              <ColumnChart height={150} items={patron.porDiaSemana.map((v, i) => ({ etiqueta: DIAS[i], valor: Math.round(v) }))} />
            </div>
            <div className="rounded-lg bg-slate-800 p-3">
              <div className="mb-2 text-[11px] font-bold uppercase text-slate-400">Velocidad media por tipo de vía</div>
              <BarList items={velocidades} max={110} formato={(n) => `${n} km/h`} />
            </div>
          </div>
          {patron.carreteras.length > 0 && (
            <div className="rounded-lg bg-slate-800 p-3">
              <div className="mb-2 text-[11px] font-bold uppercase text-slate-400">Carreteras con más km</div>
              <BarList items={patron.carreteras.map((c) => ({ etiqueta: `${c.ref} · ${NOMBRE_TIPO[c.tipo] ?? c.tipo}`, valor: c.km }))} formato={(n) => `${num(n)} km`} />
            </div>
          )}
        </>
      )}

      <div className="text-[11px] text-slate-500">
        Todo es la suma de los vehículos marcados en el periodo. Consumo medio: litros ÷ km de los vehículos con consumo fiable u
        orientativo. Ralentí: horas de motor menos horas en marcha, de los vehículos cuyo aparato da horas de motor; los litros se
        estiman con los litros por hora de la pestaña «Ralentí» y los euros con el precio que pongas aquí (se recuerdan en este navegador).
      </div>
    </div>
  );
}
