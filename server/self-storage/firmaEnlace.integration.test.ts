/**
 * Self Storage · firma del contrato por enlace seguro, por HTTP y contra
 * PostgreSQL de verdad. El correo se sustituye por uno en memoria: de ahí se
 * leen el enlace y el código, como haría el cliente.
 *
 *   1  recorrido completo: pedir la firma → abrir → código → firmar →
 *      evidencias, consentimientos (sin marcar = no) y copia firmada
 *   2  el enlace es de un solo uso; anulado y caducado no firman
 *   3  código: obligatorio, caduca, y con límites de envíos y de fallos
 *   4  tokens inventados, otra empresa y permisos
 *   5  el historial de consentimientos no se puede modificar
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

const EMPRESA = "00000000-0000-4000-a000-0000009a00a1";
const OTRA = "00000000-0000-4000-a000-0000009a00b1";
const admin = { usuario: "00000000-0000-4000-a000-0000009a0001", empresa: EMPRESA, nombre: "Admin" };
const empleado = { usuario: "00000000-0000-4000-a000-0000009a0002", empresa: EMPRESA, nombre: "Empleado" };
const mant = { usuario: "00000000-0000-4000-a000-0000009a0003", empresa: EMPRESA, nombre: "Mantenimiento" };
const adminOtra = { usuario: "00000000-0000-4000-a000-0000009a0004", empresa: OTRA, nombre: "Admin otra" };

type Quien = { usuario: string; empresa: string; nombre: string };
type Respuesta = { status: number; body: any; tipo?: string | null };

function api(ruta: string, quien: Quien, init?: { method?: string; body?: unknown }): Promise<Respuesta> {
  return fetch(`${base}/api/self-storage/admin${ruta}`, {
    method: init?.method ?? "GET",
    headers: { "x-test-user": quien.usuario, "x-test-empresa": quien.empresa, "x-test-nombre": quien.nombre, "Content-Type": "application/json" },
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
}
/** Como el cliente: sin sesión, sólo con el enlace. */
function enlace(ruta: string, init?: { method?: string; body?: unknown }): Promise<Respuesta> {
  return fetch(`${base}/api/self-storage/sign/${ruta}`, {
    method: init?.method ?? "GET",
    headers: { "Content-Type": "application/json", "User-Agent": "Navegador de prueba" },
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  }).then(async (r) => {
    const tipo = r.headers.get("content-type");
    return { status: r.status, tipo, body: tipo?.includes("application/pdf") ? Buffer.from(await r.arrayBuffer()) : await r.json().catch(() => ({})) };
  });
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
const tokenDe = (c: Correo) => /\/trasteros\/firmar\/([A-Za-z0-9_-]{43})/.exec(c.texto)![1];
const codigoDe = (c: Correo) => /(\d{6})/.exec(c.texto)![1];
const ultimo = () => correos.at(-1)!;

const hoy = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
let centro: any, zona: any;
let n = 0;
async function contratoEmitido(email = "ana@example.com") {
  const u = await ok(api("/units", admin, { method: "POST", body: { centerId: centro.id, zoneId: zona.id, code: `U${++n}`, widthCm: 150, lengthCm: 200, heightCm: 250, monthlyPriceGross: 121 } }), 201);
  const cl = await ok(
    api("/customers", admin, { method: "POST", body: { customerType: "individual", firstName: "Ana", lastName: `Prueba${n}`, taxId: ["12345678Z", "87654321X", "11111111H", "22222222J", "33333333P", "44444444A"][n % 6], phone: "600112233", email, address: "Calle Mayor 1", city: "Reus", postalCode: "43201" } }),
    201
  );
  const k = await ok(api("/contracts", empleado, { method: "POST", body: { customerId: cl.id, unitId: u.id, startDate: hoy(), billingDay: 1, paymentMethod: "bank_transfer" } }), 201);
  await ok(api(`/contracts/${k.id}/issue`, empleado, { method: "POST", body: {} }));
  return { k, cl };
}
const firmaValida = (code: string, consents = { informative: false, commercial: false }) => ({ signerName: "Ana Prueba", code, accepted: true, consents });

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

describe.skipIf(!RUN)("Self Storage · firma por enlace", () => {
  beforeEach(async () => {
    await limpiar();
    correos.length = 0;
    centro = await ok(api("/centers", admin, { method: "POST", body: { code: "REUS", name: "Reus", city: "Reus" } }), 201);
    zona = await ok(api(`/centers/${centro.id}/zones`, admin, { method: "POST", body: { code: "Z1", name: "Zona 1" } }), 201);
    await ok(api("/settings/billing.issuer", admin, { method: "PUT", body: { value: { name: "Trasteros Prueba SL", taxId: "B12345674", address: "Av. Principal 1, Reus", email: "hola@trasteros.test" } } }));
  });

  it("1 · recorrido completo: enlace → código → firma, con evidencias, consentimientos y copia firmada", async () => {
    const { k, cl } = await contratoEmitido();
    const sol = await ok(api(`/contracts/${k.id}/signature-requests`, empleado, { method: "POST", body: {} }), 201);
    expect(sol).toMatchObject({ email: "ana@example.com", emailed: true });
    expect(ultimo().para).toBe("ana@example.com");
    const token = tokenDe(ultimo());
    expect(sol.url).toBe(`https://app.prueba/trasteros/firmar/${token}`);
    // Sólo el hash del token llega a la base.
    expect((await db.query(`SELECT count(*)::int AS n FROM self_storage_signature_requests WHERE token_hash = $1`, [token])).rows[0].n).toBe(0);

    const vista = await ok(enlace(token));
    expect(vista).toMatchObject({ status: "pending", contractNumber: k.contractNumber, company: "Trasteros Prueba SL", emailMasked: "a•••@example.com", monthlyGross: 121, deposit: 100 });
    const pdf = await enlace(`${token}/pdf`);
    expect(pdf.tipo).toContain("application/pdf");
    expect(pdf.body.subarray(0, 4).toString()).toBe("%PDF");

    // Sin código no se firma.
    expect((await enlace(token, { method: "POST", body: firmaValida("123456") })).body.code).toBe("SIN_CODIGO");
    expect(await ok(enlace(`${token}/code`, { method: "POST" }))).toMatchObject({ sentTo: "a•••@example.com", minutes: 10 });
    const codigo = codigoDe(ultimo());
    expect(ultimo().para).toBe("ana@example.com");
    // El código no se guarda en claro.
    expect(JSON.stringify((await db.query(`SELECT * FROM self_storage_signature_requests WHERE contract_id = $1`, [k.id])).rows)).not.toContain(codigo);
    const otro = codigo === "000000" ? "111111" : "000000";
    expect((await enlace(token, { method: "POST", body: firmaValida(otro) })).body.code).toBe("CODIGO_INCORRECTO");
    // Aceptar es obligatorio.
    expect((await enlace(token, { method: "POST", body: { ...firmaValida(codigo), accepted: false } })).status).toBe(422);

    const firmado = await ok(enlace(token, { method: "POST", body: firmaValida(codigo, { informative: true, commercial: false }) }));
    expect(firmado.status).toBe("signed");

    const contrato = await ok(api(`/contracts/${k.id}`, admin));
    expect(contrato.status).toBe("pending_payment");
    const { rows: docs } = await db.query(`SELECT status, signature_method, signature_evidence, accepted_name, accepted_by_type, sha256 FROM self_storage_contract_documents WHERE contract_id = $1`, [k.id]);
    expect(docs[0]).toMatchObject({ status: "final", signature_method: "enlace_email_codigo", accepted_name: "Ana Prueba", accepted_by_type: "customer" });
    const ev = docs[0].signature_evidence;
    expect(ev).toMatchObject({ email: "ana@example.com", acceptedTerms: true, consents: { informative: true, commercial: false }, documentSha256: docs[0].sha256, termsVersion: "v1", userAgent: "Navegador de prueba" });
    expect(ev.method).toMatch(/Firma electrónica simple/);
    expect(ev.codeVerifiedAt).toBeTruthy();
    expect(ev.signedAt).toBeTruthy();

    const consentimientos = (await db.query(`SELECT kind, granted, source FROM self_storage_customer_consents WHERE customer_id = $1 ORDER BY kind`, [cl.id])).rows;
    expect(consentimientos).toEqual([
      { kind: "commercial_communications", granted: false, source: "signature" },
      { kind: "informative_communications", granted: true, source: "signature" },
    ]);

    // Copia firmada por correo, con el PDF adjunto.
    const copia = ultimo();
    expect(copia.asunto).toMatch(/firmado/);
    expect(copia.adjuntos[0].tipo).toBe("application/pdf");
    expect(copia.adjuntos[0].contenido.subarray(0, 4).toString()).toBe("%PDF");

    // El enlace ya no firma otra vez, pero deja ver y descargar lo firmado.
    expect((await enlace(`${token}/code`, { method: "POST" })).body.code).toBe("YA_FIRMADO");
    expect((await ok(enlace(token))).status).toBe("signed");
    expect((await enlace(`${token}/pdf`)).status).toBe(200);

    const lista = await ok(api(`/contracts/${k.id}/signature-requests`, admin));
    expect(lista[0]).toMatchObject({ status: "signed", codesSent: 1, failedCodes: 1 });
    const acciones = (await db.query(`SELECT action FROM self_storage_audit_logs WHERE entity_id = $1`, [k.id])).rows.map((r) => r.action);
    expect(acciones).toEqual(
      expect.arrayContaining(["contract.signature_requested", "contract.signature_link_sent", "contract.signature_link_opened", "contract.signature_code_sent", "contract.signed", "contract.signed_copy_sent"])
    );
  });

  it("2 · un enlace nuevo anula el anterior; anulado o caducado no firma", async () => {
    const { k } = await contratoEmitido();
    await ok(api(`/contracts/${k.id}/signature-requests`, empleado, { method: "POST", body: {} }), 201);
    const viejo = tokenDe(ultimo());
    const nuevo = await ok(api(`/contracts/${k.id}/signature-requests`, empleado, { method: "POST", body: { email: "otra@example.com" } }), 201);
    expect(nuevo.email).toBe("otra@example.com");
    expect((await ok(enlace(viejo))).status).toBe("revoked");
    expect((await enlace(`${viejo}/code`, { method: "POST" })).body.code).toBe("ENLACE_ANULADO");

    const token = tokenDe(ultimo());
    await db.query(`UPDATE self_storage_signature_requests SET expires_at = now() - interval '1 minute' WHERE contract_id = $1 AND revoked_at IS NULL`, [k.id]);
    expect((await ok(enlace(token))).status).toBe("expired");
    expect((await enlace(`${token}/code`, { method: "POST" })).body.code).toBe("ENLACE_CADUCADO");

    // Anular a mano.
    const otra = await ok(api(`/contracts/${k.id}/signature-requests`, empleado, { method: "POST", body: {} }), 201);
    await ok(api(`/contracts/${k.id}/signature-requests/${otra.id}/revoke`, empleado, { method: "POST" }));
    expect((await api(`/contracts/${k.id}/signature-requests/${otra.id}/revoke`, empleado, { method: "POST" })).body.code).toBe("SOLICITUD_NO_ANULABLE");
  });

  it("3 · el código caduca y tiene límites de envíos y de fallos", async () => {
    const { k } = await contratoEmitido();
    await ok(api(`/contracts/${k.id}/signature-requests`, empleado, { method: "POST", body: {} }), 201);
    const token = tokenDe(ultimo());
    await ok(enlace(`${token}/code`, { method: "POST" }));
    const codigo = codigoDe(ultimo());
    await db.query(`UPDATE self_storage_signature_requests SET otp_expires_at = now() - interval '1 second' WHERE contract_id = $1`, [k.id]);
    expect((await enlace(token, { method: "POST", body: firmaValida(codigo) })).body.code).toBe("CODIGO_CADUCADO");

    await ok(enlace(`${token}/code`, { method: "POST" }));
    const malo = codigoDe(ultimo()) === "999999" ? "888888" : "999999";
    for (let i = 0; i < 5; i++) expect((await enlace(token, { method: "POST", body: firmaValida(malo) })).body.code).toBe("CODIGO_INCORRECTO");
    // Al quinto fallo, ni con el bueno.
    expect((await enlace(token, { method: "POST", body: firmaValida(codigoDe(ultimo())) })).body.code).toBe("DEMASIADOS_FALLOS");

    for (let i = 0; i < 3; i++) await ok(enlace(`${token}/code`, { method: "POST" }));
    expect((await enlace(`${token}/code`, { method: "POST" })).body.code).toBe("DEMASIADOS_CODIGOS");
    expect((await ok(api(`/contracts/${k.id}`, admin))).status).toBe("pending_signature");
  });

  it("4 · enlaces inventados, otra empresa y permisos", async () => {
    const { k } = await contratoEmitido();
    expect((await enlace("no-es-un-token")).status).toBe(404);
    expect((await enlace("A".repeat(43))).status).toBe(404);
    expect((await api(`/contracts/${k.id}/signature-requests`, adminOtra)).status).toBe(404);
    expect((await api(`/contracts/${k.id}/signature-requests`, adminOtra, { method: "POST", body: {} })).status).toBe(404);
    expect((await api(`/contracts/${k.id}/signature-requests`, mant, { method: "POST", body: {} })).status).toBe(403);
    // Un borrador sin emitir no se manda a firmar.
    const u = await ok(api("/units", admin, { method: "POST", body: { centerId: centro.id, zoneId: zona.id, code: "BOR", widthCm: 100, lengthCm: 100, heightCm: 250, monthlyPriceGross: 50 } }), 201);
    const cl = (await ok(api("/customers", admin)))?.items?.[0];
    const b = await ok(api("/contracts", empleado, { method: "POST", body: { customerId: cl.id, unitId: u.id, startDate: hoy(), paymentMethod: "bank_transfer" } }), 201);
    expect((await api(`/contracts/${b.id}/signature-requests`, empleado, { method: "POST", body: {} })).body.code).toBe("CONTRATO_NO_PENDIENTE_DE_FIRMA");
  });

  it("5 · el historial de consentimientos no se modifica ni se borra", async () => {
    const { k } = await contratoEmitido();
    await ok(api(`/contracts/${k.id}/signature-requests`, empleado, { method: "POST", body: {} }), 201);
    const token = tokenDe(ultimo());
    await ok(enlace(`${token}/code`, { method: "POST" }));
    await ok(enlace(token, { method: "POST", body: firmaValida(codigoDe(ultimo()), { informative: true, commercial: true }) }));
    await expect(db.query(`UPDATE self_storage_customer_consents SET granted = false WHERE empresa_id = $1`, [EMPRESA])).rejects.toThrow(/no se modifica/);
    await expect(db.query(`DELETE FROM self_storage_customer_consents WHERE empresa_id = $1`, [EMPRESA])).rejects.toThrow(/no se modifica/);
  });
});
