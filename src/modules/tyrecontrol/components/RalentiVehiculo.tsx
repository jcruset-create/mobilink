import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { ralentiVehiculo, type RalentiVehiculo as Datos } from "../services/porDondeRueda";

/**
 * La línea de ralentí de la ficha del vehículo: el último mes cerrado, con
 * horas, litros y euros. Si el vehículo aún no está en «Por dónde ruedan»,
 * en qué tanda entra. Si no está ni en una cosa ni en otra, no se enseña.
 */

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const n1 = (v: number) => v.toLocaleString("es-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export default function RalentiVehiculo({ vehiculoId }: { vehiculoId: string }) {
  const [d, setD] = useState<Datos | null>(null);
  const hoy = new Date();
  const ini = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
  const fin = new Date(hoy.getFullYear(), hoy.getMonth(), 0);
  const desde = iso(ini), hasta = iso(fin);

  useEffect(() => {
    let vivo = true;
    ralentiVehiculo(vehiculoId, { desde, hasta }).then((r) => { if (vivo) setD(r); }).catch(() => { if (vivo) setD(null); });
    return () => { vivo = false; };
  }, [vehiculoId, desde, hasta]);

  if (!d) return null;
  const r = d.ralenti;
  if (!d.marcado && !d.tanda) return null;

  return (
    <div className="rounded-lg border border-slate-700 bg-slate-800/50 p-3">
      <div className="mb-1 text-[11px] font-bold uppercase text-slate-400">Ralentí · {MESES[ini.getMonth()]} {ini.getFullYear()}</div>
      {!d.marcado && d.tanda ? (
        <span className="rounded bg-slate-600/40 px-2 py-0.5 text-[12px] font-semibold text-slate-300">
          Entra en la tanda {d.tanda.tanda} del {d.tanda.entraEl.split("-").reverse().join("/")}
        </span>
      ) : r && r.horasMotor > 0 ? (
        <>
          <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
            <span><b className="text-lg text-amber-300">{n1(r.horasRalenti)} h</b> <span className="text-[12px] text-slate-400">al ralentí{r.pctRalenti != null ? ` (${Math.round(r.pctRalenti)} % del motor)` : ""}</span></span>
            <b>≈ {Math.round(r.litros).toLocaleString("es-ES")} L</b>
            <b className="text-amber-300">≈ {Math.round(r.euros).toLocaleString("es-ES")} €</b>
            <span className="text-[11px] text-slate-500">a {n1(d.litrosHora)} L/h y {d.precioLitro.toLocaleString("es-ES")} €/L</span>
          </div>
          <div className="mt-2 flex h-3 overflow-hidden rounded border border-slate-700 bg-slate-900">
            <i className="block h-full bg-sky-400" style={{ width: `${Math.min(100, (r.horasMarcha / r.horasMotor) * 100)}%` }} />
            <i className="block h-full flex-1 bg-amber-400" />
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {r.fiabilidad === "alta" ? "Fiabilidad alta" : r.fiabilidad === "media" ? "Fiabilidad media: algún día sin GPS o con el contador raro no suma" : "Poco dato"}
            {" · "}<Link to="/tyrecontrol/por-donde-ruedan?vista=ralenti&periodo=mes-pasado" className="text-sky-300 hover:underline">Ver la flota</Link>
          </div>
        </>
      ) : (
        <span className="text-[12px] text-slate-400">
          {r?.fiabilidad === "sin_horas_motor" ? "El aparato de este vehículo no da horas de motor: no se puede calcular." : "Aún sin datos de ese mes (se analiza cada mañana)."}
        </span>
      )}
    </div>
  );
}
