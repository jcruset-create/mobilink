/**
 * Self Storage · plantillas de contrato versionadas y condiciones comerciales,
 * por HTTP y contra PostgreSQL de verdad.
 *
 *   1  ciclo de una plantilla: borrador → publicada (inmutable) → archivada
 *   2  el contrato usa la plantilla que rige ese día; ⚑ los firmados no cambian
 *   3  la del centro gana a la de la empresa; sin plantillas, el texto de siempre
 *   4  comparar, vista previa y permisos
 *   5  fianza por defecto: una mensualidad de renta SIN IVA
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

const EMPRESA = "00000000-0000-4000-a000-0000009900a1";
const OTRA = "00000000-0000-4000-a000-0000009900b1";
const admin = { usuario: "00000000-0000-4000-a000-000000990001", empresa: EMPRESA, nombre: "Admin" };
const empleado = { usuario: "00000000-0000-4000-a000-000000990002", empresa: EMPRESA, nombre: "Empleado" };
const adminOtra = { usuario: "00000000-0000-4000-a000-000000990003", empresa: OTRA, nombre: "Admin otra" };

type Quien = { usuario: string; empresa: string; nombre: string };
type Respuesta = { status: number; body: any; texto?: string; tipo?: string | null };

function api(ruta: string, quien: Quien, init?: { method?: string; body?: unknown }): Promise<Respuesta> {
  return fetch(`${base}/api/self-storage/admin${ruta}`, {
    method: init?.method ?? "GET",
    headers: { "x-test-user": quien.usuario, "x-test-empresa": quien.empresa, "x-test-nombre": quien.nombre, "Content-Type": "application/json" },
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  }).then(async (r) => {
    const tipo = r.headers.get("content-type");
    if (tipo?.includes("application/pdf")) return { status: r.status, body: null, tipo, texto: Buffer.from(await r.arrayBuffer()).toString("latin1") };
    return { status: r.status, body: await r.json().catch(() => ({})), tipo };
  });
}
async function ok(p: Promise<Respuesta>, estado = 200) {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(estado);
  return r.body;
}

const hoy = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
const dentroDe = (dias: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date(Date.now() + dias * 86_400_000));

let centro: any, centro2: any, zona: any, zona2: any;
async function trastero(code: string, extra: Record<string, unknown> = {}, z = zona, c = centro) {
  return ok(api("/units", admin, { method: "POST", body: { centerId: c.id, zoneId: z.id, code, widthCm: 150, lengthCm: 200, heightCm: 250, monthlyPriceGross: 121, ...extra } }), 201);
}
async function cliente(taxId: string) {
  return ok(
    api("/customers", admin, { method: "POST", body: { customerType: "individual", firstName: "Ana", lastName: taxId, taxId, phone: "600112233", email: `${taxId}@example.com`, address: "Calle Mayor 1", city: "Reus", postalCode: "43201" } }),
    201
  );
}
/** Crea y emite un contrato (genera el documento con la plantilla que rija hoy). */
async function emitido(customerId: string, unitId: string, extra: Record<string, unknown> = {}) {
  const k = await ok(api("/contracts", empleado, { method: "POST", body: { customerId, unitId, startDate: hoy(), billingDay: 1, paymentMethod: "bank_transfer", ...extra } }), 201);
  await ok(api(`/contracts/${k.id}/issue`, empleado, { method: "POST", body: {} }));
  return k;
}
async function documentos(contractId: string) {
  const { rows } = await db.query(
    `SELECT d.id, d.status, d.terms_version, d.template_id, d.snapshot->>'termsText' AS texto FROM self_storage_contract_documents d WHERE d.contract_id = $1 ORDER BY d.version`,
    [contractId]
  );
  return rows;
}

