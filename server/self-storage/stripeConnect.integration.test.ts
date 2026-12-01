/**
 * Self Storage · Stripe Connect (una cuenta de Stripe por empresa), por HTTP y
 * contra PostgreSQL de verdad. Stripe se sustituye por una plataforma y una
 * pasarela en memoria; los webhooks se firman con el SDK real.
 *
 *   1  conectar la cuenta con OAuth: `state` de un solo uso, caduca, cancelar
 *   2  sin cuenta conectada (o sin poder cobrar) no se cobra
 *   3  cada llamada a Stripe va a la cuenta de SU empresa
 *   4  ⚑ un evento de la cuenta de una empresa NUNCA toca datos de otra
 *   5  account.updated / account.application.deauthorized
 *   6  desconectar: no con contratos cobrándose; permisos
 *
 * Sólo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import Stripe from "stripe";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;
const SECRETO = "whsec_prueba_connect";
process.env.SELF_STORAGE_STRIPE_WEBHOOK_SECRET = SECRETO;
process.env.PUBLIC_APP_URL = "https://app.prueba";

vi.mock("../core/auth.ts", () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.authCtx = {
      userId: String(req.headers["x-test-user"] ?? ""),
      username: "prueba",
      nombre: String(req.headers["x-test-nombre"] ?? "Prueba"),
      empresaId: String(req.headers["x-test-empresa"] ?? ""),
      esSuperadmin: false,
    };
    next();
  },
  requireModule: () => (_req: any, _res: any, next: any) => next(),
}));

let base = "";
let servidor: Server;
let db: typeof import("../db.ts").default;

const EMPRESA_A = "00000000-0000-4000-a000-0000008800a1";
const EMPRESA_B = "00000000-0000-4000-a000-0000008800b1";
const EMPRESAS = [EMPRESA_A, EMPRESA_B];
const CUENTA_A = "acct_LaserBoxes8800";
const CUENTA_B = "acct_OtraEmpresa8800";

type Quien = { usuario: string; empresa: string; nombre: string };
const adminA: Quien = { usuario: "00000000-0000-4000-a000-000000880001", empresa: EMPRESA_A, nombre: "Admin A" };
const empleadoA: Quien = { usuario: "00000000-0000-4000-a000-000000880002", empresa: EMPRESA_A, nombre: "Empleado A" };
const adminB: Quien = { usuario: "00000000-0000-4000-a000-000000880003", empresa: EMPRESA_B, nombre: "Admin B" };

type Respuesta = { status: number; body: any; headers: Headers };
function api(ruta: string, quien: Quien, init?: { method?: string; body?: unknown }): Promise<Respuesta> {
  return fetch(`${base}/api/self-storage/admin${ruta}`, {
    method: init?.method ?? "GET",
    headers: { "x-test-user": quien.usuario, "x-test-empresa": quien.empresa, "x-test-nombre": quien.nombre, "Content-Type": "application/json" },
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})), headers: r.headers }));
}
async function ok(p: Promise<Respuesta>, estado = 200): Promise<any> {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(estado);
  return r.body;
}
/** La vuelta de Stripe tras autorizar (sin sesión). */
const vuelta = (q: Record<string, string>) =>
  fetch(`${base}/api/self-storage/stripe/oauth/callback?${new URLSearchParams(q)}`, { redirect: "manual" }).then((r) => ({ status: r.status, location: r.headers.get("location") ?? "" }));

let n = 0;
async function webhook(tipo: string, objeto: Record<string, unknown>, cuenta: string | null) {
  const payload = JSON.stringify({ id: `evt_cx_${Date.now()}_${++n}`, object: "event", type: tipo, ...(cuenta ? { account: cuenta } : {}), livemode: false, created: Math.floor(Date.now() / 1000), api_version: "2026-04-22.dahlia", data: { object: objeto } });
  const cabecera = Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRETO });
  const r = await fetch(`${base}/api/self-storage/webhooks/stripe`, { method: "POST", headers: { "Content-Type": "application/json", "stripe-signature": cabecera }, body: payload });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}

