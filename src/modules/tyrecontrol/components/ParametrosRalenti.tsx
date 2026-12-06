import { useMemo, useState } from "react";

import {
  anadirPrecioGasoleo, borrarPrecioGasoleo, guardarConfigRalenti, guardarLitrosTipo, precioVigente,
  type ConfigRalenti, type ResumenRalenti,
} from "../services/ralenti";

/**
 * Parámetros de «Ralentí y eficiencia»: con qué se multiplican las horas.
 *
 * Los ve cualquiera que vea la empresa; los cambia un administrador (lo
 * decide la base, no este panel: aquí solo se esconden los botones).
 *
 * El precio del gasóleo no se edita: se AÑADE uno nuevo con su fecha. Así lo
 * ya pasado se sigue valorando con el precio que había.
 */

const hoy = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const dma = (f: string) => f.split("-").reverse().join("/");
const eurL = (v: number, dec: number) => v.toLocaleString("es-ES", { minimumFractionDigits: dec, maximumFractionDigits: dec });
const aNum = (s: string) => Number(String(s).replace(",", "."));

type Campo = Exclude<keyof ConfigRalenti, "objetivoPct">;
const GENERALES: { campo: Campo; texto: string; unidad: string; min: number; max: number; paso: number }[] = [
  { campo: "litrosHora", texto: "Consumo al ralentí", unidad: "L/h", min: 0.1, max: 29, paso: 0.1 },
  { campo: "kgCo2Litro", texto: "CO₂ por litro de gasóleo", unidad: "kg/L", min: 0.1, max: 9, paso: 0.01 },
];
const ALERTAS: typeof GENERALES = [
  { campo: "litrosHoraClima", texto: "Consumo al ralentí con climatización", unidad: "L/h", min: 0.1, max: 29, paso: 0.1 },
  { campo: "velocidadMaxKmh", texto: "Velocidad máxima para contar como parado", unidad: "km/h", min: 0, max: 10, paso: 0.5 },
  { campo: "minDeteccionS", texto: "Tiempo mínimo para detectarlo", unidad: "s", min: 0, max: 3600, paso: 10 },
  { campo: "alerta1Min", texto: "Primer aviso", unidad: "min", min: 1, max: 600, paso: 1 },
  { campo: "alerta2Min", texto: "Segundo aviso", unidad: "min", min: 1, max: 600, paso: 1 },
  { campo: "prolongadoMin", texto: "Ralentí prolongado", unidad: "min", min: 1, max: 600, paso: 1 },
  { campo: "criticoMin", texto: "Ralentí crítico", unidad: "min", min: 1, max: 600, paso: 1 },
];