async function limpiar() {
  for (const [t, trg] of [
    ["self_storage_audit_logs", "self_storage_audit_logs_immutable"],
    ["self_storage_contract_documents", "self_storage_contract_documents_guard"],
    ["self_storage_invoices", "self_storage_invoices_guard"],
    ["self_storage_invoice_items", "self_storage_invoice_items_guard"],
    ["self_storage_contract_templates", "self_storage_contract_templates_guard"],
  ]) {
    await db.query(`ALTER TABLE ${t} DISABLE TRIGGER ${trg}`);
  }
  for (const e of [EMPRESA, OTRA]) {
    for (const sql of [
      `DELETE FROM self_storage_audit_logs WHERE empresa_id = $1`,
      `DELETE FROM self_storage_notifications WHERE empresa_id = $1`,
      `DELETE FROM self_storage_payments WHERE empresa_id = $1`,
      `DELETE FROM self_storage_invoices WHERE empresa_id = $1 AND kind = 'rectifying'`,
      `DELETE FROM self_storage_invoices WHERE empresa_id = $1`,
      `DELETE FROM self_storage_contract_documents WHERE empresa_id = $1`,
      `DELETE FROM self_storage_contract_items WHERE empresa_id = $1`,
      `DELETE FROM self_storage_contracts WHERE empresa_id = $1`,
      `DELETE FROM self_storage_contract_templates WHERE empresa_id = $1`,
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
    ["self_storage_contract_templates", "self_storage_contract_templates_guard"],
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
    [adminOtra.usuario, "admin"],
  ]) {
    await db.query(`INSERT INTO app_usuario_modulos (user_id, modulo, rol) VALUES ($1,'self-storage',$2) ON CONFLICT (user_id, modulo) DO UPDATE SET rol = EXCLUDED.rol`, [u, rol]);
  }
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
  await new Promise<void>((r) => servidor?.close(() => r()));
  await db?.end().catch(() => {});
});

