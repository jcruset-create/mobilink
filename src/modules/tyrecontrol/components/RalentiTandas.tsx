import { useEffect, useState } from "react";

import {
  estadoTandasRalenti, guardarConfigRalenti, planificarTandasRalenti, type EstadoTandasRalenti,
} from "../services/porDondeRueda";

/**
 * «Por dónde ruedan» → Ralentí → Tandas y «Litros y precio» (Jordi, 11/12/2026).
 *
 * Tandas: los vehículos que dan consumo y horas de motor entran en «Por dónde
 * ruedan» de 50 en 50 cada lunes, los que más ruedan primero, para no ahogar
 * el cupo de Movertis (2 peticiones por vehículo y día). Las marca el trabajo
 * de la mañana (server/…/tandasServicio.ts); si Movertis frena, la tanda
 * siguiente espera una semana.
 *
 * Litros y precio: los L/h al ralentí por tipo de vehículo y el precio del
 * gasóleo, guardados para la empresa (tc_ralenti_config).
 */

const fecha = (f: string) => {
  const d = new Date(`${f}T12:00:00Z`);
  return `${["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"][d.getUTCDay()]} ${f.slice(8, 10)}/${f.slice(5, 7)}`;
};

export default function RalentiTandas({ empresaId, vista, onCambiado }: {
  empresaId: string; vista: "tandas" | "ajustes"; onCambiado?: () => void;
}) {
  const [e, setE] = useState<EstadoTandasRalenti | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [ocupado, setOcupado] = useState(false);
  // Lo tecleado en «Litros y precio», como texto: se valida al guardar.
  const [precio, setPrecio] = useState("");
  const [defecto, setDefecto] = useState("");
  const [porTipo, setPorTipo] = useState<Record<string, string>>({});

  const cargar = (est: EstadoTandasRalenti) => {
    setE(est);
    setPrecio(String(est.config.precioLitro).replace(".", ","));
    setDefecto(String(est.config.litrosHoraDefecto).replace(".", ","));
    setPorTipo(Object.fromEntries(Object.entries(est.config.litrosHoraTipo).map(([k, v]) => [k, String(v).replace(".", ",")])));
  };

  useEffect(() => {
    let vivo = true;
    estadoTandasRalenti(empresaId).then((r) => { if (vivo) cargar(r); }).catch((x) => { if (vivo) setError(x?.message ?? "Error"); });
    return () => { vivo = false; };
  }, [empresaId]);

  async function hacer(f: () => Promise<EstadoTandasRalenti & { nuevos?: number }>, ok: (r: EstadoTandasRalenti & { nuevos?: number }) => string) {
    setOcupado(true); setMsg(""); setError("");
    try {
      const r = await f();
      cargar(r); setMsg(ok(r)); onCambiado?.();
    } catch (x) {
      setError(x instanceof Error ? x.message : String(x));
    } finally { setOcupado(false); }
  }

  if (error && !e) return <div className="rounded-lg bg-red-500/10 p-3 text-sm text-red-300">{error}</div>;
  if (!e) return <div className="text-sm text-slate-400">Cargando…</div>;
  const admin = e.puedeAdministrar !== false;
  const aviso = (msg || error) && (
    <div className={`rounded-lg p-2 text-sm ${error ? "bg-red-500/10 text-red-300" : "bg-emerald-500/10 text-emerald-300"}`}>{error || msg}</div>
  );

  if (vista === "ajustes") {
    const n = (t: string) => Number(t.replace(",", "."));
    return (
      <div className="grid max-w-2xl gap-3">
        {aviso}
        <div className="rounded-lg bg-slate-800 p-3">
          <div className="mb-2 text-[11px] font-bold uppercase text-slate-400">Litros por hora al ralentí</div>
          <table className="w-full text-sm">
            <thead className="text-[10px] uppercase text-slate-500"><tr><th className="py-1 text-left">Tipo de vehículo</th><th className="py-1 text-right">Vehículos</th><th className="py-1 text-right">L/h</th></tr></thead>
            <tbody>
              <tr className="border-t border-slate-700/60">
                <td className="py-1.5">Por defecto <span className="text-[11px] text-slate-500">(los tipos sin cifra propia)</span></td><td />
                <td className="py-1.5 text-right">
                  <input disabled={!admin} value={defecto} onChange={(x) => setDefecto(x.target.value)} inputMode="decimal"
                    className="w-16 rounded border border-slate-600 bg-slate-900 px-1.5 py-0.5 text-right" />
                </td>
              </tr>
              {e.tipos.map((t) => (
                <tr key={t.id} className="border-t border-slate-700/60">
                  <td className="py-1.5">{t.nombre}</td>
                  <td className="py-1.5 text-right tabular-nums text-slate-400">{t.vehiculos}</td>
                  <td className="py-1.5 text-right">
                    <input disabled={!admin} value={porTipo[t.id] ?? ""} placeholder={defecto} inputMode="decimal"
                      onChange={(x) => setPorTipo((p) => ({ ...p, [t.id]: x.target.value }))}
                      className="w-16 rounded border border-slate-600 bg-slate-900 px-1.5 py-0.5 text-right placeholder:text-slate-600" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-2 text-[11px] text-slate-500">
            2,5 L/h es lo habitual para un motor de autocar al ralentí. Vacío = el de por defecto. Si tenéis el dato del fabricante por modelo, va aquí.
          </div>
        </div>
        <div className="rounded-lg bg-slate-800 p-3">
          <div className="mb-2 text-[11px] font-bold uppercase text-slate-400">Precio del gasóleo</div>
          <label className="flex items-center gap-2 text-sm">
            <input disabled={!admin} value={precio} onChange={(x) => setPrecio(x.target.value)} inputMode="decimal"
              className="w-20 rounded border border-slate-600 bg-slate-900 px-1.5 py-0.5 text-right" />
            €/L <span className="text-[11px] text-slate-500">sin IVA. El gasto de cualquier periodo se calcula con el precio de ahora.</span>
          </label>
        </div>
        {admin && (
          <div>
            <button disabled={ocupado} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
              onClick={() => void hacer(() => guardarConfigRalenti(empresaId, {
                precioLitro: n(precio), litrosHoraDefecto: n(defecto),
                litrosHoraTipo: Object.fromEntries(Object.entries(porTipo).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, n(v)])),
              }), () => "Guardado: el gasto ya sale con estas cifras.")}>
              {ocupado ? "Guardando…" : "Guardar"}
            </button>
          </div>
        )}
      </div>
    );
  }

  // ── Tandas ──
  const enTandas = e.tandas.reduce((s, t) => s + t.vehiculos, 0);
  const marcadosTanda = e.tandas.reduce((s, t) => s + t.marcados, 0);
  const pendientes = e.tandas.filter((t) => t.marcados < t.vehiculos);
  const proxima = pendientes[0] ?? null;
  const enCola = enTandas - marcadosTanda - (proxima ? proxima.vehiculos - proxima.marcados : 0);
  const total = Math.max(1, e.marcadosEnPorDonde + enTandas - marcadosTanda);
  const pct = (n: number) => `${Math.round((n / total) * 100)}%`;
  const estado = (t: EstadoTandasRalenti["tandas"][number]) =>
    t.marcados >= t.vehiculos ? { txt: "calculando", cls: "bg-emerald-500/15 text-emerald-300" }
      : t === proxima ? { txt: e.config.tandasPausadas ? "en pausa" : "próxima", cls: "bg-sky-500/15 text-sky-300" }
        : { txt: "en cola", cls: "bg-slate-600/40 text-slate-300" };

  return (
    <div className="grid max-w-4xl gap-3">
      {aviso}
      <div className="rounded-lg bg-slate-800 p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <b className="text-sm">Ampliar el ralentí a toda la flota con horas de motor</b>
          {admin && (
            <span className="ml-auto flex gap-2">
              <button disabled={ocupado} className="rounded border border-slate-600 px-3 py-1 text-xs font-bold text-slate-200 disabled:opacity-50"
                onClick={() => void hacer(() => planificarTandasRalenti(empresaId),
                  (r) => r.nuevos ? `${r.nuevos} vehículos puestos en cola, de ${r.config.tamanoTanda} en ${r.config.tamanoTanda} cada lunes.` : "No hay vehículos nuevos que den consumo y horas de motor.")}>
                {enTandas ? "Añadir los que falten" : "Planificar las tandas"}
              </button>
              {enTandas > 0 && (
                <button disabled={ocupado} className="rounded border border-amber-600 px-3 py-1 text-xs font-bold text-amber-300 disabled:opacity-50"
                  onClick={() => void hacer(() => guardarConfigRalenti(empresaId, { tandasPausadas: !e.config.tandasPausadas }),
                    (r) => r.config.tandasPausadas ? "Tandas en pausa: no entra ningún vehículo más." : "Tandas reanudadas.")}>
                  {e.config.tandasPausadas ? "Reanudar tandas" : "Pausar tandas"}
                </button>
              )}
            </span>
          )}
        </div>
        <div className="flex h-3.5 overflow-hidden rounded-full bg-slate-700">
          <i className="block h-full bg-emerald-500" style={{ width: pct(e.marcadosEnPorDonde) }} />
          {proxima && <i className="block h-full bg-sky-400" style={{ width: pct(proxima.vehiculos - proxima.marcados) }} />}
        </div>
        <div className="mt-1 text-[12px] text-slate-400">
          <b className="text-emerald-300">{e.marcadosEnPorDonde} calculando</b>
          {proxima && <> · <b className="text-sky-300">{proxima.vehiculos - proxima.marcados} entran el {fecha(proxima.entraEl)}</b></>}
          {enCola > 0 && <> · {enCola} en cola</>}
          {e.config.tandasPausadas && <b className="text-amber-300"> · en pausa</b>}
        </div>

        {e.tandas.length > 0 ? (
          <table className="mt-3 w-full text-sm">
            <thead className="text-[10px] uppercase text-slate-500"><tr><th className="py-1 text-left">Tanda</th><th className="py-1 text-left">Entra</th><th className="py-1 text-right">Vehículos</th><th className="py-1 pl-4 text-left">Estado</th></tr></thead>
            <tbody>
              {e.tandas.map((t) => {
                const st = estado(t);
                return (
                  <tr key={t.tanda} className="border-t border-slate-700/60">
                    <td className="py-1.5">{t.tanda}</td><td className="py-1.5">{fecha(t.entraEl)}</td>
                    <td className="py-1.5 text-right tabular-nums">{t.vehiculos}</td>
                    <td className="py-1.5 pl-4"><span className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${st.cls}`}>{st.txt}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <div className="mt-3 text-sm text-slate-400">
            Todavía no hay tandas. «Planificar las tandas» pone en cola los vehículos que dan consumo y horas de motor y aún no
            están en «Por dónde ruedan», de {e.config.tamanoTanda} en {e.config.tamanoTanda}, el primero el lunes que viene.
          </div>
        )}
      </div>
      <div className="rounded-lg border border-slate-700 bg-slate-800/50 p-3 text-[12px] leading-relaxed text-slate-400">
        <b className="text-slate-300">Orden:</b> primero los que más ruedan (km de los últimos 30 días), que son los que más pesan en el gasto.<br />
        <b className="text-slate-300">Cupo de Movertis:</b> cada vehículo marcado son 2 peticiones al día. El trabajo de la mañana va de 5 a 12 h.<br />
        <b className="text-slate-300">Al entrar</b> un vehículo se analizan sus 7 días anteriores, así que cada tanda tarda un par de mañanas en ponerse al día.<br />
        <b className="text-slate-300">Si Movertis frena</b> (demasiadas peticiones), las tandas que esperan se retrasan una semana en vez de atascar las de antes.
      </div>
    </div>
  );
}
