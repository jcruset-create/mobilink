/**
 * Pasarela de cobro: la ÚNICA puerta del módulo hacia la API de Stripe.
 *
 * El resto del código habla con esta interfaz, no con el SDK. Así:
 *   · el secreto de Stripe sólo lo toca este fichero (y sólo en el servidor);
 *   · las pruebas sustituyen la pasarela por una en memoria y recorren el
 *     circuito completo sin red;
 *   · cambiar de versión de la API afecta a un fichero.
 *
 * Stripe Connect: cada empresa cobra en SU cuenta de Stripe (cobros directos).
 * La clave es la de la PLATAFORMA (Mobilink Solutions):
 * SELF_STORAGE_STRIPE_SECRET_KEY, o si no hay, STRIPE_SECRET_KEY. Cada llamada
 * va «en nombre de» la cuenta conectada (`stripeAccount`): `pasarela(cuenta)`.
 * Mobilink no guarda ninguna clave de las empresas, sólo el id de su cuenta.
 *
 * El webhook del módulo tiene su propio secreto (SELF_STORAGE_STRIPE_WEBHOOK_SECRET)
 * y escucha los eventos de las cuentas CONECTADAS.
 */

import Stripe from "stripe";
import { ErrorSelfStorage } from "../../errors.ts";

export type TipoMetodo = "card" | "sepa_debit";

export type LineaCheckout = {
  productId: string;
  /** Céntimos CON IVA (Stripe cobra el importe final; el desglose fiscal es nuestro). */
  unitAmountCents: number;
  quantity: number;
  recurring: boolean;
};

export type MetodoPago = { id: string; type: string; brand: string | null; last4: string | null; expMonth: number | null; expYear: number | null; isDefault: boolean };

export interface PasarelaStripe {
  crearCliente(d: { email: string; name: string; metadata: Record<string, string>; idempotencyKey: string }): Promise<{ id: string }>;
  crearProducto(d: { name: string; metadata: Record<string, string>; idempotencyKey: string }): Promise<{ id: string }>;
  /** Checkout en modo suscripción: primer cobro, mandato SEPA y SCA los gestiona Stripe. */
  crearCheckoutSuscripcion(d: {
    customerId: string;
    lineas: LineaCheckout[];
    billingCycleAnchor: number | null;
    metodos: TipoMetodo[];
    metadata: Record<string, string>;
    successUrl: string;
    cancelUrl: string;
    idempotencyKey: string;
  }): Promise<{ id: string; url: string }>;
  /** Checkout en modo pago: una factura nuestra que se paga con tarjeta/SEPA. */
  crearCheckoutPago(d: {
    customerId: string;
    amountCents: number;
    description: string;
    metodos: TipoMetodo[];
    metadata: Record<string, string>;
    successUrl: string;
    cancelUrl: string;
    idempotencyKey: string;
  }): Promise<{ id: string; url: string }>;
  /** Checkout en modo setup: añadir o cambiar el método de pago. */
  crearCheckoutMetodo(d: { customerId: string; metodos: TipoMetodo[]; metadata: Record<string, string>; successUrl: string; cancelUrl: string }): Promise<{ id: string; url: string }>;
  listarMetodosPago(customerId: string): Promise<MetodoPago[]>;
  /** Tras añadir un método con Checkout setup, que sea el de las próximas facturas. */
  fijarMetodoPorDefecto(customerId: string, setupIntentId: string, subscriptionIds: string[]): Promise<void>;
  cancelarSuscripcion(subscriptionId: string): Promise<void>;
}

/** Estado de una cuenta conectada, tal como lo cuenta Stripe. */
export type EstadoCuenta = {
  id: string;
  livemode: boolean;
  chargesEnabled: boolean;
  detailsSubmitted: boolean;
  cardPayments: string | null;
  sepaDebitPayments: string | null;
  displayName: string | null;
};

/** Lo que hace la PLATAFORMA con las cuentas: conectarlas, leerlas y soltarlas. */
export interface PlataformaStripe {
  /** Id de la aplicación Connect (`ca_…`): sin él no se puede conectar ninguna cuenta. */
  clientId(): string | null;
  /** Canjea el `code` de la vuelta de OAuth por el id de la cuenta conectada. */
  canjearCodigo(code: string): Promise<{ cuenta: string; livemode: boolean }>;
  leerCuenta(cuenta: string): Promise<EstadoCuenta>;
  /** Quita el permiso de la plataforma sobre la cuenta (la cuenta sigue siendo de la empresa). */
  desconectar(cuenta: string): Promise<void>;
}

