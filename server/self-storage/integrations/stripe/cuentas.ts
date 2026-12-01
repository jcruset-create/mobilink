/**
 * La cuenta de Stripe de cada empresa (Stripe Connect con OAuth).
 *
 * La empresa ya tiene (o crea) su cuenta de Stripe y la CONECTA a la
 * plataforma (Mobilink Solutions) con el botón «Conectar con Stripe». Sigue
 * siendo suya: su panel, sus clientes, su dinero y sus pagos al banco. La
 * plataforma sólo puede cobrar en su nombre mientras la conexión siga.
 *
 * Se guarda el id de la cuenta (`acct_…`), nunca una clave. La conexión se
 * protege con un `state` de un solo uso, que caduca y del que sólo se guarda
 * el hash: la vuelta de Stripe no lleva sesión, el `state` es la credencial.
 */

import { createHash, randomBytes } from "node:crypto";
import { enTx, pool, type Ejecutor } from "../../shared/db.ts";
import { auditar, type Actor } from "../../shared/audit.ts";
import { baseApp } from "../../shared/urls.ts";
import { ErrorSelfStorage } from "../../errors.ts";
import { plataforma, type EstadoCuenta } from "./pasarela.ts";

export const MINUTOS_STATE = 15;
export const RUTA_VUELTA = "/api/self-storage/stripe/oauth/callback";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

/** Puede cobrar si Stripe lo deja y tiene tarjeta o SEPA activos. */
export function puedeCobrar(e: { chargesEnabled: boolean; cardPayments: string | null; sepaDebitPayments: string | null }): boolean {
  return e.chargesEnabled && (e.cardPayments === "active" || e.sepaDebitPayments === "active");
}

type Fila = {
  stripe_account_id: string;
  livemode: boolean;
  charges_enabled: boolean;
  details_submitted: boolean;
  card_payments: string | null;
  sepa_debit_payments: string | null;
  display_name: string | null;
  connected_at: Date;
};

function vista(f: Fila | undefined) {
  if (!f) return { connected: false as const };
  const e = { chargesEnabled: f.charges_enabled, cardPayments: f.card_payments, sepaDebitPayments: f.sepa_debit_payments };
  return {
    connected: true as const,
    accountId: f.stripe_account_id,
    livemode: f.livemode,
    displayName: f.display_name,
    chargesEnabled: f.charges_enabled,
    detailsSubmitted: f.details_submitted,
    cardPayments: f.card_payments,
    sepaDebitPayments: f.sepa_debit_payments,
    canCharge: puedeCobrar(e),
    connectedAt: f.connected_at,
  };
}

/** Lo que el panel enseña de la conexión (sin nada secreto: no lo hay). */
export async function estadoConexion(empresaId: string) {
  const { rows } = await pool.query(`SELECT * FROM self_storage_stripe_accounts WHERE empresa_id = $1`, [empresaId]);
  return { configured: Boolean(plataforma().clientId()), ...vista(rows[0]) };
}

/**
 * La cuenta en la que se cobra a los clientes de la empresa. Si no hay cuenta
 * conectada, o Stripe todavía no la deja cobrar, no se cobra: 409 con lo que
 * hay que hacer.
 */
export async function cuentaDeEmpresa(db: Ejecutor, empresaId: string): Promise<string> {
  const { rows } = await db.query(`SELECT * FROM self_storage_stripe_accounts WHERE empresa_id = $1`, [empresaId]);
  const f = rows[0] as Fila | undefined;
  if (!f) throw new ErrorSelfStorage("STRIPE_NO_CONECTADO", "La empresa no tiene su cuenta de Stripe conectada. Conéctala en Configuración → Cobros con Stripe.", 409);
  if (!puedeCobrar({ chargesEnabled: f.charges_enabled, cardPayments: f.card_payments, sepaDebitPayments: f.sepa_debit_payments })) {
    throw new ErrorSelfStorage("STRIPE_NO_PUEDE_COBRAR", "Stripe todavía no deja cobrar con la cuenta conectada: termina su alta en Stripe.", 409);
  }
  return f.stripe_account_id;
}

/** La empresa dueña de una cuenta conectada (para los eventos de Stripe). */
export async function empresaDeCuenta(db: Ejecutor, cuenta: string): Promise<string | null> {
  const { rows } = await db.query(`SELECT empresa_id FROM self_storage_stripe_accounts WHERE stripe_account_id = $1`, [cuenta]);
  return rows[0]?.empresa_id ?? null;
}

