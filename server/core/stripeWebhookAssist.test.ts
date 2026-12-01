import { describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { aplicarEventoAssist, desenlace, procesarWebhookAssist } from "./stripeWebhookAssist.ts";

const SECRETO = "whsec_prueba";
const stripe = new Stripe("sk_test_x");

function evento(type: string, session: Record<string, unknown>) {
  return { id: "evt_1", type, data: { object: { id: "cs_1", amount_total: 5000, payment_intent: "pi_1", metadata: { reference: "R-1", jobId: "42" }, ...session } } };
}
function firmado(e: unknown) {
  const cuerpo = JSON.stringify(e);
  return { cuerpo: Buffer.from(cuerpo), firma: stripe.webhooks.generateTestHeaderString({ payload: cuerpo, secret: SECRETO }) };
}
const dbFalsa = () => {
  const consultas: { sql: string; params: unknown[] }[] = [];
  return { consultas, query: vi.fn(async (sql: string, params: unknown[] = []) => (consultas.push({ sql, params }), { rowCount: 1 })) };
};

describe("webhook de Stripe de Assist", () => {
  it("completed sólo es cobrado si Stripe lo da por pagado", () => {
    expect(desenlace("checkout.session.completed", { payment_status: "paid" })).toBe("paid");
    expect(desenlace("checkout.session.completed", { payment_status: "no_payment_required" })).toBe("paid");
    expect(desenlace("checkout.session.completed", { payment_status: "unpaid" })).toBe("processing");
    expect(desenlace("checkout.session.async_payment_succeeded", { payment_status: "paid" })).toBe("paid");
    expect(desenlace("checkout.session.async_payment_failed", { payment_status: "unpaid" })).toBe("failed");
    expect(desenlace("customer.created", { payment_status: "paid" })).toBeNull();
  });

  it("un SEPA completado pero sin cobrar NO marca pagado ni la asistencia", async () => {
    const db = dbFalsa();
    expect(await aplicarEventoAssist(db, evento("checkout.session.completed", { payment_status: "unpaid" }) as never)).toBe("processing");
    expect(db.consultas).toHaveLength(1);
    expect(db.consultas[0].sql).toMatch(/SET status = \$1/);
    expect(db.consultas[0].sql).toMatch(/status <> 'paid'/); // un fallo tardío nunca deshace un cobro
    expect(db.consultas[0].params[0]).toBe("processing");
  });

  it("al cobrarse marca el pago y la señal de la asistencia", async () => {
    const db = dbFalsa();
    expect(await aplicarEventoAssist(db, evento("checkout.session.async_payment_succeeded", { payment_status: "paid" }) as never)).toBe("paid");
    expect(db.consultas.map((c) => c.sql)).toEqual([expect.stringMatching(/UPDATE payments SET status = 'paid'/), expect.stringMatching(/UPDATE jobs/)]);
    expect(db.consultas[1].params[4]).toBe(42);
  });

  it("sin secreto no acepta nada; firma mala 400; fallo de base 500; bueno 200", async () => {
    const e = evento("checkout.session.completed", { payment_status: "paid" });
    const { cuerpo, firma } = firmado(e);
    expect((await procesarWebhookAssist(stripe, dbFalsa(), cuerpo, firma, undefined)).estado).toBe(503);
    expect((await procesarWebhookAssist(stripe, dbFalsa(), cuerpo, firma, "")).estado).toBe(503);
    expect((await procesarWebhookAssist(stripe, dbFalsa(), cuerpo, "t=1,v1=malo", SECRETO)).estado).toBe(400);
    const rota = { query: vi.fn(async () => { throw new Error("db caída"); }) };
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await procesarWebhookAssist(stripe, rota, cuerpo, firma, SECRETO)).estado).toBe(500);
    const ok = await procesarWebhookAssist(stripe, dbFalsa(), cuerpo, firma, SECRETO);
    expect(ok).toEqual({ estado: 200, cuerpo: { received: true, outcome: "paid" } });
  });

  it("no escribe nombres ni teléfonos en el log", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await aplicarEventoAssist(dbFalsa(), evento("checkout.session.completed", { payment_status: "paid", metadata: { jobId: "1", customerName: "Marta Secreta", customerPhone: "600112233" } }) as never);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Marta|600112233/);
  });
});
