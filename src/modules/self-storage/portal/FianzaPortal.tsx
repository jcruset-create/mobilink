/**
 * Portal del cliente → su fianza: lo que depositó, lo que se le ha descontado
 * (con el motivo), lo devuelto y lo que queda, con la fecha límite de
 * devolución cuando el contrato ya ha acabado.
 */

import { useEffect, useState } from "react";
import * as api from "./api";

const eur = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" });
const fecha = (d: string | null | undefined) => (d ? d.slice(0, 10).split("-").reverse().join("/") : "—");

const ESTADO: Record<api.FianzaPortal["status"], string> = {
  pending_collection: "Pendiente de pago (va en tu primera factura)",
  collected: "Depositada",
  held: "Depositada (en revisión)",
  pending_refund: "Pendiente de devolución",
  partially_refunded: "Devuelta en parte",
  refunded: "Devuelta",
  applied_to_debt: "Aplicada a cantidades pendientes",
};
const DEDUCCION: Record<string, string> = {
  damage: "Daños",
  cleaning: "Limpieza extraordinaria",
  access_device: "Dispositivo de acceso",
  legal_costs: "Gastos por incumplimiento",
  other: "Otros",
};

export default function FianzaPortal({ contractId, version }: { contractId: string; version: string }) {
  const [f, setF] = useState<api.FianzaPortal | null | undefined>(undefined);

  useEffect(() => {
    let vivo = true;
    api.fianza(contractId).then(
      (d) => vivo && setF(d),
      // Si no se puede leer, el resto de la página sigue funcionando.
      () => vivo && setF(null)
    );
    return () => {
      vivo = false;
    };
  }, [contractId, version]);

  if (!f) return null;
  const liquidada = f.status === "refunded" || f.status === "applied_to_debt" || (f.status === "partially_refunded" && f.balance === 0);
  return (
    <div className="rounded-2xl border border-slate-700 bg-slate-800 p-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-bold">Fianza</span>
        <span className="text-[12px] text-slate-400">{ESTADO[f.status]}</span>
      </div>
      <div className="space-y-1 text-sm">
        <div className="flex justify-between gap-3">
          <span className="text-slate-400">{f.collectedAmount > 0 ? "Depositada" : "Importe"}</span>
          <span>{eur.format(f.collectedAmount > 0 ? f.collectedAmount : f.amount)}</span>
        </div>
        {f.movements.map((m, i) => (
          <div key={i} className="flex justify-between gap-3">
            <span className="min-w-0 text-slate-400">
              {m.kind === "deduction" ? `Descuento · ${DEDUCCION[m.category ?? "other"] ?? "Otros"}` : m.kind === "applied_to_debt" ? `Aplicada a la factura ${m.invoiceNumber ?? ""}` : "Devuelto"}
              {m.kind === "deduction" && m.description && <span className="block text-[12px] text-slate-500">{m.description}</span>}
              {m.kind === "refund" && <span className="block text-[12px] text-slate-500">{fecha(m.createdAt)}</span>}
            </span>
            <span className="whitespace-nowrap">−{eur.format(m.amount ?? 0)}</span>
          </div>
        ))}
        {f.collectedAmount > 0 && !liquidada && (
          <div className="flex justify-between gap-3 border-t border-slate-700 pt-1 font-semibold">
            <span>{f.refundDueDate ? "Pendiente de devolverte" : "Saldo"}</span>
            <span>{eur.format(f.balance)}</span>
          </div>
        )}
        {f.refundDueDate && f.balance > 0 && <p className="pt-1 text-[12px] text-slate-400">Te la devolveremos, como tarde, el {fecha(f.refundDueDate)}.</p>}
        {!f.refundDueDate && f.collectedAmount > 0 && (
          <p className="pt-1 text-[12px] text-slate-400">Se devuelve al acabar el contrato, una vez comprobado el trastero, según lo pactado en él.</p>
        )}
      </div>
    </div>
  );
}
