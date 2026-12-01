/**
 * Firma del contrato por enlace (sin iniciar sesión): /trasteros/firmar/:token.
 *
 * El cliente lee el contrato, marca que acepta las condiciones (obligatorio),
 * decide —por separado y sin nada premarcado— si quiere recibir
 * comunicaciones, pide un código que le llega al correo y firma. Al terminar
 * puede descargar la copia firmada (que también recibe por correo) y, si el
 * primer cobro es con tarjeta o SEPA, pagar.
 *
 * Es una firma electrónica simple con verificación del correo: la página lo
 * dice tal cual, sin prometer más.
 */

import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";

type Vista = {
  status: "pending" | "signed" | "expired" | "revoked";
  contractNumber: string;
  customerName: string;
  emailMasked: string;
  company: string | null;
  unitCode: string;
  centerName: string;
  monthlyGross: number;
  deposit: number;
  termsVersion: string | null;
  documentSha256: string | null;
  expiresAt: string;
  signedAt: string | null;
  canPayOnline: boolean;
};

const eur = (v: number) => v.toLocaleString("es-ES", { style: "currency", currency: "EUR" });

async function llamar<T>(ruta: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api/self-storage/sign/${ruta}`, { ...init, headers: { "Content-Type": "application/json" } });
  const cuerpo = (await r.json().catch(() => ({}))) as T & { error?: string; code?: string };
  if (!r.ok) throw Object.assign(new Error(cuerpo.error ?? "No se ha podido completar."), { code: cuerpo.code });
  return cuerpo;
}

const caja = "rounded-xl border border-slate-200 bg-white p-4";
const boton = "w-full rounded-lg bg-slate-900 px-4 py-3 text-center text-base font-semibold text-white disabled:opacity-40 sm:w-auto";
const botonSec = "w-full rounded-lg border border-slate-300 bg-white px-4 py-3 text-center text-base font-semibold text-slate-800 sm:w-auto";

export default function FirmarContrato() {
  const { token = "" } = useParams();
  const [v, setV] = useState<Vista | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acepto, setAcepto] = useState(false);
  const [informativas, setInformativas] = useState(false);
  const [comerciales, setComerciales] = useState(false);
  const [nombre, setNombre] = useState("");
  const [codigoEnviado, setCodigoEnviado] = useState<string | null>(null);
  const [codigo, setCodigo] = useState("");
  const [ocupado, setOcupado] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const d = await llamar<Vista>(encodeURIComponent(token));
      setV(d);
      setNombre((n) => n || d.customerName);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Este enlace no es válido.");
    }
  }, [token]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  const hacer = async (f: () => Promise<void>) => {
    setOcupado(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se ha podido completar.");
    } finally {
      setOcupado(false);
    }
  };
  const pedirCodigo = () =>
    hacer(async () => {
      const r = await llamar<{ sentTo: string; minutes: number }>(`${encodeURIComponent(token)}/code`, { method: "POST" });
      setCodigoEnviado(`Te hemos enviado un código a ${r.sentTo}. Caduca en ${r.minutes} minutos.`);
    });
  const firmar = () =>
    hacer(async () => {
      const d = await llamar<Vista>(encodeURIComponent(token), {
        method: "POST",
        body: JSON.stringify({ signerName: nombre.trim(), code: codigo.trim(), accepted: true, consents: { informative: informativas, commercial: comerciales } }),
      });
      setV(d);
    });
  const pagar = () =>
    hacer(async () => {
      const r = await llamar<{ url: string }>(`${encodeURIComponent(token)}/checkout`, { method: "POST" });
      window.location.assign(r.url);
    });

  const pdf = `/api/self-storage/sign/${encodeURIComponent(token)}/pdf`;

  if (!v) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-center text-slate-700">{error ?? "Cargando el contrato…"}</div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto max-w-2xl space-y-4 px-4 py-6">
        <header className="space-y-1">
          <p className="text-[12px] font-semibold uppercase tracking-wide text-slate-500">{v.company ?? "Contrato de alquiler de trastero"}</p>
          <h1 className="text-2xl font-bold">Contrato {v.contractNumber}</h1>
          <p className="text-sm text-slate-600">
            {v.customerName} · trastero {v.unitCode} · {v.centerName}
          </p>
        </header>

        <section className={`${caja} grid grid-cols-2 gap-3 text-sm`}>
          <div>
            <p className="text-slate-500">Cuota mensual</p>
            <p className="text-lg font-semibold">{eur(v.monthlyGross)}</p>
            <p className="text-[12px] text-slate-500">IVA incluido</p>
          </div>
          <div>
            <p className="text-slate-500">Fianza</p>
            <p className="text-lg font-semibold">{eur(v.deposit)}</p>
            <p className="text-[12px] text-slate-500">Se devuelve al acabar, según el contrato</p>
          </div>
          <a className={`${botonSec} col-span-2`} href={pdf} target="_blank" rel="noopener">
            {v.status === "signed" ? "Descargar el contrato firmado (PDF)" : "Leer el contrato completo (PDF)"}
          </a>
        </section>

        {error && <p className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}

        {v.status === "signed" && (
          <section className={`${caja} space-y-3`}>
            <h2 className="text-lg font-bold text-emerald-700">Contrato firmado</h2>
            <p className="text-sm text-slate-700">
              Firmado el {new Date(v.signedAt!).toLocaleString("es-ES")}. Te hemos enviado una copia por correo; también la puedes descargar arriba.
            </p>
            {v.canPayOnline && (
              <button className={boton} disabled={ocupado} onClick={() => void pagar()}>
                Pagar el primer recibo
              </button>
            )}
          </section>
        )}
        {v.status === "expired" && <p className={`${caja} text-sm`}>Este enlace ha caducado. Pide a la empresa que te envíe uno nuevo.</p>}
        {v.status === "revoked" && <p className={`${caja} text-sm`}>Este enlace ya no es válido: puede que te hayan enviado uno más reciente. Revisa tu correo.</p>}

        {v.status === "pending" && (
          <section className={`${caja} space-y-4`}>
            <h2 className="text-lg font-bold">Firmar el contrato</h2>
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={acepto} onChange={(e) => setAcepto(e.target.checked)} />
              <span>
                <b>He leído y acepto</b> las condiciones particulares y generales del contrato{v.termsVersion ? ` (versión ${v.termsVersion})` : ""}, incluida la información sobre
                protección de datos.
              </span>
            </label>
            <fieldset className="space-y-3 rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-[12px] font-semibold text-slate-500">Voluntario: no es necesario para firmar</legend>
              <label className="flex items-start gap-3 text-sm">
                <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={informativas} onChange={(e) => setInformativas(e.target.checked)} />
                <span>Acepto recibir comunicaciones informativas sobre el servicio contratado por correo, SMS o mensajería instantánea.</span>
              </label>
              <label className="flex items-start gap-3 text-sm">
                <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={comerciales} onChange={(e) => setComerciales(e.target.checked)} />
                <span>Acepto recibir comunicaciones comerciales sobre productos, servicios, promociones y ofertas.</span>
              </label>
            </fieldset>
            <label className="block text-sm">
              <span className="text-slate-600">Nombre y apellidos de quien firma</span>
              <input className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-3 text-base" value={nombre} onChange={(e) => setNombre(e.target.value)} autoComplete="name" />
            </label>

            {!codigoEnviado ? (
              <button className={boton} disabled={!acepto || !nombre.trim() || ocupado} onClick={() => void pedirCodigo()}>
                {ocupado ? "Enviando…" : "Enviarme el código para firmar"}
              </button>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-slate-700">{codigoEnviado}</p>
                <label className="block text-sm">
                  <span className="text-slate-600">Código de 6 cifras</span>
                  <input
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-3 text-center font-mono text-2xl tracking-[0.4em]"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={codigo}
                    onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))}
                  />
                </label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <button className={boton} disabled={!acepto || !nombre.trim() || codigo.length !== 6 || ocupado} onClick={() => void firmar()}>
                    {ocupado ? "Firmando…" : "Firmar el contrato"}
                  </button>
                  <button className={botonSec} disabled={ocupado} onClick={() => void pedirCodigo()}>
                    Enviar otro código
                  </button>
                </div>
              </div>
            )}
            <p className="text-[12px] leading-relaxed text-slate-500">
              Firma electrónica simple: tu identidad se comprueba con el código enviado a tu correo. Quedan registrados la fecha y la hora, tu nombre, tu dirección IP, tu
              navegador, la versión del contrato y la huella digital del documento. El enlace caduca el {new Date(v.expiresAt).toLocaleDateString("es-ES")}.
            </p>
          </section>
        )}
      </div>
    </div>
  );
}