export default function ParametrosRalenti({ empresaId, resumen, puedeEditar, alGuardar }: {
  empresaId: string; resumen: ResumenRalenti; puedeEditar: boolean; alGuardar: () => void;
}) {
  const [c, setC] = useState<Record<string, string>>(() => Object.fromEntries(
    Object.entries(resumen.config).map(([k, v]) => [k, v == null ? "" : String(v)])));
  const [precio, setPrecio] = useState({ desde: hoy(), eur: "" });
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [tipoEdit, setTipoEdit] = useState<Record<string, string>>(() => Object.fromEntries(resumen.litrosPorTipo.map((t) => [t.tipoVehiculoId, String(t.litrosHora)])));

  const tipos = useMemo(() => {
    const m = new Map<string, { nombre: string; n: number }>();
    for (const v of resumen.vehiculos) {
      if (!v.tipoVehiculoId) continue;
      const t = m.get(v.tipoVehiculoId) ?? { nombre: v.tipo ?? "Sin nombre", n: 0 };
      t.n++; m.set(v.tipoVehiculoId, t);
    }
    return [...m.entries()].map(([id, t]) => ({ id, ...t })).sort((a, b) => b.n - a.n);
  }, [resumen]);
  const vigente = precioVigente(resumen.precios, hoy());

  async function hacer(f: () => Promise<void>, hecho: string) {
    setOcupado(true); setMsg(null);
    try { await f(); setMsg({ ok: true, texto: hecho }); alGuardar(); }
    catch (e) { setMsg({ ok: false, texto: e instanceof Error ? e.message : "No se pudo guardar" }); }
    finally { setOcupado(false); }
  }

  function guardarGeneral() {
    const fuera = [...GENERALES, ...ALERTAS].find((g) => { const v = aNum(c[g.campo]); return !Number.isFinite(v) || v < g.min || v > g.max; });
    if (fuera) return setMsg({ ok: false, texto: `«${fuera.texto}» tiene que estar entre ${fuera.min} y ${fuera.max} ${fuera.unidad}.` });
    const objetivo = c.objetivoPct.trim() === "" ? null : aNum(c.objetivoPct);
    if (objetivo != null && (!Number.isFinite(objetivo) || objetivo < 0 || objetivo > 100)) return setMsg({ ok: false, texto: "El objetivo es un porcentaje entre 0 y 100, o vacío." });
    const nuevo = { ...resumen.config, objetivoPct: objetivo } as ConfigRalenti;
    for (const g of [...GENERALES, ...ALERTAS]) nuevo[g.campo] = aNum(c[g.campo]);
    void hacer(() => guardarConfigRalenti(empresaId, nuevo), "Parámetros guardados.");
  }

  function anadirPrecio() {
    const eur = aNum(precio.eur);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(precio.desde)) return setMsg({ ok: false, texto: "Falta la fecha desde la que vale el precio." });
    if (!Number.isFinite(eur) || eur <= 0 || eur >= 10) return setMsg({ ok: false, texto: "El precio tiene que ser mayor que 0 y menor que 10 €/L." });
    void hacer(async () => { await anadirPrecioGasoleo(empresaId, precio.desde, eur); setPrecio({ desde: hoy(), eur: "" }); },
      `Precio de ${eurL(eur, 3)} €/L desde el ${dma(precio.desde)}. Lo anterior a esa fecha no cambia.`);
  }

  function guardarTipo(id: string) {
    const txt = (tipoEdit[id] ?? "").trim();
    const v = txt === "" ? null : aNum(txt);
    if (v != null && (!Number.isFinite(v) || v <= 0 || v >= 30)) return setMsg({ ok: false, texto: "Los litros por hora tienen que estar entre 0 y 30, o vacío para usar el general." });
    void hacer(() => guardarLitrosTipo(empresaId, id, v), v == null ? "Ese tipo vuelve al consumo general." : "Consumo del tipo guardado.");
  }

  const input = "w-20 rounded border border-slate-600 bg-slate-900 px-1.5 py-1 text-right text-xs text-slate-200 disabled:opacity-60";
  const boton = "rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-500 disabled:opacity-50";
  const campo = (g: (typeof GENERALES)[number]) => (
    <label key={g.campo} className="flex items-center justify-between gap-2 text-xs text-slate-300">
      {g.texto}
      <span className="flex items-center gap-1">
        <input id={`cfg-${g.campo}`} className={input} type="number" min={g.min} max={g.max} step={g.paso} disabled={!puedeEditar}
          value={c[g.campo]} onChange={(e) => setC((x) => ({ ...x, [g.campo]: e.target.value }))} />
        <span className="w-9 text-[11px] text-slate-500">{g.unidad}</span>
      </span>
    </label>
  );

  return (
    <div id="parametros-ralenti" className="no-imprimir grid gap-3 rounded-lg border border-slate-600 bg-slate-800/70 p-3">
      {!puedeEditar && <div className="text-xs text-slate-400">Solo consulta: los parámetros los cambia un administrador{resumen.faltaMigracion ? ", y antes hay que aplicar la migración" : ""}.</div>}
      {msg && <div id="parametros-msg" className={`rounded p-2 text-xs ${msg.ok ? "bg-emerald-500/10 text-emerald-300" : "bg-red-500/10 text-red-300"}`}>{msg.texto}</div>}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="grid content-start gap-2">
          <div className="text-sm font-bold">Cálculo</div>
          {GENERALES.map(campo)}
          <label className="flex items-center justify-between gap-2 text-xs text-slate-300">
            Objetivo de ralentí
            <span className="flex items-center gap-1">
              <input id="cfg-objetivoPct" className={input} type="number" min={0} max={100} step={0.5} placeholder="sin objetivo" disabled={!puedeEditar}
                value={c.objetivoPct} onChange={(e) => setC((x) => ({ ...x, objetivoPct: e.target.value }))} />
              <span className="w-9 text-[11px] text-slate-500">% motor</span>
            </span>
          </label>
          <div className="text-[11px] text-slate-500">Los litros por hora son una estimación de la empresa, no un dato del vehículo: Movertis no da el consumo al ralentí.</div>
        </div>

        <div className="grid content-start gap-2">
          <div className="text-sm font-bold">Alertas en vivo <span className="ml-1 rounded bg-slate-600/60 px-1.5 py-0.5 text-[10px] font-bold text-slate-300">todavía sin uso</span></div>
          {ALERTAS.map(campo)}
          <div className="text-[11px] text-slate-500">Se guardan ya, pero no hacen nada hasta que esté la detección en vivo. Hoy no se envía ningún aviso.</div>
        </div>

        <div className="grid content-start gap-2">
          <div className="text-sm font-bold">Precio del gasóleo</div>
          <div className="text-xs text-slate-300">
            {vigente ? <>Hoy vale <b>{eurL(vigente.eurLitro, 3)} €/L</b> (desde el {dma(vigente.desde)}).</>
              : <>Sin precio puesto: se usa <b>{eurL(resumen.precioPorDefectoEurLitro, 2)} €/L</b> por defecto.</>}
          </div>
          <table id="tabla-precios" className="text-xs">
            <tbody>
              {[...resumen.precios].sort((a, b) => b.desde.localeCompare(a.desde)).map((p) => (
                <tr key={p.desde} className="border-t border-slate-700/60">
                  <td className="py-1 text-slate-300">desde el {dma(p.desde)}</td>
                  <td className="py-1 text-right font-bold tabular-nums">{eurL(p.eurLitro, 3)} €/L</td>
                  <td className="py-1 text-right">{puedeEditar && (
                    <button className="text-[11px] text-rose-300 hover:underline disabled:opacity-50" disabled={ocupado}
                      onClick={() => { if (window.confirm(`¿Borrar el precio del ${dma(p.desde)}? Los días que lo usaban pasarán a valorarse con el anterior.`)) void hacer(() => borrarPrecioGasoleo(empresaId, p.desde), "Precio borrado."); }}>borrar</button>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {puedeEditar && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-300">
              Nuevo precio desde
              <input id="precio-desde" type="date" className="rounded border border-slate-600 bg-slate-900 px-1.5 py-1 text-xs text-slate-200" value={precio.desde} onChange={(e) => setPrecio((p) => ({ ...p, desde: e.target.value }))} />
              <input id="precio-eur" className={input} inputMode="decimal" placeholder="1,40" value={precio.eur} onChange={(e) => setPrecio((p) => ({ ...p, eur: e.target.value }))} />
              €/L
              <button id="precio-anadir" className={boton} disabled={ocupado} onClick={anadirPrecio}>Añadir</button>
            </div>
          )}
          <div className="text-[11px] text-slate-500">Cada día se valora con el precio que valía ese día. Un precio nuevo no cambia lo anterior a su fecha.</div>
        </div>
      </div>

      {puedeEditar && <div><button id="cfg-guardar" className={boton} disabled={ocupado} onClick={guardarGeneral}>Guardar cálculo y alertas</button></div>}

      {tipos.length > 0 && (
        <div className="grid gap-1.5">
          <div className="text-sm font-bold">Consumo al ralentí por tipo de vehículo <span className="font-normal text-slate-400">· vacío = el general</span></div>
          <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
            {tipos.map((t) => (
              <div key={t.id} className="flex items-center justify-between gap-2 rounded bg-slate-900/50 px-2 py-1 text-xs text-slate-300">
                <span className="truncate" title={t.nombre}>{t.nombre} <span className="text-slate-500">({t.n})</span></span>
                <span className="flex shrink-0 items-center gap-1">
                  <input className={input} inputMode="decimal" placeholder={String(resumen.config.litrosHora)} disabled={!puedeEditar}
                    value={tipoEdit[t.id] ?? ""} onChange={(e) => setTipoEdit((x) => ({ ...x, [t.id]: e.target.value }))} />
                  <span className="text-[11px] text-slate-500">L/h</span>
                  {puedeEditar && <button className="text-[11px] font-bold text-sky-300 hover:underline disabled:opacity-50" disabled={ocupado} onClick={() => guardarTipo(t.id)}>guardar</button>}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