// ── Implementación real (SDK de Stripe) ─────────────────────────────────────

let instancia: Stripe | null = null;

export function claveSecreta(): string | null {
  return process.env.SELF_STORAGE_STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY || null;
}

function sdk(): Stripe {
  const clave = claveSecreta();
  if (!clave) throw new ErrorSelfStorage("STRIPE_NO_CONFIGURADO", "Stripe no está configurado en este servidor.", 503);
  instancia ??= new Stripe(clave, { apiVersion: "2026-04-22.dahlia" });
  return instancia;
}

/**
 * La implementación real, atada a una cuenta conectada: todas las llamadas
 * llevan `stripeAccount` y las claves de idempotencia, la cuenta delante (una
 * clave repetida en otra cuenta no debe devolver lo de la primera).
 */
const pasarelaReal = (cuenta: string): PasarelaStripe => {
  const en = (idempotencyKey?: string): Stripe.RequestOptions => ({ stripeAccount: cuenta, ...(idempotencyKey ? { idempotencyKey: `${cuenta}:${idempotencyKey}` } : {}) });
  return {
  async crearCliente(d) {
    const c = await sdk().customers.create({ email: d.email, name: d.name, metadata: d.metadata }, en(d.idempotencyKey));
    return { id: c.id };
  },
  async crearProducto(d) {
    const p = await sdk().products.create({ name: d.name, metadata: d.metadata }, en(d.idempotencyKey));
    return { id: p.id };
  },
  async crearCheckoutSuscripcion(d) {
    const s = await sdk().checkout.sessions.create(
      {
        mode: "subscription",
        customer: d.customerId,
        payment_method_types: d.metodos,
        line_items: d.lineas.map((l) => ({
          quantity: l.quantity,
          price_data: {
            currency: "eur",
            product: l.productId,
            unit_amount: l.unitAmountCents,
            ...(l.recurring ? { recurring: { interval: "month" as const } } : {}),
          },
        })),
        subscription_data: {
          metadata: d.metadata,
          ...(d.billingCycleAnchor ? { billing_cycle_anchor: d.billingCycleAnchor } : {}),
        },
        metadata: d.metadata,
        success_url: d.successUrl,
        cancel_url: d.cancelUrl,
      },
      en(d.idempotencyKey)
    );
    return { id: s.id, url: s.url ?? "" };
  },
  async crearCheckoutPago(d) {
    const s = await sdk().checkout.sessions.create(
      {
        mode: "payment",
        customer: d.customerId,
        payment_method_types: d.metodos,
        line_items: [{ quantity: 1, price_data: { currency: "eur", unit_amount: d.amountCents, product_data: { name: d.description } } }],
        payment_intent_data: { metadata: d.metadata },
        metadata: d.metadata,
        success_url: d.successUrl,
        cancel_url: d.cancelUrl,
      },
      en(d.idempotencyKey)
    );
    return { id: s.id, url: s.url ?? "" };
  },
  async crearCheckoutMetodo(d) {
    const s = await sdk().checkout.sessions.create(
      {
        mode: "setup",
        customer: d.customerId,
        payment_method_types: d.metodos,
        metadata: d.metadata,
        success_url: d.successUrl,
        cancel_url: d.cancelUrl,
      },
      en()
    );
    return { id: s.id, url: s.url ?? "" };
  },
  async listarMetodosPago(customerId) {
    const [cliente, metodos] = await Promise.all([
      sdk().customers.retrieve(customerId, {}, en()),
      sdk().paymentMethods.list({ customer: customerId, limit: 20 }, en()),
    ]);
    const porDefecto = !("deleted" in cliente && cliente.deleted) ? (cliente as Stripe.Customer).invoice_settings?.default_payment_method : null;
    const idDefecto = typeof porDefecto === "string" ? porDefecto : porDefecto?.id;
    return metodos.data.map((m) => ({
      id: m.id,
      type: m.type,
      brand: m.card?.brand ?? null,
      last4: m.card?.last4 ?? m.sepa_debit?.last4 ?? null,
      expMonth: m.card?.exp_month ?? null,
      expYear: m.card?.exp_year ?? null,
      isDefault: m.id === idDefecto,
    }));
  },
  async fijarMetodoPorDefecto(customerId, setupIntentId, subscriptionIds) {
    const si = await sdk().setupIntents.retrieve(setupIntentId, {}, en());
    const pm = typeof si.payment_method === "string" ? si.payment_method : si.payment_method?.id;
    if (!pm) return;
    await sdk().customers.update(customerId, { invoice_settings: { default_payment_method: pm } }, en());
    for (const sub of subscriptionIds) await sdk().subscriptions.update(sub, { default_payment_method: pm }, en());
  },
  async cancelarSuscripcion(subscriptionId) {
    await sdk().subscriptions.cancel(subscriptionId, {}, en());
  },
  };
};

