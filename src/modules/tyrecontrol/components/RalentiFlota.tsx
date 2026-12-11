import { Fragment, useState } from "react";
import { Link } from "react-router-dom";

import { litrosHoraDe, type ColaRalenti, type RalentiConfig, type RalentiPeriodo, type VehiculoFlotaVias } from "../services/porDondeRueda";
import RalentiTandas from "./RalentiTandas";

const fechaCorta = (f: string) => f.split("-").reverse().join("/");

/**
 * «Por dónde ruedan» → Ralentí (Jordi, 04/12/2026).
 *
 * Horas de motor (fotos del aparato de Movertis) menos horas en marcha (GPS):
 * lo que queda es motor en marcha con el autobús parado. Solo los vehículos
 * marcados, que son los que tienen el GPS analizado. El cálculo y sus reglas,
 * en server/tyrecontrol/porDondeRueda/ralenti.ts.
 *
 * El gasóleo al ralentí se ESTIMA: el aparato da el total, no el gastado
 * parado. Se multiplica por los litros por hora de su tipo de vehículo (2,5
 * por defecto) y por el precio del gasóleo: los dos son de la empresa
 * (tc_ralenti_config) y se cambian en «Litros y precio».
 *
 * Los vehículos van entrando por tandas (RalentiTandas): el GPS solo se
 * analiza en los marcados en «Por dónde ruedan», y cada uno gasta cupo de
 * Movertis.
 */


const h = (v: number | null | undefined) => (v == null ? "—" : `${v.toLocaleString("es-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} h`);
const fechaHora = (iso: string) => new Date(iso).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

const FIAB: Record<RalentiPeriodo["fiabilidad"], { texto: string; cls: string }> = {
  alta: { texto: "Alta", cls: "bg-emerald-500/15 text-emerald-300" },
  media: { texto: "Media", cls: "bg-amber-500/15 text-amber-300" },
  no_fiable: { texto: "No fiable", cls: "bg-rose-500/15 text-rose-300" },
  sin_horas_motor: { texto: "El aparato no da horas de motor", cls: "bg-slate-600/40 text-slate-300" },
  sin_datos: { texto: "Sin dos fotos del aparato", cls: "bg-slate-600/40 text-slate-300" },
};

function Barra({ r }: { r: RalentiPeriodo }) {
  if (!(r.horasMotor > 0)) return <div className="h-3 min-w-[120px] rounded border border-slate-700 bg-slate-700/40" />;
  const marcha = Math.min(100, (r.horasMarcha / r.horasMotor) * 100);
  return (
    <div className="flex h-3 min-w-[120px] overflow-hidden rounded border border-slate-700 bg-slate-900" title={`${h(r.horasMarcha)} en marcha · ${h(r.horasRalenti)} al ralentí`}>
      <i className="block h-full bg-sky-400" style={{ width: `${marcha}%` }} />
      <i className="block h-full bg-amber-400" style={{ width: `${100 - marcha}%` }} />
    </div>
  );
}

