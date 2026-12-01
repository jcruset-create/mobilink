/**
 * Configuración → Cobros con Stripe: la cuenta de Stripe de la empresa.
 *
 * La empresa cobra en SU cuenta (Stripe Connect): la conecta con el botón,
 * Stripe le pide que inicie sesión (o que cree la cuenta) y vuelve aquí. Su
 * panel, sus clientes y su dinero siguen siendo suyos; Mobilink sólo cobra en
 * su nombre mientras siga conectada. Aquí no hay ninguna clave.
 */

import { useCallback, useEffect, useState } from "react";
import * as api from "../services/api";
import type { CuentaStripe } from "../types";
import { Aviso, btnPrimary, btnSecondary, msgError } from "./ui";

/** Lo que vuelve en `?stripe=` tras pasar por Stripe. */
const RESULTADOS: Record<string, { tono: "bien" | "aviso"; texto: string }> = {
  conectada: { tono: "bien", texto: "Cuenta de Stripe conectada." },
  STRIPE_OAUTH_CANCELADO: { tono: "aviso", texto: "No se ha conectado la cuenta: se canceló en Stripe." },
  STRIPE_OAUTH_STATE: { tono: "aviso", texto: "El enlace de conexión había caducado o ya se había usado. Vuelve a pulsar «Conectar con Stripe»." },
  STRIPE_CUENTA_EN_USO: { tono: "aviso", texto: "Esa cuenta de Stripe ya está conectada a otra empresa de Mobilink." },
};

const capacidad = (v: string | null) => (v === "active" ? "activo" : v === "pending" ? "pendiente" : v === "inactive" ? "no activo" : "—");

export default function CobrosStripe() {
  const [cuenta, setCuenta] = useState<CuentaStripe | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso] = useState<{ tono: "bien" | "aviso"; texto: string } | null>(() => {
    const r = new URLSearchParams(window.location.search).get("stripe");
    return r ? (RESULTADOS[r] ?? { tono: "aviso", texto: "No se ha podido conectar la cuenta de Stripe." }) : null;
  });
  const [ocupado, setOcupado] = useState(false);
  const [confirmar, setConfirmar] = useState(false);

  const cargar = useCallback(async () => {
    try {
      setCuenta(await api.cuentaStripe());
      setError(null);
    } catch (e) {
      setError(msgError(e));
    }
  }, []);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  const hacer = async (accion: () => Promise<CuentaStripe | void>) => {
    setOcupado(true);
    setError(null);
    try {
      const r = await accion();
      if (r) setCuenta(r);
    } catch (e) {
      setError(msgError(e));
    } finally {
      setOcupado(false);
      setConfirmar(false);
    }
  };
  const conectar = () =>
    hacer(async () => {
      const { url } = await api.conectarStripe();
      window.location.assign(url);
    });

  return (
    <section id="stripe" className="space-y-3 rounded-xl border border-slate-700 bg-slate-800 p-4">
      <h2 className="text-sm font-bold">Cobros con Stripe</h2>
      <p className="text-[12px] text-slate-400">
        Los clientes pagan con tarjeta o SEPA en la cuenta de Stripe de la empresa: el dinero va directo a vuestro banco. La cuenta sigue siendo vuestra (su panel,
        sus clientes y sus pagos); Mobilink sólo cobra en vuestro nombre mientras esté conectada.
      </p>
      {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}
      {error && <Aviso tono="aviso">{error}</Aviso>}
      {!cuenta ? (
        <p className="text-sm text-slate-400">Cargando…</p>
      ) : !cuenta.configured && !cuenta.connected ? (
        <Aviso tono="info">Stripe Connect no está configurado en este servidor. Pídeselo al administrador de Mobilink.</Aviso>
      ) : !cuenta.connected ? (
        <div className="space-y-2">
          <p className="text-sm">No hay ninguna cuenta de Stripe conectada: los contratos con cobro por Stripe no se pueden cobrar.</p>
          <button className={btnPrimary} disabled={ocupado} onClick={() => void conectar()}>
            {ocupado ? "Abriendo Stripe…" : "Conectar con Stripe"}
          </button>
          <p className="text-[12px] text-slate-400">Si ya tenéis cuenta de Stripe, iniciad sesión con ella; si no, Stripe os deja crearla en el mismo paso.</p>
        </div>
      ) : (
        <div className="space-y-3">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-slate-400">Cuenta</dt>
            <dd>
              {cuenta.displayName ?? "—"} <span className="font-mono text-[12px] text-slate-400">{cuenta.accountId}</span>
              {!cuenta.livemode && <span className="ml-2 rounded bg-amber-500/20 px-1.5 py-0.5 text-[11px] text-amber-300">modo de prueba</span>}
            </dd>
            <dt className="text-slate-400">Puede cobrar</dt>
            <dd className={cuenta.canCharge ? "text-emerald-300" : "text-amber-300"}>{cuenta.canCharge ? "Sí" : "Todavía no: termina el alta en Stripe"}</dd>
            <dt className="text-slate-400">Tarjeta</dt>
            <dd>{capacidad(cuenta.cardPayments)}</dd>
            <dt className="text-slate-400">SEPA</dt>
            <dd>{capacidad(cuenta.sepaDebitPayments)}</dd>
          </dl>
          <div className="flex flex-wrap gap-2">
            <a className={btnSecondary} href="https://dashboard.stripe.com/" target="_blank" rel="noopener">
              Abrir mi panel de Stripe
            </a>
            <button className={btnSecondary} disabled={ocupado} onClick={() => void hacer(api.refrescarStripe)}>
              Actualizar estado
            </button>
            {!confirmar ? (
              <button className={btnSecondary} disabled={ocupado} onClick={() => setConfirmar(true)}>
                Desconectar
              </button>
            ) : (
              <span className="flex items-center gap-2 text-sm">
                ¿Desconectar? Se dejará de cobrar por Stripe.
                <button className={btnPrimary} disabled={ocupado} onClick={() => void hacer(api.desconectarStripe)}>
                  Sí, desconectar
                </button>
                <button className={btnSecondary} onClick={() => setConfirmar(false)}>
                  No
                </button>
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
