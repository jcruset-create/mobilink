/**
 * F2-1 · «Ruedas · TyreControl» en la ficha de la asistencia (debajo de los
 * vínculos). El plano real de cada vehículo vinculado (tractora y remolque)
 * con lo que TC tiene montado en cada rueda, y selección múltiple.
 *
 * F2-4: con la hoja encendida en el servidor (`hoja: true`, llave
 * TC_RUEDAS_HOJA), la barra «Reparar · Sustituir · Desmontar» abre la hoja
 * (`HojaRueda`, una operación por rueda) y debajo del plano va la lista de
 * operaciones del vehículo. Apagada, la barra sigue deshabilitada como antes
 * y no se pide ninguna operación.
 *
 * Lo que se ve lo decide el servidor (server/tyrecontrol/routerRuedas.ts): un
 * vehículo de una empresa que quien mira no puede consultar llega sin plano.
 * Si la ruta no existe (llaves TC_VINCULO_EMPRESA / TC_RUEDAS apagadas) o no
 * hay ningún vehículo vinculado, el bloque no se pinta.
 *
 * F2-8: los datos salen del contexto (`useHojaApi`). En la web del técnico
 * (`RuedasOperario`) es el mismo bloque con las rutas `/api/roadside-operator`
 * y lo que él puede hacer. En móvil (390 px) no desborda: `min-w-0`, recorte
 * horizontal y las cajas de la rejilla a la medida del ancho real.
 */
import { useCallback, useEffect, useState } from "react";

import { LETRA_TIPO, VERBO_TIPO, type OperacionHoja, type TipoOperacion } from "../../../shared/hojaRuedas";
import { decorarCaja } from "./CajaRueda";
import HojaRueda from "./HojaRueda";
import { useHojaApi, type RespuestaRuedas } from "./hojaApi";
import OperacionesRuedas from "./OperacionesRuedas";
import { PlanoTc } from "./PlanoTc";
import {
  ANCHO_MAX_PLANO, COLOR_GOMA, TEXTO_GOMA, alternar, alternarEje, anchoCajaRejilla, etiquetaEje, formatoMm, maxPorLado, modoPlano, nombreCorto,
  type EstadoGoma, type RuedaPanel,
} from "./ruedasLogica";

type Rol = "tractora" | "remolque";
type Respuesta = RespuestaRuedas;

/** La hoja abierta: ruedas nuevas de un tipo, o una operación existente. */
type HojaAbierta = { tipo: TipoOperacion; codigos: string[]; existente?: OperacionHoja };

const VIVA = (o: OperacionHoja) => o.estado !== "ANULADA" && o.estado !== "RECHAZADA" && !["ENVIADA", "CONFIRMADA"].includes(String(o.estadoSync));

const ROTULO: Record<Rol, string> = { tractora: "Tractora", remolque: "Remolque" };

function fecha(f: string | null): string {
  if (!f) return "";
  const d = new Date(f);
  return Number.isNaN(d.getTime()) ? f : d.toLocaleDateString("es-ES");
}