export default function RalentiFlota({ vehiculos, config, cola = [], empresaId, onCambiado }: {
  vehiculos: VehiculoFlotaVias[];
  /** Precio del gasóleo y L/h de la empresa; sin él (servidor viejo), los de por defecto. */
  config?: RalentiConfig | null;
  /** Los que esperan su tanda. */
  cola?: ColaRalenti[];
  empresaId: string;
  /** Tras cambiar ajustes o tandas, para volver a pedir los datos. */
  onCambiado?: () => void;
}) {
  const cfg: RalentiConfig = config ?? { precioLitro: 1.45, litrosHoraDefecto: 2.5, litrosHoraTipo: {}, tamanoTanda: 50, tandasPausadas: false };
  const [apartado, setApartado] = useState<"gasto" | "tandas" | "ajustes">("gasto");
  const [abierto, setAbierto] = useState<string | null>(null);
  const gastoDe = (v: VehiculoFlotaVias) => {
    const r = v.ralenti;
    if (!r || !(r.horasMotor > 0)) return null;
    const lh = litrosHoraDe(v.tipoVehiculoId, cfg);
    const litros = r.horasRalenti * lh;
    return { lh, litros, euros: litros * cfg.precioLitro };
  };
  const filas = vehiculos.filter((v) => v.activo)
    .sort((a, b) => (gastoDe(b)?.euros ?? -1) - (gastoDe(a)?.euros ?? -1));
  const buenos = filas.filter((v) => gastoDe(v) != null);
  const total = buenos.reduce((t, v) => {
    const r = v.ralenti!; const g = gastoDe(v)!;
    return { motor: t.motor + r.horasMotor, marcha: t.marcha + r.horasMarcha, ralenti: t.ralenti + r.horasRalenti, litros: t.litros + g.litros, euros: t.euros + g.euros };
  }, { motor: 0, marcha: 0, ralenti: 0, litros: 0, euros: 0 });
  const proxima = cola.reduce<string | null>((m, c) => (m == null || c.entraEl < m ? c.entraEl : m), null);
  const eur = (n: number) => `${Math.round(n).toLocaleString("es-ES")} €`;

  const pestanas = (
    <div className="flex flex-wrap gap-1.5">
      {([["gasto", "Gasto"], ["tandas", `Tandas${cola.length ? ` · ${cola.length} en cola` : ""}`], ["ajustes", "Litros y precio"]] as const).map(([k, t]) => (
        <button key={k} onClick={() => setApartado(k)}
          className={`rounded-full border px-3 py-1 text-xs font-bold ${apartado === k ? "border-amber-500 bg-amber-500/15 text-amber-200" : "border-slate-600 text-slate-400"}`}>
          {t}
        </button>
      ))}
    </div>
  );
  if (apartado !== "gasto") {
    return (
      <div className="grid gap-3">
        {pestanas}
        <RalentiTandas empresaId={empresaId} vista={apartado} onCambiado={onCambiado} />
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      {pestanas}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
        <Cifra titulo="Horas de motor" valor={h(total.motor)} pie={`${buenos.length} de ${filas.length} vehículos con dato`} />
        <Cifra titulo="En marcha" valor={h(total.marcha)} pie="según el GPS" />
        <Cifra titulo="Al ralentí" valor={h(total.ralenti)} pie={total.motor > 0 ? `${Math.round((total.ralenti / total.motor) * 100)} % del motor` : "—"} tono="text-amber-300" />
        <Cifra titulo="Gasóleo al ralentí" valor={`≈ ${Math.round(total.litros).toLocaleString("es-ES")} L`}
          pie={Object.keys(cfg.litrosHoraTipo).length ? "con los L/h de cada tipo" : `a ${cfg.litrosHoraDefecto.toLocaleString("es-ES")} L/h`} />
        <div className="rounded-lg border border-amber-500/50 bg-slate-800 p-3">
          <div className="text-[10px] font-bold uppercase text-slate-400">Gasto</div>
          <div className="text-xl font-black tabular-nums text-amber-300">≈ {eur(total.euros)}</div>
          <button onClick={() => setApartado("ajustes")} className="text-[11px] text-slate-500 hover:text-sky-300">
            a {cfg.precioLitro.toLocaleString("es-ES")} €/L · cambiar
          </button>
        </div>
      </div>
      {cola.length > 0 && (
        <div className="rounded-lg border border-slate-700 bg-slate-800/50 px-3 py-2 text-[12px] text-slate-400">
          {cola.length} vehículo{cola.length === 1 ? "" : "s"} más en cola de tandas{proxima ? <>; la próxima entra el <b className="text-slate-200">{fechaCorta(proxima)}</b></> : null}
          {cfg.tandasPausadas && <span className="ml-1 font-bold text-amber-300">(tandas en pausa)</span>}.
          {" "}<button onClick={() => setApartado("tandas")} className="text-sky-300 hover:underline">Ver tandas</button>
        </div>
      )}

      <div className="flex flex-wrap gap-3 text-[11px] text-slate-400">
        <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-sky-400 align-[-1px]" />En marcha</span>
        <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-amber-400 align-[-1px]" />Al ralentí</span>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-700">
        <table className="w-full text-xs">
          <thead className="bg-slate-800 text-[10px] uppercase text-slate-400">
            <tr>
              <th className="px-2 py-2 text-left">Nº unidad</th><th className="px-2 py-2 text-left">Matrícula</th>
              <th className="px-2 py-2 text-right">Motor</th><th className="px-2 py-2 text-right">En marcha</th>
              <th className="px-2 py-2 text-right">Ralentí</th><th className="px-2 py-2 text-right">% ralentí</th>
              <th className="px-2 py-2 text-right">≈ Litros</th><th className="px-2 py-2 text-right">≈ €</th>
              <th className="min-w-[140px] px-2 py-2 text-left">Reparto</th><th className="px-2 py-2 text-left">Fiabilidad</th>
            </tr>
          </thead>
          <tbody>
            {filas.map((v) => {
              const r = v.ralenti;
              const conDato = !!r && r.horasMotor > 0;
              const g = gastoDe(v);
              return (
                <Fragment key={v.vehiculoId}>
                  <tr className={`border-t border-slate-700/60 ${r?.tramos.length ? "cursor-pointer hover:bg-slate-800/60" : ""}`}
                    onClick={() => r?.tramos.length && setAbierto(abierto === v.vehiculoId ? null : v.vehiculoId)}>
                    <td className="px-2 py-1.5 tabular-nums text-slate-300">{v.numero_unidad ?? "—"}</td>
                    <td className="px-2 py-1.5">
                      <Link to={`/tyrecontrol/vehiculos/${v.vehiculoId}`} onClick={(e) => e.stopPropagation()} className="font-bold text-sky-300 hover:underline">{v.matricula ?? "—"}</Link>
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{conDato ? h(r!.horasMotor) : "—"}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{conDato ? h(r!.horasMarcha) : "—"}</td>
                    <td className="px-2 py-1.5 text-right font-bold tabular-nums text-amber-300">{conDato ? h(r!.horasRalenti) : "—"}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{conDato && r!.pctRalenti != null ? `${Math.round(r!.pctRalenti)} %` : "—"}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{g ? Math.round(g.litros).toLocaleString("es-ES") : "—"}</td>
                    <td className="px-2 py-1.5 text-right font-bold tabular-nums">{g ? eur(g.euros) : "—"}</td>
                    <td className="px-2 py-1.5">{r ? <Barra r={r} /> : null}</td>
                    <td className="px-2 py-1.5">
                      {r ? <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${FIAB[r.fiabilidad].cls}`}>{FIAB[r.fiabilidad].texto}</span> : "—"}
                      {r && r.tramosMalos > 0 && r.tramosOk > 0 && <span className="ml-1 text-[10px] text-slate-500">{r.tramosMalos} tramo(s) fuera</span>}
                    </td>
                  </tr>
                  {abierto === v.vehiculoId && r && (
                    <tr><td colSpan={10} className="bg-slate-900/60 px-3 py-3"><DetalleRalenti r={r} lh={g?.lh ?? cfg.litrosHoraDefecto} /></td></tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="text-[11px] text-slate-500">
        Ralentí = horas de motor del aparato de Movertis (resta de dos fotos seguidas) menos el tiempo en marcha del GPS entre esas
        dos horas exactas. Solo los vehículos marcados, desde el 27/11/2026. Un tramo sin GPS de algún día, o con más horas en marcha
        que de motor, no suma y se ve en el detalle. El gasóleo al ralentí es una estimación: horas al ralentí × litros por hora
        (los de su tipo de vehículo), y el gasto, esos litros × el precio del gasóleo. Los dos se cambian en «Litros y precio».
      </div>
    </div>
  );
}

function Cifra({ titulo, valor, pie, tono = "" }: { titulo: string; valor: string; pie: string; tono?: string }) {
  return (
    <div className="rounded-lg bg-slate-800 p-3">
      <div className="text-[10px] font-bold uppercase text-slate-400">{titulo}</div>
      <div className={`text-xl font-black tabular-nums ${tono}`}>{valor}</div>
      <div className="text-[11px] text-slate-500">{pie}</div>
    </div>
  );
}

/** Foto a foto: lo que se ha restado en cada tramo, y por qué no cuenta el que no cuenta. */
function DetalleRalenti({ r, lh }: { r: RalentiPeriodo; lh: number }) {
  return (
    <table className="w-full text-xs">
      <thead className="text-[10px] uppercase text-slate-500">
        <tr>
          <th className="py-1 text-left">Tramo (fotos del aparato)</th><th className="py-1 text-right">Km</th><th className="py-1 text-right">Litros</th>
          <th className="py-1 text-right">Motor</th><th className="py-1 text-right">En marcha</th><th className="py-1 text-right">Ralentí</th>
          <th className="py-1 text-right">≈ L ralentí</th><th className="py-1 pl-3 text-left">Nota</th>
        </tr>
      </thead>
      <tbody>
        {r.tramos.map((t) => (
          <tr key={t.desde} className={`border-t border-slate-800 ${t.estado === "ok" ? "" : "text-slate-500"}`}>
            <td className="py-1">{fechaHora(t.desde)} → {fechaHora(t.hasta)}</td>
            <td className="py-1 text-right tabular-nums">{t.km == null ? "—" : Math.round(t.km).toLocaleString("es-ES")}</td>
            <td className="py-1 text-right tabular-nums">{t.litros == null ? "—" : Math.round(t.litros).toLocaleString("es-ES")}</td>
            <td className="py-1 text-right tabular-nums">{h(t.horasMotor)}</td>
            <td className="py-1 text-right tabular-nums">{h(t.horasMarcha)}</td>
            <td className="py-1 text-right font-bold tabular-nums text-amber-300">{h(t.horasRalenti)}</td>
            <td className="py-1 text-right tabular-nums">{t.horasRalenti == null ? "—" : Math.round(t.horasRalenti * lh)}</td>
            <td className="py-1 pl-3 text-[11px]">{t.motivo ?? ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
