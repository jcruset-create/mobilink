/**
 * Ficha del contrato → Fianza. Estado, importes, plazo de devolución e
 * historial, con las acciones que permita el rol:
 *
 *   · retener / levantar la retención, adjuntar justificantes y enviar el
 *     detalle al cliente (ss.billing.manage);
 *   · deducir, aplicar a una factura pendiente y registrar la devolución
 *     (ss.billing.admin), sólo con el contrato acabado.
 *
 * Lo que se puede hacer en cada estado lo decide el servidor; aquí sólo se
 * esconde lo que seguro que no procede.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import * as api from "../services/api";
import type { CategoriaDeduccion, FacturaAplicable, FianzaDetalle } from "../types";
import { ETIQUETA_DEDUCCION, ETIQUETA_DEVOLUCION, ETIQUETA_MOVIMIENTO } from "./fianzaEtiquetas";
import { Aviso, ChipFianza, Dato, SelectField, TextField, btnMini, btnPrimary, btnSecondary, euros, fecha, fechaHora, msgError } from "./ui";

type Accion = "hold" | "release" | "deduct" | "apply" | "refund" | "attach" | null;

export default function FianzaContrato({ contractId, puede }: { contractId: string; puede: (p: string) => boolean }) {
  const [f, setF] = useState<FianzaDetalle | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [accion, setAccion] = useState<Accion>(null);
  const [ocupado, setOcupado] = useState(false);

  const cargar = useCallback(async () => {
    try {
      setF(await api.fianzaDeContrato(contractId));
    } catch (e) {
      setError(msgError(e));
    }
  }, [contractId]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  const hacer = async (fn: () => Promise<unknown>, ok?: string) => {
    setOcupado(true);
    setError(null);
    setAviso(null);
    try {
      await fn();
      setAccion(null);
      if (ok) setAviso(ok);
      await cargar();
    } catch (e) {
      setError(msgError(e));
    } finally {
      setOcupado(false);
    }
  };

  if (!puede("ss.billing.view") || f === undefined) return null;
  if (f === null) return null;

  const gestiona = puede("ss.billing.manage");
  const administra = puede("ss.billing.admin");
  const acabado = f.contractStatus === "terminated" || f.contractStatus === "cancelled";
  const liquidada = f.status === "refunded" || f.status === "applied_to_debt" || (f.status === "partially_refunded" && f.balance === 0);
  const liquidable = acabado && !liquidada && ["held", "pending_refund", "partially_refunded"].includes(f.status);

  return (
    <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-800 p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">Fianza</h2>
        <ChipFianza estado={f.status} />
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Dato etiqueta="Pactada">{euros(f.amount)}</Dato>
        <Dato etiqueta="Cobrada">{f.collectedAt ? `${euros(f.collectedAmount)} · ${fechaHora(f.collectedAt)}` : "—"}</Dato>
        <Dato etiqueta="Deducida">{euros(f.deductedAmount)}</Dato>
        <Dato etiqueta="Aplicada a deudas">{euros(f.appliedAmount)}</Dato>
        <Dato etiqueta="Devuelta">{euros(f.refundedAmount)}</Dato>
        <Dato etiqueta="Saldo">
          <b>{euros(f.balance)}</b>
        </Dato>
      </div>
      {f.refundDueDate && (
        <p className={f.overdue ? "text-rose-300" : "text-slate-300"}>
          Trastero entregado el {fecha(f.returnedUnitAt)} · devolución, como tarde, el <b>{fecha(f.refundDueDate)}</b>
          {f.overdue && " — fuera de plazo"}
        </p>
      )}
      {f.status === "held" && f.holdReason && <Aviso tono="aviso">Retenida: {f.holdReason}</Aviso>}
      {f.statementPending && (
        <Aviso tono="aviso">Hay deducciones que el cliente aún no ha recibido por escrito. Toda deducción se justifica y se le comunica (cláusula 4).</Aviso>
      )}
      {!acabado && f.collectedAmount > 0 && (
        <p className="text-[12px] text-slate-400">Mientras el contrato sigue vivo, la fianza no se usa para pagar mensualidades sin autorización expresa y escrita.</p>
      )}
      {error && <Aviso tono="mal">{error}</Aviso>}
      {aviso && <Aviso tono="bien">{aviso}</Aviso>}

      <div className="flex flex-wrap gap-2">
        {gestiona && ["collected", "pending_refund", "partially_refunded"].includes(f.status) && f.balance > 0 && (
          <button className={btnSecondary} onClick={() => setAccion("hold")}>
            Retener
          </button>
        )}
        {gestiona && f.status === "held" && (
          <button className={btnSecondary} onClick={() => setAccion("release")}>
            Levantar la retención
          </button>
        )}
        {administra && liquidable && (
          <>
            <button className={btnSecondary} onClick={() => setAccion("deduct")}>
              Deducir
            </button>
            <button className={btnSecondary} onClick={() => setAccion("apply")}>
              Aplicar a una factura
            </button>
            {f.status !== "held" && (
              <button className={btnPrimary} onClick={() => setAccion("refund")}>
                Registrar la devolución
              </button>
            )}
          </>
        )}
        {gestiona && f.collectedAmount > 0 && (
          <button className={btnSecondary} onClick={() => setAccion("attach")}>
            Adjuntar justificante
          </button>
        )}
        {gestiona && f.collectedAmount > 0 && (
          <button className={btnSecondary} disabled={ocupado} onClick={() => void hacer(() => api.enviarLiquidacionFianza(f.id), "Detalle enviado al cliente por correo.")}>
            Enviar el detalle al cliente
          </button>
        )}
      </div>

      {accion === "hold" && (
        <FormMotivo titulo="Motivo de la retención" boton="Retener" ocupado={ocupado} onCancelar={() => setAccion(null)} onEnviar={(m) => void hacer(() => api.retenerFianza(f.id, m))} />
      )}
      {accion === "release" && (
        <FormMotivo titulo="Por qué se levanta" boton="Levantar la retención" ocupado={ocupado} onCancelar={() => setAccion(null)} onEnviar={(m) => void hacer(() => api.liberarFianza(f.id, m))} />
      )}
      {accion === "deduct" && <FormDeduccion saldo={f.balance} ocupado={ocupado} onCancelar={() => setAccion(null)} onEnviar={(d, foto) => void hacer(async () => {
        const r = await api.deducirFianza(f.id, d);
        if (foto) await api.adjuntarFianza(f.id, foto, { movementId: r.movementId });
      }, "Deducción registrada. Recuerda enviar el detalle al cliente.")} />}
      {accion === "apply" && <FormAplicar fianzaId={f.id} ocupado={ocupado} onCancelar={() => setAccion(null)} onEnviar={(inv) => void hacer(() => api.aplicarFianza(f.id, inv))} />}
      {accion === "refund" && <FormDevolucion saldo={f.balance} ocupado={ocupado} onCancelar={() => setAccion(null)} onEnviar={(d) => void hacer(() => api.devolverFianza(f.id, d))} />}
      {accion === "attach" && <FormAdjunto ocupado={ocupado} onCancelar={() => setAccion(null)} onEnviar={(fi, desc) => void hacer(() => api.adjuntarFianza(f.id, fi, { description: desc }), "Justificante guardado.")} />}

      {f.movements.length > 0 && (
        <div>
          <h3 className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-slate-400">Historial</h3>
          <ul className="divide-y divide-slate-700">
            {f.movements.map((m) => (
              <li key={m.id} className="py-2">
                <div className="flex flex-wrap justify-between gap-2">
                  <span>
                    <b>{ETIQUETA_MOVIMIENTO[m.kind]}</b>
                    {m.category && ` · ${ETIQUETA_DEDUCCION[m.category]}`}
                    {m.invoiceNumber && ` · factura ${m.invoiceNumber}`}
                    {m.refundMethod && ` · ${ETIQUETA_DEVOLUCION[m.refundMethod]}`}
                    {m.refundReference && ` (${m.refundReference})`}
                  </span>
                  <span className="text-slate-300">
                    {m.amount != null && <b className="mr-2">{euros(m.amount)}</b>}
                    <span className="text-[12px] text-slate-400">{fechaHora(m.createdAt)}</span>
                  </span>
                </div>
                {m.description && <p className="text-[12px] text-slate-400">{m.description}</p>}
                <Adjuntos fianzaId={f.id} lista={f.attachments.filter((a) => a.movementId === m.id)} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {f.attachments.some((a) => !a.movementId) && (
        <div>
          <h3 className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-slate-400">Justificantes</h3>
          <Adjuntos fianzaId={f.id} lista={f.attachments.filter((a) => !a.movementId)} />
        </div>
      )}
    </section>
  );
}

function Adjuntos({ fianzaId, lista }: { fianzaId: string; lista: FianzaDetalle["attachments"] }) {
  if (!lista.length) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-2">
      {lista.map((a) => (
        <button key={a.id} className={btnMini} title={a.description ?? undefined} onClick={() => void api.abrirAdjuntoFianza(fianzaId, a.id)}>
          {a.contentType === "application/pdf" ? "📄" : "📷"} {a.fileName}
        </button>
      ))}
    </div>
  );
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

function FormMotivo(p: { titulo: string; boton: string; ocupado: boolean; onCancelar: () => void; onEnviar: (m: string) => void }) {
  const [m, setM] = useState("");
  return (
    <Caja onCancelar={p.onCancelar}>
      <TextField label={p.titulo} value={m} onChange={setM} />
      <button className={btnPrimary} disabled={!m.trim() || p.ocupado} onClick={() => p.onEnviar(m.trim())}>
        {p.boton}
      </button>
    </Caja>
  );
}

const importe = (s: string) => Number(s.replace(",", "."));

function FormDeduccion(p: { saldo: number; ocupado: boolean; onCancelar: () => void; onEnviar: (d: { category: CategoriaDeduccion; amount: number; description: string }, foto: File | null) => void }) {
  const [cat, setCat] = useState<CategoriaDeduccion>("damage");
  const [imp, setImp] = useState("");
  const [desc, setDesc] = useState("");
  const [foto, setFoto] = useState<File | null>(null);
  const n = importe(imp);
  const valido = n > 0 && n <= p.saldo && desc.trim().length >= 10;
  return (
    <Caja onCancelar={p.onCancelar}>
      <div className="grid gap-2 sm:grid-cols-2">
        <SelectField label="Concepto" value={cat} onChange={(v) => setCat(v as CategoriaDeduccion)}>
          {Object.entries(ETIQUETA_DEDUCCION).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </SelectField>
        <TextField label={`Importe (máx. ${euros(p.saldo)})`} value={imp} onChange={setImp} placeholder="0,00" />
      </div>
      <TextField label="Justificación (se le envía al cliente)" value={desc} onChange={setDesc} placeholder="Qué se ha hecho y por qué" />
      <FicheroJustificante onFichero={setFoto} />
      <button className={btnPrimary} disabled={!valido || p.ocupado} onClick={() => p.onEnviar({ category: cat, amount: Math.round(n * 100) / 100, description: desc.trim() }, foto)}>
        Registrar la deducción
      </button>
    </Caja>
  );
}

function FormAplicar(p: { fianzaId: string; ocupado: boolean; onCancelar: () => void; onEnviar: (invoiceId: string) => void }) {
  const [lista, setLista] = useState<FacturaAplicable[] | null>(null);
  const [sel, setSel] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.facturasAplicables(p.fianzaId).then(setLista, (e) => setError(msgError(e)));
  }, [p.fianzaId]);
  const elegibles = (lista ?? []).filter((f) => f.coverable);
  return (
    <Caja onCancelar={p.onCancelar}>
      {error && <Aviso tono="mal">{error}</Aviso>}
      {lista && !lista.length && <p className="text-slate-300">El cliente no tiene facturas pendientes.</p>}
      {lista && lista.length > 0 && (
        <>
          <p className="text-[12px] text-slate-400">
            Se aplica a facturas enteras que el saldo cubra. Lo que no cubra se reclama aparte; las que cobra Stripe se gestionan en Stripe.
          </p>
          <ul className="space-y-1">
            {lista.map((f) => (
              <li key={f.id}>
                <label className={`flex items-center gap-2 ${f.coverable ? "" : "opacity-50"}`}>
                  <input type="radio" name="factura" disabled={!f.coverable} checked={sel === f.id} onChange={() => setSel(f.id)} />
                  {f.invoiceNumber} · {euros(f.total)} · vence {fecha(f.dueDate)}
                  {f.byStripe ? " · la cobra Stripe" : !f.coverable ? " · el saldo no la cubre" : ""}
                </label>
              </li>
            ))}
          </ul>
          <button className={btnPrimary} disabled={!sel || !elegibles.length || p.ocupado} onClick={() => p.onEnviar(sel)}>
            Aplicar la fianza
          </button>
        </>
      )}
    </Caja>
  );
}

function FormDevolucion(p: { saldo: number; ocupado: boolean; onCancelar: () => void; onEnviar: (d: { amount: number; method: string; reference: string | null; refundedOn: string | null }) => void }) {
  const [imp, setImp] = useState(String(p.saldo).replace(".", ","));
  const [metodo, setMetodo] = useState("bank_transfer");
  const [ref, setRef] = useState("");
  const [dia, setDia] = useState("");
  const n = importe(imp);
  return (
    <Caja onCancelar={p.onCancelar}>
      <p className="text-[12px] text-slate-400">Registra una devolución que ya se ha hecho (la transferencia o el efectivo no salen desde aquí).</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <TextField label={`Importe devuelto (máx. ${euros(p.saldo)})`} value={imp} onChange={setImp} />
        <SelectField label="Cómo" value={metodo} onChange={setMetodo}>
          {Object.entries(ETIQUETA_DEVOLUCION).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </SelectField>
        <TextField label="Referencia (opcional)" value={ref} onChange={setRef} placeholder="Nº de transferencia" />
        <TextField label="Fecha (vacío = hoy)" type="date" value={dia} onChange={setDia} />
      </div>
      <button
        className={btnPrimary}
        disabled={!(n > 0 && n <= p.saldo) || p.ocupado}
        onClick={() => p.onEnviar({ amount: Math.round(n * 100) / 100, method: metodo, reference: ref.trim() || null, refundedOn: dia || null })}
      >
        Registrar la devolución
      </button>
    </Caja>
  );
}

function FicheroJustificante({ onFichero }: { onFichero: (f: File | null) => void }) {
  return (
    <label className="block text-[12px] text-slate-300">
      Foto o documento (JPG, PNG, WebP o PDF; hasta 10 MB)
      <input
        type="file"
        accept="image/jpeg,image/png,image/webp,application/pdf"
        capture="environment"
        className="mt-1 block w-full text-[12px] text-slate-300 file:mr-2 file:rounded-lg file:border-0 file:bg-slate-700 file:px-2 file:py-1 file:text-slate-200"
        onChange={(e) => onFichero(e.target.files?.[0] ?? null)}
      />
    </label>
  );
}

function FormAdjunto(p: { ocupado: boolean; onCancelar: () => void; onEnviar: (f: File, desc: string | null) => void }) {
  const [fi, setFi] = useState<File | null>(null);
  const [desc, setDesc] = useState("");
  return (
    <Caja onCancelar={p.onCancelar}>
      <FicheroJustificante onFichero={setFi} />
      <TextField label="Descripción (opcional)" value={desc} onChange={setDesc} />
      <button className={btnPrimary} disabled={!fi || p.ocupado} onClick={() => fi && p.onEnviar(fi, desc.trim() || null)}>
        Guardar justificante
      </button>
    </Caja>
  );
}
