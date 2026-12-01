/**
 * Self Storage · flujo de deuda, tareas y comunicaciones, por HTTP y contra
 * PostgreSQL de verdad. El correo, en memoria.
 *
 *   1  el flujo día a día: aviso (1), recordatorio (5), requerimiento y
 *      bloqueo (10), aviso formal (20), tarea de resolución (30) y tarea de
 *      reclamación legal (45). Nada se resuelve solo.
 *   2  tareas: quién las cierra y cómo; al cobrar, las pendientes ya no proceden
 *   3  historial de comunicaciones: lo automático y lo apuntado a mano
 *   4  plazos: configurables, en orden; un valor antiguo no para el motor
 *   5  factura suelta (sin contrato) y tarea de devolución pendiente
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

const EMPRESA = "00000000-0000-4000-a000-0000009e00a1";
const OTRA = "00000000-0000-4000-a000-0000009e00b1";
const admin = { usuario: "00000000-0000-4000-a000-0000009e0001", empresa: EMPRESA, nombre: "Admin" };
const empleado = { usuario: "00000000-0000-4000-a000-0000009e0002", empresa: EMPRESA, nombre: "Empleado" };
const mant = { usuario: "00000000-0000-4000-a000-0000009e0003", empresa: EMPRESA, nombre: "Mantenimiento" };
const adminOtra = { usuario: "00000000-0000-4000-a000-0000009e0004", empresa: OTRA, nombre: "Admin otra" };

type Quien = { usuario: string; empresa: string; nombre: string };
type Respuesta = { status: number; body: any; tipo?: string | null };

function api(ruta: string, quien: Quien, init?: { method?: string; body?: unknown }): Promise<Respuesta> {
  return fetch(`${base}/api/self-storage/admin${ruta}`, {
    method: init?.method ?? "GET",
    headers: { "x-test-user": quien.usuario, "x-test-empresa": quien.empresa, "x-test-nombre": quien.nombre, "Content-Type": "application/json" },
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
const dentroDe = (dias: number) => new Date(Date.now() + dias * 86_400_000 + 120_000);
/** Un contrato activo con una factura impagada (caso de impago abierto hoy). */
async function conImpago(email: string | null = "ana@example.com") {
  const s = await contratoActivo(email);
  const conceptos = await ok(api("/billing-items", admin));
  const penal = conceptos.find((c: any) => c.code === "PENALTY");
  const b = await ok(api("/invoices", empleado, { method: "POST", body: { customerId: s.cl.id, contractId: s.k.id, lines: [{ billingItemId: penal.id, quantity: 1, unitPrice: 121, description: "Mensualidad devuelta" }] } }), 201);
  const fac = await ok(api(`/invoices/${b.id}/issue`, empleado, { method: "POST", body: {} }));
  const { enTx } = await import("./shared/db.ts");
  const { abrirImpago } = await import("./modules/impagos/service.ts");
  await enTx((c) => abrirImpago(c, { empresaId: EMPRESA, userId: "", nombre: "Sistema" }, fac.id, "Recibo devuelto"));
  const caso = (await ok(api("/dunning?status=open", admin))).find((d: any) => d.invoiceId === fac.id);
  return { ...s, fac, caso };
}
const motor = async (dias: number) => (await import("./modules/impagos/service.ts")).ejecutarImpagos(dentroDe(dias));
const plantillas = async (invoiceId: string) => (await db.query(`SELECT template FROM self_storage_notifications WHERE invoice_id = $1 ORDER BY created_at, template`, [invoiceId])).rows.map((r) => r.template);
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