const plataformaReal: PlataformaStripe = {
  clientId: () => process.env.SELF_STORAGE_STRIPE_CONNECT_CLIENT_ID || null,
  async canjearCodigo(code) {
    const t = await sdk().oauth.token({ grant_type: "authorization_code", code });
    if (!t.stripe_user_id) throw new ErrorSelfStorage("STRIPE_OAUTH_SIN_CUENTA", "Stripe no ha devuelto la cuenta conectada.", 502);
    return { cuenta: t.stripe_user_id, livemode: Boolean(t.livemode) };
  },
  async leerCuenta(cuenta) {
    const a = await sdk().accounts.retrieve(cuenta);
    return {
      id: a.id,
      livemode: !claveSecreta()?.startsWith("sk_test_") && !claveSecreta()?.startsWith("rk_test_"),
      chargesEnabled: Boolean(a.charges_enabled),
      detailsSubmitted: Boolean(a.details_submitted),
      cardPayments: a.capabilities?.card_payments ?? null,
      sepaDebitPayments: a.capabilities?.sepa_debit_payments ?? null,
      displayName: a.settings?.dashboard?.display_name ?? a.business_profile?.name ?? null,
    };
  },
  async desconectar(cuenta) {
    const clientId = plataformaReal.clientId();
    if (!clientId) throw new ErrorSelfStorage("STRIPE_CONNECT_NO_CONFIGURADO", "Falta SELF_STORAGE_STRIPE_CONNECT_CLIENT_ID.", 503);
    await sdk().oauth.deauthorize({ client_id: clientId, stripe_user_id: cuenta });
  },
};

type Fabrica = (cuenta: string) => PasarelaStripe;
let actual: Fabrica = pasarelaReal;
let plataformaActual: PlataformaStripe = plataformaReal;

/** La pasarela de la cuenta conectada de una empresa (ver `cuentas.ts` para obtenerla). */
export function pasarela(cuenta: string): PasarelaStripe {
  return actual(cuenta);
}

export function plataforma(): PlataformaStripe {
  return plataformaActual;
}

/** Sólo pruebas: sustituye la pasarela por una en memoria (o una fábrica que vea la cuenta). */
export function fijarPasarela(p: PasarelaStripe | Fabrica | null) {
  actual = p == null ? pasarelaReal : typeof p === "function" ? p : () => p;
}

/** Sólo pruebas. */
export function fijarPlataforma(p: PlataformaStripe | null) {
  plataformaActual = p ?? plataformaReal;
}

// ── Webhook: verificación de firma ──────────────────────────────────────────

export function secretoWebhook(): string | null {
  return process.env.SELF_STORAGE_STRIPE_WEBHOOK_SECRET || null;
}

/**
 * Verifica la firma con el SDK (no hace falta red ni clave de API). Lanza si
 * la firma no es buena o si no hay secreto configurado: un webhook sin
 * verificar no se procesa nunca.
 */
export function verificarEvento(cuerpo: Buffer, firma: string | undefined): Stripe.Event {
  const secreto = secretoWebhook();
  if (!secreto) throw new ErrorSelfStorage("WEBHOOK_SIN_SECRETO", "El webhook de Self Storage no tiene secreto configurado.", 503);
  if (!firma) throw new ErrorSelfStorage("FIRMA_AUSENTE", "Falta la cabecera stripe-signature.", 400);
  try {
    return Stripe.webhooks.constructEvent(cuerpo, firma, secreto);
  } catch (e) {
    throw new ErrorSelfStorage("FIRMA_NO_VALIDA", `Firma de Stripe no válida: ${e instanceof Error ? e.message : String(e)}`, 400);
  }
}