/** Ancho real del bloque: por debajo de 480 px el plano va por ejes. */
export function useAncho() {
  const [el, ref] = useState<HTMLElement | null>(null);
  const [ancho, setAncho] = useState<number | null>(null);
  useEffect(() => {
    if (!el) return;
    const medir = () => setAncho(Math.round(el.getBoundingClientRect().width));
    medir();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(medir);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return { ref, ancho };
}

export default function RuedasTyreControl({ assistanceId, titulo = "🛞 Ruedas · TyreControl" }: { assistanceId: number; titulo?: string }) {
  const api = useHojaApi();
  // Lo cargado, con la asistencia de la que es: al cambiar de asistencia no se enseña la anterior.
  const [carga, setCarga] = useState<{ id: number; datos: Respuesta | null } | null>(null);
  const [rol, setRol] = useState<Rol | null>(null);
  const [seleccion, setSeleccion] = useState<string[]>([]);
  const [operaciones, setOperaciones] = useState<{ id: number; lista: OperacionHoja[] } | null>(null);
  const [hoja, setHoja] = useState<HojaAbierta | null>(null);
  const { ref, ancho } = useAncho();

  useEffect(() => {
    let vivo = true;
    void api.ruedas(assistanceId)
      .then((r): Respuesta | null => (r.ok ? r.body : null))
      .then((x) => {
        if (!vivo) return;
        setCarga({ id: assistanceId, datos: x });
        setSeleccion([]);
        setRol((actual) => (x?.vehiculos.some((v) => v.rol === actual) ? actual : x?.vehiculos[0]?.rol ?? null));
      });
    return () => { vivo = false; };
  }, [api, assistanceId]);

  const hojaOn = carga?.id === assistanceId && carga.datos?.hoja === true;
  const recargarOperaciones = useCallback(() => {
    void api.listar(assistanceId).then((r) => {
      if (r.ok) setOperaciones({ id: assistanceId, lista: r.body.operaciones ?? [] });
    });
  }, [api, assistanceId]);
  // F2-4: las operaciones solo se piden con la hoja encendida.
  useEffect(() => { if (hojaOn) recargarOperaciones(); }, [hojaOn, recargarOperaciones]);

  const datos = carga?.id === assistanceId ? carga.datos : null;
  if (!datos || !datos.vehiculos.length) return <section ref={ref} hidden />;
  const v = datos.vehiculos.find((x) => x.rol === rol) ?? datos.vehiculos[0];
  const plano = v.plano;
  const estrecho = ancho != null && ancho < 480;
  const modo = plano ? modoPlano(plano, ancho) : { rejilla: true, compacta: estrecho, escala: 1 };
  const montadas = plano?.posiciones.filter((p) => p.neumatico).length ?? 0;
  const elegidas = plano?.posiciones.filter((p) => seleccion.includes(p.codigo)) ?? [];
  const todas = operaciones?.id === assistanceId ? operaciones.lista : [];
  const delRol = todas.filter((o) => o.rol === v.rol);
  const vivasEn = (codigo: string) => delRol.filter((o) => o.codigoPosicion === codigo && VIVA(o));
  const porValidar = todas.filter((o) => o.estado === "PENDIENTE_VALIDAR").length;
  // El técnico no recibe el testigo de montaje: basta con que haya neumático (el servidor lo comprueba en TC).
  const sinNeumatico = elegidas.some((p) => !p.neumatico || (api.capacidades.testigo && !p.montajeActualId));
  // Cajas de la rejilla a la medida del ancho real (390 px: sin desborde con gemelas).
  const cajaW = estrecho && ancho != null && plano ? anchoCajaRejilla(ancho, maxPorLado(plano.posiciones)) : 64;
  const kmTc = v.vehiculo?.kmTc != null
    ? { km: v.vehiculo.kmTc, atMs: v.vehiculo.kmTcActualizadoAt ? Date.parse(v.vehiculo.kmTcActualizadoAt) || 0 : 0 } : null;

  const cambiarRol = (r: Rol) => { setRol(r); setSeleccion([]); };

  return (
    <section ref={ref} className="min-w-0 max-w-full overflow-x-clip rounded-xl border border-cyan-500/30 bg-slate-900/60 p-2 text-sm text-slate-100 sm:p-3" aria-label={titulo.replace(/^\S+\s/, "")}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 className="font-black text-cyan-200">{titulo}</h4>
        {plano && (
          <span className="text-xs text-slate-400">
            {plano.posiciones.length} posiciones · {montadas} con neumático
            {hojaOn && todas.length > 0 && <> · {todas.length} {todas.length === 1 ? "operación" : "operaciones"}{porValidar ? ` · ${porValidar} por validar` : ""}</>}
          </span>
        )}
      </div>

      <div role="tablist" className={`mb-3 grid gap-1 rounded-lg bg-slate-950 p-1 ${datos.vehiculos.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
        {datos.vehiculos.map((x) => (
          <button
            key={x.rol} type="button" role="tab" aria-selected={x.rol === v.rol} onClick={() => cambiarRol(x.rol)}
            className={`min-h-[40px] truncate rounded-md px-1 py-2 text-xs font-bold sm:px-3 sm:text-sm ${
              x.rol === v.rol ? "bg-slate-700 text-white shadow" : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"}`}
          >
            {ROTULO[x.rol]} <span className="font-mono">{x.matricula}</span>
            {todas.some((o) => o.rol === x.rol && VIVA(o)) && <span className="ml-1 inline-block h-2 w-2 rounded-full bg-amber-400 align-middle" aria-label="con operaciones" />}
          </button>
        ))}
      </div>

      {v.vinculo.restringido ? (
        <p className="rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-2 text-xs text-slate-400">
          Vinculado con una empresa de TyreControl que no puedes consultar: no se enseña su plano ni sus neumáticos.
        </p>
      ) : v.error ? (
        <p className="rounded-lg border border-amber-700 bg-amber-950/50 px-3 py-2 text-xs text-amber-100">
          TyreControl no responde ahora mismo. Vuelve a abrir la asistencia en un momento.
        </p>
      ) : !plano ? (
        <p className="rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-2 text-xs text-slate-400">
          Este vehículo no tiene plano de ruedas en TyreControl (tipo de vehículo sin configurar).
        </p>
      ) : (
        <>
          {v.vehiculo && (
            <p className="mb-2 text-xs text-slate-400">
              {[v.vehiculo.marca, v.vehiculo.modelo].filter(Boolean).join(" ")}
              {v.vehiculo.tipo ? ` · ${v.vehiculo.tipo}` : ""}{plano.configuracion ? ` · ${plano.configuracion}` : ""}
            </p>
          )}
          {!plano.cuadra && (
            <p className="mb-2 rounded-lg border border-amber-600/70 bg-amber-950/50 px-3 py-2 text-xs text-amber-100">
              ⚠ El plano de TyreControl no cuadra con la configuración {plano.configuracion ?? "(sin configuración)"}
              {plano.faltan.length ? ` · faltan ${plano.faltan.join(", ")}` : ""}{plano.sobran.length ? ` · sobran ${plano.sobran.join(", ")}` : ""}.
            </p>
          )}

          <PlanoTc
            posiciones={plano.posiciones}
            imagenUrl={plano.imagenUrl}
            seleccion={seleccion}
            onToggle={(c) => setSeleccion((s) => alternar(s, c))}
            modo={modo.rejilla ? "rejilla" : "auto"}
            escalaCaja={modo.escala}
            maxWidth={ANCHO_MAX_PLANO}
            huecoPx={2}
            cajaRejilla={estrecho ? { width: cajaW, minHeight: 64 } : { width: 92, minHeight: 84 }}
            claseRejilla={`flex max-w-full flex-col items-center gap-2.5 overflow-x-auto rounded-lg bg-slate-950/70 ${estrecho ? "p-1" : "p-2 sm:p-3"}`}
            cabeceraRejilla={
              <div className="rounded-md border border-dashed border-slate-600 px-6 py-1 text-[11px] text-slate-400">
                {v.rol === "tractora" ? "cabina" : "enganche"}
              </div>
            }
            centroEje={(eje) => (
              <button
                type="button" onClick={() => setSeleccion((s) => alternarEje(s, plano.posiciones, eje))}
                title={`Seleccionar todo el eje ${eje}`}
                className="group flex w-full flex-col items-center gap-1 rounded py-1 text-[11px] text-slate-400 hover:text-cyan-200"
              >
                <span className="truncate">{estrecho ? `E${eje}` : etiquetaEje(v.rol, eje)}</span>
                <span className="h-1.5 w-full rounded-full bg-slate-600 group-hover:bg-cyan-700" />
              </button>
            )}
            decorar={(p, on) => decorarCaja(p, on, modo.compacta, vivasEn(p.codigo).map((o) => LETRA_TIPO[o.tipo]))}
          />

          {elegidas.length > 0 && <DetalleSeleccion ruedas={elegidas} />}

          {elegidas.length > 0 && (
            <div className="sticky bottom-2 z-10 mt-3 grid grid-cols-3 items-center gap-1.5 rounded-xl sm:flex sm:flex-wrap border border-cyan-500/40 bg-slate-800/95 p-2 shadow-lg backdrop-blur" role="toolbar" aria-label="Acciones sobre las ruedas seleccionadas">
              <span className="col-span-2 row-start-1 px-1 text-sm font-black text-cyan-100 sm:mr-auto">
                {elegidas.length} {elegidas.length === 1 ? "rueda" : "ruedas"}
              </span>
              {(["REPARACION", "SUSTITUCION", "DESMONTAJE"] as TipoOperacion[]).map((t) => {
                const activo = hojaOn && !sinNeumatico;
                return (
                  <button key={t} type="button" disabled={!activo}
                    title={!hojaOn ? "Llega con la hoja de operación" : sinNeumatico ? "Hay ruedas sin neumático montado en TyreControl" : undefined}
                    onClick={() => setHoja({ tipo: t, codigos: elegidas.map((p) => p.codigo) })}
                    className="min-h-[40px] min-w-0 rounded-lg border border-slate-600 bg-slate-900 px-1 text-xs font-bold text-slate-300 enabled:border-cyan-500/70 enabled:text-cyan-100 enabled:hover:bg-cyan-950 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none sm:px-3 sm:text-sm">
                    {VERBO_TIPO[t]}
                  </button>
                );
              })}
              <button type="button" onClick={() => setSeleccion([])} aria-label="Quitar la selección"
                className="col-start-3 row-start-1 min-h-[40px] min-w-[40px] justify-self-end rounded-lg border border-slate-600 bg-slate-900 px-2 text-sm font-black text-slate-200 hover:border-cyan-400 sm:px-3">
                ✕
              </button>
            </div>
          )}

          {hojaOn && (
            <OperacionesRuedas
              assistanceId={assistanceId} operaciones={delRol} posiciones={plano.posiciones} onCambio={recargarOperaciones}
              onEditar={(op) => setHoja({ tipo: op.tipo, codigos: [op.codigoPosicion], existente: op })}
            />
          )}

          {hoja && (
            <HojaRueda
              key={hoja.existente ? `op-${hoja.existente.id}` : `${hoja.tipo}-${hoja.codigos.join(",")}`}
              assistanceId={assistanceId} rol={v.rol} matricula={v.matricula} tipo={hoja.tipo} kmTc={kmTc}
              ruedas={plano.posiciones.filter((p) => hoja.codigos.includes(p.codigo))}
              existente={hoja.existente ? {
                op: hoja.existente,
                // Si la posición ya no está en el plano, solo su código: el servidor dirá posicion_inexistente.
                rueda: plano.posiciones.find((p) => p.codigo === hoja.existente!.codigoPosicion) ?? {
                  posicionId: null, codigo: hoja.existente.codigoPosicion, nombre: null, eje: null, lado: null, interiorExterior: null,
                  x: null, y: null, w: null, h: null, montajeActualId: null, neumatico: null, revision: null,
                },
              } : null}
              onCerrar={() => setHoja(null)}
              onCambio={() => { recargarOperaciones(); if (!hoja.existente) setSeleccion([]); }}
            />
          )}

          <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-400">
            {(["bien", "vigilar", "cambiar", "sin_datos"] as EstadoGoma[]).map((e) => (
              <span key={e} className="inline-flex items-center gap-1">
                <span className={`inline-block h-2.5 w-2.5 rounded-sm border-2 ${e === "sin_datos" ? "border-dashed" : ""}`} style={{ borderColor: COLOR_GOMA[e] }} />
                {TEXTO_GOMA[e]}
              </span>
            ))}
            <span>· Profundidad según TyreControl. Toca una rueda (o el eje) para seleccionarla.</span>
          </div>
        </>
      )}
    </section>
  );
}

/** Lo que TC sabe de las ruedas elegidas. Profundidad de TC y de la revisión, separadas. */
function DetalleSeleccion({ ruedas }: { ruedas: RuedaPanel[] }) {
  return (
    <ul className="mt-3 divide-y divide-slate-800 rounded-lg border border-slate-700 bg-slate-950/60 text-xs">
      {ruedas.map((p) => {
        const n = p.neumatico, r = p.revision;
        return (
          <li key={p.codigo} className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 break-words px-3 py-2">
            <b className="text-cyan-100">{nombreCorto(p)}</b>
            {n ? (
              <>
                <span className="text-slate-200">{[n.marca, n.modelo, n.medida].filter(Boolean).join(" ")}</span>
                {n.dot && <span className="text-slate-400">DOT {n.dot}</span>}
                {(n.serie || n.rfid) && <span className="text-slate-400">{n.serie ? `Serie ${n.serie}` : `RFID ${n.rfid}`}</span>}
                <span className="text-slate-300">TC {formatoMm(n.profActualMm)}</span>
                {r && (r.profMm != null || r.presionBar != null) && (
                  <span className="text-slate-400">
                    Revisión {fecha(r.fecha)}: {formatoMm(r.profMm)}{r.presionBar != null ? ` · ${r.presionBar.toLocaleString("es-ES")} bar` : ""}
                    {r.alerta ? <span className="text-rose-300"> · alerta</span> : null}
                  </span>
                )}
              </>
            ) : <span className="text-slate-400">Sin neumático montado en TyreControl</span>}
          </li>
        );
      })}
    </ul>
  );
}
