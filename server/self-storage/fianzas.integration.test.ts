/**
 * Self Storage · fianzas, por HTTP y contra PostgreSQL de verdad. El correo
 * se sustituye por uno en memoria.
 *
 *   1  ciclo completo: pendiente de cobro → cobrada (al pagar la primera
 *      factura) → retenida y liberada → pendiente de devolución al acabar →
 *      deducción justificada con foto → devolución del resto → detalle por correo
 *   2  aplicada a una factura pendiente del cliente (sin devolución)
 *   3  con el contrato vivo no se toca; límites de saldo; permisos; otra empresa
 *   4  justificantes: tipo real y tamaño; historial inmutable
 *   5  contrato cancelado antes de cobrarse: la fianza desaparece
 *
 * Sólo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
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

let base = "";
let servidor: Server;
let db: typeof import("../db.ts").default;

const EMPRESA = "00000000-0000-4000-a000-0000009b00a1";
const OTRA = "00000000-0000-4000-a000-0000009b00b1";
const admin = { usuario: "00000000-0000-4000-a000-0000009b0001", empresa: EMPRESA, nombre: "Admin" };
const empleado = { usuario: "00000000-0000-4000-a000-0000009b0002", empresa: EMPRESA, nombre: "Empleado" };
const mant = { usuario: "00000000-0000-4000-a000-0000009b0003", empresa: EMPRESA, nombre: "Mantenimiento" };
const adminOtra = { usuario: "00000000-0000-4000-a000-0000009b0004", empresa: OTRA, nombre: "Admin otra" };

type Quien = { usuario: string; empresa: string; nombre: string };
type Respuesta = { status: number; body: any; tipo?: string | null };

function api(ruta: string, quien: Quien, init?: { method?: string; body?: unknown }): Promise<Respuesta> {
  return fetch(`${base}/api/self-storage/admin${ruta}`, {
    method: init?.method ?? "GET",
    headers: { "x-test-user": quien.usuario, "x-test-empresa": quien.empresa, "x-test-nombre": quien.nombre, "Content-Type": "application/json" },
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
}
function subir(ruta: string, quien: Quien, contenido: Buffer, tipo: string, cabeceras: Record<string, string> = {}): Promise<Respuesta> {
  return fetch(`${base}/api/self-storage/admin${ruta}`, {
    method: "POST",
    headers: { "x-test-user": quien.usuario, "x-test-empresa": quien.empresa, "x-test-nombre": quien.nombre, "Content-Type": tipo, ...cabeceras },
    body: contenido,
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
  const pendiente = await ok(api(`/contracts/${k.id}/deposit`, empleado));
  await ok(api(`/contracts/${k.id}/issue`, empleado, { method: "POST", body: {} }));
  await ok(api(`/contracts/${k.id}/sign`, empleado, { method: "POST", body: { signerName: "Ana Prueba", accepted: true } }));
  const { items } = await ok(api(`/invoices?contractId=${k.id}`, admin));
  return { k, cl, u, pendiente, primera: items[0] };
}
async function pagar(invoiceId: string) {
  await ok(api("/payments/manual", empleado, { method: "POST", body: { invoiceId, paymentMethod: "bank_transfer" } }), 201);
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("foto de prueba")]);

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

describe.skipIf(!RUN)("Self Storage · fianzas", () => {
  beforeEach(async () => {
    await limpiar();
    correos.length = 0;
    centro = await ok(api("/centers", admin, { method: "POST", body: { code: "REUS", name: "Reus", city: "Reus" } }), 201);
    zona = await ok(api(`/centers/${centro.id}/zones`, admin, { method: "POST", body: { code: "Z1", name: "Zona 1" } }), 201);
    await ok(api("/settings/billing.issuer", admin, { method: "PUT", body: { value: { name: "Trasteros Prueba SL", taxId: "B12345674", address: "Av. Principal 1, Reus", email: "hola@trasteros.test" } } }));
  });

  it("1 · ciclo completo: cobro → retención → fin del contrato → deducción con foto → devolución → detalle al cliente", async () => {
    const { k, pendiente, primera } = await contratoActivo();
    // Nace con el contrato, pendiente de cobro: una mensualidad sin IVA.
    expect(pendiente).toMatchObject({ status: "pending_collection", amount: 100, collectedAmount: 0, balance: 0 });
    const f1 = await ok(api(`/invoices/${primera.id}`, admin));
    expect(f1.lines.find((l: any) => l.itemType === "deposit")).toMatchObject({ total: 100 });

    // Al pagar la primera factura, queda cobrada (aparte de la renta).
    await pagar(primera.id);
    let d = await ok(api(`/contracts/${k.id}/deposit`, empleado));
    expect(d).toMatchObject({ status: "collected", collectedAmount: 100, balance: 100, collectedInvoiceId: primera.id });
    expect(d.movements.map((m: any) => m.kind)).toEqual(["collected"]);

    // Con el contrato vivo, no se usa para pagar nada (cláusula 4).
    expect((await api(`/deposits/${d.id}/deductions`, admin, { method: "POST", body: { category: "damage", amount: 10, description: "Golpe en la puerta del trastero" } })).body.code).toBe("CONTRATO_VIVO");
    expect((await api(`/deposits/${d.id}/refunds`, admin, { method: "POST", body: { amount: 10, method: "cash" } })).body.code).toBe("CONTRATO_VIVO");

    // Retener y liberar: con motivo.
    expect((await api(`/deposits/${d.id}/hold`, empleado, { method: "POST", body: { reason: "" } })).status).toBe(422);
    d = await ok(api(`/deposits/${d.id}/hold`, empleado, { method: "POST", body: { reason: "Revisión del estado del trastero" } }));
    expect(d).toMatchObject({ status: "held", holdReason: "Revisión del estado del trastero" });
    d = await ok(api(`/deposits/${d.id}/release`, empleado, { method: "POST", body: { reason: "Revisado, todo bien" } }));
    expect(d).toMatchObject({ status: "collected", holdReason: null });

    // Fin del contrato: pendiente de devolución, con fecha límite a 30 días naturales.
    await ok(api(`/contracts/${k.id}/terminate`, admin, { method: "POST", body: { reason: "Baja del cliente" } }));
    d = await ok(api(`/deposits/${d.id}`, empleado));
    const limite = new Date(Date.parse(`${hoy()}T00:00:00Z`) + 30 * 86400000).toISOString().slice(0, 10);
    expect(d).toMatchObject({ status: "pending_refund", returnedUnitAt: hoy(), refundDueDate: limite, overdue: false });
    const lista = await ok(api("/deposits?status=pending_refund", empleado));
    expect(lista.items.map((x: any) => x.id)).toEqual([d.id]);
    expect(lista.totals).toMatchObject({ toRefundTotal: 100, overdueCount: 0 });

    // Deducir es de administración (sale dinero del cliente) y se justifica.
    expect((await api(`/deposits/${d.id}/deductions`, empleado, { method: "POST", body: { category: "cleaning", amount: 30, description: "Limpieza de restos de pintura" } })).status).toBe(403);
    expect((await api(`/deposits/${d.id}/deductions`, admin, { method: "POST", body: { category: "cleaning", amount: 30, description: "corta" } })).status).toBe(422);
    const ded = await ok(api(`/deposits/${d.id}/deductions`, admin, { method: "POST", body: { category: "cleaning", amount: 30, description: "Limpieza de restos de pintura en el suelo" } }), 201);
    expect(ded).toMatchObject({ status: "pending_refund", deductedAmount: 30, balance: 70, statementPending: true });

    // Foto como justificante de la deducción.
    const adj = await ok(subir(`/deposits/${d.id}/attachments`, empleado, PNG, "image/png", { "x-file-name": encodeURIComponent("suelo pintura.png"), "x-movement-id": ded.movementId, "x-description": encodeURIComponent("Estado del suelo") }), 201);
    const bajada = await fetch(`${base}/api/self-storage/admin/deposits/${d.id}/attachments/${adj.id}`, { headers: { "x-test-user": empleado.usuario, "x-test-empresa": EMPRESA } });
    expect(bajada.status).toBe(200);
    expect(bajada.headers.get("content-type")).toContain("image/png");
    expect(Buffer.from(await bajada.arrayBuffer()).equals(PNG)).toBe(true);

    // No se devuelve más de lo que queda.
    expect((await api(`/deposits/${d.id}/refunds`, admin, { method: "POST", body: { amount: 80, method: "bank_transfer" } })).body.code).toBe("SUPERA_SALDO");
    const manana = new Date(Date.parse(`${hoy()}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    expect((await api(`/deposits/${d.id}/refunds`, admin, { method: "POST", body: { amount: 70, method: "bank_transfer", refundedOn: manana } })).body.code).toBe("FECHA_FUTURA");
    d = await ok(api(`/deposits/${d.id}/refunds`, admin, { method: "POST", body: { amount: 70, method: "bank_transfer", reference: "TRF-001", refundedOn: null } }), 201);
    // Devuelta en parte (el resto, deducido) y liquidada: el cliente recibe el detalle.
    expect(d).toMatchObject({ status: "partially_refunded", refundedAmount: 70, balance: 0, statementPending: false });
    expect(d.settledAt).toBeTruthy();
    const correo = correos.find((c) => c.asunto.includes("Liquidación de tu fianza"))!;
    expect(correo.para).toBe("ana@example.com");
    expect(correo.texto).toContain("Limpieza extraordinaria: 30,00 €");
    expect(correo.texto).toContain("Limpieza de restos de pintura en el suelo");
    expect(correo.texto).toContain("Pendiente de devolver: 0,00 €");
    expect(d.movements.map((m: any) => m.kind)).toEqual(["collected", "held", "released", "contract_ended", "deduction", "refund", "statement_sent"]);
    expect(d.attachments).toHaveLength(1);
    expect(d.attachments[0]).toMatchObject({ fileName: "suelo pintura.png", movementId: ded.movementId, description: "Estado del suelo" });

    // Liquidada: ya no se mueve.
    expect((await api(`/deposits/${d.id}/refunds`, admin, { method: "POST", body: { amount: 1, method: "cash" } })).body.code).toBe("FIANZA_LIQUIDADA");
    expect((await api(`/deposits/${d.id}/hold`, empleado, { method: "POST", body: { reason: "x" } })).status).toBe(409);

    // Auditoría de cada paso.
    const { rows } = await db.query(`SELECT action FROM self_storage_audit_logs WHERE entity_type = 'deposit' AND entity_id = $1 ORDER BY occurred_at`, [d.id]);
    expect(rows.map((r) => r.action)).toEqual([
      "deposit.collected",
      "deposit.held",
      "deposit.released",
      "deposit.pending_refund",
      "deposit.deduction",
      "deposit.attachment_added",
      "deposit.refunded",
      "deposit.statement_sent",
    ]);
  });

  it("2 · aplicada a una factura pendiente del cliente: sin devolución, factura cobrada con «Fianza»", async () => {
    const { k, cl, primera } = await contratoActivo();
    await pagar(primera.id);
    const conceptos = await ok(api("/billing-items", admin));
    const otros = conceptos.find((c: any) => c.code === "OTHER");
    const b = await ok(api("/invoices", empleado, { method: "POST", body: { customerId: cl.id, contractId: k.id, lines: [{ billingItemId: otros.id, quantity: 1, unitPrice: 100, description: "Reparación de la cerradura" }] } }), 201);
    const fac = await ok(api(`/invoices/${b.id}/issue`, empleado, { method: "POST", body: {} }));
    await ok(api(`/contracts/${k.id}/terminate`, admin, { method: "POST", body: { reason: "Impago" } }));
    let d = await ok(api(`/contracts/${k.id}/deposit`, admin));

    // Una factura que la fianza no cubre entera no se aplica.
    const aplicables = await ok(api(`/deposits/${d.id}/applicable-invoices`, admin));
    const esta = aplicables.find((x: any) => x.id === fac.id);
    expect(esta).toMatchObject({ total: 121, coverable: false });
    expect((await api(`/deposits/${d.id}/apply`, admin, { method: "POST", body: { invoiceId: fac.id } })).body.code).toBe("SUPERA_SALDO");

    // Una de 100 € sí (penalización, sin IVA): deja la fianza a cero, aplicada a la deuda.
    const penalizacion = conceptos.find((c: any) => c.code === "PENALTY");
    const b2 = await ok(api("/invoices", empleado, { method: "POST", body: { customerId: cl.id, contractId: k.id, lines: [{ billingItemId: penalizacion.id, quantity: 1, unitPrice: 100, description: "Penalización por retraso" }] } }), 201);
    const fac2 = await ok(api(`/invoices/${b2.id}/issue`, empleado, { method: "POST", body: {} }));
    expect(fac2.total).toBe(100);
    expect((await api(`/deposits/${d.id}/apply`, empleado, { method: "POST", body: { invoiceId: fac2.id } })).status).toBe(403);
    d = await ok(api(`/deposits/${d.id}/apply`, admin, { method: "POST", body: { invoiceId: fac2.id } }));
    expect(d).toMatchObject({ status: "applied_to_debt", appliedAmount: 100, balance: 0 });
    expect(d.movements.find((m: any) => m.kind === "applied_to_debt")).toMatchObject({ amount: 100, invoiceNumber: fac2.invoiceNumber });
    expect((await ok(api(`/invoices/${fac2.id}`, admin))).status).toBe("paid");
    const pagos = await ok(api(`/payments?invoiceId=${fac2.id}`, admin));
    expect(pagos[0]).toMatchObject({ paymentMethod: "deposit", amount: 100, status: "succeeded" });
    // La otra sigue pendiente: se reclama aparte.
    expect((await ok(api(`/invoices/${fac.id}`, admin))).status).toBe("pending");
    expect(correos.some((c) => c.asunto.includes("Liquidación de tu fianza") && c.texto.includes(`Factura ${fac2.invoiceNumber}: 100,00 €`))).toBe(true);
  });

  it("3 · otra empresa, permisos y retenida no se devuelve", async () => {
    const { k, primera } = await contratoActivo();
    await pagar(primera.id);
    const d = await ok(api(`/contracts/${k.id}/deposit`, admin));
    // Otra empresa: no existe.
    expect((await api(`/deposits/${d.id}`, adminOtra)).status).toBe(404);
    expect((await api(`/contracts/${k.id}/deposit`, adminOtra)).status).toBe(404);
    expect((await api(`/deposits/${d.id}/hold`, adminOtra, { method: "POST", body: { reason: "x" } })).status).toBe(404);
    expect((await ok(api("/deposits", adminOtra))).items).toEqual([]);
    // Mantenimiento no ve fianzas.
    expect((await api(`/deposits/${d.id}`, mant)).status).toBe(403);
    expect((await api("/deposits", mant)).status).toBe(403);

    await ok(api(`/contracts/${k.id}/terminate`, admin, { method: "POST", body: { reason: "Baja" } }));
    await ok(api(`/deposits/${d.id}/hold`, empleado, { method: "POST", body: { reason: "Daños en la puerta, pendiente de presupuesto" } }));
    // Retenida: se puede deducir, pero no devolver hasta levantar la retención.
    expect((await api(`/deposits/${d.id}/refunds`, admin, { method: "POST", body: { amount: 10, method: "cash" } })).body.code).toBe("FIANZA_RETENIDA");
    await ok(api(`/deposits/${d.id}/deductions`, admin, { method: "POST", body: { category: "damage", amount: 40, description: "Reparación de la puerta según presupuesto" } }), 201);
    const libre = await ok(api(`/deposits/${d.id}/release`, empleado, { method: "POST", body: { reason: "Presupuesto aplicado" } }));
    expect(libre).toMatchObject({ status: "pending_refund", balance: 60 });
    // Importe con más de dos decimales: no.
    expect((await api(`/deposits/${d.id}/refunds`, admin, { method: "POST", body: { amount: 10.005, method: "cash" } })).status).toBe(422);
  });

  it("4 · justificantes: tipo real y tamaño; el historial no se modifica", async () => {
    const { k, primera } = await contratoActivo();
    await pagar(primera.id);
    const d = await ok(api(`/contracts/${k.id}/deposit`, admin));
    // Dice ser PNG pero no lo es.
    expect((await subir(`/deposits/${d.id}/attachments`, empleado, Buffer.from("<script>alert(1)</script>"), "image/png")).status).toBe(415);
    expect((await subir(`/deposits/${d.id}/attachments`, empleado, Buffer.alloc(0), "image/png")).status).toBe(422);
    expect((await subir(`/deposits/${d.id}/attachments`, empleado, Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(11 * 1024 * 1024)]), "application/pdf")).status).toBe(413);
    expect((await subir(`/deposits/${d.id}/attachments`, mant, PNG, "image/png")).status).toBe(403);
    expect((await subir(`/deposits/${d.id}/attachments`, empleado, PNG, "image/png", { "x-movement-id": "no-es-uuid" })).status).toBe(400);
    const a = await ok(subir(`/deposits/${d.id}/attachments`, empleado, Buffer.from("%PDF-1.4 factura"), "application/pdf", { "x-file-name": encodeURIComponent("factura reparación.pdf") }), 201);
    expect((await api(`/deposits/${d.id}/attachments/${a.id}`, adminOtra)).status).toBe(404);

    const m = await db.query(`UPDATE self_storage_deposit_movements SET amount = 1 WHERE deposit_id = $1`, [d.id]).catch((x) => x);
    expect(m.code).toBe("42501");
    const borrar = await db.query(`DELETE FROM self_storage_deposit_movements WHERE deposit_id = $1`, [d.id]).catch((x) => x);
    expect(borrar.code).toBe("42501");
    const adj = await db.query(`DELETE FROM self_storage_deposit_attachments WHERE id = $1`, [a.id]).catch((x) => x);
    expect(adj.code).toBe("42501");
    // Y nunca sale más de lo que entró, ni a mano en la base.
    const sale = await db.query(`UPDATE self_storage_deposits SET refunded_amount = 500 WHERE id = $1`, [d.id]).catch((x) => x);
    expect(sale.constraint).toBe("self_storage_deposits_saldo_chk");
  });

  it("5 · la fianza sigue al contrato en borrador y desaparece si se cancela sin cobrarse", async () => {
    const u = await ok(api("/units", admin, { method: "POST", body: { centerId: centro.id, zoneId: zona.id, code: "B1", widthCm: 100, lengthCm: 100, heightCm: 250, monthlyPriceGross: 60.5 } }), 201);
    const cl = await ok(api("/customers", admin, { method: "POST", body: { customerType: "individual", firstName: "Bea", lastName: "Prueba", taxId: "55555555K", phone: "600112244", email: "bea@example.com", address: "Calle 2", city: "Reus", postalCode: "43201" } }), 201);
    const k = await ok(api("/contracts", empleado, { method: "POST", body: { customerId: cl.id, unitId: u.id, startDate: hoy(), billingDay: 1, paymentMethod: "bank_transfer" } }), 201);
    expect(await ok(api(`/contracts/${k.id}/deposit`, empleado))).toMatchObject({ amount: 50, status: "pending_collection" });
    await ok(api(`/contracts/${k.id}`, empleado, { method: "PATCH", body: { depositAmount: 75 } }));
    expect((await ok(api(`/contracts/${k.id}/deposit`, empleado))).amount).toBe(75);
    await ok(api(`/contracts/${k.id}`, empleado, { method: "PATCH", body: { depositAmount: 0 } }));
    expect(await ok(api(`/contracts/${k.id}/deposit`, empleado))).toBeNull();
    await ok(api(`/contracts/${k.id}`, empleado, { method: "PATCH", body: { depositAmount: 40 } }));
    await ok(api(`/contracts/${k.id}/issue`, empleado, { method: "POST", body: {} }));
    await ok(api(`/contracts/${k.id}/cancel`, admin, { method: "POST", body: { reason: "El cliente no sigue adelante" } }));
    expect(await ok(api(`/contracts/${k.id}/deposit`, empleado))).toBeNull();
  });
});
