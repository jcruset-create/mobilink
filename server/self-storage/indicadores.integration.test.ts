/**
 * Self Storage · panel de indicadores y fianza en el portal, por HTTP y contra
 * PostgreSQL de verdad.
 *
 *   1  los indicadores cuadran con lo que hay (situación, ingresos
 *      recurrentes, fianzas, deuda, firmas y tareas), por centro y por empresa
 *   2  el cliente ve su fianza en el portal: lo depositado, lo descontado con
 *      su motivo y lo devuelto; nunca las notas internas
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;
process.env.SELF_STORAGE_STORAGE_LOCAL = "1";
process.env.SELF_STORAGE_JOBS = "0";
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

// Portal: el token ES el id del usuario de Supabase Auth (sólo en la prueba).
vi.mock("../supabase.ts", () => ({
  supabase: {
    auth: {
      getUser: async (token: string) => (/^[0-9a-f-]{36}$/.test(token) ? { data: { user: { id: token } }, error: null } : { data: { user: null }, error: new Error("x") }),
      admin: { inviteUserByEmail: async () => ({ data: null, error: new Error("no en pruebas") }) },
    },
  },
}));

let base = "";
let servidor: Server;
let db: typeof import("../db.ts").default;

const EMPRESA = "00000000-0000-4000-a000-0000009f00a1";
const OTRA = "00000000-0000-4000-a000-0000009f00b1";
const admin = { usuario: "00000000-0000-4000-a000-0000009f0001", empresa: EMPRESA, nombre: "Admin" };
const empleado = { usuario: "00000000-0000-4000-a000-0000009f0002", empresa: EMPRESA, nombre: "Empleado" };
const mant = { usuario: "00000000-0000-4000-a000-0000009f0003", empresa: EMPRESA, nombre: "Mantenimiento" };
const adminOtra = { usuario: "00000000-0000-4000-a000-0000009f0004", empresa: OTRA, nombre: "Admin otra" };

type Quien = { usuario: string; empresa: string; nombre: string };
type Respuesta = { status: number; body: any; tipo?: string | null };

function api(ruta: string, quien: Quien, init?: { method?: string; body?: unknown }): Promise<Respuesta> {
  return fetch(`${base}/api/self-storage/admin${ruta}`, {
    method: init?.method ?? "GET",
    headers: { "x-test-user": quien.usuario, "x-test-empresa": quien.empresa, "x-test-nombre": quien.nombre, "Content-Type": "application/json" },
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
}
const AUTH_ANA = "00000000-0000-4000-a000-0000009f00f1";
const AUTH_OTRO = "00000000-0000-4000-a000-0000009f00f2";
function portal(ruta: string, authUser: string, init?: { method?: string; body?: unknown }): Promise<Respuesta> {
  return fetch(`${base}/api/self-storage/portal${ruta}`, {
    method: init?.method ?? "GET",
    headers: { Authorization: `Bearer ${authUser}`, "Content-Type": "application/json" },
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
}
async function ok(p: Promise<Respuesta>, estado = 200) {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(estado);
  return r.body;
}

// ── Correo en memoria ───────────────────────────────────────────────────────
type Correo = { para: string; asunto: string; texto: string; adjuntos: { nombre: string; contenido: Buffer; tipo: string }[] };
const correos: Correo[] = [];
const canalFalso = {
  disponible: () => true,
  enviar: async (para: string, asunto: string, texto: string, adjuntos?: Correo["adjuntos"]) => void correos.push({ para, asunto, texto, adjuntos: adjuntos ?? [] }),
};

const hoy = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
let centro: any, zona: any;
let n = 0;
async function contratoActivo(email: string | null = "ana@example.com") {
  // 121 € con IVA (100 € sin IVA): fianza por defecto, una mensualidad sin IVA = 100 €.
  const u = await ok(api("/units", admin, { method: "POST", body: { centerId: centro.id, zoneId: zona.id, code: `U${++n}`, widthCm: 150, lengthCm: 200, heightCm: 250, monthlyPriceGross: 121 } }), 201);
  const cl = await ok(
    api("/customers", admin, { method: "POST", body: { customerType: "individual", firstName: "Ana", lastName: `Prueba${n}`, taxId: ["12345678Z", "87654321X", "11111111H", "22222222J", "33333333P", "44444444A"][n % 6], phone: "600112233", email, address: "Calle Mayor 1", city: "Reus", postalCode: "43201" } }),
    201
  );
  const k = await ok(api("/contracts", empleado, { method: "POST", body: { customerId: cl.id, unitId: u.id, startDate: hoy(), billingDay: 1, paymentMethod: "bank_transfer" } }), 201);
  await ok(api(`/contracts/${k.id}/issue`, empleado, { method: "POST", body: {} }));
  await ok(api(`/contracts/${k.id}/sign`, empleado, { method: "POST", body: { signerName: "Ana Prueba", accepted: true } }));
  const { items } = await ok(api(`/invoices?contractId=${k.id}`, admin));
  await pagar(items[0].id);
  return { k, cl, u, primera: items[0] };
}
const masDias = (n: number) => new Date(Date.parse(`${hoy()}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const situacion = async (id: string) => (await ok(api(`/contracts/${id}`, admin))).stage;
const pasos = async (id: string) => (await ok(api(`/contracts/${id}/status-history`, admin))).map((h: any) => h.toStage);
async function pagar(invoiceId: string) {
  await ok(api("/payments/manual", empleado, { method: "POST", body: { invoiceId, paymentMethod: "bank_transfer" } }), 201);
}

async function limpiar() {
  for (const [t, trg] of [
    ["self_storage_audit_logs", "self_storage_audit_logs_immutable"],
    ["self_storage_contract_documents", "self_storage_contract_documents_guard"],
    ["self_storage_invoices", "self_storage_invoices_guard"],
    ["self_storage_invoice_items", "self_storage_invoice_items_guard"],
    ["self_storage_customer_consents", "self_storage_customer_consents_guard"],
  ]) {
    await db.query(`ALTER TABLE ${t} DISABLE TRIGGER ${trg}`);
  }
  for (const e of [EMPRESA, OTRA]) {
    for (const sql of [
      `DELETE FROM self_storage_audit_logs WHERE empresa_id = $1`,
      `DELETE FROM self_storage_notifications WHERE empresa_id = $1`,
      `DELETE FROM self_storage_customer_consents WHERE empresa_id = $1`,
      `DELETE FROM self_storage_access_blocks WHERE empresa_id = $1`,
      `DELETE FROM self_storage_dunning_cases WHERE empresa_id = $1`,
      `DELETE FROM self_storage_signature_requests WHERE empresa_id = $1`,
      `DELETE FROM self_storage_payments WHERE empresa_id = $1`,
      `DELETE FROM self_storage_invoice_items WHERE invoice_id IN (SELECT id FROM self_storage_invoices WHERE empresa_id = $1)`,
      `DELETE FROM self_storage_invoices WHERE empresa_id = $1 AND kind = 'rectifying'`,
      `DELETE FROM self_storage_invoices WHERE empresa_id = $1`,
      `DELETE FROM self_storage_contract_documents WHERE empresa_id = $1`,
      `DELETE FROM self_storage_contract_items WHERE empresa_id = $1`,
      `DELETE FROM self_storage_contracts WHERE empresa_id = $1`,
      `DELETE FROM self_storage_billing_items WHERE empresa_id = $1`,
      `DELETE FROM self_storage_sequences WHERE empresa_id = $1`,
      `DELETE FROM self_storage_customers WHERE empresa_id = $1`,
      `DELETE FROM self_storage_units WHERE empresa_id = $1`,
      `DELETE FROM self_storage_zones WHERE empresa_id = $1`,
      `DELETE FROM self_storage_settings WHERE empresa_id = $1`,
      `DELETE FROM self_storage_centers WHERE empresa_id = $1`,
    ]) {
      await db.query(sql, [e]);
    }
  }
  for (const [t, trg] of [
    ["self_storage_audit_logs", "self_storage_audit_logs_immutable"],
    ["self_storage_contract_documents", "self_storage_contract_documents_guard"],
    ["self_storage_invoices", "self_storage_invoices_guard"],
    ["self_storage_invoice_items", "self_storage_invoice_items_guard"],
    ["self_storage_customer_consents", "self_storage_customer_consents_guard"],
  ]) {
    await db.query(`ALTER TABLE ${t} ENABLE TRIGGER ${trg}`);
  }
}

beforeAll(async () => {
  if (!RUN) return;
  db = (await import("../db.ts")).default;
  await db.query(`CREATE TABLE IF NOT EXISTS app_usuario_modulos (user_id UUID NOT NULL, modulo TEXT NOT NULL, rol TEXT NOT NULL, pantallas TEXT[], empresa_id UUID, centro_id UUID, UNIQUE (user_id, modulo))`);
  for (const [u, rol] of [
    [admin.usuario, "admin"],
    [empleado.usuario, "employee"],
    [mant.usuario, "maintenance"],
    [adminOtra.usuario, "admin"],
  ]) {
    await db.query(`INSERT INTO app_usuario_modulos (user_id, modulo, rol) VALUES ($1,'self-storage',$2) ON CONFLICT (user_id, modulo) DO UPDATE SET rol = EXCLUDED.rol`, [u, rol]);
  }
  const { fijarCanal } = await import("./modules/notificaciones/service.ts");
  fijarCanal(canalFalso as any);
  const { mountSelfStorage } = await import("./index.ts");
  const app = express();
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
  const { fijarCanal } = await import("./modules/notificaciones/service.ts");
  fijarCanal(null);
  await new Promise<void>((r) => servidor?.close(() => r()));
  await db?.end().catch(() => {});
});

describe.skipIf(!RUN)("Self Storage · indicadores y fianza en el portal", () => {
  beforeEach(async () => {
    await limpiar();
    correos.length = 0;
    centro = await ok(api("/centers", admin, { method: "POST", body: { code: "REUS", name: "Reus", city: "Reus" } }), 201);
    zona = await ok(api(`/centers/${centro.id}/zones`, admin, { method: "POST", body: { code: "Z1", name: "Zona 1" } }), 201);
    await ok(api("/settings/billing.issuer", admin, { method: "PUT", body: { value: { name: "Trasteros Prueba SL", taxId: "B12345674", address: "Av. Principal 1, Reus", email: "hola@trasteros.test" } } }));
  });

  it("1 · los indicadores cuadran con lo que hay: situación, MRR, fianzas, deuda y tareas", async () => {
    const vacio = await ok(api("/kpis", admin));
    expect(vacio.contracts).toMatchObject({ liveContracts: 0, mrrNet: 0, churnRateMonth: null, avgDurationMonths: null });
    expect(vacio.deposits).toMatchObject({ heldTotal: 0, pendingRefundTotal: 0 });
    expect(vacio.debt).toMatchObject({ openCases: 0, openAmount: 0 });

    // Tres en vigor (uno en baja y otro con un impago), uno finalizado, uno pendiente de pago y uno de firma.
    const a = await contratoActivo("a@example.com");
    const b = await contratoActivo("b@example.com");
    const c = await contratoActivo("c@example.com");
    const d = await contratoActivo("d@example.com");
    await ok(api(`/contracts/${b.k.id}/cancellation`, empleado, { method: "POST", body: {} }), 201);
    const conceptos = await ok(api("/billing-items", admin));
    const penal = conceptos.find((x: any) => x.code === "PENALTY");
    const borrador = await ok(api("/invoices", empleado, { method: "POST", body: { customerId: c.cl.id, contractId: c.k.id, lines: [{ billingItemId: penal.id, quantity: 1, unitPrice: 50, description: "Recibo devuelto" }] } }), 201);
    const fac = await ok(api(`/invoices/${borrador.id}/issue`, empleado, { method: "POST", body: {} }));
    const { enTx } = await import("./shared/db.ts");
    const { abrirImpago, ejecutarImpagos } = await import("./modules/impagos/service.ts");
    await enTx((tx) => abrirImpago(tx, { empresaId: EMPRESA, userId: "", nombre: "Sistema" }, fac.id, "Recibo devuelto"));
    await ejecutarImpagos(new Date(Date.now() + 30 * 86_400_000 + 120_000));
    await ok(api(`/contracts/${d.k.id}/terminate`, admin, { method: "POST", body: { reason: "Baja del cliente" } }));

    const mk = async (code: string, taxId: string) => {
      const u = await ok(api("/units", admin, { method: "POST", body: { centerId: centro.id, zoneId: zona.id, code, widthCm: 100, lengthCm: 100, heightCm: 250, monthlyPriceGross: 60.5 } }), 201);
      const cl = await ok(api("/customers", admin, { method: "POST", body: { customerType: "individual", firstName: "Eva", lastName: code, taxId, phone: "600112255", email: `${code}@example.com`, address: "Calle 3", city: "Reus", postalCode: "43201" } }), 201);
      const k = await ok(api("/contracts", empleado, { method: "POST", body: { customerId: cl.id, unitId: u.id, startDate: hoy(), billingDay: 1, paymentMethod: "bank_transfer" } }), 201);
      await ok(api(`/contracts/${k.id}/issue`, empleado, { method: "POST", body: {} }));
      return k;
    };
    const firma = await mk("F1", "55555555K");
    await ok(api(`/contracts/${firma.id}/signature-requests`, empleado, { method: "POST", body: {} }), 201);
    const pago = await mk("P1", "66666666Q");
    await ok(api(`/contracts/${pago.id}/sign`, empleado, { method: "POST", body: { signerName: "Eva P1", accepted: true } }));

    const r = await ok(api("/kpis", admin));
    expect(r.asOf).toBe(hoy());
    expect(r.contracts).toMatchObject({
      activeContracts: 1,
      liveContracts: 3,
      scheduledCancellations: 1,
      inArrears: 1,
      pendingSignature: 1,
      pendingPayment: 1,
      newThisMonth: 4,
      endedThisMonth: 1,
      endedContracts: 1,
      // Tres contratos en vigor a 100 € sin IVA (121 € con IVA).
      mrrNet: 300,
      mrrGross: 363,
    });
    expect(r.contracts.series).toHaveLength(12);
    expect(r.contracts.series.at(-1)).toMatchObject({ starts: 4, ends: 1 });
    // Fianzas: 4 cobradas (400 €), de ellas 1 pendiente de devolver (100 €); y 2 sin cobrar aún (2 × 50 €).
    expect(r.deposits).toMatchObject({ heldTotal: 400, heldCount: 4, pendingRefundTotal: 100, pendingRefundCount: 1, overdueRefundCount: 0, pendingCollectionTotal: 100 });
    expect(r.debt).toMatchObject({ openCases: 1, openAmount: 50 });
    expect(r.signatures).toMatchObject({ linksPending: 1, linksExpired: 0 });
    // Día 30 del impago: la tarea de revisión.
    expect(r.tasks).toMatchObject({ openTasks: 1 });

    // Por centro: en otro centro no hay nada.
    const otroCentro = await ok(api("/centers", admin, { method: "POST", body: { code: "TGN", name: "Tarragona", city: "Tarragona" } }), 201);
    const soloOtro = await ok(api(`/kpis?centerId=${otroCentro.id}`, admin));
    expect(soloOtro.contracts).toMatchObject({ liveContracts: 0, mrrNet: 0 });
    expect(soloOtro.deposits.heldTotal).toBe(0);
    expect((await ok(api(`/kpis?centerId=${centro.id}`, admin))).contracts.liveContracts).toBe(3);
    // Otra empresa no ve nada de esto; mantenimiento no ve cifras de negocio.
    expect((await ok(api("/kpis", adminOtra))).contracts).toMatchObject({ liveContracts: 0, mrrNet: 0 });
    expect((await api("/kpis", mant)).status).toBe(403);
    expect((await ok(api("/kpis", empleado))).contracts.liveContracts).toBe(3);
  });

  it("2 · portal: el cliente ve su fianza y lo que se le ha descontado, sin notas internas", async () => {
    const { k, cl } = await contratoActivo();
    await db.query(`UPDATE self_storage_customers SET auth_user_id = $2 WHERE id = $1`, [cl.id, AUTH_ANA]);
    const otro = await contratoActivo("otro@example.com");
    await db.query(`UPDATE self_storage_customers SET auth_user_id = $2 WHERE id = $1`, [otro.cl.id, AUTH_OTRO]);

    let f = await ok(portal(`/contracts/${k.id}/deposit`, AUTH_ANA));
    expect(f).toMatchObject({ status: "collected", amount: 100, collectedAmount: 100, balance: 100, refundDueDate: null, movements: [] });
    // La fianza de otro cliente no existe para él.
    expect((await portal(`/contracts/${otro.k.id}/deposit`, AUTH_ANA)).status).toBe(404);

    const dep = await ok(api(`/contracts/${k.id}/deposit`, admin));
    await ok(api(`/deposits/${dep.id}/hold`, empleado, { method: "POST", body: { reason: "Nota interna: revisar el suelo" } }));
    await ok(api(`/contracts/${k.id}/terminate`, admin, { method: "POST", body: { reason: "Baja" } }));
    await ok(api(`/deposits/${dep.id}/deductions`, admin, { method: "POST", body: { category: "cleaning", amount: 30, description: "Limpieza de restos de pintura en el suelo" } }), 201);
    await ok(api(`/deposits/${dep.id}/release`, empleado, { method: "POST", body: { reason: "Revisado" } }));
    await ok(api(`/deposits/${dep.id}/refunds`, admin, { method: "POST", body: { amount: 70, method: "bank_transfer" } }), 201);

    f = await ok(portal(`/contracts/${k.id}/deposit`, AUTH_ANA));
    expect(f).toMatchObject({ status: "partially_refunded", collectedAmount: 100, deductedAmount: 30, refundedAmount: 70, balance: 0 });
    expect(f.refundDueDate).toBeTruthy();
    expect(f.movements.map((m: any) => [m.kind, m.amount])).toEqual([
      ["deduction", 30],
      ["refund", 70],
    ]);
    expect(f.movements[0]).toMatchObject({ category: "cleaning", description: "Limpieza de restos de pintura en el suelo" });
    // Ni la retención ni su nota interna salen al cliente.
    expect(JSON.stringify(f)).not.toContain("Nota interna");
    expect(JSON.stringify(f)).not.toContain("holdReason");
  });
});
