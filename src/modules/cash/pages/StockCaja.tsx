/**
 * Stock de caja: la respuesta rápida a "¿cuántos billetes de 50 € debería
 * haber ahora mismo?".
 *
 * Es el motivo de ser del módulo. Un total no sirve: hay que ver la
 * composición, pieza a pieza, y de un vistazo.
 */

import { useState } from "react";
import { useCash } from "../contexts/CashContext";
import { Aviso, Cabecera, Card } from "../components/ui";
import { euros } from "../utils/money";
import * as api from "../services/api";

/** Lo que se está a punto de abrir: se confirma antes, porque no tiene vuelta. */
type Apertura = {
  valor: number;
  etiqueta: string;
  formato: "cartucho" | "bolsa";
  piezas: number;
  hay: number;
};

export default function StockCaja() {
  const { jornada, denominaciones, refrescar, puede } = useCash();
  const [abriendo, setAbriendo] = useState<Apertura | null>(null);
  const [cantidad, setCantidad] = useState("1");
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState("");
  const [hecho, setHecho] = useState("");

  if (!jornada) {
    return <Aviso tono="aviso">No hay ninguna jornada abierta.</Aviso>;
  }

  const porValor = new Map(jornada.stock.map((l) => [l.valor, l.cantidad]));
  const sueltas = new Map((jornada.stockSueltas ?? []).map((l) => [l.valor, l.cantidad]));
  const tubos = new Map((jornada.stockCartuchos ?? []).map((l) => [l.valor, l.cantidad]));
  const sacos = new Map((jornada.stockBolsas ?? []).map((l) => [l.valor, l.cantidad]));
  const billetes = denominaciones.filter((d) => d.tipo === "BILLETE");
  const monedas = denominaciones.filter((d) => d.tipo === "MONEDA");

  const totalDe = (grupo: typeof denominaciones) =>
    grupo.reduce((a, d) => a + (porValor.get(d.valor) ?? 0) * d.valor, 0);

  // Abrir no mueve dinero, pero es una operación de la jornada: mismo permiso
  // que una entrada o salida, y solo con la jornada abierta.
  const puedeAbrir = puede("cash.movement.create") && (jornada.sesion.estado === "OPEN" || jornada.sesion.estado === "REOPENED");

  function pedirApertura(a: Apertura) {
    setAbriendo(a);
    setCantidad("1");
    setError("");
    setHecho("");
  }

  async function abrir() {
    if (!abriendo || !jornada) return;
    const n = Number(cantidad);
    if (!Number.isInteger(n) || n <= 0 || n > abriendo.hay) {
      setError(`Escribe cuántos abrir, de 1 a ${abriendo.hay}.`);
      return;
    }
    setOcupado(true);
    setError("");
    try {
      const r = await api.abrirEnvase(jornada.sesion.id, {
        valor: abriendo.valor,
        formato: abriendo.formato,
        cantidad: n,
      });
      setHecho(
        `${r.numero}: ${n} ${abriendo.formato}${n === 1 ? "" : "s"} de ${abriendo.etiqueta} ` +
          `abierto${abriendo.formato === "bolsa" ? "a" : ""}${n === 1 ? "" : "s"}. ` +
          `${r.piezas} monedas pasan a sueltas.`
      );
      setAbriendo(null);
      await refrescar();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se ha podido abrir");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <div className="space-y-3">
      <Cabecera titulo="Stock de caja" descripcion="Efectivo teórico ahora mismo, por denominación.">
        <button
          onClick={() => void refrescar()}
          className="rounded-lg bg-slate-700 px-3 py-1.5 text-[12px] font-medium text-slate-200 hover:bg-slate-600"
        >
          ↺ Actualizar
        </button>
      </Cabecera>

      {hecho && <Aviso tono="info">{hecho}</Aviso>}

      {abriendo && (
        <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3">
          <div className="text-sm font-bold text-amber-200">
            Abrir {abriendo.formato === "cartucho" ? "cartuchos" : "bolsas"} de {abriendo.etiqueta}
          </div>
          <p className="mt-1 text-[12px] text-amber-100/80">
            Cada {abriendo.formato} trae {abriendo.piezas} monedas, que pasan a sueltas. El dinero
            de la caja no cambia. Un {abriendo.formato} abierto no se vuelve a cerrar y esta
            apertura no se puede anular.
          </p>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <label className="block">
              <span className="mb-1 block text-[10px] font-semibold uppercase text-amber-200/80">
                Cuántos (hay {abriendo.hay})
              </span>
              <input
                type="number"
                min={1}
                max={abriendo.hay}
                value={cantidad}
                onChange={(e) => setCantidad(e.target.value)}
                className="w-20 rounded-lg border border-slate-600 bg-slate-900 px-2 py-1.5 text-right text-sm tabular-nums text-slate-100"
              />
            </label>
            <button
              onClick={() => void abrir()}
              disabled={ocupado}
              className="rounded-lg bg-amber-600 px-3 py-1.5 text-[12px] font-bold text-white hover:bg-amber-500 disabled:opacity-50"
            >
              {ocupado ? "Abriendo…" : "Abrir"}
            </button>
            <button
              onClick={() => setAbriendo(null)}
              disabled={ocupado}
              className="rounded-lg bg-slate-700 px-3 py-1.5 text-[12px] font-medium text-slate-200 hover:bg-slate-600"
            >
              Cancelar
            </button>
          </div>
          {error && <p className="mt-2 text-[12px] text-rose-300">{error}</p>}
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-3">
        <Card title="Total en caja" value={euros(jornada.totalStockCentimos)} accent="text-emerald-400" />
        <Card title="Billetes" value={euros(totalDe(billetes))} />
        <Card title="Monedas" value={euros(totalDe(monedas))} hint={`${jornada.piezas} piezas en total`} />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Grupo
          titulo="Billetes"
          denominaciones={billetes}
          porValor={porValor}
          sueltas={sueltas}
          tubos={tubos}
          sacos={sacos}
        />
        <Grupo
          titulo="Monedas"
          denominaciones={monedas}
          porValor={porValor}
          sueltas={sueltas}
          tubos={tubos}
          sacos={sacos}
          onAbrir={puedeAbrir ? pedirApertura : undefined}
        />
      </div>

      <p className="text-[11px] text-slate-500">
        Este stock no se guarda como saldo: se reconstruye sumando el libro mayor de movimientos de
        la jornada (fondo inicial + entradas − salidas). Por eso no puede quedarse desincronizado.
        Las monedas que aún están dentro de un cartucho o de una bolsa cuentan como dinero
        disponible —el precinto se puede abrir— pero se indican aparte, porque abrirlo no tiene
        vuelta atrás. Se abren solos cuando un cambio necesita sus monedas, o a mano con el botón
        «Abrir» de cada moneda.
      </p>
    </div>
  );
}

function Grupo({
  titulo,
  denominaciones,
  porValor,
  sueltas,
  tubos,
  sacos,
  onAbrir,
}: {
  titulo: string;
  denominaciones: {
    valor: number;
    etiqueta: string;
    piezasPorCartucho: number | null;
    piezasPorBolsa?: number | null;
    imagenUrl: string | null;
  }[];
  porValor: Map<number, number>;
  sueltas: Map<number, number>;
  tubos: Map<number, number>;
  sacos: Map<number, number>;
  /** Sin él no hay botón: sin permiso o con la jornada cerrada. */
  onAbrir?: (a: Apertura) => void;
}) {
  return (
    <div className="rounded-lg border border-slate-700 bg-slate-800">
      <div className="border-b border-slate-700 px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">
        {titulo}
      </div>
      <div className="divide-y divide-slate-700/60">
        {denominaciones.map((d) => {
          const cantidad = porValor.get(d.valor) ?? 0;
          // Cartuchos DE VERDAD: tubos que siguen precintados, no una división
          // del total. Antes se enseñaba `cantidad / piezasPorCartucho`, que es
          // un equivalente y no dice nada de lo que hay físicamente en el cajón.
          const cartuchos = tubos.get(d.valor) ?? 0;
          const bolsas = sacos.get(d.valor) ?? 0;
          const nSueltas = sueltas.get(d.valor) ?? 0;
          const precintos = [
            cartuchos > 0 ? `${cartuchos} ${cartuchos === 1 ? "cartucho" : "cartuchos"}` : null,
            bolsas > 0 ? `${bolsas} ${bolsas === 1 ? "bolsa" : "bolsas"}` : null,
          ].filter(Boolean);
          return (
            <div
              key={d.valor}
              className={`flex items-center gap-3 px-3 py-1.5 ${cantidad === 0 ? "opacity-40" : ""}`}
            >
              {d.imagenUrl && (
                <img src={d.imagenUrl} alt="" className="h-6 w-8 shrink-0 object-contain" />
              )}
              <span className="w-16 text-sm font-bold tabular-nums text-slate-200">{d.etiqueta}</span>
              <span className="text-lg font-black tabular-nums text-slate-100">×{cantidad}</span>
              {precintos.length > 0 && (
                <span className="text-[10px] text-amber-300/80">
                  {nSueltas} suelta{nSueltas === 1 ? "" : "s"} + {precintos.join(" + ")}
                </span>
              )}
              <span className="ml-auto text-sm tabular-nums text-slate-400">
                {cantidad > 0 ? euros(cantidad * d.valor) : "—"}
              </span>
              {onAbrir && cartuchos > 0 && d.piezasPorCartucho ? (
                <button
                  onClick={() =>
                    onAbrir({
                      valor: d.valor,
                      etiqueta: d.etiqueta,
                      formato: "cartucho",
                      piezas: d.piezasPorCartucho!,
                      hay: cartuchos,
                    })
                  }
                  title={`Abrir un cartucho de ${d.etiqueta}`}
                  className="shrink-0 rounded-md bg-amber-600/20 px-2 py-0.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-600/40"
                >
                  Abrir cartucho
                </button>
              ) : null}
              {onAbrir && bolsas > 0 && d.piezasPorBolsa ? (
                <button
                  onClick={() =>
                    onAbrir({
                      valor: d.valor,
                      etiqueta: d.etiqueta,
                      formato: "bolsa",
                      piezas: d.piezasPorBolsa!,
                      hay: bolsas,
                    })
                  }
                  title={`Abrir una bolsa de ${d.etiqueta}`}
                  className="shrink-0 rounded-md bg-amber-600/20 px-2 py-0.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-600/40"
                >
                  Abrir bolsa
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
