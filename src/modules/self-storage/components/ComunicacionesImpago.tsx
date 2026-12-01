/**
 * Historial de comunicaciones de un impago: los correos que ha mandado el
 * sistema (con su texto) y lo que el personal apunta a mano (una llamada, una
 * carta, un burofax…). Sólo se añade: nada se edita ni se borra.
 */

import { useCallback, useEffect, useState } from "react";
import * as api from "../services/api";
import type { CanalComunicacion, CasoImpago, Comunicacion } from "../types";
import { Aviso, Modal, SelectField, TextAreaField, btnPrimary, btnSecondary, fechaHora, msgError } from "./ui";

const CANAL: Record<CanalComunicacion, string> = {
  phone: "Teléfono",
  email: "Correo",
  letter: "Carta",
  registered_letter: "Burofax / carta certificada",
  in_person: "En persona",
  sms: "SMS / mensajería",
  other: "Otro",
};
const ESTADO_ENVIO: Record<string, { texto: string; cls: string }> = {
  pending: { texto: "En cola", cls: "text-amber-300" },
  sent: { texto: "Enviado", cls: "text-emerald-300" },
  failed: { texto: "No enviado", cls: "text-rose-300" },
  skipped: { texto: "No enviado (sin correo)", cls: "text-rose-300" },
};

export default function ComunicacionesImpago({ caso, puedeApuntar, onCerrar }: { caso: CasoImpago; puedeApuntar: boolean; onCerrar: () => void }) {
  const [lista, setLista] = useState<Comunicacion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [canal, setCanal] = useState<CanalComunicacion>("phone");
  const [sentido, setSentido] = useState<"outbound" | "inbound">("outbound");
  const [resumen, setResumen] = useState("");
  const [ocupado, setOcupado] = useState(false);

  const cargar = useCallback(async () => {
    try {
      setLista(await api.comunicacionesImpago(caso.id));
    } catch (e) {
      setError(msgError(e));
    }
  }, [caso.id]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  const apuntar = async () => {
    setOcupado(true);
    setError(null);
    try {
      await api.apuntarComunicacion(caso.id, { channel: canal, direction: sentido, summary: resumen.trim() });
      setResumen("");
      await cargar();
    } catch (e) {
      setError(msgError(e));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <Modal title={`Comunicaciones · factura ${caso.invoiceNumber ?? ""} · ${caso.customerName ?? ""}`} onClose={onCerrar} wide footer={<button className={btnSecondary} onClick={onCerrar}>Cerrar</button>}>
      <div className="space-y-3 text-sm">
        {error && <Aviso tono="mal">{error}</Aviso>}
        {!lista && <p className="text-slate-400">Cargando…</p>}
        {lista?.length === 0 && <p className="text-slate-400">Aún no hay comunicaciones.</p>}
        {lista && lista.length > 0 && (
          <ol className="divide-y divide-slate-700">
            {lista.map((c) => (
              <li key={c.id} className="py-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <span className="min-w-0">
                    <b>{c.kind === "automatic" ? (c.subject ?? "Correo") : `${CANAL[c.channel]} · ${c.direction === "inbound" ? "del cliente" : "al cliente"}`}</b>
                    {c.kind === "automatic" && (
                      <span className={`ml-2 text-[12px] ${ESTADO_ENVIO[c.status]?.cls ?? "text-slate-400"}`}>
                        {ESTADO_ENVIO[c.status]?.texto ?? c.status}
                        {c.recipient ? ` · ${c.recipient}` : ""}
                      </span>
                    )}
                  </span>
                  <span className="text-[12px] text-slate-400">
                    {fechaHora(c.at)} · {c.by}
                  </span>
                </div>
                {c.kind === "manual" ? (
                  <p className="whitespace-pre-wrap text-slate-300">{c.body}</p>
                ) : (
                  <>
                    <button className="text-[12px] text-sky-300 hover:underline" onClick={() => setAbierta(abierta === c.id ? null : c.id)}>
                      {abierta === c.id ? "Ocultar el texto" : "Ver el texto enviado"}
                    </button>
                    {abierta === c.id && <p className="mt-1 whitespace-pre-wrap rounded-lg bg-slate-900/60 p-2 text-[13px] text-slate-300">{c.body}</p>}
                    {c.error && <p className="text-[12px] text-rose-300">{c.error}</p>}
                  </>
                )}
              </li>
            ))}
          </ol>
        )}
        {puedeApuntar && (
          <div className="space-y-2 rounded-lg border border-slate-600 bg-slate-900/40 p-3">
            <h3 className="text-[12px] font-semibold uppercase tracking-wide text-slate-400">Apuntar una comunicación</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              <SelectField label="Canal" value={canal} onChange={(v) => setCanal(v as CanalComunicacion)}>
                {Object.entries(CANAL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </SelectField>
              <SelectField label="Sentido" value={sentido} onChange={(v) => setSentido(v as "outbound" | "inbound")}>
                <option value="outbound">Nosotros al cliente</option>
                <option value="inbound">El cliente a nosotros</option>
              </SelectField>
            </div>
            <TextAreaField label="Qué se ha dicho o acordado" value={resumen} onChange={setResumen} rows={3} placeholder="Ej.: llama el cliente, pagará el viernes por transferencia" />
            <button className={btnPrimary} disabled={resumen.trim().length < 5 || ocupado} onClick={() => void apuntar()}>
              Apuntar
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
