/**
 * A quién se avisa de un albarán, y la forma de corregirlo.
 *
 * El móvil sale de las observaciones del PDF del proveedor. Cuando el papel no
 * lo trae —o el PDF no ha llegado—, el aviso de «ya ha llegado tu material» se
 * queda en «omitido» y antes no había nada que hacer. Aquí se escribe a mano
 * y, si la mercancía ya se recibió, se manda el aviso en el momento.
 */

import { useState } from "react";
import { MessageCircle, Pencil } from "lucide-react";
import * as api from "../services/api";
import { useRecepciones } from "../contexts/RecepcionesContext";
import { Aviso, btnMini, btnPrimary, btnSecondary, inputCls } from "./ui";
import type { FichaAlbaran } from "../types";

export default function ContactoAviso({ ficha, alCambiar }: { ficha: FichaAlbaran; alCambiar: () => Promise<void> | void }) {
  const { puede } = useRecepciones();
  const { albaran } = ficha;
  const [editando, setEditando] = useState(false);
  const [telefono, setTelefono] = useState(albaran.telefonoContacto ?? "");
  const [destinatario, setDestinatario] = useState(albaran.observaciones ?? "");
  const [ocupado, setOcupado] = useState(false);
  const [mensaje, setMensaje] = useState<{ tono: "info" | "error"; texto: string } | null>(null);

  // El aviso es de una recepción OK: se ofrece el de la última que lo fue.
  const ultimaOk = [...ficha.recepciones].reverse().find((r) => r.resultado === "OK") ?? null;

  async function guardar() {
    setOcupado(true);
    setMensaje(null);
    try {
      await api.cambiarContactoAlbaran(albaran.id, { telefono, destinatario });
      setEditando(false);
      await alCambiar();
      setMensaje({ tono: "info", texto: telefono.trim() ? "Contacto guardado." : "Móvil quitado: no se avisará." });
    } catch (e) {
      setMensaje({ tono: "error", texto: e instanceof Error ? e.message : "No se ha podido guardar" });
    } finally {
      setOcupado(false);
    }
  }

  async function avisar() {
    if (!ultimaOk) return;
    setOcupado(true);
    setMensaje(null);
    try {
      const r = await api.reenviarAviso(ultimaOk.id);
      setMensaje({
        tono: r.estado === "ENVIADO" ? "info" : "error",
        texto: r.estado === "ENVIADO" ? `Aviso enviado por WhatsApp${r.motivo ? ` (${r.motivo})` : ""}.` : `No se ha mandado: ${r.motivo ?? r.estado}`,
      });
    } catch (e) {
      setMensaje({ tono: "error", texto: e instanceof Error ? e.message : "No se ha podido mandar el aviso" });
    } finally {
      setOcupado(false);
    }
  }

  return (
    <div className="mt-3 rounded-xl border border-slate-700 bg-slate-900/40 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Aviso por WhatsApp</div>
        {!editando && puede("recepciones.albaran.create") && (
          <button className={btnMini} onClick={() => setEditando(true)}>
            <Pencil className="mr-1 inline h-3 w-3" /> {albaran.telefonoContacto ? "Cambiar" : "Poner móvil"}
          </button>
        )}
      </div>

      {!editando ? (
        <div className="mt-1">
          {albaran.observaciones && <span className="font-bold text-sky-200">{albaran.observaciones}</span>}
          {albaran.telefonoContacto ? (
            <a href={`tel:${albaran.telefonoContacto}`} className="ml-2 font-bold tabular-nums text-sky-200 underline">
              {albaran.telefonoContacto}
            </a>
          ) : (
            <span className="text-amber-300">Sin móvil: al recibir no se avisará a nadie.</span>
          )}
        </div>
      ) : (
        <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_180px_auto]">
          <input className={inputCls} placeholder="Para quién (p. ej. JUAN LECHUGA)" value={destinatario} onChange={(e) => setDestinatario(e.target.value)} />
          <input className={inputCls} inputMode="tel" placeholder="Móvil" value={telefono} onChange={(e) => setTelefono(e.target.value)} />
          <div className="flex gap-2">
            <button className={btnPrimary} disabled={ocupado} onClick={() => void guardar()}>
              Guardar
            </button>
            <button className={btnSecondary} disabled={ocupado} onClick={() => setEditando(false)}>
              Cancelar
            </button>
          </div>
        </div>
      )}

      {!editando && albaran.telefonoContacto && ultimaOk && puede("recepciones.avisos.manage") && (
        <button className={`${btnMini} mt-2`} disabled={ocupado} onClick={() => void avisar()}>
          <MessageCircle className="mr-1 inline h-3 w-3" /> Mandar el aviso de {ultimaOk.numero}
        </button>
      )}

      {mensaje && (
        <div className="mt-2">
          <Aviso tono={mensaje.tono === "info" ? "bien" : "mal"}>{mensaje.texto}</Aviso>
        </div>
      )}
    </div>
  );
}
