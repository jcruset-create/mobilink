/**
 * Self Storage · situación del contrato, bajas e historial de estados, por
 * HTTP y contra PostgreSQL de verdad. El correo, en memoria.
 *
 *   1  historial desde el alta: borrador → pendiente de firma → firmado →
 *      pendiente de pago → activo, con quién y por qué
 *   2  baja desde el panel: preaviso de 7 días, fecha ajustada, sin preaviso
 *      sólo administración y con motivo; retirar la baja
 *   3  pasada la fecha de fin: pendiente de devolución → confirmar la
 *      devolución → finalizado (y la fianza, pendiente de devolución)
 *   4  en situación de impago mientras haya un impago abierto
 *   5  resolución: sólo administración, con motivo; otra empresa; historial inmutable
 *   6  portal: el cliente pide y retira su baja; no puede saltarse el preaviso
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

const EMPRESA = "00000000-0000-4000-a000-0000009d00a1";
const OTRA = "00000000-0000-4000-a000-0000009d00b1";
const admin = { usuario: "00000000-0000-4000-a000-0000009d0001", empresa: EMPRESA, nombre: "Admin" };
const empleado = { usuario: "00000000-0000-4000-a000-0000009d0002", empresa: EMPRESA, nombre: "Empleado" };
const mant = { usuario: "00000000-0000-4000-a000-0000009d0003", empresa: EMPRESA, nombre: "Mantenimiento" };
const adminOtra = { usuario: "00000000-0000-4000-a000-0000009d0004", empresa: OTRA, nombre: "Admin otra" };

type Quien = { usuario: string; empresa: string; nombre: string };
type Respuesta = { status: number; body: any; tipo?: string | null };

function api(ruta: string, quien: Quien, init?: { method?: string; body?: unknown }): Promise<Respuesta> {
  return fetch(`${base}/api/self-storage/admin${ruta}`, {
    method: init?.method ?? "GET",
    headers: { "x-test-user": quien.usuario, "x-test-empresa": quien.empresa, "x-test-nombre": quien.nombre, "Content-Type": "application/json" },
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
}
const AUTH_ANA = "00000000-0000-4000-a000-0000009d00f1";
const AUTH_OTRO = "00000000-0000-4000-a000-0000009d00f2";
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

describe.skipIf(!RUN)("Self Storage · situación del contrato y bajas", () => {
  beforeEach(async () => {
    await limpiar();
    correos.length = 0;
    centro = await ok(api("/centers", admin, { method: "POST", body: { code: "REUS", name: "Reus", city: "Reus" } }), 201);
    zona = await ok(api(`/centers/${centro.id}/zones`, admin, { method: "POST", body: { code: "Z1", name: "Zona 1" } }), 201);
    await ok(api("/settings/billing.issuer", admin, { method: "PUT", body: { value: { name: "Trasteros Prueba SL", taxId: "B12345674", address: "Av. Principal 1, Reus", email: "hola@trasteros.test" } } }));
  });

  it("1 · el historial recoge cada paso desde el alta, con quién y por qué", async () => {
    const { k } = await contratoActivo();
    const h = await ok(api(`/contracts/${k.id}/status-history`, admin));
    expect(h.map((x: any) => [x.fromStage, x.toStage])).toEqual([
      [null, "draft"],
      ["draft", "pending_signature"],
      ["pending_signature", "signed"],
      ["signed", "pending_payment"],
      ["pending_payment", "active"],
    ]);
    // Quién: el empleado que lo tramitó (y quien registró el pago que lo activa).
    expect(h.every((x: any) => x.actorType === "staff" && x.actorName === "Empleado")).toBe(true);
    expect(h.every((x: any) => x.changedAt)).toBe(true);
    const d = await ok(api(`/contracts/${k.id}`, admin));
    expect(d).toMatchObject({ status: "active", stage: "active", cancellation: null });
    // Se filtra por situación.
    expect((await ok(api("/contracts?stage=active", admin))).map((x: any) => x.id)).toEqual([k.id]);
    expect(await ok(api("/contracts?stage=ending", admin))).toEqual([]);
    expect((await api("/contracts?stage=inventada", admin)).status).toBe(422);
  });

  it("2 · baja desde el panel: preaviso, fecha ajustada, sin preaviso sólo administración; retirar", async () => {
    const { k } = await contratoActivo();
    const cond = await ok(api(`/contracts/${k.id}/cancellation`, empleado));
    expect(cond.terms).toEqual({ noticeDays: 7, earliestEndDate: masDias(7) });
    expect(cond.requests).toEqual([]);

    // Fecha dentro del preaviso: se lleva a la primera posible y se dice.
    const b = await ok(api(`/contracts/${k.id}/cancellation`, empleado, { method: "POST", body: { desiredEndDate: masDias(2), reason: "Se muda de ciudad" } }), 201);
    expect(b).toMatchObject({ effectiveEndDate: masDias(7), earliestEndDate: masDias(7), adjusted: true, noticeDays: 7 });
    let d = await ok(api(`/contracts/${k.id}`, admin));
    expect(d).toMatchObject({ status: "active", stage: "ending", endDate: masDias(7) });
    expect(d.cancellation).toMatchObject({ source: "staff", effectiveEndDate: masDias(7), reason: "Se muda de ciudad", requestedByName: "Empleado" });
    // El cliente recibe la confirmación con la fecha.
    const { rows: avisos } = await db.query(`SELECT template, recipient, body FROM self_storage_notifications WHERE contract_id = $1 AND template LIKE 'contract.cancellation%'`, [k.id]);
    expect(avisos).toHaveLength(1);
    expect(avisos[0].recipient).toBe("ana@example.com");
    expect(avisos[0].body).toContain(masDias(7).split("-").reverse().join("/"));
    // Una sola baja en curso.
    expect((await api(`/contracts/${k.id}/cancellation`, empleado, { method: "POST", body: {} })).body.code).toBe("BAJA_YA_SOLICITADA");

    // Retirar: con motivo; el contrato sigue sin fecha de fin.
    expect((await api(`/contracts/${k.id}/cancellation/withdraw`, empleado, { method: "POST", body: { reason: "" } })).status).toBe(422);
    d = await ok(api(`/contracts/${k.id}/cancellation/withdraw`, empleado, { method: "POST", body: { reason: "Al final se queda" } }));
    expect(d).toMatchObject({ stage: "active", endDate: null, cancellation: null });
    expect((await api(`/contracts/${k.id}/cancellation/withdraw`, empleado, { method: "POST", body: { reason: "otra vez" } })).body.code).toBe("SIN_BAJA_EN_CURSO");

    // Sin preaviso: sólo administración y con motivo.
    expect((await api(`/contracts/${k.id}/cancellation`, empleado, { method: "POST", body: { desiredEndDate: masDias(1), waiveNotice: true, waiverReason: "Acuerdo con el cliente" } })).status).toBe(403);
    expect((await api(`/contracts/${k.id}/cancellation`, admin, { method: "POST", body: { desiredEndDate: masDias(1), waiveNotice: true } })).status).toBe(422);
    expect((await api(`/contracts/${k.id}/cancellation`, admin, { method: "POST", body: { desiredEndDate: masDias(-1) } })).body.code).toBe("FECHA_PASADA");
    const sin = await ok(api(`/contracts/${k.id}/cancellation`, admin, { method: "POST", body: { desiredEndDate: masDias(1), waiveNotice: true, waiverReason: "Acuerdo con el cliente" } }), 201);
    expect(sin).toMatchObject({ effectiveEndDate: masDias(1), adjusted: false });

    const h = await ok(api(`/contracts/${k.id}/status-history`, admin));
    expect(h.slice(-3).map((x: any) => [x.toStage, x.actorName, x.reason])).toEqual([
      ["ending", "Empleado", "Se muda de ciudad"],
      ["active", "Empleado", "Al final se queda"],
      ["ending", "Admin", "Acuerdo con el cliente"],
    ]);
    const lista = await ok(api(`/contracts/${k.id}/cancellation`, empleado));
    expect(lista.requests.map((r: any) => r.status)).toEqual(["scheduled", "withdrawn"]);
    // Un contrato que no ha empezado no se da de baja: se cancela.
    const u2 = await ok(api("/units", admin, { method: "POST", body: { centerId: centro.id, zoneId: zona.id, code: "B9", widthCm: 100, lengthCm: 100, heightCm: 250, monthlyPriceGross: 60.5 } }), 201);
    const borrador = await ok(api("/contracts", empleado, { method: "POST", body: { customerId: d.customerId, unitId: u2.id, startDate: hoy(), billingDay: 1, paymentMethod: "bank_transfer" } }), 201);
    expect((await api(`/contracts/${borrador.id}/cancellation`, empleado, { method: "POST", body: {} })).body.code).toBe("CONTRATO_NO_ACTIVO");
  });

  it("3 · pasada la fecha de fin: pendiente de devolución → se confirma → finalizado, con la fianza por devolver", async () => {
    const { k, u } = await contratoActivo();
    // Sin baja en curso, el mostrador no puede cerrar el contrato.
    expect((await api(`/contracts/${k.id}/confirm-return`, empleado, { method: "POST", body: {} })).body.code).toBe("SIN_BAJA_EN_CURSO");
    await ok(api(`/contracts/${k.id}/cancellation`, admin, { method: "POST", body: { desiredEndDate: hoy(), waiveNotice: true, waiverReason: "Entrega las llaves hoy" } }), 201);

    const { marcarPendientesDeDevolucion } = await import("./modules/bajas/service.ts");
    // El último día todavía es suyo.
    expect(await marcarPendientesDeDevolucion(hoy())).toBe(0);
    expect(await situacion(k.id)).toBe("ending");
    // Al día siguiente, sin devolución confirmada.
    expect(await marcarPendientesDeDevolucion(masDias(1))).toBe(1);
    expect(await marcarPendientesDeDevolucion(masDias(1))).toBe(0);
    let d = await ok(api(`/contracts/${k.id}`, admin));
    expect(d).toMatchObject({ status: "active", stage: "pending_return", returnPendingSince: masDias(1) });
    // El trastero sigue ocupado y el personal recibe el aviso.
    expect((await ok(api(`/units/${u.id}`, admin))).status).toBe("occupied");
    const { rows: aviso } = await db.query(`SELECT recipient, body FROM self_storage_notifications WHERE contract_id = $1 AND template = 'staff.return_pending'`, [k.id]);
    expect(aviso).toHaveLength(1);
    expect(aviso[0].recipient).toBe("hola@trasteros.test");

    expect((await api(`/contracts/${k.id}/confirm-return`, empleado, { method: "POST", body: { returnedOn: masDias(2) } })).body.code).toBe("FECHA_FUTURA");
    d = await ok(api(`/contracts/${k.id}/confirm-return`, empleado, { method: "POST", body: { notes: "Vacío y limpio" } }));
    expect(d).toMatchObject({ status: "terminated", stage: "terminated", terminationKind: "ended", endDate: hoy(), cancellation: null });
    expect((await ok(api(`/units/${u.id}`, admin))).status).toBe("available");
    expect((await ok(api(`/contracts/${k.id}/cancellation`, admin))).requests[0].status).toBe("completed");
    expect((await ok(api(`/contracts/${k.id}/deposit`, admin))).status).toBe("pending_refund");
    const h = await ok(api(`/contracts/${k.id}/status-history`, admin));
    expect(h.slice(-3).map((x: any) => [x.toStage, x.actorType, x.reason])).toEqual([
      ["ending", "staff", "Entrega las llaves hoy"],
      ["pending_return", "system", expect.stringContaining("sin que conste la devolución")],
      ["terminated", "staff", "Devolución del trastero confirmada: Vacío y limpio"],
    ]);
  });

  it("4 · en situación de impago mientras haya un impago abierto", async () => {
    const { k, cl } = await contratoActivo();
    const conceptos = await ok(api("/billing-items", admin));
    const otros = conceptos.find((c: any) => c.code === "PENALTY");
    const b = await ok(api("/invoices", empleado, { method: "POST", body: { customerId: cl.id, contractId: k.id, lines: [{ billingItemId: otros.id, quantity: 1, unitPrice: 20, description: "Recibo devuelto" }] } }), 201);
    const fac = await ok(api(`/invoices/${b.id}/issue`, empleado, { method: "POST", body: {} }));
    const { enTx } = await import("./shared/db.ts");
    const { abrirImpago } = await import("./modules/impagos/service.ts");
    await enTx((c) => abrirImpago(c, { empresaId: EMPRESA, userId: "", nombre: "Sistema" }, fac.id, "Recibo devuelto"));
    let d = await ok(api(`/contracts/${k.id}`, admin));
    expect(d).toMatchObject({ status: "active", stage: "in_arrears" });
    expect(d.inArrearsSince).toBeTruthy();
    expect((await ok(api("/contracts?stage=in_arrears", admin))).map((x: any) => x.id)).toEqual([k.id]);
    // Una baja pedida con un impago abierto: manda el impago.
    await ok(api(`/contracts/${k.id}/cancellation`, empleado, { method: "POST", body: {} }), 201);
    expect(await situacion(k.id)).toBe("in_arrears");
    // Al pagar, vuelve a lo que le toca: en proceso de baja.
    await pagar(fac.id);
    d = await ok(api(`/contracts/${k.id}`, admin));
    expect(d).toMatchObject({ stage: "ending", inArrearsSince: null });
    const h = await ok(api(`/contracts/${k.id}/status-history`, admin));
    expect(h.slice(-2).map((x: any) => [x.toStage, x.reason])).toEqual([
      ["in_arrears", "Hay un impago abierto"],
      ["ending", "Impago regularizado"],
    ]);
  });

  it("5 · resolución sólo de administración y con motivo; otra empresa; el historial no se modifica", async () => {
    const { k } = await contratoActivo();
    expect((await api(`/contracts/${k.id}/resolve`, empleado, { method: "POST", body: { reason: "Impago reiterado" } })).status).toBe(403);
    expect((await api(`/contracts/${k.id}/resolve`, admin, { method: "POST", body: { reason: "" } })).status).toBe(422);
    for (const [ruta, metodo] of [["status-history", "GET"], ["cancellation", "GET"], ["cancellation", "POST"], ["cancellation/withdraw", "POST"], ["confirm-return", "POST"], ["resolve", "POST"]]) {
      expect((await api(`/contracts/${k.id}/${ruta}`, adminOtra, { method: metodo, body: metodo === "POST" ? (ruta === "cancellation" || ruta === "confirm-return" ? {} : { reason: "x" }) : undefined })).status, ruta).toBe(404);
    }
    expect((await api(`/contracts/${k.id}/cancellation`, mant, { method: "POST", body: {} })).status).toBe(403);
    const d = await ok(api(`/contracts/${k.id}/resolve`, admin, { method: "POST", body: { reason: "Uso del trastero contrario al contrato" } }));
    expect(d).toMatchObject({ status: "terminated", stage: "resolved", terminationKind: "resolved" });
    const h = await ok(api(`/contracts/${k.id}/status-history`, admin));
    expect(h.at(-1)).toMatchObject({ fromStage: "active", toStage: "resolved", actorName: "Admin", reason: "Uso del trastero contrario al contrato" });
    // Finalizado: ni baja ni más cambios.
    expect((await api(`/contracts/${k.id}/cancellation`, admin, { method: "POST", body: {} })).body.code).toBe("CONTRATO_NO_ACTIVO");

    const cambio = await db.query(`UPDATE self_storage_contract_status_history SET reason = 'otro' WHERE contract_id = $1`, [k.id]).catch((x) => x);
    expect(cambio.code).toBe("42501");
    const borrado = await db.query(`DELETE FROM self_storage_contract_status_history WHERE contract_id = $1`, [k.id]).catch((x) => x);
    expect(borrado.code).toBe("42501");
    // La situación la pone la base: no se puede escribir a mano.
    await db.query(`UPDATE self_storage_contracts SET stage = 'active' WHERE id = $1`, [k.id]);
    expect(await situacion(k.id)).toBe("resolved");
    expect(await pasos(k.id)).toEqual(["draft", "pending_signature", "signed", "pending_payment", "active", "resolved"]);
  });

  it("6 · portal: el cliente pide y retira su baja; no puede saltarse el preaviso ni tocar contratos ajenos", async () => {
    const { k, cl } = await contratoActivo();
    await db.query(`UPDATE self_storage_customers SET auth_user_id = $2 WHERE id = $1`, [cl.id, AUTH_ANA]);
    const otro = await contratoActivo("otro@example.com");
    await db.query(`UPDATE self_storage_customers SET auth_user_id = $2 WHERE id = $1`, [otro.cl.id, AUTH_OTRO]);

    let v = await ok(portal(`/contracts/${k.id}`, AUTH_ANA));
    expect(v).toMatchObject({ stage: "active", canRequestCancellation: true, canWithdrawCancellation: false, cancellation: null });
    expect(await ok(portal(`/contracts/${k.id}/cancellation`, AUTH_ANA))).toEqual({ noticeDays: 7, earliestEndDate: masDias(7) });
    // El contrato de otro cliente no existe para él.
    expect((await portal(`/contracts/${otro.k.id}/cancellation`, AUTH_ANA, { method: "POST", body: {} })).status).toBe(404);
    // No puede saltarse el preaviso: el campo ni se admite.
    expect((await portal(`/contracts/${k.id}/cancellation`, AUTH_ANA, { method: "POST", body: { desiredEndDate: hoy(), waiveNotice: true, waiverReason: "x" } })).status).toBe(422);
    const b = await ok(portal(`/contracts/${k.id}/cancellation`, AUTH_ANA, { method: "POST", body: { desiredEndDate: hoy(), reason: "Ya no lo necesito" } }), 201);
    expect(b).toMatchObject({ effectiveEndDate: masDias(7), adjusted: true });
    expect(b.contract).toMatchObject({ stage: "ending", endDate: masDias(7), canRequestCancellation: false, canWithdrawCancellation: true });
    expect(b.contract.cancellation.effectiveEndDate).toBe(masDias(7));
    // El personal se entera.
    const { rows } = await db.query(`SELECT template, recipient FROM self_storage_notifications WHERE contract_id = $1 AND template LIKE '%cancellation%' ORDER BY template`, [k.id]);
    expect(rows).toEqual([
      { template: "contract.cancellation_scheduled", recipient: "ana@example.com" },
      { template: "staff.cancellation_requested", recipient: "hola@trasteros.test" },
    ]);
    const h = await ok(api(`/contracts/${k.id}/status-history`, admin));
    expect(h.at(-1)).toMatchObject({ toStage: "ending", actorType: "customer", reason: "Ya no lo necesito" });

    v = await ok(portal(`/contracts/${k.id}/cancellation/withdraw`, AUTH_ANA, { method: "POST", body: { reason: "Me quedo" } }));
    expect(v).toMatchObject({ stage: "active", endDate: null, cancellation: null });
    // Pasada la fecha, retirarla ya no depende sólo del cliente.
    await ok(api(`/contracts/${k.id}/cancellation`, admin, { method: "POST", body: { desiredEndDate: hoy(), waiveNotice: true, waiverReason: "Acordado" } }), 201);
    const { marcarPendientesDeDevolucion } = await import("./modules/bajas/service.ts");
    await marcarPendientesDeDevolucion(masDias(1));
    expect((await portal(`/contracts/${k.id}/cancellation/withdraw`, AUTH_ANA, { method: "POST", body: { reason: "Me quedo" } })).body.code).toBe("BAJA_VENCIDA");
    // El personal sí puede: el cliente sigue.
    const sigue = await ok(api(`/contracts/${k.id}/cancellation/withdraw`, empleado, { method: "POST", body: { reason: "Renueva en el mostrador" } }));
    expect(sigue).toMatchObject({ stage: "active", returnPendingSince: null, endDate: null });
  });
});
