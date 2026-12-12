/**
 * F2-4 · Operaciones de ruedas de un vehículo de la asistencia, debajo del
 * plano (diseño §7.1): estado, secuencia en su rueda, rueda, tipo y avisos
 * (`vehiculo_cambiado`, `destino_por_confirmar`, sin testigo…), con las
 * acciones que permite su estado: editar, enviar a validar, recomprobar y
 * anular (con motivo). La validación de oficina es de la unidad 5; aquí no.
 *
 * F2-8: en la web del técnico (contexto `useHojaApi` del operario) solo se
 * ofrece editar y enviar su BORRADOR, y no se avisa de «sin testigo» (el
 * técnico no recibe el testigo de montaje ni puede recomprobar).
 */
import { useState } from "react";

import { ROTULO_TIPO, accionesOperacion, avisosOperacion, errorEnClaro, type OperacionHoja, type Tono } from "../../../shared/hojaRuedas";
import { ChipEstado } from "./HojaRueda";
import { accionesSegun, useHojaApi } from "./hojaApi";
import { nombreCorto, type RuedaPanel } from "./ruedasLogica";

const TONO_AVISO: Partial<Record<Tono, string>> = {
  amber: "border-amber-500/70 bg-amber-950/50 text-amber-100",
  rose: "border-rose-500/70 bg-rose-950/50 text-rose-100",
};

export default function OperacionesRuedas({ assistanceId, operaciones, posiciones, onEditar, onCambio }: {
  assistanceId: number;
  operaciones: OperacionHoja[];
  posiciones: RuedaPanel[];
  onEditar: (op: OperacionHoja) => void;
  onCambio: () => void;
}) {
  const hojaApi = useHojaApi();
  const cap = hojaApi.capacidades;
  const [anulando, setAnulando] = useState<{ id: number; motivo: string } | null>(null);
  const [ocupada, setOcupada] = useState<number | null>(null);
  const [error, setError] = useState<{ id: number; texto: string } | null>(null);

  if (!operaciones.length) return null;
  const rueda = (codigo: string) => posiciones.find((p) => p.codigo === codigo);
  // Las vivas primero; dentro, por rueda y secuencia.
  const orden = [...operaciones].sort((a, b) => {
    const muerta = (o: OperacionHoja) => Number(o.estado === "ANULADA" || o.estado === "RECHAZADA");
    return muerta(a) - muerta(b) || a.codigoPosicion.localeCompare(b.codigoPosicion) || a.secuencia - b.secuencia;
  });

  async function hacer(op: OperacionHoja, accion: "enviar" | "recomprobar" | "anular", motivo = "") {
    setOcupada(op.id); setError(null);
    const r = accion === "enviar" ? await hojaApi.enviar(assistanceId, op.id, op.version)
      : accion === "recomprobar" ? await hojaApi.recomprobar(assistanceId, op.id, op.version)
      : await hojaApi.anular(assistanceId, op.id, op.version, motivo);
    setOcupada(null);
    if (!r.ok) {
      setError({ id: op.id, texto: errorEnClaro(r.status, r.body).texto });
      return;
    }
    setAnulando(null);
    onCambio();
  }

  const boton = "min-h-[36px] rounded-md border px-2.5 text-xs font-bold disabled:opacity-50";

  return (
    <div className="mt-3">
      <h5 className="mb-1.5 text-xs font-black uppercase tracking-wide text-slate-300">Operaciones de este vehículo</h5>
      <ul className="divide-y divide-slate-800 rounded-lg border border-slate-700 bg-slate-950/60">
        {orden.map((op) => {
          const p = rueda(op.codigoPosicion);
          const acc = accionesSegun(cap, accionesOperacion(op), op);
          const avisos = avisosOperacion(op).filter((a) => cap.testigo || a.codigo !== "sin_testigo");
          const muerta = op.estado === "ANULADA" || op.estado === "RECHAZADA";
          return (
            <li key={op.id} className={`px-3 py-2 ${muerta ? "opacity-60" : ""}`}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-black text-cyan-100">{p ? nombreCorto(p) : op.codigoPosicion}</span>
                <span className="text-xs text-slate-200">{ROTULO_TIPO[op.tipo]}</span>
                <span className="rounded bg-slate-800 px-1.5 text-[11px] font-bold text-slate-300" title="Número de la operación en esta rueda">#{op.secuencia}</span>
                <ChipEstado op={op} />
                <span className="ml-auto min-w-0 truncate text-[11px] text-slate-500">nº {op.id}{op.creadoPor ? ` · ${op.creadoPor}` : ""}</span>
              </div>
              {avisos.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {avisos.map((a) => (
                    <span key={a.codigo} data-aviso={a.codigo} className={`rounded-md border px-1.5 py-0.5 text-[11px] font-bold ${TONO_AVISO[a.tono] ?? TONO_AVISO.amber}`}>⚠ {a.texto}</span>
                  ))}
                </div>
              )}
              {op.estado === "ANULADA" && op.motivoAnulacion && <p className="mt-1 text-[11px] text-slate-400">Anulada: {op.motivoAnulacion}</p>}
              {op.estado === "RECHAZADA" && op.motivoRechazo && <p className="mt-1 text-[11px] text-rose-200">Rechazada: {op.motivoRechazo}</p>}
              {error?.id === op.id && <p role="alert" className="mt-1 rounded-md border border-rose-500/70 bg-rose-950/60 px-2 py-1 text-[11px] text-rose-100">{error.texto}</p>}

              {!muerta && (acc.editar || acc.enviar || acc.recomprobar || acc.anular) && (
                anulando?.id === op.id ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <input autoFocus value={anulando.motivo} placeholder="Motivo de la anulación" aria-label="Motivo de la anulación"
                      onChange={(e) => setAnulando({ id: op.id, motivo: e.target.value })}
                      className="min-h-[36px] min-w-0 flex-1 rounded-md border border-slate-600 bg-slate-900 px-2 text-xs text-slate-100" />
                    <button type="button" disabled={!anulando.motivo.trim() || ocupada === op.id} onClick={() => void hacer(op, "anular", anulando.motivo.trim())}
                      className={`${boton} border-rose-400 bg-rose-950 text-rose-100`}>Anular</button>
                    <button type="button" onClick={() => setAnulando(null)} className={`${boton} border-slate-600 text-slate-300`}>Cancelar</button>
                  </div>
                ) : (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {acc.editar && <button type="button" onClick={() => onEditar(op)} className={`${boton} border-slate-500 bg-slate-800 text-slate-100`}>Editar</button>}
                    {acc.enviar && (
                      <button type="button" disabled={ocupada === op.id} onClick={() => void hacer(op, "enviar")} className={`${boton} border-cyan-500 bg-cyan-950 text-cyan-100`}>Enviar a validar</button>
                    )}
                    {acc.recomprobar && (
                      <button type="button" disabled={ocupada === op.id} onClick={() => void hacer(op, "recomprobar")} title="Vuelve a leer de TyreControl el vehículo, la rueda y el neumático"
                        className={`${boton} ${avisos.some((a) => ["vehiculo_cambiado", "montaje_cambiado", "sin_testigo"].includes(a.codigo)) ? "border-amber-400 bg-amber-950 text-amber-100" : "border-slate-600 text-slate-300"}`}>
                        Recomprobar
                      </button>
                    )}
                    {acc.anular && <button type="button" onClick={() => setAnulando({ id: op.id, motivo: "" })} className={`${boton} border-slate-600 text-rose-200`}>Anular</button>}
                  </div>
                )
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
