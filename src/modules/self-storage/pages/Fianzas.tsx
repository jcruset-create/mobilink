/**
 * Fianzas: lo que se guarda de los clientes, aparte de los ingresos.
 *
 * Arriba, los totales (en depósito, por devolver, pendiente de cobro y fuera
 * de plazo); abajo, cada fianza con su estado y su fecha límite. El detalle y
 * las acciones están en la ficha del contrato.
 */

import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import * as api from "../services/api";
import type { EstadoFianza, ListaFianzas } from "../types";
import { ETIQUETA_ESTADO_FIANZA } from "../components/fianzaEtiquetas";
import { Cabecera, Card, ChipFianza, CheckField, EmptyRow, ErrorBox, SelectField, TableWrap, TextField, euros, fecha, msgError, tdCls, thCls } from "../components/ui";
import { useSelfStorage } from "../contexts/SelfStorageContext";

export default function Fianzas() {
  const { centroId } = useSelfStorage();
  const [datos, setDatos] = useState<ListaFianzas | null>(null);
  const [status, setStatus] = useState("");
  const [fuera, setFuera] = useState(false);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      setDatos(await api.fianzas({ status: status || undefined, centerId: centroId, overdue: fuera, q: q.trim() || undefined }));
      setError(null);
    } catch (e) {
      setError(msgError(e));
    }
  }, [status, centroId, fuera, q]);
  useEffect(() => {
    const t = setTimeout(() => void cargar(), 250);
    return () => clearTimeout(t);
  }, [cargar]);

  const t = datos?.totals;
  return (
    <div className="space-y-3">
      <Cabecera titulo="Fianzas" descripcion="Se cobran en la primera factura y se llevan aparte de los ingresos. Se devuelven, como tarde, en el plazo del contrato desde la entrega del trastero." />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card title="En depósito" value={euros(t?.heldTotal)} hint="Cobrado y aún no liquidado" />
        <Card title="Por devolver" value={euros(t?.toRefundTotal)} hint="De contratos ya acabados" />
        <Card title="Pendiente de cobro" value={euros(t?.pendingCollectionTotal)} hint="Primera factura sin pagar" />
        <Card title="Fuera de plazo" value={String(t?.overdueCount ?? "—")} hint="Pasada la fecha límite" accent={t?.overdueCount ? "text-rose-300" : undefined} />
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <SelectField label="Estado" value={status} onChange={setStatus}>
          <option value="">Todos</option>
          {(Object.keys(ETIQUETA_ESTADO_FIANZA) as EstadoFianza[]).map((s) => (
            <option key={s} value={s}>
              {ETIQUETA_ESTADO_FIANZA[s]}
            </option>
          ))}
        </SelectField>
        <TextField label="Buscar" value={q} onChange={setQ} placeholder="Contrato, trastero o cliente" />
        <div className="flex items-end pb-2">
          <CheckField label="Sólo fuera de plazo" checked={fuera} onChange={setFuera} />
        </div>
      </div>
      {error && <ErrorBox>{error}</ErrorBox>}
      <TableWrap>
        <thead>
          <tr>
            <th className={thCls}>Contrato</th>
            <th className={thCls}>Cliente</th>
            <th className={thCls}>Trastero</th>
            <th className={thCls}>Estado</th>
            <th className={thCls}>Cobrada</th>
            <th className={thCls}>Saldo</th>
            <th className={thCls}>Devolver antes del</th>
          </tr>
        </thead>
        <tbody>
          {!datos && <EmptyRow cols={7} text="Cargando…" />}
          {datos?.items.length === 0 && <EmptyRow cols={7} text="Sin fianzas." />}
          {datos?.items.map((f) => (
            <tr key={f.id} className="border-t border-slate-700">
              <td className={tdCls}>
                <Link className="text-sky-300 hover:underline" to={`/self-storage/contratos/${f.contractId}`}>
                  {f.contractNumber}
                </Link>
              </td>
              <td className={tdCls}>{f.customerName}</td>
              <td className={tdCls}>
                {f.unitCode} · {f.centerName}
              </td>
              <td className={tdCls}>
                <ChipFianza estado={f.status} />
              </td>
              <td className={tdCls}>{f.collectedAmount > 0 ? euros(f.collectedAmount) : `${euros(f.amount)} (pendiente)`}</td>
              <td className={tdCls}>{euros(f.balance)}</td>
              <td className={`${tdCls} ${f.overdue ? "font-semibold text-rose-300" : ""}`}>
                {fecha(f.refundDueDate)}
                {f.overdue && " · fuera de plazo"}
              </td>
            </tr>
          ))}
        </tbody>
      </TableWrap>
    </div>
  );
}