/** Empieza la conexión: devuelve la URL de Stripe a la que ir. */
export async function iniciarConexion(actor: Actor): Promise<{ url: string }> {
  const clientId = plataforma().clientId();
  if (!clientId) throw new ErrorSelfStorage("STRIPE_CONNECT_NO_CONFIGURADO", "Stripe Connect no está configurado en este servidor (falta SELF_STORAGE_STRIPE_CONNECT_CLIENT_ID).", 503);
  const state = randomBytes(32).toString("base64url");
  await pool.query(`DELETE FROM self_storage_stripe_oauth_states WHERE expires_at < now()`);
  await pool.query(
    `INSERT INTO self_storage_stripe_oauth_states (state_hash, empresa_id, user_id, expires_at) VALUES ($1,$2,$3, now() + make_interval(mins => $4))`,
    [hash(state), actor.empresaId, actor.userId || null, MINUTOS_STATE]
  );
  await auditar(pool, actor, { action: "stripe.connect_started", entityType: "stripe_account", entityId: null, after: {} });
  const url = new URL("https://connect.stripe.com/oauth/authorize");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("scope", "read_write");
  url.searchParams.set("state", state);
  url.searchParams.set("redirect_uri", `${baseApp()}${RUTA_VUELTA}`);
  return { url: url.toString() };
}

async function guardarEstado(db: Ejecutor, empresaId: string, e: EstadoCuenta, livemode: boolean, userId: string | null) {
  await db.query(
    `INSERT INTO self_storage_stripe_accounts
       (empresa_id, stripe_account_id, livemode, charges_enabled, details_submitted, card_payments, sepa_debit_payments, display_name, connected_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (empresa_id) DO UPDATE SET
       stripe_account_id = EXCLUDED.stripe_account_id, livemode = EXCLUDED.livemode,
       charges_enabled = EXCLUDED.charges_enabled, details_submitted = EXCLUDED.details_submitted,
       card_payments = EXCLUDED.card_payments, sepa_debit_payments = EXCLUDED.sepa_debit_payments,
       display_name = EXCLUDED.display_name, updated_at = now(),
       connected_by = CASE WHEN self_storage_stripe_accounts.stripe_account_id = EXCLUDED.stripe_account_id
                           THEN self_storage_stripe_accounts.connected_by ELSE EXCLUDED.connected_by END,
       connected_at = CASE WHEN self_storage_stripe_accounts.stripe_account_id = EXCLUDED.stripe_account_id
                           THEN self_storage_stripe_accounts.connected_at ELSE now() END`,
    [empresaId, e.id, livemode, e.chargesEnabled, e.detailsSubmitted, e.cardPayments, e.sepaDebitPayments, e.displayName, userId]
  );
}

/**
 * La vuelta de Stripe. Sin sesión: lo que identifica a la empresa es el
 * `state` (un solo uso, caduca). Devuelve a qué empresa se ha conectado.
 */
export async function completarConexion(d: { code?: string; state?: string; error?: string }): Promise<{ empresaId: string }> {
  if (!d.state) throw new ErrorSelfStorage("STRIPE_OAUTH_STATE", "Falta el estado de la conexión.", 400);
  // Se consume SIEMPRE (también si Stripe devuelve error): no se puede reutilizar.
  const { rows } = await pool.query(
    `DELETE FROM self_storage_stripe_oauth_states WHERE state_hash = $1 RETURNING empresa_id, user_id, expires_at > now() AS vigente`,
    [hash(d.state)]
  );
  const st = rows[0];
  if (!st || !st.vigente) throw new ErrorSelfStorage("STRIPE_OAUTH_STATE", "El enlace de conexión con Stripe ha caducado o ya se ha usado. Vuelve a empezar desde Configuración.", 400);
  const actor: Actor = { empresaId: st.empresa_id, userId: st.user_id ?? "", nombre: "Conexión con Stripe" };
  if (d.error || !d.code) {
    await auditar(pool, actor, { action: "stripe.connect_cancelled", entityType: "stripe_account", entityId: null, after: { error: d.error ?? "sin código" } });
    throw new ErrorSelfStorage("STRIPE_OAUTH_CANCELADO", "No se ha conectado la cuenta de Stripe.", 400);
  }
  const { cuenta, livemode } = await plataforma().canjearCodigo(d.code);
  const estado = await plataforma().leerCuenta(cuenta);
  await enTx(async (c) => {
    const otra = await empresaDeCuenta(c, cuenta);
    if (otra && otra !== st.empresa_id) {
      throw new ErrorSelfStorage("STRIPE_CUENTA_EN_USO", "Esa cuenta de Stripe ya está conectada a otra empresa de Mobilink.", 409);
    }
    await guardarEstado(c, st.empresa_id, estado, livemode, st.user_id ?? null);
    await auditar(c, actor, {
      action: "stripe.account_connected",
      entityType: "stripe_account",
      entityId: null,
      after: { accountId: cuenta, livemode, chargesEnabled: estado.chargesEnabled, card: estado.cardPayments, sepa: estado.sepaDebitPayments },
    });
  });
  return { empresaId: st.empresa_id };
}

