/**
 * Webhook de Stripe de los cobros de Assist (paga y señal de asistencias y
 * pagos del operador de carretera): tabla `payments` y, si el cobro es de una
 * asistencia, `jobs.depositStatus`.
 *
 * `checkout.session.completed` NO quiere decir «cobrado»: con un método
 * asíncrono (SEPA, transferencia…) la sesión se completa con
 * `payment_status = 'unpaid'` y el dinero llega (o no) después, con
 * `checkout.session.async_payment_succeeded` / `…_failed`. Sólo se marca
 * pagado lo que Stripe da por pagado.
 *
 * Self Storage tiene su propio webhook (otro endpoint, otro secreto).
 */

import type Stripe from "stripe";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }> };

export type ResultadoWebhook = { estado: number; cuerpo: Record<string, unknown> | string };

/** Lo que interesa de un evento; el resto se ignora (y se contesta 200 para que Stripe no reintente). */
const EVENTOS = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
]);

type Desenlace = "paid" | "failed" | "processing";

/** Qué significa un evento para el cobro. */
export function desenlace(tipo: string, session: Pick<Stripe.Checkout.Session, "payment_status">): Desenlace | null {
  switch (tipo) {
    case "checkout.session.completed":
      return session.payment_status === "paid" || session.payment_status === "no_payment_required" ? "paid" : "processing";
    case "checkout.session.async_payment_succeeded":
      return "paid";
    case "checkout.session.async_payment_failed":
      return "failed";
    default:
      return null;
  }
}

const idIntento = (s: Stripe.Checkout.Session) => (typeof s.payment_intent === "string" ? s.payment_intent : (s.payment_intent?.id ?? null));

/**
 * Aplica un evento ya verificado. Idempotente: repetir el mismo evento deja lo
 * mismo, y un pago ya cobrado no vuelve atrás aunque llegue tarde un evento
 * anterior.
 */
export async function aplicarEventoAssist(db: Db, event: Stripe.Event): Promise<Desenlace | null> {
  if (!EVENTOS.has(event.type)) return null;
  const session = event.data.object as Stripe.Checkout.Session;
  const d = desenlace(event.type, session);
  if (!d) return null;
  const intento = idIntento(session);

  if (d === "paid") {
    await db.query(
      `UPDATE payments SET status = 'paid', amount_cents = $1, paid_at_ms = coalesce(paid_at_ms, $2), stripe_payment_intent_id = coalesce($3, stripe_payment_intent_id)
        WHERE stripe_session_id = $4`,
      [session.amount_total ?? 0, Date.now(), intento, session.id]
    );
    const jobId = Number(session.metadata?.jobId);
    if (Number.isFinite(jobId) && jobId > 0) {
      await db.query(
        `UPDATE jobs SET "depositStatus" = 'paid', "depositAmount" = $1, "depositPaidAtMs" = coalesce("depositPaidAtMs", $2),
                "stripeSessionId" = $3, "stripePaymentIntentId" = coalesce($4, "stripePaymentIntentId")
          WHERE id = $5`,
        [session.amount_total ?? 0, Date.now(), session.id, intento, jobId]
      );
    }
  } else {
    // «processing» o «failed»: nunca pisa un cobro ya hecho.
    await db.query(
      `UPDATE payments SET status = $1, stripe_payment_intent_id = coalesce($2, stripe_payment_intent_id)
        WHERE stripe_session_id = $3 AND status <> 'paid'`,
      [d, intento, session.id]
    );
  }
  // Sin nombres ni teléfonos en el log: con la referencia y la sesión basta para buscarlo.
  console.log(`[Stripe Assist] ${event.type} → ${d}`, { sessionId: session.id, reference: session.metadata?.reference ?? null, jobId: session.metadata?.jobId ?? null });
  return d;
}

/**
 * Verifica la firma y aplica el evento. Sin secreto configurado no se acepta
 * nada (503): verificar contra un secreto vacío no es verificar.
 * Firma mala → 400 (Stripe no reintenta). Fallo nuestro (base de datos) → 500,
 * para que Stripe lo reintente.
 */
export async function procesarWebhookAssist(
  stripe: Pick<Stripe, "webhooks">,
  db: Db,
  cuerpo: Buffer,
  firma: string | undefined,
  secreto: string | undefined
): Promise<ResultadoWebhook> {
  if (!secreto) return { estado: 503, cuerpo: { error: "Webhook de Stripe sin configurar (falta STRIPE_WEBHOOK_SECRET)." } };
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(cuerpo, firma ?? "", secreto);
  } catch (e) {
    return { estado: 400, cuerpo: `Webhook Error: ${e instanceof Error ? e.message : String(e)}` };
  }
  try {
    const d = await aplicarEventoAssist(db, event);
    return { estado: 200, cuerpo: { received: true, ...(d ? { outcome: d } : { ignored: true }) } };
  } catch (e) {
    console.error("[Stripe Assist] error al aplicar el evento:", event.id, e instanceof Error ? e.message : e);
    return { estado: 500, cuerpo: { error: "No se ha podido guardar el pago; Stripe lo reintentará." } };
  }
}
