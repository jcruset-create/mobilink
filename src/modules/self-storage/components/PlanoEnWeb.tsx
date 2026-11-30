/**
 * El plano en la web del centro: el enlace público, el código para meterlo en
 * otra página (iframe) y adónde lleva «Ver precio y contratar».
 *
 * Publicar o no publicar es del CENTRO («Visible en la web pública», en
 * Centros): aquí sólo se dice cómo está.
 */

import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import * as api from "../services/api";
import { Aviso, TextField, btnMini, btnSecondary, msgError } from "./ui";

type Props = { centroId: string; publicado: boolean; configura: boolean };

async function copiar(texto: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    return false;
  }
}

export default function PlanoEnWeb({ centroId, publicado, configura }: Props) {
  const [contratar, setContratar] = useState("");
  const [guardado, setGuardado] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!configura || !publicado) return;
    api.ajustes(centroId).then(
      (a) => {
        const v = a["public_plan.contract_url"].value ?? "";
        setContratar(v);
        setGuardado(v);
      },
      (e) => setError(msgError(e))
    );
  }, [centroId, configura, publicado]);

  if (!publicado) {
    return (
      <Aviso tono="info">
        Este plano no está en la web. Para publicarlo, marca «Visible en la web pública» en la ficha del centro (Centros). En la web sólo se ve qué box está
        libre: nada de clientes ni precios.
      </Aviso>
    );
  }

  const enlace = `${window.location.origin}/trasteros/plano/${centroId}`;
  const iframe = `<iframe src="${enlace}?embed=1" title="Plano de trasteros" style="width:100%;height:760px;border:0" loading="lazy"></iframe>`;
  const avisar = async (texto: string, que: string) => setAviso((await copiar(texto)) ? `${que}: copiado.` : `No se ha podido copiar: selecciónalo y cópialo a mano.`);

  const guardar = async () => {
    setError(null);
    setAviso(null);
    try {
      const v = contratar.trim();
      await api.guardarAjuste("public_plan.contract_url", v || null, centroId);
      setGuardado(v);
      setAviso(v ? "Enlace para contratar guardado." : "Botón «Ver precio y contratar» quitado.");
    } catch (e) {
      setError(msgError(e));
    }
  };

  return (
    <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-800 p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">Plano en la web</h2>
        <a className={`${btnSecondary} inline-flex items-center gap-1`} href={enlace} target="_blank" rel="noopener">
          Ver como un cliente <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>
      <p className="text-[12px] text-slate-400">Sólo enseña libre o no disponible. Se actualiza solo: al activar un contrato, el box deja de estar libre.</p>
      <div className="space-y-1">
        <p className="text-[11px] uppercase tracking-wide text-slate-400">Enlace</p>
        <div className="flex flex-wrap items-center gap-2">
          <code className="break-all rounded bg-slate-900 px-2 py-1 text-[12px]">{enlace}</code>
          <button className={btnMini} onClick={() => void avisar(enlace, "Enlace")}>
            Copiar
          </button>
        </div>
      </div>
      <div className="space-y-1">
        <p className="text-[11px] uppercase tracking-wide text-slate-400">Código para meterlo en vuestra web</p>
        <div className="flex flex-wrap items-start gap-2">
          <code className="block max-w-full flex-1 break-all rounded bg-slate-900 px-2 py-1 text-[12px]">{iframe}</code>
          <button className={btnMini} onClick={() => void avisar(iframe, "Código")}>
            Copiar
          </button>
        </div>
      </div>
      {configura && (
        <div className="space-y-1">
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <TextField label="Enlace del botón «Ver precio y contratar» (este centro)" value={contratar} onChange={setContratar} />
            </div>
            <button className={btnSecondary} disabled={contratar.trim() === (guardado ?? "")} onClick={() => void guardar()}>
              Guardar
            </button>
          </div>
          <p className="text-[12px] text-slate-400">Vacío = sin botón. Se le añade el box elegido (…?box=102) para que vuestra web sepa cuál es.</p>
        </div>
      )}
      {aviso && <p className="text-[12px] text-emerald-300">{aviso}</p>}
      {error && <p className="text-[12px] text-rose-300">{error}</p>}
    </section>
  );
}
