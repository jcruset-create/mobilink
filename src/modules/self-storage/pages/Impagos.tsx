/**
 * Impagos: un caso por factura fallida o vencida, con los pasos del flujo de
 * deuda que ya se han dado (aviso, recordatorio, requerimiento, bloqueo,
 * aviso formal y las tareas de revisión) y su historial de comunicaciones. Se
 * cierra solo al cobrar (o al anular la factura). Los plazos se configuran en
 * Configuración.
 */

import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import * as api from "../services/api";
import { DUNNING_STATUSES, type CasoImpago, type DunningStatus } from "../types";
import { FichaFactura } from "./Facturas";
import ComunicacionesImpago from "../components/ComunicacionesImpago";
import { Aviso, Cabecera, ChipFactura, ChipSituacion, btnMini, EmptyRow, ErrorBox, SelectField, TableWrap, btnSecondary, euros, fechaHora, msgError, tdCls, thCls } from "../components/ui";
import { useSelfStorage } from "../contexts/SelfStorageContext";

const ETIQUETA: Record<DunningStatus, string> = { open: "Abiertos", resolved: "Resueltos", cancelled: "Cancelados" };

export default function Impagos() {
  const { puede } = useSelfStorage();
  const [estado, setEstado] = useState<DunningStatus | "">("open");
  const [lista, setLista] = useState<CasoImpago[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const factura = params.get("f");
  const [comunicaciones, setComunicaciones] = useState<CasoImpago | null>(null);

  const cargar = useCallback(async () => {
    try {
      setLista(await api.impagos(estado || undefined));
      setError(null);
    } catch (e) {
      setError(msgError(e));
    }
  }, [estado]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  const ejecutar = async () => {
    try {
      await api.ejecutarTrabajo("vencimientos");
      const r = await api.ejecutarTrabajo("impagos");
      setAviso(`Motor de impagos ejecutado: ${JSON.stringify(r)}`);
      await cargar();
    } catch (e) {
      setError(msgError(e));
    }
  };

  const total = lista?.filter((c) => c.status === "open").reduce((s, c) => s + c.total, 0) ?? 0;

  return (
    <div className="space-y-3">
      <Cabecera titulo="Impagos" descripcion="Aviso → recordatorio → requerimiento y bloqueo del acceso → aviso formal → tareas de revisión. Cobrar cierra el caso y levanta sólo el bloqueo por impago.">
        {puede("ss.settings.manage") && (
          <button className={btnSecondary} onClick={() => void ejecutar()}>
            Ejecutar ahora
          </button>
        )}
      </Cabecera>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-48">
          <SelectField label="Casos" value={estado} onChange={(v) => setEstado(v as DunningStatus | "")}>
            <option value="">Todos</option>
            {DUNNING_STATUSES.map((s) => (
              <option key={s} value={s}>
                {ETIQUETA[s]}
              </option>
            ))}
          </SelectField>
        </div>
        {estado === "open" && lista && <span className="pb-2 text-sm text-rose-300">Deuda en impago: {euros(total)}</span>}
      </div>
      {aviso && <Aviso tono="info">{aviso}</Aviso>}
      {error && <ErrorBox>{error}</ErrorBox>}
      <TableWrap>
        <thead>
          <tr>
            <th className={thCls}>Abierto</th>
            <th className={thCls}>Cliente</th>
            <th className={thCls}>Factura</th>
            <th className={thCls}>Importe</th>
            <th className={thCls}>Motivo</th>
            <th className={thCls}>Flujo de deuda</th>
            <th className={thCls}>Contrato</th>
          </tr>
        </thead>
        <tbody>
          {!lista && <EmptyRow cols={7} text="Cargando…" />}
          {lista?.length === 0 && <EmptyRow cols={7} text="Sin casos." />}
          {lista?.map((c) => (
            <tr key={c.id} className="border-t border-slate-700 align-top">
              <td className={tdCls}>{fechaHora(c.openedAt)}</td>
              <td className={tdCls}>
                <Link className="text-sky-300 hover:underline" to={`/self-storage/clientes/${c.customerId}`}>
                  {c.customerName ?? "—"}
                </Link>
              </td>
              <td className={tdCls}>
                <button className="text-sky-300 hover:underline" onClick={() => setParams({ f: c.invoiceId })}>
                  {c.invoiceNumber}
                </button>
                <div className="mt-0.5">
                  <ChipFactura estado={c.invoiceStatus} />
                </div>
              </td>
              <td className={tdCls}>{euros(c.total)}</td>
              <td className={`${tdCls} max-w-[16rem]`}>{c.failureReason ?? "—"}</td>
              <td className={tdCls}>
                <div className="mb-1 text-[12px] text-slate-400">
                  {c.status === "open" ? `Día ${c.daysOpen}` : `${c.daysOpen} días`}
                  {c.openTasks > 0 && (
                    <Link className="ml-2 font-semibold text-amber-300 hover:underline" to="/self-storage/tareas">
                      {c.openTasks === 1 ? "1 tarea pendiente" : `${c.openTasks} tareas pendientes`}
                    </Link>
                  )}
                </div>
                <PasosDeDeuda c={c} />
                <button className={`${btnMini} mt-1`} onClick={() => setComunicaciones(c)}>
                  Comunicaciones
                </button>
              </td>
              <td className={tdCls}>
                {c.contractId ? (
                  <>
                    <Link className="text-sky-300 hover:underline" to={`/self-storage/contratos/${c.contractId}`}>
                      {c.contractNumber}
                    </Link>
                    {(c.contractStage ?? c.contractStatus) && (
                      <div className="mt-0.5">
                        <ChipSituacion estado={(c.contractStage ?? c.contractStatus)!} />
                      </div>
                    )}
                  </>
                ) : (
                  "—"
                )}
                {c.resolvedAt && <div className="text-[11px] text-emerald-300">Resuelto {fechaHora(c.resolvedAt)} · {c.resolution}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </TableWrap>
      {comunicaciones && <ComunicacionesImpago caso={comunicaciones} puedeApuntar={puede("ss.billing.manage")} onCerrar={() => setComunicaciones(null)} />}
      {factura && <FichaFactura id={factura} onCerrar={() => setParams({})} onCambio={() => void cargar()} />}
    </div>
  );
}

const PASOS: { clave: keyof CasoImpago; etiqueta: string; humano?: boolean }[] = [
  { clave: "firstNoticeAt", etiqueta: "Aviso" },
  { clave: "secondNoticeAt", etiqueta: "Recordatorio" },
  { clave: "demandNoticeAt", etiqueta: "Requerimiento" },
  { clave: "suspendedAt", etiqueta: "Bloqueo" },
  { clave: "formalNoticeAt", etiqueta: "Aviso formal" },
  { clave: "resolutionReviewAt", etiqueta: "Revisar resolución", humano: true },
  { clave: "legalReviewAt", etiqueta: "Valorar reclamación", humano: true },
];

/** Los pasos del flujo, con el día en que se dio cada uno. Los de revisión son tareas, no acciones. */
function PasosDeDeuda({ c }: { c: CasoImpago }) {
  return (
    <ol className="flex max-w-[26rem] flex-wrap gap-1">
      {PASOS.map((p) => {
        const hecho = c[p.clave] as string | null;
        return (
          <li
            key={p.clave}
            title={hecho ? `${p.etiqueta}: ${fechaHora(hecho)}${p.humano ? " (tarea creada)" : ""}` : `${p.etiqueta}: pendiente`}
            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${hecho ? (p.humano ? "bg-amber-500/20 text-amber-300" : "bg-sky-500/20 text-sky-300") : "bg-slate-700/60 text-slate-500"}`}
          >
            {hecho ? "✓ " : ""}
            {p.etiqueta}
          </li>
        );
      })}
    </ol>
  );
}