// ── Stripe en memoria ───────────────────────────────────────────────────────
const cuentasStripe: Record<string, { chargesEnabled: boolean; card: string | null; sepa: string | null }> = {};
const llamadas: { cuenta: string; tipo: string; datos: unknown }[] = [];
const desconectadas: string[] = [];
let codigoACuenta: Record<string, string> = {};
const plataformaFalsa = {
  clientId: () => "ca_prueba",
  canjearCodigo: async (code: string) => {
    const cuenta = codigoACuenta[code];
    if (!cuenta) throw new Error("código no válido");
    return { cuenta, livemode: false };
  },
  leerCuenta: async (cuenta: string) => {
    const c = cuentasStripe[cuenta] ?? { chargesEnabled: true, card: "active", sepa: "active" };
    return { id: cuenta, livemode: false, chargesEnabled: c.chargesEnabled, detailsSubmitted: true, cardPayments: c.card, sepaDebitPayments: c.sepa, displayName: `Cuenta ${cuenta}` };
  },
  desconectar: async (cuenta: string) => void desconectadas.push(cuenta),
};
let nObj = 0;
const pasarelaPara = (cuenta: string) => ({
  crearCliente: async (d: any) => (llamadas.push({ cuenta, tipo: "cliente", datos: d }), { id: `cus_${cuenta}_${++nObj}` }),
  crearProducto: async (d: any) => (llamadas.push({ cuenta, tipo: "producto", datos: d }), { id: `prod_${++nObj}` }),
  crearCheckoutSuscripcion: async (d: any) => (llamadas.push({ cuenta, tipo: "checkout_sub", datos: d }), { id: `cs_${++nObj}`, url: "https://checkout.test" }),
  crearCheckoutPago: async (d: any) => (llamadas.push({ cuenta, tipo: "checkout_pago", datos: d }), { id: `cs_${++nObj}`, url: "https://checkout.test" }),
  crearCheckoutMetodo: async (d: any) => (llamadas.push({ cuenta, tipo: "checkout_setup", datos: d }), { id: `cs_${++nObj}`, url: "https://checkout.test" }),
  listarMetodosPago: async () => (llamadas.push({ cuenta, tipo: "listar", datos: null }), []),
  fijarMetodoPorDefecto: async (...a: any[]) => void llamadas.push({ cuenta, tipo: "default_pm", datos: a }),
  cancelarSuscripcion: async (id: string) => void llamadas.push({ cuenta, tipo: "cancelar_sub", datos: id }),
});

async function limpiar() {
  for (const [t, trg] of [
    ["self_storage_audit_logs", "self_storage_audit_logs_immutable"],
    ["self_storage_invoices", "self_storage_invoices_guard"],
  ]) {
    await db.query(`ALTER TABLE ${t} DISABLE TRIGGER ${trg}`);
  }
  for (const t of [
    "self_storage_audit_logs",
    "self_storage_payments",
    "self_storage_invoices",
    "self_storage_contracts",
    "self_storage_customers",
    "self_storage_units",
    "self_storage_zones",
    "self_storage_settings",
    "self_storage_centers",
    "self_storage_stripe_accounts",
    "self_storage_stripe_oauth_states",
  ]) {
    await db.query(`DELETE FROM ${t} WHERE empresa_id = ANY($1)`, [EMPRESAS]);
  }
  for (const [t, trg] of [
    ["self_storage_audit_logs", "self_storage_audit_logs_immutable"],
    ["self_storage_invoices", "self_storage_invoices_guard"],
  ]) {
    await db.query(`ALTER TABLE ${t} ENABLE TRIGGER ${trg}`);
  }
  // Los eventos de Stripe son de sólo inserción: sus ids son únicos por prueba.
  await db.query(`DELETE FROM self_storage_stripe_events WHERE payload::text LIKE '%8800%'`).catch(() => {});
}

beforeAll(async () => {
  if (!RUN) return;
  db = (await import("../db.ts")).default;
  await db.query(`CREATE TABLE IF NOT EXISTS app_usuario_modulos (user_id UUID NOT NULL, modulo TEXT NOT NULL, rol TEXT NOT NULL, pantallas TEXT[], empresa_id UUID, centro_id UUID, UNIQUE (user_id, modulo))`);
  for (const [u, rol] of [
    [adminA.usuario, "admin"],
    [empleadoA.usuario, "employee"],
    [adminB.usuario, "admin"],
  ]) {
    await db.query(`INSERT INTO app_usuario_modulos (user_id, modulo, rol) VALUES ($1,'self-storage',$2) ON CONFLICT (user_id, modulo) DO UPDATE SET rol = EXCLUDED.rol`, [u, rol]);
  }
  const { fijarPasarela, fijarPlataforma } = await import("./integrations/stripe/pasarela.ts");
  fijarPasarela(pasarelaPara as any);
  fijarPlataforma(plataformaFalsa as any);
  const { mountSelfStorage, mountSelfStorageWebhooks } = await import("./index.ts");
  const app = express();
  mountSelfStorageWebhooks(app);
  app.use(express.json({ limit: "10mb" }));
  mountSelfStorage(app);
  await new Promise<void>((listo) => {
    servidor = app.listen(0, () => {
      base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
      listo();
    });
  });
}, 60_000);

