/**
 * Tareas: lo que el sistema no decide y deja para una persona.
 *
 *   · revisar si procede resolver un contrato (día 30 de un impago);
 *   · valorar una reclamación legal (día 45);
 *   · comprobar la devolución de un trastero cuya baja ya venció.
 *
 * Cerrar una tarea sólo deja constancia de lo decidido: la acción (resolver el
 * contrato, confirmar la devolución…) se hace en la ficha del contrato.
 */

import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import * as api from "../services/api";
import type { ListaTareas, Tarea, TipoTarea } from "../types";
import { Aviso, Cabecera, ChipSituacion, ErrorBox, SelectField, TextAreaField, btnMini, btnPrimary, btnSecondary, euros, fechaHora, msgError } from "../components/ui";
import { useSelfStorage } from "../contexts/SelfStorageContext";

const TIPO: Record<TipoTarea, { etiqueta: string; cls: string; admin: boolean }> = {
  dunning_resolution_review: { etiqueta: "Revisar resolución", cls: "bg-rose-500/20 text-rose-300", admin: true },
  dunning_legal_review: { etiqueta: "Valorar reclamación legal", cls: "bg-amber-500/20 text-amber-300", admin: true },
  unit_return_pending: { etiqueta: "Devolución pendiente", cls: "bg-orange-500/20 text-orange-300", admin: false },
};
const RESULTADO: Record<string, string> = { done: "Hecha", dismissed: "Revisada: no procede", obsolete: "Ya no procede" };

export default function Tareas() {
  const { centroId, puede } = useSelfStorage();
  const [estado, setEstado] = useState<"open" | "closed">("open");
  const [datos, setDatos] = useState<ListaTareas | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cerrando, setCerrando] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      setDatos(await api.tareas({ status: estado, centerId: centroId }));
      setError(null);
    } catch (e) {
      setError(msgError(e));
    }
  }, [estado, centroId]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  const gestiona = puede("ss.billing.manage");
  const administra = puede("ss.billing.admin");

  return (
    <div className="space-y-3">
      <Cabecera titulo="Tareas" descripcion="Lo que tiene que decidir una persona. El sistema avisa y espera: no resuelve contratos ni reclama deudas por su cuenta." />
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-48">
          <SelectField label="Ver" value={estado} onChange={(v) => setEstado(v as "open" | "closed")}>
            <option value="open">Pendientes</option>
            <option value="closed">Cerradas</option>
          </SelectField>
        </div>
        {datos && <span className="pb-2 text-sm text-slate-300">{datos.open === 0 ? "Nada pendiente." : `${datos.open} pendiente${datos.open === 1 ? "" : "s"} en total`}</span>}
      </div>
      {error && <ErrorBox>{error}</ErrorBox>}
      {!datos && <p className="text-sm text-slate-400">Cargando…</p>}
      {datos?.items.length === 0 && <p className="rounded-xl border border-slate-700 bg-slate-800 p-4 text-sm text-slate-400">{estado === "open" ? "No hay tareas pendientes." : "No hay tareas cerradas."}</p>}
      <ul className="space-y-3">
        {datos?.items.map((t) => (
          <li key={t.id} className="space-y-2 rounded-xl border border-slate-700 bg-slate-800 p-4 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <span className={`mr-2 inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-bold ${TIPO[t.kind].cls}`}>{TIPO[t.kind].etiqueta}</span>
                <b>{t.title}</b>
              </div>
              <span className="text-[12px] text-slate-400">{fechaHora(t.createdAt)}</span>
            </div>
            {t.description && <p className="text-slate-300">{t.description}</p>}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
              {t.customerId && (
                <Link className="text-sky-300 hover:underline" to={`/self-storage/clientes/${t.customerId}`}>
                  {t.customerName}
                </Link>
              )}
              {t.contractId && (
                <span>
                  <Link className="text-sky-300 hover:underline" to={`/self-storage/contratos/${t.contractId}`}>
                    Contrato {t.contractNumber}
                  </Link>
                  {t.unitCode && ` · trastero ${t.unitCode}`}
                  {t.contractStage && (
                    <span className="ml-2">
                      <ChipSituacion estado={t.contractStage} />
                    </span>
                  )}
                </span>
              )}
              {t.invoiceNumber && (
                <span>
                  Factura {t.invoiceNumber} · {euros(t.invoiceTotal)}
                </span>
              )}
            </div>
            {t.status !== "open" && (
              <p className="rounded-lg bg-slate-900/50 p-2 text-[13px] text-slate-300">
                <b>{RESULTADO[t.status] ?? t.status}</b> · {t.closedByName ?? "—"} · {fechaHora(t.closedAt)}
                {t.notes && <span className="block">{t.notes}</span>}
              </p>
            )}
            {t.status === "open" &&
              (TIPO[t.kind].admin && !administra ? (
                <p className="text-[12px] text-slate-400">La revisa un administrador.</p>
              ) : gestiona && cerrando !== t.id ? (
                <button className={btnSecondary} onClick={() => setCerrando(t.id)}>
                  Cerrar la tarea…
                </button>
              ) : null)}
            {cerrando === t.id && (
              <FormCierre
                tarea={t}
                onCancelar={() => setCerrando(null)}
                onHecho={() => {
                  setCerrando(null);
                  void cargar();
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function FormCierre({ tarea, onCancelar, onHecho }: { tarea: Tarea; onCancelar: () => void; onHecho: () => void }) {
  const [resultado, setResultado] = useState<"done" | "dismissed">("done");
  const [notas, setNotas] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const enviar = async () => {
    setOcupado(true);
    setError(null);
    try {
      await api.cerrarTarea(tarea.id, { outcome: resultado, notes: notas.trim() });
      onHecho();
    } catch (e) {
      setError(msgError(e));
      setOcupado(false);
    }
  };
  return (
    <div className="space-y-2 rounded-lg border border-slate-600 bg-slate-900/40 p-3">
      <p className="text-[12px] text-slate-300">
        Cerrar la tarea sólo deja constancia de lo que se ha decidido. Si hay que resolver el contrato o confirmar la devolución, se hace en la ficha del contrato.
      </p>
      {error && <Aviso tono="mal">{error}</Aviso>}
      <div className="max-w-xs">
        <SelectField label="Resultado" value={resultado} onChange={(v) => setResultado(v as "done" | "dismissed")}>
          <option value="done">Revisada y resuelta</option>
          <option value="dismissed">Revisada: no procede hacer nada</option>
        </SelectField>
      </div>
      <TextAreaField label="Qué se ha decidido y por qué" value={notas} onChange={setNotas} rows={2} />
      <div className="flex flex-wrap gap-2">
        <button className={btnPrimary} disabled={notas.trim().length < 5 || ocupado} onClick={() => void enviar()}>
          Cerrar la tarea
        </button>
        <button className={btnMini} onClick={onCancelar}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