/** Vuelve a leer la cuenta en Stripe (botón «Actualizar» y evento `account.updated`). */
export async function refrescarCuenta(db: Ejecutor, cuenta: string): Promise<boolean> {
  const empresaId = await empresaDeCuenta(db, cuenta);
  if (!empresaId) return false;
  const e = await plataforma().leerCuenta(cuenta);
  await db.query(
    `UPDATE self_storage_stripe_accounts SET charges_enabled = $2, details_submitted = $3, card_payments = $4, sepa_debit_payments = $5, display_name = $6, updated_at = now()
      WHERE stripe_account_id = $1`,
    [cuenta, e.chargesEnabled, e.detailsSubmitted, e.cardPayments, e.sepaDebitPayments, e.displayName]
  );
  return true;
}

export async function refrescarDeEmpresa(actor: Actor) {
  const { rows } = await pool.query(`SELECT stripe_account_id FROM self_storage_stripe_accounts WHERE empresa_id = $1`, [actor.empresaId]);
  if (!rows.length) throw new ErrorSelfStorage("STRIPE_NO_CONECTADO", "La empresa no tiene su cuenta de Stripe conectada.", 409);
  await refrescarCuenta(pool, rows[0].stripe_account_id);
  return estadoConexion(actor.empresaId);
}

/**
 * Desconecta la cuenta. No se deja si hay contratos cobrándose con ella: sus
 * suscripciones seguirían cobrando en Stripe y Mobilink dejaría de enterarse.
 */
export async function desconectar(actor: Actor) {
  const { rows } = await pool.query(`SELECT stripe_account_id FROM self_storage_stripe_accounts WHERE empresa_id = $1`, [actor.empresaId]);
  if (!rows.length) return estadoConexion(actor.empresaId);
  const cuenta = rows[0].stripe_account_id as string;
  const { rows: vivos } = await pool.query(
    `SELECT count(*)::int AS n FROM self_storage_contracts
      WHERE empresa_id = $1 AND stripe_account_id = $2 AND stripe_subscription_id IS NOT NULL
        AND status IN ('pending_payment','active','suspended')`,
    [actor.empresaId, cuenta]
  );
  if (vivos[0].n > 0) {
    throw new ErrorSelfStorage(
      "STRIPE_CUENTA_CON_CONTRATOS",
      `Hay ${vivos[0].n} contrato(s) cobrándose con esta cuenta de Stripe. Finalízalos o pásalos a cobro manual antes de desconectarla.`,
      409
    );
  }
  await plataforma().desconectar(cuenta);
  await enTx(async (c) => {
    await c.query(`DELETE FROM self_storage_stripe_accounts WHERE empresa_id = $1`, [actor.empresaId]);
    await auditar(c, actor, { action: "stripe.account_disconnected", entityType: "stripe_account", entityId: null, before: { accountId: cuenta } });
  });
  return estadoConexion(actor.empresaId);
}

/** Stripe avisa de que la empresa ha quitado el permiso desde SU panel. */
export async function cuentaDesautorizada(db: Ejecutor, cuenta: string): Promise<boolean> {
  const empresaId = await empresaDeCuenta(db, cuenta);
  if (!empresaId) return false;
  await db.query(`DELETE FROM self_storage_stripe_accounts WHERE stripe_account_id = $1`, [cuenta]);
  await auditar(db, { empresaId, userId: "", nombre: "Stripe", tipo: "stripe" }, { action: "stripe.account_deauthorized", entityType: "stripe_account", entityId: null, before: { accountId: cuenta } });
  return true;
}