afterAll(async () => {
  if (!RUN) return;
  await limpiar().catch(() => {});
  const { fijarPasarela, fijarPlataforma } = await import("./integrations/stripe/pasarela.ts");
  fijarPasarela(null);
  fijarPlataforma(null);
  await new Promise<void>((r) => servidor?.close(() => r()));
  await db?.end().catch(() => {});
});

/** Conecta la cuenta de una empresa con el flujo completo (botón → Stripe → vuelta). */
async function conectar(quien: Quien, cuenta: string) {
  const { url } = await ok(api("/stripe/account/connect", quien, { method: "POST" }));
  const state = new URL(url).searchParams.get("state")!;
  const code = `ac_${cuenta}`;
  codigoACuenta[code] = cuenta;
  return vuelta({ code, state });
}

/** Un cliente y un contrato vivo de la empresa, con su suscripción de Stripe. */
async function contratoConSuscripcion(quien: Quien, sub: string, cuenta: string) {
  const c = await ok(api("/centers", quien, { method: "POST", body: { code: "REUS", name: "Reus" } }), 201);
  const z = await ok(api(`/centers/${c.id}/zones`, quien, { method: "POST", body: { code: "Z1", name: "Zona 1" } }), 201);
  const u = await ok(api("/units", quien, { method: "POST", body: { centerId: c.id, zoneId: z.id, code: "1", widthCm: 100, lengthCm: 200, heightCm: 250, monthlyPriceGross: 60 } }), 201);
  const cl = await ok(
    api("/customers", quien, { method: "POST", body: { customerType: "individual", firstName: "Ana", lastName: "Ruiz", taxId: "12345678Z", phone: "600112233", email: "ana@example.com" } }),
    201
  );
  const { rows } = await db.query(
    `INSERT INTO self_storage_contracts (empresa_id, center_id, contract_number, customer_id, storage_unit_id, start_date,
       monthly_price, tax_rate, billing_day, status, signed_at, activated_at, stripe_subscription_id, stripe_account_id)
     VALUES ($1,$2,'C-1',$3,$4,current_date,49.59,21,1,'active',now(),now(),$5,$6) RETURNING id`,
    [quien.empresa, c.id, cl.id, u.id, sub, cuenta]
  );
  return { contratoId: rows[0].id as string, clienteId: cl.id as string };
}