describe.skipIf(!RUN)("Self Storage · plantillas de contrato", () => {
  beforeEach(async () => {
    await limpiar();
    centro = await ok(api("/centers", admin, { method: "POST", body: { code: "REUS", name: "Reus", address: "Av. Salou 1", city: "Reus" } }), 201);
    centro2 = await ok(api("/centers", admin, { method: "POST", body: { code: "TGN", name: "Tarragona" } }), 201);
    zona = await ok(api(`/centers/${centro.id}/zones`, admin, { method: "POST", body: { code: "Z1", name: "Zona 1" } }), 201);
    zona2 = await ok(api(`/centers/${centro2.id}/zones`, admin, { method: "POST", body: { code: "Z1", name: "Zona 1" } }), 201);
    await ok(api("/settings/billing.issuer", admin, { method: "PUT", body: { value: { name: "Trasteros Prueba SL", taxId: "B12345674", address: "Av. Principal 1, 43201 Reus", email: "hola@trasteros.test", phone: "977000000" } } }));
  });

  it("1 · borrador → publicada (inmutable, también para la base) → archivada", async () => {
    const p = await ok(api("/contract-templates", admin, { method: "POST", body: { versionLabel: "v2", body: "CLÁUSULA 1. {{empresa}} alquila.\nCLÁUSULA 2. Avisos a {{email}}." } }), 201);
    expect(p).toMatchObject({ status: "draft", versionLabel: "v2", unknownFields: [] });
    await ok(api(`/contract-templates/${p.id}`, admin, { method: "PATCH", body: { body: "CLÁUSULA 1. {{empresa}} alquila.\nCLÁUSULA 2. Avisos a {{emial}}." } }));

    // No se publica con un campo mal escrito, ni con efecto retroactivo.
    expect((await api(`/contract-templates/${p.id}/publish`, admin, { method: "POST", body: { effectiveFrom: hoy() } })).body.code).toBe("CAMPOS_DESCONOCIDOS");
    await ok(api(`/contract-templates/${p.id}`, admin, { method: "PATCH", body: { body: "CLÁUSULA 1. {{empresa}} alquila.\nCLÁUSULA 2. Avisos a {{email}}." } }));
    expect((await api(`/contract-templates/${p.id}/publish`, admin, { method: "POST", body: { effectiveFrom: dentroDe(-1) } })).body.code).toBe("VIGOR_RETROACTIVO");

    const pub = await ok(api(`/contract-templates/${p.id}/publish`, admin, { method: "POST", body: { effectiveFrom: hoy() } }));
    expect(pub).toMatchObject({ status: "published", effectiveFrom: hoy() });
    expect(pub.bodySha256).toMatch(/^[0-9a-f]{64}$/);

    // Ya no se edita ni se borra; tampoco tocando la base directamente.
    expect((await api(`/contract-templates/${p.id}`, admin, { method: "PATCH", body: { body: "otra cosa" } })).body.code).toBe("PLANTILLA_NO_EDITABLE");
    expect((await api(`/contract-templates/${p.id}`, admin, { method: "DELETE" })).body.code).toBe("PLANTILLA_NO_BORRABLE");
    await expect(db.query(`UPDATE self_storage_contract_templates SET body = 'x' WHERE id = $1`, [p.id])).rejects.toMatchObject({ constraint: "self_storage_contract_templates_inmutable" });
    await expect(db.query(`DELETE FROM self_storage_contract_templates WHERE id = $1`, [p.id])).rejects.toMatchObject({ constraint: "self_storage_contract_templates_inmutable" });

    const arch = await ok(api(`/contract-templates/${p.id}/archive`, admin, { method: "POST" }));
    expect(arch.status).toBe("archived");
    await expect(db.query(`UPDATE self_storage_contract_templates SET status = 'published' WHERE id = $1`, [p.id])).rejects.toMatchObject({ constraint: "self_storage_contract_templates_inmutable" });

    const acciones = (await db.query(`SELECT action FROM self_storage_audit_logs WHERE empresa_id = $1 AND entity_type = 'contract_template'`, [EMPRESA])).rows.map((r) => r.action);
    expect(acciones).toEqual(expect.arrayContaining(["contract_template.created", "contract_template.updated", "contract_template.published", "contract_template.archived"]));
  });

  it("2 · el contrato usa la plantilla que rige hoy; ⚑ una versión nueva no cambia los ya emitidos", async () => {
    const cl = await cliente("12345678Z");
    const u1 = await trastero("1");
    const u2 = await trastero("2");

    // Sin plantillas: el texto de la configuración (lo de antes).
    const k0 = await emitido(cl.id, u1.id);
    const [d0] = await documentos(k0.id);
    expect(d0).toMatchObject({ terms_version: "v1", template_id: null });

    const v2 = await ok(api("/contract-templates", admin, { method: "POST", body: { versionLabel: "v2", body: "Versión DOS de {{empresa}}." } }), 201);
    await ok(api(`/contract-templates/${v2.id}/publish`, admin, { method: "POST", body: { effectiveFrom: hoy() } }));
    // Una v3 programada para el futuro todavía no rige.
    const v3 = await ok(api("/contract-templates", admin, { method: "POST", body: { versionLabel: "v3", copyFrom: v2.id } }), 201);
    expect(v3.body).toBe("Versión DOS de {{empresa}}.");
    await ok(api(`/contract-templates/${v3.id}`, admin, { method: "PATCH", body: { body: "Versión TRES." } }));
    await ok(api(`/contract-templates/${v3.id}/publish`, admin, { method: "POST", body: { effectiveFrom: dentroDe(10) } }));

    const k2 = await emitido(cl.id, u2.id);
    const [d2] = await documentos(k2.id);
    expect(d2).toMatchObject({ terms_version: "v2", template_id: v2.id, texto: "Versión DOS de Trasteros Prueba SL." });

    // Lo emitido antes sigue con su texto: nada retroactivo.
    expect((await documentos(k0.id))[0].texto).toBe(d0.texto);
    const lista = await ok(api("/contract-templates", admin));
    expect(lista.vigenteEmpresa).toBe(v2.id);
    expect(lista.items.find((x: any) => x.id === v2.id).documentos).toBe(1);
  });

  it("3 · la plantilla del centro gana a la de la empresa en ese centro", async () => {
    const cl = await cliente("87654321X");
    const e = await ok(api("/contract-templates", admin, { method: "POST", body: { versionLabel: "v2", body: "De la empresa." } }), 201);
    await ok(api(`/contract-templates/${e.id}/publish`, admin, { method: "POST", body: { effectiveFrom: hoy() } }));
    const c = await ok(api("/contract-templates", admin, { method: "POST", body: { versionLabel: "reus-1", centerId: centro.id, body: "Del centro de {{centro}}." } }), 201);
    await ok(api(`/contract-templates/${c.id}/publish`, admin, { method: "POST", body: { effectiveFrom: hoy() } }));

    const kReus = await emitido(cl.id, (await trastero("R1")).id);
    const kTgn = await emitido(cl.id, (await trastero("T1", {}, zona2, centro2)).id);
    expect((await documentos(kReus.id))[0]).toMatchObject({ template_id: c.id, texto: "Del centro de Reus." });
    expect((await documentos(kTgn.id))[0]).toMatchObject({ template_id: e.id, texto: "De la empresa." });

    // Dos publicadas del mismo ámbito no pueden entrar en vigor el mismo día.
    const otra = await ok(api("/contract-templates", admin, { method: "POST", body: { versionLabel: "v2b", body: "Otra." } }), 201);
    expect((await api(`/contract-templates/${otra.id}/publish`, admin, { method: "POST", body: { effectiveFrom: hoy() } })).status).toBe(409);
  });

  it("4 · comparar, vista previa y permisos", async () => {
    const a = await ok(api("/contract-templates", admin, { method: "POST", body: { versionLabel: "a", body: "Uno\nDos\nTres" } }), 201);
    const b = await ok(api("/contract-templates", admin, { method: "POST", body: { versionLabel: "b", body: "Uno\nDOS\nTres" } }), 201);
    const diff = await ok(api(`/contract-templates/compare?from=${a.id}&to=${b.id}`, admin));
    expect(diff.lines).toEqual([
      { tipo: "igual", texto: "Uno" },
      { tipo: "quitada", texto: "Dos" },
      { tipo: "nueva", texto: "DOS" },
      { tipo: "igual", texto: "Tres" },
    ]);

    const pdf = await api(`/contract-templates/${a.id}/preview.pdf`, admin);
    expect(pdf.status).toBe(200);
    expect(pdf.tipo).toContain("application/pdf");
    expect(pdf.texto!.startsWith("%PDF")).toBe(true);
    // La vista previa no crea ningún contrato.
    expect((await db.query(`SELECT count(*)::int AS n FROM self_storage_contracts WHERE empresa_id = $1`, [EMPRESA])).rows[0].n).toBe(0);

    expect((await api("/contract-templates", empleado)).status).toBe(403);
    expect((await api(`/contract-templates/${a.id}`, adminOtra)).status).toBe(404);
    expect((await api(`/contract-templates/${a.id}/preview.pdf`, adminOtra)).status).toBe(404);
    expect((await api("/contract-templates", admin, { method: "POST", body: { versionLabel: "c", centerId: "00000000-0000-4000-a000-000000000000" } })).status).toBe(404);
  });

  it("6 · contrato modelo: se carga como BORRADOR, con la cláusula de fianza y los datos de la empresa", async () => {
    const m = await ok(api("/contract-templates", admin, { method: "POST", body: { versionLabel: "v2", fromModel: true } }), 201);
    expect(m.status).toBe("draft");
    expect(m.unknownFields).toEqual([]);
    expect(m.body).toContain("CLÁUSULA 4. FIANZA Y GARANTÍAS");
    expect(m.body).toContain("una cantidad equivalente a una mensualidad de la renta ordinaria contratada, sin IVA");
    expect(m.body).toMatch(/CLÁUSULA 14\. PROTECCIÓN DE DATOS/);
    expect(m.body).not.toMatch(/necesito|trastero, s\.l/i);
    // Ya relleno al previsualizar o al generar: con los datos del emisor de ESTA empresa.
    await ok(api(`/contract-templates/${m.id}/publish`, admin, { method: "POST", body: { effectiveFrom: hoy() } }));
    const k = await emitido((await cliente("22222222J")).id, (await trastero("M1")).id);
    const [d] = await documentos(k.id);
    expect(d.texto).toContain("titularidad de Trasteros Prueba SL, con NIF B12345674");
    expect(d.texto).not.toMatch(/\{\{|\[falta:/);
  });

  it("5 · fianza por defecto: una mensualidad de renta SIN IVA, salvo la del trastero o la indicada", async () => {
    const cl = await cliente("11111111H");
    const sinFianza = await trastero("F1", { monthlyPriceGross: 121 }); // base 100 €
    const conFianza = await trastero("F2", { monthlyPriceGross: 121, depositAmount: 50 });
    const k1 = await ok(api("/contracts", empleado, { method: "POST", body: { customerId: cl.id, unitId: sinFianza.id, startDate: hoy(), paymentMethod: "bank_transfer" } }), 201);
    expect(k1).toMatchObject({ monthlyPrice: 100, monthlyPriceGross: 121, depositAmount: 100 });
    const k2 = await ok(api("/contracts", empleado, { method: "POST", body: { customerId: cl.id, unitId: conFianza.id, startDate: hoy(), paymentMethod: "bank_transfer" } }), 201);
    expect(k2.depositAmount).toBe(50);

    // Dos mensualidades si la empresa lo configura; y la indicada a mano manda.
    const cond = (await ok(api("/settings", admin)))["contracts.commercial_terms"].value;
    expect(cond).toMatchObject({ noticeDays: 7, depositMonths: 1, depositRefundDays: 30, priceIncreaseNoticeDays: 30, minDurationMonths: 1, autoRenewal: true });
    await ok(api("/settings/contracts.commercial_terms", admin, { method: "PUT", body: { value: { ...cond, depositMonths: 2 } } }));
    const u3 = await trastero("F3", { monthlyPriceGross: 121 });
    expect((await ok(api("/contracts", empleado, { method: "POST", body: { customerId: cl.id, unitId: u3.id, startDate: hoy(), paymentMethod: "bank_transfer" } }), 201)).depositAmount).toBe(200);
    const u4 = await trastero("F4", { monthlyPriceGross: 121 });
    expect((await ok(api("/contracts", empleado, { method: "POST", body: { customerId: cl.id, unitId: u4.id, startDate: hoy(), paymentMethod: "bank_transfer", depositAmount: 0 } }), 201)).depositAmount).toBe(0);
    expect((await api("/settings/contracts.commercial_terms", admin, { method: "PUT", body: { value: { ...cond, noticeDays: -1 } } })).status).toBe(422);
  });
});
