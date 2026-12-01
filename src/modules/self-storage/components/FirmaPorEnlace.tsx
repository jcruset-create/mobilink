/**
 * Ficha del contrato → Firma por enlace. El personal envía al cliente un
 * enlace de firma (caduca y es de un solo uso), ve si lo ha abierto y firmado
 * y puede anularlo. El enlace se enseña UNA vez, al crearlo, para poder
 * mandarlo por otro medio si el correo no sale: no se guarda en ningún sitio.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "../services/api";
import type { SolicitudFirma } from "../types";
import { Aviso, TextField, btnMini, btnPrimary, btnSecondary, fechaHora, msgError } from "./ui";

const ESTADO: Record<SolicitudFirma["status"], { texto: string; cls: string }> = {
  pending: { texto: "Pendiente", cls: "text-amber-300" },
  signed: { texto: "Firmado", cls: "text-emerald-300" },
  expired: { texto: "Caducado", cls: "text-slate-400" },
  revoked: { texto: "Anulado", cls: "text-slate-400" },
};

export default function FirmaPorEnlace({ contractId, puedeEnviar, onFirmado }: { contractId: string; puedeEnviar: boolean; onFirmado: () => void }) {
  const [lista, setLista] = useState<SolicitudFirma[] | null>(null);
  const [email, setEmail] = useState("");
  const [creada, setCreada] = useState<{ url: string; emailed: boolean; email: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  // En una referencia: la ficha pasa una función nueva en cada pintado y, como
  // dependencia de `cargar`, volvería a pedir la lista sin parar.
  const avisar = useRef(onFirmado);
  useEffect(() => {
    avisar.current = onFirmado;
  }, [onFirmado]);

  const cargar = useCallback(async () => {
    try {
      const l = await api.solicitudesFirma(contractId);
      setLista(l);
      if (l.some((s) => s.status === "signed")) avisar.current();
    } catch (e) {
      setError(msgError(e));
    }
  }, [contractId]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  const enviar = async () => {
    setError(null);
    setCopiado(false);
    try {
      const r = await api.pedirFirma(contractId, email.trim() || null);
      setCreada({ url: r.url, emailed: r.emailed, email: r.email });
      await cargar();
    } catch (e) {
      setError(msgError(e));
    }
  };
  const copiar = async (texto: string) => {
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(true);
    } catch {
      setCopiado(false);
    }
  };

  if (!puedeEnviar && !lista?.length) return null;
  return (
    <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-800 p-4 text-sm">
      <h2 className="font-bold">Firma por enlace</h2>
      <p className="text-[12px] text-slate-400">
        El cliente recibe un enlace por correo, lee el contrato y lo firma desde el móvil o el ordenador con un código que le llega al mismo correo (firma electrónica simple).
        Se guardan las evidencias con el documento firmado.
      </p>
      {error && <Aviso tono="aviso">{error}</Aviso>}
      {puedeEnviar && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 sm:max-w-sm">
            <TextField label="Enviar a (vacío = el email del cliente)" value={email} onChange={setEmail} placeholder="el del cliente" />
          </div>
          <button className={btnPrimary} onClick={() => void enviar()}>
            {lista?.some((s) => s.status === "pending") ? "Enviar un enlace nuevo" : "Enviar para firma por email"}
          </button>
        </div>
      )}
      {creada && (
        <Aviso tono={creada.emailed ? "bien" : "aviso"}>
          {creada.emailed ? `Enlace enviado a ${creada.email}.` : "No se ha podido enviar el correo (¿SMTP configurado?). Copia el enlace y mándaselo por otro medio."} Este enlace
          sólo se muestra ahora:
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <code className="break-all rounded bg-slate-900 px-2 py-1 text-[12px]">{creada.url}</code>
            <button className={btnMini} onClick={() => void copiar(creada.url)}>
              {copiado ? "Copiado" : "Copiar"}
            </button>
          </span>
        </Aviso>
      )}
      {lista && lista.length > 0 && (
        <ul className="divide-y divide-slate-700">
          {lista.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <b className={ESTADO[s.status].cls}>{ESTADO[s.status].texto}</b> · {s.email} · enviado {fechaHora(s.createdAt)}
                <span className="block text-[12px] text-slate-400">
                  {s.openedAt ? `Abierto ${fechaHora(s.openedAt)}` : "Sin abrir"}
                  {s.signedAt && ` · firmado ${fechaHora(s.signedAt)}`}
                  {s.status === "pending" && ` · caduca ${fechaHora(s.expiresAt)}`}
                  {s.codesSent > 0 && ` · códigos enviados: ${s.codesSent}`}
                  {s.failedCodes > 0 && ` · códigos fallidos: ${s.failedCodes}`}
                </span>
              </span>
              {s.status === "pending" && puedeEnviar && (
                <button
                  className={btnSecondary}
                  onClick={() =>
                    void api.anularFirma(contractId, s.id).then(
                      () => cargar(),
                      (e) => setError(msgError(e))
                    )
                  }
                >
                  Anular
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