describe.skipIf(!RUN)("Self Storage · Stripe Connect", () => {
  beforeEach(async () => {
    await limpiar();
    llamadas.length = 0;
    desconectadas.length = 0;
    codigoACuenta = {};
    for (const k of Object.keys(cuentasStripe)) delete cuentasStripe[k];
  });

  it("1 · conecta la cuenta con OAuth; el `state` es de un solo uso, caduca, y cancelar no conecta nada", async () => {
    expect((await ok(api("/stripe/account", adminA))).connected).toBe(false);

    const { url } = await ok(api("/stripe/account/connect", adminA, { method: "POST" }));
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://connect.stripe.com/oauth/authorize");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ response_type: "code", client_id: "ca_prueba", scope: "read_write", redirect_uri: "https://app.prueba/api/self-storage/stripe/oauth/callback" });
    const state = u.searchParams.get("state")!;
    expect(state.length).toBeGreaterThan(30);
    // Sólo se guarda el hash del state.
    expect((await db.query(`SELECT 1 FROM self_storage_stripe_oauth_states WHERE state_hash = $1`, [state])).rows).toHaveLength(0);

    codigoACuenta.ac_1 = CUENTA_A;
    const r = await vuelta({ code: "ac_1", state });
    expect(r.status).toBe(303);
    expect(r.location).toBe("https://app.prueba/self-storage/configuracion?stripe=conectada#stripe");
    expect(await ok(api("/stripe/account", adminA))).toMatchObject({ configured: true, connected: true, accountId: CUENTA_A, canCharge: true, cardPayments: "active", sepaDebitPayments: "active" });

    // El mismo state no vale dos veces; uno inventado tampoco.
    expect((await vuelta({ code: "ac_1", state })).location).toMatch(/stripe=STRIPE_OAUTH_STATE/);
    expect((await vuelta({ code: "ac_1", state: "inventado" })).location).toMatch(/stripe=STRIPE_OAUTH_STATE/);

    // Caducado.
    const { url: url2 } = await ok(api("/stripe/account/connect", adminA, { method: "POST" }));
    const s2 = new URL(url2).searchParams.get("state")!;
    await db.query(`UPDATE self_storage_stripe_oauth_states SET expires_at = now() - interval '1 minute' WHERE empresa_id = $1`, [EMPRESA_A]);
    expect((await vuelta({ code: "ac_1", state: s2 })).location).toMatch(/stripe=STRIPE_OAUTH_STATE/);

    // La persona cancela en Stripe: no se conecta nada (B no tenía cuenta).
    const { url: url3 } = await ok(api("/stripe/account/connect", adminB, { method: "POST" }));
    expect((await vuelta({ error: "access_denied", state: new URL(url3).searchParams.get("state")! })).location).toMatch(/stripe=STRIPE_OAUTH_CANCELADO/);
    expect((await ok(api("/stripe/account", adminB))).connected).toBe(false);

    // Una cuenta de Stripe sirve a una sola empresa.
    expect((await conectar(adminB, CUENTA_A)).location).toMatch(/stripe=STRIPE_CUENTA_EN_USO/);
    expect((await ok(api("/stripe/account", adminB))).connected).toBe(false);

    const acciones = (await db.query(`SELECT action FROM self_storage_audit_logs WHERE empresa_id = $1`, [EMPRESA_A])).rows.map((r) => r.action);
    expect(acciones).toEqual(expect.arrayContaining(["stripe.connect_started", "stripe.account_connected"]));
  });

  it("2 · sin cuenta conectada, o si Stripe aún no la deja cobrar, no se cobra", async () => {
    const { asegurarClienteStripe } = await import("./integrations/stripe/servicios.ts");
    const { clienteId } = await contratoConSuscripcion(adminA, "sub_x", CUENTA_A);
    await expect(asegurarClienteStripe(EMPRESA_A, clienteId)).rejects.toMatchObject({ codigo: "STRIPE_NO_CONECTADO", estado: 409 });
    cuentasStripe[CUENTA_A] = { chargesEnabled: false, card: "pending", sepa: "pending" };
    await conectar(adminA, CUENTA_A);
    expect((await ok(api("/stripe/account", adminA))).canCharge).toBe(false);
    await expect(asegurarClienteStripe(EMPRESA_A, clienteId)).rejects.toMatchObject({ codigo: "STRIPE_NO_PUEDE_COBRAR" });
    expect(llamadas).toHaveLength(0);
  });

  it("3 · cada llamada va a la cuenta de SU empresa; si cambia de cuenta, se crea otro cliente en la nueva", async () => {
    const { asegurarClienteStripe } = await import("./integrations/stripe/servicios.ts");
    await conectar(adminA, CUENTA_A);
    const { clienteId } = await contratoConSuscripcion(adminA, "sub_a", CUENTA_A);
    const r1 = await asegurarClienteStripe(EMPRESA_A, clienteId);
    expect(r1.cuenta).toBe(CUENTA_A);
    expect(llamadas.map((l) => [l.cuenta, l.tipo])).toEqual([[CUENTA_A, "cliente"]]);
    expect((await asegurarClienteStripe(EMPRESA_A, clienteId)).cliente).toBe(r1.cliente); // no repite
    await ok(api(`/customers/${clienteId}/payment-methods`, adminA));
    expect(llamadas.at(-1)).toMatchObject({ cuenta: CUENTA_A, tipo: "listar" });

    // La empresa conecta otra cuenta (la anterior la desconecta Stripe): cliente nuevo en la nueva.
    await db.query(`DELETE FROM self_storage_stripe_accounts WHERE empresa_id = $1`, [EMPRESA_A]);
    await conectar(adminA, "acct_Nueva8800");
    const r2 = await asegurarClienteStripe(EMPRESA_A, clienteId);
    expect(r2.cuenta).toBe("acct_Nueva8800");
    expect(r2.cliente).not.toBe(r1.cliente);
  });

  it("4 · ⚑ un evento de la cuenta de otra empresa no toca NADA de esta, aunque sus metadatos apunten aquí", async () => {
    await conectar(adminA, CUENTA_A);
    await conectar(adminB, CUENTA_B);
    const { contratoId } = await contratoConSuscripcion(adminA, "sub_de_A", CUENTA_A);
    const antes = (await db.query(`SELECT status, stripe_subscription_id, stripe_subscription_status FROM self_storage_contracts WHERE id = $1`, [contratoId])).rows[0];

    // El dueño de la cuenta B escribe en Stripe metadatos con el contrato de A.
    const falsos = { ss_kind: "contract_subscription", ss_contract_id: contratoId, ss_empresa_id: EMPRESA_A };
    const r1 = await webhook("checkout.session.completed", { id: "cs_malo", mode: "subscription", payment_status: "paid", subscription: "sub_de_B", metadata: falsos }, CUENTA_B);
    expect(r1.body.result).toBe("ignored");
    const r2 = await webhook("customer.subscription.deleted", { id: "sub_de_B", status: "canceled", metadata: falsos }, CUENTA_B);
    expect(r2.body.result).toBe("ignored");
    const r3 = await webhook("customer.subscription.updated", { id: "sub_de_A", status: "past_due", metadata: falsos }, CUENTA_B);
    expect(r3.body.result).toBe("ignored");
    const r4 = await webhook(
      "invoice.paid",
      { id: "in_malo", object: "invoice", customer: "cus_x", total: 100, amount_paid: 100, parent: { subscription_details: { subscription: "sub_de_A", metadata: falsos } }, lines: { data: [] } },
      CUENTA_B
    );
    expect(r4.body.result).toBe("ignored");
    // Sin cuenta (de la plataforma) o de una cuenta que no es de nadie: tampoco.
    expect((await webhook("customer.subscription.updated", { id: "sub_de_A", status: "past_due", metadata: falsos }, null)).body.result).toBe("ignored");
    expect((await webhook("customer.subscription.updated", { id: "sub_de_A", status: "past_due", metadata: falsos }, "acct_DeNadie")).body.result).toBe("ignored");

    const despues = (await db.query(`SELECT status, stripe_subscription_id, stripe_subscription_status FROM self_storage_contracts WHERE id = $1`, [contratoId])).rows[0];
    expect(despues).toEqual(antes);
    expect((await db.query(`SELECT count(*)::int AS n FROM self_storage_invoices WHERE empresa_id = $1`, [EMPRESA_A])).rows[0].n).toBe(0);

    // El MISMO evento desde la cuenta de A sí se aplica.
    const ok1 = await webhook("customer.subscription.updated", { id: "sub_de_A", status: "past_due", metadata: falsos }, CUENTA_A);
    expect(ok1.body.result).toBe("processed");
    expect((await db.query(`SELECT stripe_subscription_status FROM self_storage_contracts WHERE id = $1`, [contratoId])).rows[0].stripe_subscription_status).toBe("past_due");
  });

  it("5 · account.updated refresca la cuenta; account.application.deauthorized la desconecta", async () => {
    await conectar(adminA, CUENTA_A);
    cuentasStripe[CUENTA_A] = { chargesEnabled: false, card: "inactive", sepa: "inactive" };
    expect((await webhook("account.updated", { id: CUENTA_A, object: "account" }, CUENTA_A)).body.result).toBe("processed");
    expect(await ok(api("/stripe/account", adminA))).toMatchObject({ connected: true, canCharge: false, cardPayments: "inactive" });

    expect((await webhook("account.application.deauthorized", { id: "ca_prueba", object: "application" }, CUENTA_A)).body.result).toBe("processed");
    expect((await ok(api("/stripe/account", adminA))).connected).toBe(false);
    const acciones = (await db.query(`SELECT action FROM self_storage_audit_logs WHERE empresa_id = $1`, [EMPRESA_A])).rows.map((r) => r.action);
    expect(acciones).toContain("stripe.account_deauthorized");
  });

  it("6 · desconectar: no con contratos cobrándose con la cuenta; sólo quien gestiona la configuración", async () => {
    expect((await api("/stripe/account", empleadoA)).status).toBe(403);
    expect((await api("/stripe/account/connect", empleadoA, { method: "POST" })).status).toBe(403);
    expect((await api("/stripe/account/disconnect", empleadoA, { method: "POST" })).status).toBe(403);

    await conectar(adminA, CUENTA_A);
    const { contratoId } = await contratoConSuscripcion(adminA, "sub_vivo", CUENTA_A);
    const r = await api("/stripe/account/disconnect", adminA, { method: "POST" });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("STRIPE_CUENTA_CON_CONTRATOS");
    expect(desconectadas).toEqual([]);

    // El contrato pasa a cobro manual: ya no hay suscripción en esa cuenta.
    await db.query(`UPDATE self_storage_contracts SET stripe_subscription_id = NULL WHERE id = $1`, [contratoId]);
    expect((await ok(api("/stripe/account/disconnect", adminA, { method: "POST" }))).connected).toBe(false);
    expect(desconectadas).toEqual([CUENTA_A]);
  });
});
