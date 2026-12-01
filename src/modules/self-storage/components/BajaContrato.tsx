/**
 * Ficha del contrato → Baja e historial de estados.
 *
 *   · registrar la baja que pide el cliente (con el preaviso del contrato; sólo
 *     administración puede acortarlo, con motivo);
 *   · retirarla si el cliente se queda;
 *   · confirmar que ha devuelto el trastero (finaliza el contrato);
 *   · resolver el contrato por incumplimiento (sólo administración, con motivo);
 *   · ver cada cambio de situación con su fecha, quién y por qué.
 *
 * Nada de esto es automático salvo el aviso de «pendiente de devolución»
 * cuando pasa la fecha de fin: cerrar un contrato lo decide siempre una persona.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import * as api from "../services/api";
import type { CondicionesBaja, ContratoDetalle, EntradaEstado } from "../types";
import { Aviso, CheckField, ChipSituacion, TextField, btnDanger, btnMini, btnPrimary, btnSecondary, fecha, fechaHora, msgError } from "./ui";

type Accion = "pedir" | "retirar" | "devolucion" | "resolver" | null;

export default function BajaContrato({ k, gestiona, admin, onCambio }: { k: ContratoDetalle; gestiona: boolean; admin: boolean; onCambio: () => void }) {
  const [historial, setHistorial] = useState<EntradaEstado[] | null>(null);
  const [condiciones, setCondiciones] = useState<CondicionesBaja | null>(null);
  const [accion, setAccion] = useState<Accion>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const vivo = k.status === "active" || k.status === "suspended";

  const cargar = useCallback(async () => {
    try {
      setHistorial(await api.historialEstados(k.id));
      if (vivo) setCondiciones((await api.condicionesBaja(k.id)).terms);
    } catch (e) {
      setError(msgError(e));
    }
  }, [k.id, vivo]);
  useEffect(() => {
    void cargar();
  }, [cargar, k.stage]);

  const hacer = async (fn: () => Promise<string | null | void>) => {
    setOcupado(true);
    setError(null);
    setAviso(null);
    try {
      const mensaje = await fn();
      setAccion(null);
      if (mensaje) setAviso(mensaje);
      onCambio();
      await cargar();
    } catch (e) {
      setError(msgError(e));
    } finally {
      setOcupado(false);
    }
  };

  const baja = k.cancellation;
  return (
    <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-800 p-4 text-sm">
      <h2 className="font-bold">Baja y situación del contrato</h2>
      {k.stage === "pending_return" && (
        <Aviso tono="mal">
          El contrato terminó el {fecha(k.endDate)} y no consta la devolución del trastero. Comprueba el trastero y confirma la devolución, o retira la baja si el cliente
          sigue.
        </Aviso>
      )}
      {baja && (
        <div className="rounded-lg border border-violet-500/40 bg-violet-500/10 p-3">
          <p>
            <b>Baja en curso.</b> Último día: <b>{fecha(baja.effectiveEndDate)}</b>.
          </p>
          <p className="text-[12px] text-slate-300">
            Pedida el {fechaHora(baja.requestedAt)} {baja.source === "portal" ? "por el cliente desde el portal" : `en el centro${baja.requestedByName ? ` (${baja.requestedByName})` : ""}`}
            {baja.reason && ` · Motivo: ${baja.reason}`}
            {baja.noticeWaived ? ` · Sin preaviso: ${baja.waiverReason}` : ` · Preaviso de ${baja.noticeDays} días`}
          </p>
        </div>
      )}
      {error && <Aviso tono="mal">{error}</Aviso>}
      {aviso && <Aviso tono="bien">{aviso}</Aviso>}

      {vivo && (
        <div className="flex flex-wrap gap-2">
          {gestiona && !baja && (
            <button className={btnSecondary} onClick={() => setAccion("pedir")}>
              Registrar la baja…
            </button>
          )}
          {gestiona && baja && (
            <>
              <button className={btnPrimary} onClick={() => setAccion("devolucion")}>
                Confirmar la devolución del trastero…
              </button>
              <button className={btnSecondary} onClick={() => setAccion("retirar")}>
                Retirar la baja…
              </button>
            </>
          )}
          {admin && (
            <button className={btnDanger} onClick={() => setAccion("resolver")}>
              Resolver por incumplimiento…
            </button>
          )}
        </div>
      )}

      {accion === "pedir" && condiciones && (
        <FormBaja
          condiciones={condiciones}
          admin={admin}
          ocupado={ocupado}
          onCancelar={() => setAccion(null)}
          onEnviar={(d) =>
            void hacer(async () => {
              const r = await api.pedirBaja(k.id, d);
              return r.adjusted
                ? `Baja registrada. La fecha pedida no respetaba el preaviso de ${r.noticeDays} días: el último día es el ${fecha(r.effectiveEndDate)}.`
                : `Baja registrada. Último día: ${fecha(r.effectiveEndDate)}. El cliente recibe la confirmación por correo.`;
            })
          }
        />
      )}
      {accion === "retirar" && (
        <FormMotivo
          texto="El contrato sigue en vigor, sin fecha de fin."
          etiqueta="Por qué se retira la baja"
          boton="Retirar la baja"
          ocupado={ocupado}
          onCancelar={() => setAccion(null)}
          onEnviar={(m) => void hacer(async () => void (await api.retirarBaja(k.id, m)))}
        />
      )}
      {accion === "devolucion" && (
        <FormDevolucion
          ocupado={ocupado}
          onCancelar={() => setAccion(null)}
          onEnviar={(d) =>
            void hacer(async () => {
              const r = await api.confirmarDevolucion(k.id, d);
              return r.warning ?? "Devolución confirmada: el contrato queda finalizado y el trastero, libre. La fianza pasa a pendiente de devolución.";
            })
          }
        />
      )}
      {accion === "resolver" && (
        <FormMotivo
          texto="Resolver el contrato lo da por terminado por incumplimiento del cliente y libera el trastero en el sistema. No abre el trastero ni dispone de lo que hay dentro: cualquier actuación sobre los bienes necesita su propia revisión jurídica."
          etiqueta="Motivo de la resolución"
          boton="Resolver el contrato"
          peligro
          ocupado={ocupado}
          onCancelar={() => setAccion(null)}
          onEnviar={(m) =>
            void hacer(async () => {
              const r = await api.resolverContrato(k.id, m);
              return r.warning ?? "Contrato resuelto.";
            })
          }
        />
      )}

      {historial && historial.length > 0 && (
        <div>
          <h3 className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-slate-400">Historial de estados</h3>
          <ol className="divide-y divide-slate-700">
            {historial.map((h) => (
              <li key={h.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                <span className="min-w-0">
                  <ChipSituacion estado={h.toStage} />
                  {h.reason && <span className="ml-2 text-slate-300">{h.reason}</span>}
                </span>
                <span className="text-right text-[12px] text-slate-400">
                  {fechaHora(h.changedAt)}
                  <span className="block">{quien(h)}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

function quien(h: EntradaEstado): string {
  if (h.actorType === "customer") return h.actorName ? `${h.actorName} (cliente)` : "El cliente";
  if (h.actorType === "stripe") return "Stripe (cobro confirmado)";
  if (h.actorType === "staff") return h.actorName ?? "Personal";
  return "Sistema";
}

function Caja({ children, onCancelar }: { children: ReactNode; onCancelar: () => void }) {
  return (
    <div className="space-y-2 rounded-lg border border-slate-600 bg-slate-900/40 p-3">
      {children}
      <button className={btnMini} onClick={onCancelar}>
        Cancelar
      </button>
    </div>
  );
}

function FormMotivo(p: { texto: string; etiqueta: string; boton: string; peligro?: boolean; ocupado: boolean; onCancelar: () => void; onEnviar: (m: string) => void }) {
  const [m, setM] = useState("");
  return (
    <Caja onCancelar={p.onCancelar}>
      <p className="text-[12px] text-slate-300">{p.texto}</p>
      <TextField label={p.etiqueta} value={m} onChange={setM} />
      <button className={p.peligro ? btnDanger : btnPrimary} disabled={!m.trim() || p.ocupado} onClick={() => p.onEnviar(m.trim())}>
        {p.boton}
      </button>
    </Caja>
  );
}

function FormBaja(p: {
  condiciones: CondicionesBaja;
  admin: boolean;
  ocupado: boolean;
  onCancelar: () => void;
  onEnviar: (d: { desiredEndDate: string | null; reason: string | null; waiveNotice?: boolean; waiverReason?: string | null }) => void;
}) {
  const [dia, setDia] = useState("");
  const [motivo, setMotivo] = useState("");
  const [sinPreaviso, setSinPreaviso] = useState(false);
  const [porque, setPorque] = useState("");
  const antes = !!dia && dia < p.condiciones.earliestEndDate;
  return (
    <Caja onCancelar={p.onCancelar}>
      <p className="text-[12px] text-slate-300">
        Preaviso del contrato: <b>{p.condiciones.noticeDays} días</b>. Primer día posible: <b>{fecha(p.condiciones.earliestEndDate)}</b>.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <TextField label="Último día que pide (vacío = el primero posible)" type="date" value={dia} onChange={setDia} />
        <TextField label="Motivo del cliente (opcional)" value={motivo} onChange={setMotivo} />
      </div>
      {antes && !sinPreaviso && (
        <p className="text-[12px] text-amber-300">Esa fecha no respeta el preaviso: la baja quedará para el {fecha(p.condiciones.earliestEndDate)}.</p>
      )}
      {p.admin && (
        <>
          <CheckField label="Aceptar la baja sin preaviso (decisión de la empresa)" checked={sinPreaviso} onChange={setSinPreaviso} />
          {sinPreaviso && <TextField label="Motivo de la excepción (obligatorio)" value={porque} onChange={setPorque} />}
        </>
      )}
      <button
        className={btnPrimary}
        disabled={p.ocupado || (sinPreaviso && !porque.trim())}
        onClick={() =>
          p.onEnviar({ desiredEndDate: dia || null, reason: motivo.trim() || null, ...(sinPreaviso ? { waiveNotice: true, waiverReason: porque.trim() } : {}) })
        }
      >
        Registrar la baja
      </button>
    </Caja>
  );
}

function FormDevolucion(p: { ocupado: boolean; onCancelar: () => void; onEnviar: (d: { returnedOn: string | null; notes: string | null }) => void }) {
  const [dia, setDia] = useState("");
  const [notas, setNotas] = useState("");
  const [comprobado, setComprobado] = useState(false);
  return (
    <Caja onCancelar={p.onCancelar}>
      <p className="text-[12px] text-slate-300">
        Al confirmar, el contrato queda finalizado, el trastero libre y se retira el acceso del cliente. La fianza pasa a «pendiente de devolución» y su plazo cuenta
        desde la fecha de entrega.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <TextField label="Fecha de entrega (vacío = hoy)" type="date" value={dia} onChange={setDia} />
        <TextField label="Observaciones (opcional)" value={notas} onChange={setNotas} placeholder="Estado en que queda el trastero" />
      </div>
      <CheckField label="He comprobado que el trastero está vacío" checked={comprobado} onChange={setComprobado} />
      <button className={btnPrimary} disabled={!comprobado || p.ocupado} onClick={() => p.onEnviar({ returnedOn: dia || null, notes: notas.trim() || null })}>
        Confirmar la devolución
      </button>
    </Caja>
  );
}