describe.skipIf(!RUN)("Self Storage · flujo de deuda", () => {
  beforeEach(async () => {
    await limpiar();
    correos.length = 0;
    centro = await ok(api("/centers", admin, { method: "POST", body: { code: "REUS", name: "Reus", city: "Reus" } }), 201);
    zona = await ok(api(`/centers/${centro.id}/zones`, admin, { method: "POST", body: { code: "Z1", name: "Zona 1" } }), 201);
    await ok(api("/settings/billing.issuer", admin, { method: "PUT", body: { value: { name: "Trasteros Prueba SL", taxId: "B12345674", address: "Av. Principal 1, Reus", email: "hola@trasteros.test" } } }));
  });

  it("1 · el flujo día a día; resolver y reclamar quedan como tareas, nada se cierra solo", async () => {
    const { k, u, fac, caso } = await conImpago();
    expect(caso).toMatchObject({ daysOpen: 0, openTasks: 0, contractStage: "in_arrears" });
    expect(await motor(0)).toEqual({ avisos: 0, suspensiones: 0, tareas: 0 });

    // Día 1: aviso de impago.
    expect(await motor(1)).toEqual({ avisos: 1, suspensiones: 0, tareas: 0 });
    // Día 5: recordatorio. El acceso sigue abierto.
    expect(await motor(5)).toEqual({ avisos: 1, suspensiones: 0, tareas: 0 });
    expect((await ok(api(`/contracts/${k.id}`, admin))).status).toBe("active");
    // Día 10: requerimiento de pago y bloqueo automático del acceso.
    expect(await motor(10)).toEqual({ avisos: 1, suspensiones: 1, tareas: 0 });
    let d = await ok(api(`/contracts/${k.id}`, admin));
    expect(d).toMatchObject({ status: "suspended", stage: "in_arrears" });
    expect(d.blocks.filter((b: any) => !b.liftedAt).map((b: any) => b.reason)).toEqual(["payment"]);
    // Día 20: aviso formal.
    expect(await motor(19)).toEqual({ avisos: 0, suspensiones: 0, tareas: 0 });
    expect(await motor(20)).toEqual({ avisos: 1, suspensiones: 0, tareas: 0 });
    expect(await plantillas(fac.id)).toEqual(expect.arrayContaining(["payment.failed", "dunning.first_notice", "dunning.second_notice", "dunning.payment_demand", "dunning.suspended", "dunning.formal_notice"]));

    // Día 30: NO se resuelve nada; nace una tarea para una persona.
    expect(await motor(30)).toEqual({ avisos: 0, suspensiones: 0, tareas: 1 });
    let t = await ok(api("/tasks?status=open", admin));
    expect(t.open).toBe(1);
    expect(t.items[0]).toMatchObject({ kind: "dunning_resolution_review", status: "open", contractId: k.id, invoiceId: fac.id, dunningCaseId: caso.id, unitCode: u.code, contractStage: "in_arrears" });
    expect(t.items[0].description).toContain("El sistema no resuelve nada por su cuenta");
    // Día 45: valoración de reclamación legal, otra tarea.
    expect(await motor(45)).toEqual({ avisos: 0, suspensiones: 0, tareas: 1 });
    t = await ok(api("/tasks?status=open", admin));
    expect(t.items.map((x: any) => x.kind)).toEqual(["dunning_resolution_review", "dunning_legal_review"]);
    // El personal recibe el aviso de cada tarea.
    const { rows: internos } = await db.query(`SELECT recipient FROM self_storage_notifications WHERE empresa_id = $1 AND template = 'staff.task_created'`, [EMPRESA]);
    expect(internos.map((r) => r.recipient)).toEqual(["hola@trasteros.test", "hola@trasteros.test"]);

    // Reentrante: pasar de nuevo (o un año después) no repite nada.
    expect(await motor(45)).toEqual({ avisos: 0, suspensiones: 0, tareas: 0 });
    expect(await motor(400)).toEqual({ avisos: 0, suspensiones: 0, tareas: 0 });
    // Y el contrato sigue ahí: bloqueado, con el trastero ocupado, sin resolver.
    d = await ok(api(`/contracts/${k.id}`, admin));
    expect(d).toMatchObject({ status: "suspended", stage: "in_arrears", terminationKind: null });
    expect((await ok(api(`/units/${u.id}`, admin))).status).toBe("occupied");
    const casoFinal = (await ok(api("/dunning?status=open", admin)))[0];
    expect(casoFinal).toMatchObject({ openTasks: 2 });
    for (const campo of ["firstNoticeAt", "secondNoticeAt", "demandNoticeAt", "suspendedAt", "formalNoticeAt", "resolutionReviewAt", "legalReviewAt"]) {
      expect(casoFinal[campo], campo).toBeTruthy();
    }
  });

  it("2 · tareas: las de revisión, sólo administración y diciendo qué se decide; al cobrar, las demás ya no proceden", async () => {
    const { k, fac } = await conImpago();
    await motor(45);
    const { items } = await ok(api("/tasks?status=open", admin));
    const [resolucion, legal] = items;
    // Mostrador las ve, pero no las cierra.
    expect((await ok(api("/tasks?status=open", empleado))).open).toBe(2);
    expect((await api(`/tasks/${resolucion.id}/close`, empleado, { method: "POST", body: { outcome: "done", notes: "Hablado con el cliente" } })).status).toBe(403);
    expect((await api("/tasks", mant)).status).toBe(403);
    expect((await api(`/tasks/${resolucion.id}/close`, adminOtra, { method: "POST", body: { outcome: "done", notes: "Hablado con el cliente" } })).status).toBe(404);
    expect((await ok(api("/tasks", adminOtra))).items).toEqual([]);
    // No se cierra en blanco.
    expect((await api(`/tasks/${resolucion.id}/close`, admin, { method: "POST", body: { outcome: "done", notes: "" } })).status).toBe(422);
    expect((await api(`/tasks/${resolucion.id}/close`, admin, { method: "POST", body: { outcome: "inventado", notes: "Lo que sea" } })).status).toBe(422);

    const cerrada = await ok(api(`/tasks/${resolucion.id}/close`, admin, { method: "POST", body: { outcome: "dismissed", notes: "Acordado un plan de pagos; no se resuelve" } }));
    expect(cerrada).toMatchObject({ status: "dismissed", closedByName: "Admin", notes: "Acordado un plan de pagos; no se resuelve" });
    expect((await api(`/tasks/${resolucion.id}/close`, admin, { method: "POST", body: { outcome: "done", notes: "Otra vez" } })).body.code).toBe("TAREA_CERRADA");
    // Cerrar una tarea no toca el contrato.
    expect(await situacion(k.id)).toBe("in_arrears");

    // El cliente paga: el impago se cierra, el acceso vuelve y la tarea pendiente ya no procede.
    await pagar(fac.id);
    expect(await ok(api("/dunning?status=open", admin))).toEqual([]);
    expect((await ok(api(`/contracts/${k.id}`, admin)))).toMatchObject({ status: "active", stage: "active" });
    const todas = await ok(api("/tasks?status=closed", admin));
    expect(todas.open).toBe(0);
    expect(todas.items.find((x: any) => x.id === legal.id)).toMatchObject({ status: "obsolete", notes: "Deuda cobrada", closedByName: "Sistema" });
    expect(todas.items.find((x: any) => x.id === resolucion.id).status).toBe("dismissed");
  });

  it("3 · historial de comunicaciones: lo que mandó el sistema y lo que apunta el personal", async () => {
    const { caso } = await conImpago();
    await motor(10);
    let h = await ok(api(`/dunning/${caso.id}/communications`, empleado));
    expect(h.map((x: any) => x.template)).toEqual(expect.arrayContaining(["payment.failed", "dunning.first_notice", "dunning.second_notice", "dunning.payment_demand", "dunning.suspended"]));
    expect(h.every((x: any) => x.kind === "automatic" && x.channel === "email" && x.recipient === "ana@example.com" && x.body)).toBe(true);
    // Aunque el motor se ponga al día de golpe, se leen en el orden del flujo.
    expect(h.map((x: any) => x.template).filter((t: string) => t.startsWith("dunning.") || t === "payment.failed")).toEqual(["payment.failed", "dunning.first_notice", "dunning.second_notice", "dunning.payment_demand", "dunning.suspended"]);
    // Los avisos internos al personal no son comunicaciones con el cliente.
    expect(h.some((x: any) => String(x.template).startsWith("staff."))).toBe(false);

    expect((await api(`/dunning/${caso.id}/communications`, empleado, { method: "POST", body: { channel: "phone", summary: "" } })).status).toBe(422);
    expect((await api(`/dunning/${caso.id}/communications`, empleado, { method: "POST", body: { channel: "paloma", summary: "Mensaje enviado" } })).status).toBe(422);
    const futuro = new Date(Date.now() + 3 * 86_400_000).toISOString();
    expect((await api(`/dunning/${caso.id}/communications`, empleado, { method: "POST", body: { channel: "phone", summary: "Llamada de mañana", occurredAt: futuro } })).body.code).toBe("FECHA_FUTURA");
    const m = await ok(api(`/dunning/${caso.id}/communications`, empleado, { method: "POST", body: { channel: "phone", direction: "inbound", summary: "Llama el cliente: pagará el viernes por transferencia" } }), 201);
    await ok(api(`/dunning/${caso.id}/communications`, admin, { method: "POST", body: { channel: "registered_letter", summary: "Burofax con el requerimiento de pago" } }), 201);
    h = await ok(api(`/dunning/${caso.id}/communications`, empleado));
    const manuales = h.filter((x: any) => x.kind === "manual");
    expect(manuales.map((x: any) => [x.channel, x.direction, x.by])).toEqual([
      ["phone", "inbound", "Empleado"],
      ["registered_letter", "outbound", "Admin"],
    ]);
    // Otra empresa y permisos.
    expect((await api(`/dunning/${caso.id}/communications`, adminOtra)).status).toBe(404);
    expect((await api(`/dunning/${caso.id}/communications`, adminOtra, { method: "POST", body: { channel: "phone", summary: "No debería entrar" } })).status).toBe(404);
    expect((await api(`/dunning/${caso.id}/communications`, mant)).status).toBe(403);
    // Sólo se añade.
    const cambio = await db.query(`UPDATE self_storage_communications SET summary = 'otra cosa' WHERE id = $1`, [m.id]).catch((x) => x);
    expect(cambio.code).toBe("42501");
    const borrado = await db.query(`DELETE FROM self_storage_communications WHERE id = $1`, [m.id]).catch((x) => x);
    expect(borrado.code).toBe("42501");
  });

  it("4 · plazos configurables y en orden; un valor guardado antes del flujo completo no para el motor", async () => {
    // Al guardar, en orden.
    const mal = await api("/settings/dunning.policy", admin, { method: "PUT", body: { value: { firstNoticeDays: 1, secondNoticeDays: 5, suspendDays: 10, demandDays: 10, formalNoticeDays: 40, resolutionReviewDays: 30, legalReviewDays: 45 } } });
    expect(mal.status).toBe(422);
    await ok(api("/settings/dunning.policy", admin, { method: "PUT", body: { value: { firstNoticeDays: 2, secondNoticeDays: 4, suspendDays: 6, demandDays: 6, formalNoticeDays: 8, resolutionReviewDays: 12, legalReviewDays: 15 } } }));
    const a = await conImpago();
    expect(await motor(1)).toEqual({ avisos: 0, suspensiones: 0, tareas: 0 });
    expect(await motor(2)).toEqual({ avisos: 1, suspensiones: 0, tareas: 0 });
    expect(await motor(6)).toEqual({ avisos: 2, suspensiones: 1, tareas: 0 });
    expect(await motor(15)).toEqual({ avisos: 1, suspensiones: 0, tareas: 2 });
    await pagar(a.fac.id);

    // Un valor antiguo (sólo tres campos) guardado directamente en la base: lo que falta, por defecto.
    await db.query(`UPDATE self_storage_settings SET value = $2::jsonb WHERE empresa_id = $1 AND key = 'dunning.policy'`, [EMPRESA, JSON.stringify({ firstNoticeDays: 3, secondNoticeDays: 15, suspendDays: 20 })]);
    const leido = await ok(api("/settings", admin));
    expect(leido["dunning.policy"].value).toMatchObject({ firstNoticeDays: 3, secondNoticeDays: 15, suspendDays: 20, demandDays: 10, legalReviewDays: 45 });
    await conImpago("otro@example.com");
    // El requerimiento (10 por defecto) no puede ir antes del recordatorio (15): el motor lo ordena y sigue.
    expect(await motor(10)).toEqual({ avisos: 1, suspensiones: 0, tareas: 0 });
    expect(await motor(15)).toEqual({ avisos: 2, suspensiones: 0, tareas: 0 });
    expect(await motor(45)).toEqual({ avisos: 1, suspensiones: 1, tareas: 2 });
  });

  it("5 · factura suelta: sin contrato que resolver; y la devolución pendiente también es una tarea", async () => {
    // Factura sin contrato.
    const cl = await ok(api("/customers", admin, { method: "POST", body: { customerType: "individual", firstName: "Bea", lastName: "Suelta", taxId: "55555555K", phone: "600112244", email: "bea@example.com", address: "Calle 2", city: "Reus", postalCode: "43201" } }), 201);
    const conceptos = await ok(api("/billing-items", admin));
    const b = await ok(api("/invoices", empleado, { method: "POST", body: { customerId: cl.id, lines: [{ billingItemId: conceptos.find((c: any) => c.code === "LOCK").id, quantity: 1, unitPrice: 10 }] } }), 201);
    const fac = await ok(api(`/invoices/${b.id}/issue`, empleado, { method: "POST", body: {} }));
    const { enTx } = await import("./shared/db.ts");
    const { abrirImpago } = await import("./modules/impagos/service.ts");
    await enTx((c) => abrirImpago(c, { empresaId: EMPRESA, userId: "", nombre: "Sistema" }, fac.id, "Vencida sin cobrar"));
    expect(await motor(45)).toEqual({ avisos: 4, suspensiones: 1, tareas: 1 });
    let t = await ok(api("/tasks?status=open", admin));
    expect(t.items.map((x: any) => [x.kind, x.contractId])).toEqual([["dunning_legal_review", null]]);
    await pagar(fac.id);

    // Baja vencida sin devolución → tarea para el mostrador (que sí puede cerrarla).
    const { k } = await contratoActivo();
    await ok(api(`/contracts/${k.id}/cancellation`, admin, { method: "POST", body: { desiredEndDate: hoy(), waiveNotice: true, waiverReason: "Entrega hoy" } }), 201);
    const { marcarPendientesDeDevolucion } = await import("./modules/bajas/service.ts");
    await marcarPendientesDeDevolucion(masDias(1));
    t = await ok(api(`/tasks?status=open&contractId=${k.id}`, empleado));
    expect(t.items).toHaveLength(1);
    expect(t.items[0]).toMatchObject({ kind: "unit_return_pending", contractStage: "pending_return" });
    // Un solo aviso al personal por esto (el de la devolución), no dos.
    const { rows } = await db.query(`SELECT template FROM self_storage_notifications WHERE contract_id = $1 AND template LIKE 'staff.%'`, [k.id]);
    expect(rows.map((r) => r.template)).toEqual(["staff.return_pending"]);
    // Al confirmar la devolución, la tarea se cierra sola.
    await ok(api(`/contracts/${k.id}/confirm-return`, empleado, { method: "POST", body: {} }));
    const cerradas = await ok(api(`/tasks?status=closed&contractId=${k.id}`, empleado));
    expect(cerradas.items[0]).toMatchObject({ status: "obsolete", notes: "Contrato finalizado" });
  });
});
