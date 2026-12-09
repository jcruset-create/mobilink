/**
 * Self Storage · accesos por la PASARELA del VPS, de punta a punta y contra
 * PostgreSQL de verdad:
 *
 *   app (Express) → GatewayAdapter (HTTP firmado) → mobilink-access-server
 *   (en el mismo proceso) → HTTPS con certificado fijado → RUT241 SIMULADO
 *
 *   1  contrato activo: su teléfono llega al router en formato nacional;
 *      los administrativos protegidos no se tocan; abrir desde el portal
 *      manda UNA orden con el impulso del registro del VPS
 *   2  baja del contrato: se retira sólo su teléfono; uno compartido con
 *      otro contrato vigente se queda
 *   3  importar del router, diferencias y retirar con confirmación
 *   4  router caído: «sin conexión», la sincronización reintenta y marca la
 *      INCIDENCIA DE SEGURIDAD (un retirado sigue en el router); al volver,
 *      se resuelve sola
 *   5  grupo equivocado = revisión manual; una persona la libera
 *   6  firma con otro secreto: la pasarela rechaza y nada llega al router
 *   7  el bloqueo por impago se puede apagar en Configuración
 *   9  el panel sabe si la pasarela está en SIMULACIÓN; «Mis accesos» del
 *      portal enseña horario, número al que llamar y sus teléfonos
 *  10  LABORATORIO: el cliente no ve ni abre la puerta, su teléfono no llega
 *      al router y la cola automática no escribe; el personal sí abre;
 *      pasar a producción queda auditado
 *  11  la misma pulsación (requestId) dos veces, también a la vez: UNA orden
 *      al router y el mismo resultado; otra persona con ese id = 409
 *  12  estados del botón: orden enviada (nunca «puerta abierta»),
 *      desconectado, sin confirmación (no se repite sola), suspendido
 *  13  incidencias: equipo caído, apertura sin confirmar y retirada pendiente;
 *      la latencia medida queda en el dispositivo
 *
 * Sólo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Rut241 } from "../../mobilink-access-server/src/adapters/teltonika/rut241.ts";
import { opcionesFormato, validarRegistro } from "../../mobilink-access-server/src/config/config.ts";
import { crearPasarela, type Pasarela } from "../../mobilink-access-server/src/servidor.ts";
import { Rut241Simulado } from "../../mobilink-access-server/src/simulator/rut241-simulado.ts";
import { certificadoDePrueba } from "../../mobilink-access-server/tests/certificados.ts";
import { GatewayAdapter, resultadoDeOperacion } from "./integrations/access-devices/gateway.ts";
import { fijarAdapter } from "./integrations/access-devices/index.ts";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;
const SECRETO_PASARELA = "9d3f6a1c8e2b7d4f0a5c9e1b3d7f2a6c8e0b4d9f";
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
let trabajoAccesos: typeof import("./modules/accesos/sincronizacion.ts").trabajoAccesos;

const EMPRESA = "00000000-0000-4000-a000-0000005544a1";
/** La cuenta de Stripe conectada de la empresa (Stripe Connect): los eventos llegan de ella. */
const CUENTA = "acct_prueba5544";
const admin = { usuario: "00000000-0000-4000-a000-000000554401", empresa: EMPRESA, nombre: "Admin Accesos" };
const empleado = { usuario: "00000000-0000-4000-a000-000000554402", empresa: EMPRESA, nombre: "Empleado Accesos" };
const mant = { usuario: "00000000-0000-4000-a000-000000554403", empresa: EMPRESA, nombre: "Mantenimiento" };
const AUTH_ANA = "00000000-0000-4000-a000-0000005544f1";
const AUTH_BEA = "00000000-0000-4000-a000-0000005544f2";
const AUTH_MARIA = "00000000-0000-4000-a000-0000005544f3";
const TEL_ANA = "+34611222333";
const TEL_BEA = "+34622333444";
// Números de prueba (los reales del equipo no van en el código).
const ADMIN_ROUTER = ["600000001", "600000002", "20999", "977000111"];

type Quien = { usuario: string; empresa: string; nombre: string };
type Respuesta = { status: number; body: any };

function api(ruta: string, quien: Quien, init?: { method?: string; body?: unknown }): Promise<Respuesta> {
  return fetch(`${base}/api/self-storage/admin${ruta}`, {
    method: init?.method ?? "GET",
    headers: { "x-test-user": quien.usuario, "x-test-empresa": quien.empresa, "x-test-nombre": quien.nombre, "Content-Type": "application/json" },
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
}
function portal(ruta: string, authUser: string | null, init?: { method?: string; body?: unknown }): Promise<Respuesta> {
  return fetch(`${base}/api/self-storage/portal${ruta}`, {
    method: init?.method ?? "GET",
    headers: { ...(authUser ? { Authorization: `Bearer ${authUser}` } : {}), "Content-Type": "application/json" },
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
}
async function ok(p: Promise<Respuesta>, estado = 200) {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(estado);
  return r.body;
}
/** Un puerto en el que no escucha nadie (la pasarela «parada»). */
async function puertoLibre(): Promise<number> {
  const net = await import("node:net");
  const srv = net.createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const puerto = (srv.address() as AddressInfo).port;
  await new Promise<void>((r) => srv.close(() => r()));
  return puerto;
}
const abrir = (auth: string, doorId: string) => portal("/access/open", auth, { method: "POST", body: { doorId } });


// ── Pasarela del VPS (la de verdad) + RUT241 simulado por HTTPS ─────────────
const CERT = certificadoDePrueba("integracion-app");
let router: Rut241Simulado;
let pasarela: Pasarela;
let datosPasarela = "";
/** La configuración VIVA de la pasarela: las pruebas de INC-01 le cambian el modo entre aperturas. */
let cfgPasarela: Parameters<typeof crearPasarela>[0];

async function arrancarPasarela() {
  router = new Rut241Simulado({ clave: CERT.clave, certificado: CERT.certificado, usuario: "mobilink-api", contrasena: "contrasena-de-prueba", telefonos: ADMIN_ROUTER });
  await router.arrancar();
  datosPasarela = fs.mkdtempSync(path.join(os.tmpdir(), "pasarela-app-"));
  const registro = validarRegistro({
    dispositivos: [
      {
        clave: "reus-puerta-01",
        nombre: "Mobilink - Puerta 01",
        fabricante: "Teltonika",
        modelo: "RUT241",
        host: "192.168.255.200",
        puerto: 443,
        certificado: "/no/se/usa.pem",
        huellaSha256: CERT.huella,
        credenciales: "RUT_REUS_PUERTA_01",
        grupo: { config: "user_groups", seccion: "1", nombre: "Puerta", campo: "tel" },
        formato: { formato: "es_nacional", extranjeros: "rechazar" },
        listaVacia: "borrar_opcion",
        // En el VPS sólo está protegido el primero: el resto lo protege Mobilink al importarlos.
        telefonosProtegidos: ["600000001"],
        // La centralita del router (20999) es un corto corporativo de 5 cifras.
        numerosCortos: { cifras: [5] },
        // En la pasarela también: si no, sólo abre el personal (segunda llave del laboratorio).
        etapa: "produccion",
      },
    ],
    puertas: [{ clave: "reus-principal", nombre: "Puerta principal", dispositivo: "reus-puerta-01", salida: "dout1", impulsoMs: 2000 }],
  });
  const d = registro.dispositivos[0]!;
  const rut = new Rut241({
    id: d.clave, nombre: d.nombre, host: "127.0.0.1", puerto: router.puerto, certificadoPem: CERT.certificado, huellaSha256: CERT.huella,
    salida: "dout1", grupo: d.grupo, formato: opcionesFormato(d), listaVacia: d.listaVacia,
    credenciales: () => ({ usuario: "mobilink-api", contrasena: "contrasena-de-prueba" }),
  });
  cfgPasarela = { modo: "simulacion", host: "127.0.0.1", puerto: 0, secretos: [SECRETO_PASARELA], carpetaDatos: datosPasarela, registro, margenFirmaMs: 60_000, redesPermitidas: [], conexionLibreMs: 4_000 };
  pasarela = crearPasarela(cfgPasarela, new Map([[d.clave, rut]]));
  await new Promise<void>((ok) => pasarela.servidor.listen(0, "127.0.0.1", () => ok()));
  process.env.ACCESS_GATEWAY_URL = `http://127.0.0.1:${(pasarela.servidor.address() as AddressInfo).port}`;
  process.env.ACCESS_GATEWAY_SECRET = SECRETO_PASARELA;
}

// ── Datos ───────────────────────────────────────────────────────────────────
let centro: any, zona: any, puerta: any, dispositivo: any;
let ana: any, bea: any;
let u = 0;

async function cliente(nombre: string, taxId: string, auth: string | null) {
  const c = await ok(api("/customers", admin, { method: "POST", body: { customerType: "individual", firstName: nombre, lastName: "Prueba", taxId, phone: "600000000", email: `${nombre.toLowerCase()}@example.com`, address: "Calle 1", city: "Reus", postalCode: "43201" } }), 201);
  if (auth) await db.query(`UPDATE self_storage_customers SET auth_user_id = $2 WHERE id = $1`, [c.id, auth]);
  return c;
}
async function contratoActivo(customerId: string) {
  const t = await ok(api("/units", admin, { method: "POST", body: { centerId: centro.id, zoneId: zona.id, code: `T${++u}`, widthCm: 150, lengthCm: 200, heightCm: 250, monthlyPriceGross: 60, depositAmount: 0 } }), 201);
  const k = await ok(api("/contracts", empleado, { method: "POST", body: { customerId, unitId: t.id, startDate: "2026-10-01", billingDay: 1, paymentMethod: "bank_transfer" } }), 201);
  await ok(api(`/contracts/${k.id}/issue`, empleado, { method: "POST", body: {} }));
  const firmado = await ok(api(`/contracts/${k.id}/sign`, empleado, { method: "POST", body: { signerName: "Cliente", accepted: true } }));
  await ok(api("/payments/manual", empleado, { method: "POST", body: { invoiceId: firmado.invoices[0].id, paymentMethod: "bank_transfer" } }), 201);
  return ok(api(`/contracts/${k.id}`, admin));
}
async function telefonoCliente(customerId: string, phone: string) {
  await ok(api(`/customers/${customerId}/phones`, empleado, { method: "POST", body: { phone, label: "móvil", allowDoorAccess: true } }), 201);
}
/** Lo que haría el trabajo `accesos` (que en las pruebas no corre solo). */
async function sincronizar() {
  return trabajoAccesos();
}
/** Sincronización manual como la hace el panel: primero la VISTA PREVIA y luego se confirma ESE plan (INC-06). */
async function syncManual(quien: Quien = admin) {
  const plan = await ok(api(`/devices/${dispositivo.id}/sync-preview`, quien));
  return ok(api(`/devices/${dispositivo.id}/sync`, quien, { method: "POST", body: { planHash: plan.planHash } }));
}
const sync = async () => (await db.query(`SELECT * FROM self_storage_device_syncs WHERE device_id = $1`, [dispositivo.id])).rows[0];

async function limpiar() {
  for (const [t, trg] of [
    ["self_storage_audit_logs", "self_storage_audit_logs_immutable"],
    ["self_storage_contract_documents", "self_storage_contract_documents_guard"],
    ["self_storage_invoices", "self_storage_invoices_guard"],
    ["self_storage_invoice_items", "self_storage_invoice_items_guard"],
    ["self_storage_access_events", "self_storage_access_events_guard"],
    ["self_storage_access_event_resolutions", "self_storage_access_event_resolutions_guard"],
  ]) {
    await db.query(`ALTER TABLE ${t} DISABLE TRIGGER ${trg}`);
  }
  for (const sql of [
    `DELETE FROM self_storage_access_incidents WHERE empresa_id = $1`,
    `DELETE FROM self_storage_access_event_resolutions WHERE empresa_id = $1`,
    `DELETE FROM self_storage_access_events WHERE empresa_id = $1`,
    `DELETE FROM self_storage_access_permissions WHERE empresa_id = $1`,
    `DELETE FROM self_storage_temporary_access_doors WHERE temporary_access_id IN (SELECT id FROM self_storage_temporary_accesses WHERE empresa_id = $1)`,
    `DELETE FROM self_storage_temporary_accesses WHERE empresa_id = $1`,
    `DELETE FROM self_storage_doors WHERE empresa_id = $1`,
    `DELETE FROM self_storage_device_outputs WHERE empresa_id = $1`,
    `DELETE FROM self_storage_devices WHERE empresa_id = $1`,
    `DELETE FROM self_storage_audit_logs WHERE empresa_id = $1`,
    `DELETE FROM self_storage_notifications WHERE empresa_id = $1`,
    `DELETE FROM self_storage_tasks WHERE empresa_id = $1`,
    `DELETE FROM self_storage_access_blocks WHERE empresa_id = $1`,
    `DELETE FROM self_storage_dunning_cases WHERE empresa_id = $1`,
    `DELETE FROM self_storage_payments WHERE empresa_id = $1`,
    `DELETE FROM self_storage_invoices WHERE empresa_id = $1 AND kind = 'rectifying'`,
    `DELETE FROM self_storage_invoices WHERE empresa_id = $1`,
    `DELETE FROM self_storage_contract_documents WHERE empresa_id = $1`,
    `DELETE FROM self_storage_contract_items WHERE empresa_id = $1`,
    `DELETE FROM self_storage_contracts WHERE empresa_id = $1`,
  ]) {
    await db.query(sql, [EMPRESA]);
  }
  for (const t of ["self_storage_billing_items", "self_storage_sequences", "self_storage_customer_phones", "self_storage_customers", "self_storage_units", "self_storage_unit_types", "self_storage_zones", "self_storage_settings", "self_storage_centers"]) {
    await db.query(`DELETE FROM ${t} WHERE empresa_id = $1`, [EMPRESA]);
  }
  for (const [t, trg] of [
    ["self_storage_audit_logs", "self_storage_audit_logs_immutable"],
    ["self_storage_contract_documents", "self_storage_contract_documents_guard"],
    ["self_storage_invoices", "self_storage_invoices_guard"],
    ["self_storage_invoice_items", "self_storage_invoice_items_guard"],
    ["self_storage_access_events", "self_storage_access_events_guard"],
    ["self_storage_access_event_resolutions", "self_storage_access_event_resolutions_guard"],
  ]) {
    await db.query(`ALTER TABLE ${t} ENABLE TRIGGER ${trg}`);
  }
}

beforeAll(async () => {
  if (!RUN) return;
  db = (await import("../db.ts")).default;
  await db.query(`CREATE TABLE IF NOT EXISTS app_usuario_modulos (user_id UUID NOT NULL, modulo TEXT NOT NULL, rol TEXT NOT NULL, pantallas TEXT[], empresa_id UUID, centro_id UUID, UNIQUE (user_id, modulo))`);
  for (const [usr, rol] of [[admin.usuario, "admin"], [empleado.usuario, "employee"], [mant.usuario, "maintenance"]]) {
    await db.query(`INSERT INTO app_usuario_modulos (user_id, modulo, rol) VALUES ($1,'self-storage',$2) ON CONFLICT (user_id, modulo) DO UPDATE SET rol = EXCLUDED.rol`, [usr, rol]);
  }
  await arrancarPasarela();
  trabajoAccesos = (await import("./modules/accesos/sincronizacion.ts")).trabajoAccesos;
  const { mountSelfStorage } = await import("./index.ts");
  const app = express();
  app.use(express.json());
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
  await new Promise<void>((r) => pasarela?.servidor.close(() => r()));
  await router?.parar();
  if (datosPasarela) fs.rmSync(datosPasarela, { recursive: true, force: true });
  await db?.end().catch(() => {});
});

describe.skipIf(!RUN)("Self Storage · accesos por la pasarela del VPS", () => {
  beforeEach(async () => {
    await limpiar();
    router.fallos = {};
    router.telefonos = [...ADMIN_ROUTER];
    router.nombreGrupo = "Puerta";
    router.llamadas = [];
    router.aperturas = 0;
    router.caducarSesiones();
    // Cada prueba empieza sin la espera entre aperturas de la misma puerta (la de la prueba anterior).
    pasarela.limite.reiniciar();
    cfgPasarela.modo = "simulacion";
    centro = await ok(api("/centers", admin, { method: "POST", body: { code: "REUS", name: "Reus", city: "Reus" } }), 201);
    zona = await ok(api(`/centers/${centro.id}/zones`, admin, { method: "POST", body: { code: "Z1", name: "Zona 1" } }), 201);
    await ok(api("/settings/billing.issuer", admin, { method: "PUT", body: { value: { name: "Mobilink Storage SL", taxId: "B12345674", address: "Av. Principal 1, Reus", email: "avisos@mobilink.test" } } }));
    dispositivo = await ok(
      api("/devices", admin, {
        method: "POST",
        body: { centerId: centro.id, name: "Mobilink - Puerta 01", connectionType: "gateway", gatewayKey: "reus-puerta-01", stage: "production", outputs: [{ outputNumber: 1, name: "dout1", gatewayDoorKey: "reus-principal", pulseDurationMs: 2000 }] },
      }),
      201
    );
    puerta = await ok(api("/doors", admin, { method: "POST", body: { centerId: centro.id, name: "Puerta principal", doorType: "main", deviceOutputId: dispositivo.outputs[0].id } }), 201);
    ana = await cliente("Ana", "12345678Z", AUTH_ANA);
    bea = await cliente("Bea", "87654321X", AUTH_BEA);
    // Lo primero que hace el administrador: importar como protegidos los administrativos del router.
    const vista = await ok(api(`/devices/${dispositivo.id}/phones/read`, admin, { method: "POST", body: {} }));
    expect(vista.onDevice.length).toBe(4);
    await ok(api(`/devices/${dispositivo.id}/phones/import`, admin, { method: "POST", body: { phones: ["600000001", "600000002", "977000111"], kind: "protected", label: "Administración" } }));
    await ok(api(`/devices/${dispositivo.id}/phones/import`, admin, { method: "POST", body: { phones: ["20999"], kind: "protected", label: "Centralita", shortVerified: true } }));
    await sincronizar();
    router.llamadas = [];
  });

  it("1 · contrato activo: su teléfono llega al router sin +34, los protegidos siguen; abrir manda UNA orden con el impulso del VPS", async () => {
    await contratoActivo(ana.id);
    await telefonoCliente(ana.id, TEL_ANA);
    await sincronizar();
    expect(router.telefonos).toEqual([...ADMIN_ROUTER, "611222333"]);
    const s = await sync();
    expect(s).toMatchObject({ status: "synced", pending_removals: [] });
    expect(s.device_list).toContain("+34611222333");
    // Abrir desde el portal: la autorización la decide Mobilink; la pasarela ejecuta.
    const r = await ok(portal("/access/open", AUTH_ANA, { method: "POST", body: { doorId: puerta.id } }));
    expect(r).toMatchObject({ opened: true, executionStatus: "succeeded" });
    const ordenes = router.llamadas.filter((l) => l.operacion === "rest.change_state");
    expect(ordenes).toHaveLength(1);
    expect(ordenes[0]!.cuerpo).toEqual({ data: { value: "1", time: "2000" } });
    // Un cliente sin contrato no abre, y nada llega al router.
    expect((await ok(portal("/access/open", AUTH_BEA, { method: "POST", body: { doorId: puerta.id } }))).opened).toBe(false);
    expect(router.llamadas.filter((l) => l.operacion === "rest.change_state")).toHaveLength(1);
  });

  it("2 · baja de un contrato: se retira sólo su teléfono; con dos contratos, hasta que acaba el último", async () => {
    const ka1 = await contratoActivo(ana.id);
    const ka2 = await contratoActivo(ana.id);
    const kb = await contratoActivo(bea.id);
    await telefonoCliente(ana.id, TEL_ANA);
    await telefonoCliente(bea.id, TEL_BEA);
    await sincronizar();
    expect(router.telefonos).toEqual([...ADMIN_ROUTER, "611222333", "622333444"]);
    // Ana conserva otro contrato vigente: su teléfono sigue.
    await ok(api(`/contracts/${ka1.id}/terminate`, admin, { method: "POST", body: { reason: "Baja" } }));
    await sincronizar();
    expect(router.telefonos).toEqual([...ADMIN_ROUTER, "611222333", "622333444"]);
    await ok(api(`/contracts/${ka2.id}/terminate`, admin, { method: "POST", body: { reason: "Baja" } }));
    await sincronizar();
    expect(router.telefonos).toEqual([...ADMIN_ROUTER, "622333444"]);
    await ok(api(`/contracts/${kb.id}/terminate`, admin, { method: "POST", body: { reason: "Baja" } }));
    await sincronizar();
    expect(router.telefonos).toEqual(ADMIN_ROUTER);
    expect((await sync()).status).toBe("synced");
  });

  it("3 · lo que hay en el router sin registrar se ve como diferencia; retirarlo exige pedirlo", async () => {
    router.telefonos = [...ADMIN_ROUTER, "633444555"];
    let v = await ok(api(`/devices/${dispositivo.id}/phones/read`, admin, { method: "POST", body: {} }));
    expect(v.differences.unregisteredOnDevice).toEqual(["+34633444555"]);
    // Sincronizar no lo borra: no es de Mobilink.
    await contratoActivo(ana.id);
    await telefonoCliente(ana.id, TEL_ANA);
    await sincronizar();
    expect(router.telefonos).toContain("633444555");
    // Se importa y luego se da de baja pidiendo retirarlo del router.
    v = await ok(api(`/devices/${dispositivo.id}/phones/import`, admin, { method: "POST", body: { phones: ["+34633444555"], kind: "imported" } }));
    const entrada = v.registered.find((r: any) => r.phone === "+34633444555");
    await ok(api(`/devices/${dispositivo.id}/phones/${entrada.id}/remove`, admin, { method: "POST", body: { removeFromDevice: true, reason: "Antiguo inquilino" } }));
    await sincronizar();
    expect((await sync())).toMatchObject({ status: "synced", pending_removals: [] });
    expect(router.telefonos).not.toContain("633444555");
    // Un protegido dado de baja SIN pedir retirarlo sigue en el router.
    v = await ok(api(`/devices/${dispositivo.id}/phones`, admin));
    const admin1 = v.registered.find((r: any) => r.phone === "+34600000002");
    await ok(api(`/devices/${dispositivo.id}/phones/${admin1.id}/remove`, admin, { method: "POST", body: { reason: "Ya no es administrador" } }));
    await sincronizar();
    expect(router.telefonos).toContain("600000002");
    // Un número corto sin verificar no se registra; mantenimiento no ve los teléfonos.
    expect((await api(`/devices/${dispositivo.id}/phones`, admin, { method: "POST", body: { phone: "20123" } })).body.code).toBe("CORTO_SIN_VERIFICAR");
    expect((await api(`/devices/${dispositivo.id}/phones`, mant)).status).toBe(403);
  });

  it("4 · router caído: sin conexión, reintento programado e INCIDENCIA de seguridad hasta que vuelve", async () => {
    const k = await contratoActivo(ana.id);
    await telefonoCliente(ana.id, TEL_ANA);
    await sincronizar();
    expect(router.telefonos).toContain("611222333");
    router.fallos.sinConexion = true;
    // Abrir con el router caído: sin falsos positivos.
    const r = await ok(portal("/access/open", AUTH_ANA, { method: "POST", body: { doorId: puerta.id } }));
    expect(r.opened).toBe(false);
    // Se termina el contrato: su teléfono tiene que salir del router, pero no se puede.
    await ok(api(`/contracts/${k.id}/terminate`, admin, { method: "POST", body: { reason: "Baja" } }));
    await sincronizar();
    let s = await sync();
    expect(s.status).toBe("failed");
    expect(s.next_attempt_at).not.toBeNull();
    expect(s.pending_removals).toEqual(["+34611222333"]);
    let v = await ok(api(`/devices/${dispositivo.id}/phones`, admin));
    expect(v.securityIncident).toBe(true);
    expect((await ok(api("/devices", admin)))[0]).toMatchObject({ status: "offline", syncStatus: "failed" });
    // El personal recibe el aviso de desconexión.
    const { rows } = await db.query(`SELECT template FROM self_storage_notifications WHERE empresa_id = $1 AND template = 'staff.device_offline'`, [EMPRESA]);
    expect(rows).toHaveLength(1);
    // Vuelve el router: se resuelve sola.
    router.fallos.sinConexion = false;
    await db.query(`UPDATE self_storage_device_syncs SET next_attempt_at = now() WHERE device_id = $1`, [dispositivo.id]);
    await sincronizar();
    s = await sync();
    expect(s).toMatchObject({ status: "synced", pending_removals: [] });
    expect(router.telefonos).toEqual(ADMIN_ROUTER);
    v = await ok(api(`/devices/${dispositivo.id}/phones`, admin));
    expect(v.securityIncident).toBe(false);
  });

  it("5 · grupo equivocado en el router: revisión manual, sin tocar nada; una persona la libera", async () => {
    await contratoActivo(ana.id);
    router.nombreGrupo = "Otro grupo";
    await telefonoCliente(ana.id, TEL_ANA);
    await sincronizar();
    expect((await sync()).status).toBe("manual_review");
    expect(router.llamadas.filter((l) => l.operacion === "uci.set")).toEqual([]);
    // El trabajo no insiste con algo que hay que revisar.
    await sincronizar();
    expect(router.llamadas.filter((l) => l.operacion === "uci.set")).toEqual([]);
    router.nombreGrupo = "Puerta";
    await syncManual();
    expect((await sync()).status).toBe("synced");
    expect(router.telefonos).toContain("611222333");
  });

  it("6 · con otro secreto, la pasarela rechaza y nada llega al router", async () => {
    await contratoActivo(ana.id);
    const bueno = process.env.ACCESS_GATEWAY_SECRET;
    process.env.ACCESS_GATEWAY_SECRET = "0".repeat(20) + "1".repeat(20);
    try {
      const r = await ok(portal("/access/open", AUTH_ANA, { method: "POST", body: { doorId: puerta.id } }));
      expect(r.opened).toBe(false);
      expect(router.aperturas).toBe(0);
      const t = await ok(api(`/devices/${dispositivo.id}/test`, admin, { method: "POST", body: {} }));
      expect(t).toMatchObject({ ok: false, code: "AUTH_FAILED" });
    } finally {
      process.env.ACCESS_GATEWAY_SECRET = bueno;
    }
  });

  it("7 · por la pasarela no se guardan dirección ni credenciales del router", async () => {
    const r = await api("/devices", admin, { method: "POST", body: { centerId: centro.id, name: "Otro", connectionType: "gateway", gatewayKey: "reus-puerta-02", endpoint: "https://192.168.255.7", credentialsSecretName: "SS_RUT241_X" } });
    expect(r.body.code).toBe("PASARELA_SIN_ENDPOINT");
    expect((await api("/devices", admin, { method: "POST", body: { centerId: centro.id, name: "Sin clave", connectionType: "gateway" } })).body.code).toBe("FALTA_CLAVE_PASARELA");
  });

  it("8 · bloqueo por impago: activado por defecto y desactivable en Configuración", async () => {
    const { enTx } = await import("./shared/db.ts");
    const { abrirImpago, ejecutarImpagos } = await import("./modules/impagos/service.ts");
    const conceptos = await ok(api("/billing-items", admin));
    const penal = conceptos.find((c: any) => c.code === "PENALTY");
    const impago = async (customerId: string, contractId: string) => {
      const b = await ok(api("/invoices", empleado, { method: "POST", body: { customerId, contractId, lines: [{ billingItemId: penal.id, quantity: 1, unitPrice: 50 }] } }), 201);
      const f = await ok(api(`/invoices/${b.id}/issue`, empleado, { method: "POST", body: {} }));
      await enTx((c) => abrirImpago(c, { empresaId: EMPRESA, userId: "", nombre: "Sistema" }, f.id, "Recibo devuelto"));
    };
    const ka = await contratoActivo(ana.id);
    await impago(ana.id, ka.id);
    await ejecutarImpagos(new Date(Date.now() + 11 * 86_400_000));
    expect((await ok(api(`/contracts/${ka.id}`, admin))).status).toBe("suspended");
    // Apagado: el flujo sigue, pero no bloquea.
    await ok(api("/settings/access.payment_block_enabled", admin, { method: "PUT", body: { value: false } }));
    const kb = await contratoActivo(bea.id);
    await impago(bea.id, kb.id);
    await ejecutarImpagos(new Date(Date.now() + 11 * 86_400_000));
    expect((await ok(api(`/contracts/${kb.id}`, admin))).status).toBe("active");
    const { rows } = await db.query(`SELECT 1 FROM self_storage_audit_logs WHERE empresa_id = $1 AND action = 'dunning.access_block_skipped'`, [EMPRESA]);
    expect(rows).toHaveLength(1);
  });

  it("9 · el panel ve la pasarela en SIMULACIÓN; «Mis accesos» enseña horario, número al que llamar y sus teléfonos", async () => {
    const info = await ok(api("/access-gateway", admin));
    expect(info).toMatchObject({ configured: true, reachable: true, mode: "simulacion" });
    expect(info.devices.map((d: any) => d.key)).toEqual(["reus-puerta-01"]);
    expect(info.doors[0]).toMatchObject({ key: "reus-principal", pulseMs: 2000 });
    // Nada de IPs ni credenciales en lo que ve el panel.
    expect(JSON.stringify(info)).not.toMatch(/192\.168|contrasena|RUT_REUS/);

    await ok(api(`/devices/${dispositivo.id}`, admin, { method: "PATCH", body: { phoneNumber: "+34600999888" } }));
    await ok(api(`/doors/${puerta.id}`, admin, { method: "PATCH", body: { accessSchedule: { rules: [{ days: [1, 2, 3, 4, 5, 6, 7], from: "07:00", to: "22:00" }] } } }));
    await contratoActivo(ana.id);
    await telefonoCliente(ana.id, TEL_ANA);
    const [p] = await ok(portal("/access/doors", AUTH_ANA));
    expect(p).toMatchObject({ name: "Puerta principal", appEnabled: true, phone: { number: "+34600999888" } });
    expect(p.schedule.rules[0]).toMatchObject({ from: "07:00", to: "22:00" });
    expect(await ok(portal("/access/phones", AUTH_ANA))).toEqual([{ phone: TEL_ANA, label: "móvil" }]);
    // Sin contrato no hay puertas, y sus teléfonos no abren.
    expect(await ok(portal("/access/doors", AUTH_BEA))).toEqual([]);
  });

  it("10 · LABORATORIO: el cliente ni ve ni abre, su teléfono no llega al router y la cola no escribe; el personal sí abre", async () => {
    await ok(api(`/devices/${dispositivo.id}`, admin, { method: "PATCH", body: { stage: "lab" } }));
    await contratoActivo(ana.id);
    await telefonoCliente(ana.id, TEL_ANA);
    await sincronizar();
    // La cola automática no ha escrito en el router: sólo están los administrativos.
    expect(router.telefonos).toEqual(ADMIN_ROUTER);
    expect(router.llamadas.some((l) => l.operacion === "uci.set" || l.operacion === "uci.delete")).toBe(false);
    // Ni siquiera a mano: en laboratorio la lista deseada no lleva clientes.
    await syncManual();
    expect(router.telefonos).toEqual(ADMIN_ROUTER);
    // El portal no la enseña y, si se intenta, se deniega sin mandar nada.
    expect(await ok(portal("/access/doors", AUTH_ANA))).toEqual([]);
    const r = await ok(abrir(AUTH_ANA, puerta.id));
    expect(r).toMatchObject({ decision: "denied", reason: "DEVICE_IN_LAB", outcome: "denied", activationConfirmed: false });
    expect(router.aperturas).toBe(0);
    // Un enlace temporal tampoco: no la lista ni la abre.
    const k = await contratoActivo(ana.id);
    const hora = 3_600_000;
    const tmp = await ok(api("/temporary-accesses", admin, { method: "POST", body: { contractId: k.id, fullName: "Técnico de prueba", startsAt: new Date(Date.now() - hora).toISOString(), endsAt: new Date(Date.now() + hora).toISOString(), doorIds: [puerta.id], withLink: true } }), 201);
    expect((await ok(portal("/access/temporary/doors", null, { method: "POST", body: { token: tmp.token } }))).doors).toEqual([]);
    expect(await ok(portal("/access/temporary/open", null, { method: "POST", body: { token: tmp.token, doorId: puerta.id } }))).toMatchObject({ decision: "denied", reason: "DEVICE_IN_LAB" });
    expect(router.aperturas).toBe(0);
    // El personal sí (apertura administrativa de prueba, auditada).
    const a = await ok(api(`/doors/${puerta.id}/open`, admin, { method: "POST", body: { reason: "Prueba de laboratorio" } }));
    expect(a).toMatchObject({ decision: "granted", outcome: "sent", activationConfirmed: true });
    expect(router.aperturas).toBe(1);
    // Pasar a producción: auditoría propia, y desde entonces el cliente abre y su teléfono llega.
    await ok(api(`/devices/${dispositivo.id}`, admin, { method: "PATCH", body: { stage: "production" } }));
    const { rows } = await db.query(`SELECT before, after FROM self_storage_audit_logs WHERE empresa_id = $1 AND action = 'device.stage_production'`, [EMPRESA]);
    expect(rows).toHaveLength(1);
    await sincronizar();
    expect(router.telefonos).toEqual([...ADMIN_ROUTER, "611222333"]);
    pasarela.limite.reiniciar(); // la pasarela no abre la misma puerta durante el impulso (+1 s)
    expect(await ok(abrir(AUTH_ANA, puerta.id))).toMatchObject({ outcome: "sent" });
  }, 20_000);

  it("11 · la misma pulsación dos veces (también a la vez): UNA orden al router y el mismo resultado", async () => {
    await contratoActivo(ana.id);
    const requestId = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
    const pulsar = () => portal("/access/open", AUTH_ANA, { method: "POST", body: { doorId: puerta.id, requestId } });
    const [a, b] = await Promise.all([pulsar(), pulsar()]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(router.aperturas).toBe(1);
    expect(a.body.eventId).toBe(b.body.eventId);
    const c = await ok(pulsar());
    expect(c).toMatchObject({ eventId: a.body.eventId, repeated: true });
    expect(router.aperturas).toBe(1);
    const { rows } = await db.query(`SELECT count(*)::int AS n FROM self_storage_access_events WHERE empresa_id = $1 AND client_request_id = $2`, [EMPRESA, requestId]);
    expect(rows[0].n).toBe(1);
    // Otra persona con el mismo identificador: no ve el resultado ajeno.
    await contratoActivo(bea.id);
    const otra = await portal("/access/open", AUTH_BEA, { method: "POST", body: { doorId: puerta.id, requestId } });
    expect(otra.status).toBe(409);
    expect(router.aperturas).toBe(1);
  });

  it("12 · estados del botón: enviada (sin «puerta abierta»), desconectado, sin confirmación y suspendido", async () => {
    const k = await contratoActivo(ana.id);
    const [p] = await ok(portal("/access/doors", AUTH_ANA));
    expect(p.buttonState).toBe("available");
    const enviada = await ok(abrir(AUTH_ANA, puerta.id));
    expect(enviada).toMatchObject({ outcome: "sent", activationConfirmed: true });
    // La pasarela de la prueba está en SIMULACIÓN: el mensaje lo dice y deja claro que no hubo impulso real.
    expect(enviada).toMatchObject({ executionMode: "simulacion", phase: "impulse_confirmed", physicalOpening: "not_verifiable" });
    expect(enviada.message).toMatch(/SIMULACIÓN/);
    expect(enviada.message).toMatch(/No se ha generado ningún impulso eléctrico real/);
    expect(enviada.message).not.toMatch(/puerta abierta/i);

    pasarela.limite.reiniciar();
    router.fallos.aperturaSinRespuesta = true;
    const sinConfirmar = await ok(abrir(AUTH_ANA, puerta.id));
    expect(sinConfirmar).toMatchObject({ executionStatus: "timeout", outcome: "error", activationConfirmed: false });
    expect(sinConfirmar.message).toMatch(/puede haber llegado o no/);
    // Una sola orden: lo que no se sabe si llegó no se repite solo.
    expect(router.llamadas.filter((l) => l.operacion === "rest.change_state")).toHaveLength(2);
    // Mientras no se aclare, la puerta no admite otra orden (INC-07 bis); el personal la aclara.
    expect(await ok(abrir(AUTH_ANA, puerta.id))).toMatchObject({ decision: "denied", reason: "PREVIOUS_UNCERTAIN" });
    await ok(api(`/access-events/${sinConfirmar.eventId}/clear-uncertain`, admin, { method: "POST", body: { note: "Comprobada: cerrada" } }));

    router.fallos = { sinConexion: true };
    pasarela.limite.reiniciar();
    const caida = await ok(abrir(AUTH_ANA, puerta.id));
    expect(caida.outcome).toBe("offline");

    router.fallos = {};
    await sincronizar(); // vuelve a «online»
    // Bloqueo administrativo del contrato (como lo deja el panel): «Acceso suspendido».
    await db.query(`INSERT INTO self_storage_access_blocks (empresa_id, customer_id, contract_id, reason, source, created_by) VALUES ($1,$2,$3,'manual','staff',$4)`, [EMPRESA, ana.id, k.id, admin.usuario]);
    const [bloqueada] = await ok(portal("/access/doors", AUTH_ANA));
    expect(bloqueada.buttonState).toBe("suspended");
    expect(await ok(abrir(AUTH_ANA, puerta.id))).toMatchObject({ decision: "denied", outcome: "suspended" });
  }, 30_000);

  it("13 · incidencias: equipo caído, apertura sin confirmar y teléfono retirado pendiente; latencia guardada", async () => {
    await contratoActivo(ana.id);
    await ok(abrir(AUTH_ANA, puerta.id));
    const d = (await ok(api("/devices", admin)))[0];
    expect(d.stage).toBe("production");
    expect(d.lastLatencyMs).toEqual(expect.any(Number));
    expect(await ok(api("/access-incidents", admin))).toEqual([]);

    pasarela.limite.reiniciar();
    router.fallos.aperturaSinRespuesta = true;
    await ok(abrir(AUTH_ANA, puerta.id));
    router.fallos = { sinConexion: true };
    await sincronizar();
    const inc = await ok(api("/access-incidents", admin));
    const tipos = inc.map((i: { kind: string }) => i.kind);
    expect(tipos).toContain("device_offline");
    expect(tipos).toContain("open_unconfirmed");
    expect(inc.every((i: { severity?: string }) => Boolean(i.severity))).toBe(true);
    // Nada sensible: ni IPs ni credenciales.
    expect(JSON.stringify(inc)).not.toMatch(/192\.168|contrasena|token/i);
    // Otra empresa no ve nada de esto.
    const otra = { usuario: admin.usuario, empresa: "00000000-0000-4000-a000-0000005544ff", nombre: "Otra" };
    const ajena = await api("/access-incidents", otra);
    expect(ajena.status === 403 || (ajena.status === 200 && ajena.body.length === 0)).toBe(true);
  }, 20_000);

  it("14 · un corto de una longitud que el dispositivo no admite: la sincronización falla diciendo por qué, el router no cambia y el corto corporativo sigue", async () => {
    await contratoActivo(ana.id);
    await telefonoCliente(ana.id, TEL_ANA);
    const v = (await ok(api(`/devices/${dispositivo.id}/phones`, admin, { method: "POST", body: { phone: "2012", kind: "protected", label: "Extensión", shortVerified: true } }), 201)) as { registered: { id: string; phone: string }[] };
    await sincronizar();
    const s = await sync();
    expect(s.status).not.toBe("synced");
    expect(String(s.error)).toMatch(/números cortos de 5 cifras/);
    expect(router.telefonos).toEqual(ADMIN_ROUTER);
    // Se corrige en Mobilink (baja del registro): vuelve a sincronizar y el corto de 5 cifras sigue en el router.
    const ext = v.registered.find((r) => r.phone === "2012")!;
    await ok(api(`/devices/${dispositivo.id}/phones/${ext.id}/remove`, admin, { method: "POST", body: { reason: "Longitud equivocada" } }));
    await sincronizar();
    expect(await sync()).toMatchObject({ status: "synced", pending_removals: [] });
    expect(router.telefonos).toEqual([...ADMIN_ROUTER, "611222333"]);
    expect(router.telefonos).toContain("20999");
  });

  // ── Correcciones de las pruebas de laboratorio del 8/12/2026 ───────────────

  it("15 · INC-01 · el mensaje usa el modo de la OPERACIÓN; una repetición conserva el suyo aunque la pasarela haya cambiado", async () => {
    await contratoActivo(ana.id);
    const requestId = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const sim = await ok(portal("/access/open", AUTH_ANA, { method: "POST", body: { doorId: puerta.id, requestId } }));
    expect(sim).toMatchObject({ outcome: "sent", executionMode: "simulacion" });
    expect(sim.message).toMatch(/SIMULACIÓN/);
    // La pasarela pasa a REAL (el panel podría seguir con la página de antes).
    cfgPasarela.modo = "real";
    pasarela.limite.reiniciar();
    const rep = await ok(portal("/access/open", AUTH_ANA, { method: "POST", body: { doorId: puerta.id, requestId } }));
    expect(rep).toMatchObject({ repeated: true, eventId: sim.eventId, executionMode: "simulacion" });
    expect(rep.message).toMatch(/SIMULACIÓN/);
    expect(router.aperturas).toBe(1);
    // Una apertura NUEVA ya es real, con su mensaje (sin «puerta abierta»).
    const real = await ok(abrir(AUTH_ANA, puerta.id));
    expect(real).toMatchObject({ outcome: "sent", executionMode: "real", phase: "impulse_confirmed" });
    expect(real.message).toMatch(/Orden de apertura confirmada por el dispositivo/);
    expect(real.message).toMatch(/Impulso confirmado\. Apertura física no verificada/);
    expect(real.message).not.toMatch(/puerta abierta/i);
    // Lo guardado en el evento y lo que ve el panel en «última apertura».
    const { rows } = await db.query(`SELECT device_response->>'mode' AS modo FROM self_storage_access_events WHERE id = ANY($1::uuid[]) ORDER BY requested_at`, [[sim.eventId, real.eventId]]);
    expect(rows.map((r: { modo: string }) => r.modo)).toEqual(["simulacion", "real"]);
    const d = (await ok(api("/devices", admin)))[0];
    expect(d.lastOpen).toMatchObject({ eventId: real.eventId, mode: "real", phase: "impulse_confirmed" });
  }, 20_000);

  it("16 · INC-07 · otra orden en curso en la MISMA puerta: se deniega sin mandar nada (cerrojo por puerta, vale entre procesos)", async () => {
    await contratoActivo(ana.id);
    // Otra instancia del servidor acaba de mandar una orden y aún no tiene resultado.
    await db.query(
      `INSERT INTO self_storage_access_events (empresa_id, center_id, door_id, device_id, customer_id, actor_type, method, decision, reason, execution_status, requested_at)
       VALUES ($1,$2,$3,$4,$5,'customer','app','granted','GRANTED','pending', now() - interval '3 seconds')`,
      [EMPRESA, centro.id, puerta.id, dispositivo.id, bea.id]
    );
    const r = await ok(abrir(AUTH_ANA, puerta.id));
    expect(r).toMatchObject({ decision: "denied", reason: "DOOR_BUSY", activationConfirmed: false });
    expect(r.message).toMatch(/otra orden en curso/i);
    expect(router.aperturas).toBe(0);
    // Dos personas distintas pulsando a la vez: como mucho UNA orden llega al router.
    await db.query(`DELETE FROM self_storage_access_events WHERE empresa_id = $1 AND execution_status = 'pending'`, [EMPRESA]).catch(async () => {
      await db.query(`ALTER TABLE self_storage_access_events DISABLE TRIGGER self_storage_access_events_guard`);
      await db.query(`DELETE FROM self_storage_access_events WHERE empresa_id = $1 AND execution_status = 'pending'`, [EMPRESA]);
      await db.query(`ALTER TABLE self_storage_access_events ENABLE TRIGGER self_storage_access_events_guard`);
    });
    await contratoActivo(bea.id);
    const [a, b] = await Promise.all([abrir(AUTH_ANA, puerta.id), abrir(AUTH_BEA, puerta.id)]);
    expect(router.aperturas).toBe(1);
    const enviadas = [a.body, b.body].filter((x) => x.outcome === "sent");
    expect(enviadas).toHaveLength(1);
  }, 20_000);

  it("17 · INC-07 · una orden que se quedó «pendiente» por un reinicio se cierra como INTERRUMPIDA y no se reenvía nunca", async () => {
    await contratoActivo(ana.id);
    const requestId = "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d";
    await db.query(
      `INSERT INTO self_storage_access_events (empresa_id, center_id, door_id, device_id, customer_id, actor_type, method, decision, reason, execution_status, requested_at, client_request_id)
       VALUES ($1,$2,$3,$4,$5,'customer','app','granted','GRANTED','pending', now() - interval '10 minutes', $6)`,
      [EMPRESA, centro.id, puerta.id, dispositivo.id, ana.id, requestId]
    );
    // El cliente repite la MISMA pulsación tras el reinicio: se le dice la verdad y no se manda nada.
    const r = await ok(portal("/access/open", AUTH_ANA, { method: "POST", body: { doorId: puerta.id, requestId } }));
    expect(r).toMatchObject({ repeated: true, executionStatus: "timeout", phase: "interrupted", activationConfirmed: false });
    expect(r.message).toMatch(/interrumpió/);
    expect(r).not.toHaveProperty("diagnosis");
    expect(router.aperturas).toBe(0);
    // El trabajo periódico recoge las demás.
    await db.query(
      `INSERT INTO self_storage_access_events (empresa_id, center_id, door_id, device_id, customer_id, actor_type, method, decision, reason, execution_status, requested_at)
       VALUES ($1,$2,$3,$4,$5,'customer','app','granted','GRANTED','pending', now() - interval '10 minutes')`,
      [EMPRESA, centro.id, puerta.id, dispositivo.id, ana.id]
    );
    const t = await sincronizar();
    expect(t.interrumpidas).toBeGreaterThanOrEqual(1);
    const { rows } = await db.query(`SELECT execution_status, device_response->>'phase' AS fase FROM self_storage_access_events WHERE empresa_id = $1 AND execution_status <> 'not_attempted'`, [EMPRESA]);
    expect(rows.every((e: { execution_status: string; fase: string }) => e.execution_status === "timeout" && e.fase === "interrupted")).toBe(true);
    expect(router.aperturas).toBe(0);
  });

  it("18 · INC-06 · sincronizar a mano exige VISTA PREVIA y confirmar ESE plan; si cambia, se rechaza", async () => {
    await contratoActivo(ana.id);
    await ok(api(`/devices/${dispositivo.id}/phones/read`, admin, { method: "POST", body: {} }));
    // Sin confirmación: 428 con la vista previa, y el router no cambia.
    const sin = await api(`/devices/${dispositivo.id}/sync`, admin, { method: "POST", body: {} });
    expect(sin.status).toBe(428);
    expect(sin.body.code).toBe("CONFIRMACION_REQUERIDA");
    const plan = await ok(api(`/devices/${dispositivo.id}/sync-preview`, admin));
    expect(plan).toMatchObject({ requiresConfirmation: true, sensitive: false, toRemove: [], unknown: [] });
    expect(plan.protected).toEqual(expect.arrayContaining(["+34600000001", "20999"]));
    expect(plan.planHash).toMatch(/^[0-9a-f]{32}$/);
    // La vista previa NO escribe en el router.
    expect(router.llamadas.some((l) => l.operacion === "uci.set" || l.operacion === "uci.delete")).toBe(false);
    // Cambia algo entre la vista y la confirmación: 409, nada se escribe.
    await telefonoCliente(ana.id, TEL_ANA);
    const viejo = await api(`/devices/${dispositivo.id}/sync`, admin, { method: "POST", body: { planHash: plan.planHash } });
    expect(viejo.status).toBe(409);
    expect(viejo.body.code).toBe("PLAN_CAMBIADO");
    const nuevo = await ok(api(`/devices/${dispositivo.id}/sync-preview`, admin));
    expect(nuevo.toAdd).toContain(TEL_ANA);
    expect(nuevo.planHash).not.toBe(plan.planHash);
    await ok(api(`/devices/${dispositivo.id}/sync`, admin, { method: "POST", body: { planHash: nuevo.planHash } }));
    expect(router.telefonos).toEqual([...ADMIN_ROUTER, "611222333"]);
    // Defensa en profundidad: aunque llegue a la escritura, un plan que no es el confirmado no se escribe.
    router.llamadas = [];
    await db.query(`UPDATE self_storage_device_syncs SET status = 'pending', actual_hash = 'distinto' WHERE device_id = $1`, [dispositivo.id]);
    const { aplicarSync } = await import("./modules/accesos/sincronizacion.ts");
    await expect(aplicarSync(dispositivo.id, { manual: true, planConfirmado: "0".repeat(32) })).rejects.toMatchObject({ codigo: "PLAN_CAMBIADO" });
    expect(router.llamadas.some((l) => l.operacion === "uci.set" || l.operacion === "uci.delete")).toBe(false);
    expect((await sync()).status).not.toBe("processing");
    // Un hash mal formado ni siquiera se acepta.
    expect((await api(`/devices/${dispositivo.id}/sync`, admin, { method: "POST", body: { planHash: "x" } })).status).toBe(422);
    // Mantenimiento no puede ver el plan (lleva teléfonos).
    expect((await api(`/devices/${dispositivo.id}/sync-preview`, mant)).status).toBe(403);
  });

  it("19 · INC-06 · BAJAS MASIVAS: la cola no las aplica (revisión manual + incidencia); sólo con el plan confirmado", async () => {
    const extra = ["611000001", "611000002", "611000003", "611000004", "611000005", "611000006"];
    router.telefonos = [...ADMIN_ROUTER, ...extra];
    await ok(api(`/devices/${dispositivo.id}/phones/read`, admin, { method: "POST", body: {} }));
    let v = await ok(api(`/devices/${dispositivo.id}/phones/import`, admin, { method: "POST", body: { phones: extra.map((n) => `+34${n}`), kind: "imported" } }));
    for (const n of extra) {
      const e = v.registered.find((r: { phone: string }) => r.phone === `+34${n}`);
      v = await ok(api(`/devices/${dispositivo.id}/phones/${e.id}/remove`, admin, { method: "POST", body: { removeFromDevice: true, reason: "Prueba de bajas masivas" } }));
    }
    router.llamadas = [];
    await sincronizar();
    expect((await sync()).status).toBe("manual_review");
    expect(router.telefonos).toEqual([...ADMIN_ROUTER, ...extra]);
    expect(router.llamadas.some((l) => l.operacion === "uci.set" || l.operacion === "uci.delete")).toBe(false);
    const inc = await ok(api("/access-incidents/history?state=open", admin));
    expect(inc.map((i: { kind: string }) => i.kind)).toContain("sync_manual_review");
    // La vista previa lo explica y pide confirmación expresa.
    const plan = await ok(api(`/devices/${dispositivo.id}/sync-preview`, admin));
    expect(plan.sensitive).toBe(true);
    expect(plan.warnings.map((w: { code: string }) => w.code)).toContain("BAJAS_MASIVAS");
    expect(plan.toRemove).toHaveLength(6);
    // Los protegidos NUNCA están entre los que se quitan.
    expect(plan.toRemove.some((n: string) => plan.protected.includes(n))).toBe(false);
    await ok(api(`/devices/${dispositivo.id}/sync`, admin, { method: "POST", body: { planHash: plan.planHash } }));
    expect(router.telefonos).toEqual(ADMIN_ROUTER);
    expect((await sync()).status).toBe("synced");
    const abiertas = await ok(api("/access-incidents/history?state=open", admin));
    expect(abiertas.map((i: { kind: string }) => i.kind)).not.toContain("sync_manual_review");
  }, 20_000);

  it("20 · INC-06/10 · en LABORATORIO dar de alta un teléfono no escribe en el router; la vista previa lo avisa", async () => {
    await ok(api(`/devices/${dispositivo.id}`, admin, { method: "PATCH", body: { stage: "lab" } }));
    router.llamadas = [];
    await ok(api(`/devices/${dispositivo.id}/phones`, admin, { method: "POST", body: { phone: "+34655000111", kind: "protected", label: "Encargado" } }), 201);
    // Dar de alta no habla con el router en absoluto (antes se aplicaba solo, también en laboratorio).
    expect(router.llamadas).toEqual([]);
    await sincronizar();
    expect(router.llamadas.some((l) => l.operacion === "uci.set" || l.operacion === "uci.delete")).toBe(false);
    expect(router.telefonos).toEqual(ADMIN_ROUTER);
    const plan = await ok(api(`/devices/${dispositivo.id}/sync-preview`, admin));
    expect(plan.stage).toBe("lab");
    expect(plan.warnings.map((w: { code: string }) => w.code)).toContain("LABORATORIO");
    expect(plan.protected).toContain("+34655000111");
    // Un protegido se CONSERVA si está, pero Mobilink no lo añade ni lo quita.
    expect(plan.toAdd).not.toContain("+34655000111");
    expect(plan.toRemove).toEqual([]);
  });

  it("21 · INC-04/05 · historial de incidencias: abre, agrupa repeticiones, se resuelve con duración y no se ve desde otra empresa", async () => {
    router.fallos = { sinConexion: true };
    await ok(api(`/devices/${dispositivo.id}/test`, admin, { method: "POST", body: {} }));
    await ok(api(`/devices/${dispositivo.id}/test`, admin, { method: "POST", body: {} }));
    let h = await ok(api("/access-incidents/history", admin));
    const caida = h.find((i: { kind: string }) => i.kind === "device_offline");
    expect(caida).toMatchObject({ state: "open", resolvedAt: null, occurrences: 2, deviceName: "Mobilink - Puerta 01", centerName: "Reus" });
    expect(caida.layer).toBeTruthy();
    // Estado actual ≠ último error: el panel tiene las dos cosas por separado.
    let d = (await ok(api("/devices", admin)))[0];
    expect(d).toMatchObject({ status: "offline", openIncidents: expect.any(Number) });
    expect(d.lastError).toBeTruthy();
    // Vuelve: la incidencia queda RESUELTA (no borrada), y el último error sigue como histórico.
    router.fallos = {};
    await ok(api(`/devices/${dispositivo.id}/test`, admin, { method: "POST", body: {} }));
    h = await ok(api("/access-incidents/history?state=resolved", admin));
    const resuelta = h.find((i: { kind: string }) => i.kind === "device_offline");
    expect(resuelta).toMatchObject({ state: "resolved", occurrences: 2 });
    expect(resuelta.resolvedAt).toBeTruthy();
    expect(resuelta.durationS).toEqual(expect.any(Number));
    d = (await ok(api("/devices", admin)))[0];
    expect(d.status).toBe("online");
    expect(d.openIncidents).toBe(0);
    expect(await ok(api("/access-incidents/history?state=open", admin))).toEqual([]);
    // Filtros por dispositivo y fechas.
    expect(await ok(api(`/access-incidents/history?deviceId=${dispositivo.id}&hasta=2000-01-01T00:00:00Z`, admin))).toEqual([]);
    // Nada sensible y aislamiento entre empresas.
    expect(JSON.stringify(h)).not.toMatch(/192\.168|contrasena|\+34/);
    const otra = { usuario: admin.usuario, empresa: "00000000-0000-4000-a000-0000005544ff", nombre: "Otra" };
    const ajena = await api("/access-incidents/history", otra);
    expect(ajena.status === 403 || (ajena.status === 200 && ajena.body.length === 0)).toBe(true);
  }, 20_000);

  it("22 · INC-02 · la prueba de conexión dice la CAPA: router sin VPN ≠ pasarela caída ≠ token de Cloudflare", async () => {
    router.fallos = { sinConexion: true };
    let t = await ok(api(`/devices/${dispositivo.id}/test`, admin, { method: "POST", body: {} }));
    // El simulador corta el socket: la pasarela contesta y dice que el ROUTER no (capa del lado del router).
    expect(t.ok).toBe(false);
    expect(["vpn_rms", "tiempo_agotado"]).toContain(t.diagnosis.capa);
    expect(["SIN_CONEXION", "SIN_RESPUESTA"]).toContain(t.diagnosis.codigo);
    expect(t.message).toMatch(/router/);
    router.fallos = {};
    // La pasarela, parada (nadie escucha): la culpa NO es del router.
    const url = process.env.ACCESS_GATEWAY_URL;
    process.env.ACCESS_GATEWAY_URL = `http://127.0.0.1:${await puertoLibre()}`;
    try {
      t = await ok(api(`/devices/${dispositivo.id}/test`, admin, { method: "POST", body: {} }));
      expect(t).toMatchObject({ ok: false, diagnosis: { capa: "pasarela" } });
      expect(String(t.message)).not.toMatch(/router no contesta/i);
    } finally {
      process.env.ACCESS_GATEWAY_URL = url;
    }
  });

  it("23 · INC-03 · pasarela inalcanzable: el panel conserva el último registro marcado como ANTIGUO (no «no está en su registro»)", async () => {
    const bueno = await ok(api("/access-gateway", admin));
    expect(bueno).toMatchObject({ registry: "consultado", stale: false });
    const url = process.env.ACCESS_GATEWAY_URL;
    process.env.ACCESS_GATEWAY_URL = `http://127.0.0.1:${await puertoLibre()}`;
    try {
      const caido = await ok(api("/access-gateway", admin));
      expect(caido).toMatchObject({ registry: "inalcanzable", reachable: false, stale: true });
      expect(caido.devices.map((x: { key: string }) => x.key)).toEqual(["reus-puerta-01"]);
      expect(caido.lastGoodAt).toBeTruthy();
    } finally {
      process.env.ACCESS_GATEWAY_URL = url;
    }
    expect(await ok(api("/access-gateway", admin))).toMatchObject({ registry: "consultado", stale: false });
  });

  it("24 · INC-10 · LABORATORIO por las dos llaves: aunque la app diga producción, si la PASARELA dice laboratorio el cliente no abre", async () => {
    await contratoActivo(ana.id);
    const etapa = cfgPasarela.registro.dispositivos[0]!.etapa;
    cfgPasarela.registro.dispositivos[0]!.etapa = "laboratorio";
    try {
      const r = await ok(abrir(AUTH_ANA, puerta.id));
      expect(r).toMatchObject({ opened: false, activationConfirmed: false });
      expect(r).not.toHaveProperty("diagnosis");
      expect(router.aperturas).toBe(0);
      // El panel avisa de la discrepancia (etapa de la pasarela visible).
      const info = await ok(api("/access-gateway", admin));
      expect(info.devices[0].stage).toBe("laboratorio");
    } finally {
      cfgPasarela.registro.dispositivos[0]!.etapa = etapa;
    }
  });

  it("25 · el portal NUNCA recibe el diagnóstico interno por capas; el panel sí", async () => {
    await contratoActivo(ana.id);
    router.fallos = { sinConexion: true };
    const cliente = await ok(abrir(AUTH_ANA, puerta.id));
    expect(cliente.opened).toBe(false);
    expect(cliente).not.toHaveProperty("diagnosis");
    expect(JSON.stringify(cliente)).not.toMatch(/vpn_rms|cloudflare|capa/i);
    // Si quedó incierta, el personal la aclara antes de volver a probar (INC-07 bis).
    if (cliente.executionStatus === "timeout") {
      await ok(api(`/access-events/${cliente.eventId}/clear-uncertain`, admin, { method: "POST", body: { note: "Comprobada: cerrada" } }));
    }
    pasarela.limite.reiniciar();
    const personal = await ok(api(`/doors/${puerta.id}/open`, admin, { method: "POST", body: { reason: "Prueba de laboratorio" } }));
    expect(personal.diagnosis).toMatchObject({ capa: expect.any(String) });
    // Un equipo que no contesta a una apertura queda «sin conexión» SÓLO si la orden no salió.
    const d = (await ok(api("/devices", admin)))[0];
    expect(d.status).toBe("offline");
  });

  it("26 · INC-07 bis · tras una orden INCIERTA, otra pulsación no manda nada hasta aclararla; el personal la aclara y vuelve a abrir", async () => {
    await contratoActivo(ana.id);
    router.fallos.aperturaSinRespuesta = true;
    const incierta = await ok(abrir(AUTH_ANA, puerta.id));
    expect(incierta).toMatchObject({ executionStatus: "timeout", activationConfirmed: false });
    const ordenes = () => router.llamadas.filter((l) => l.operacion === "rest.change_state").length;
    const antes = ordenes();
    // El router ya contestaría, pero la orden anterior sigue sin saberse: se consulta (sólo lectura) y se deniega.
    router.fallos = {};
    pasarela.limite.reiniciar();
    const otra = await ok(abrir(AUTH_ANA, puerta.id));
    expect(otra).toMatchObject({ decision: "denied", reason: "PREVIOUS_UNCERTAIN", activationConfirmed: false, executionStatus: "not_attempted" });
    expect(otra.message).toMatch(/no tiene resultado confirmado/);
    expect(ordenes()).toBe(antes);
    // Tampoco el personal abre a ciegas.
    const personal = await ok(api(`/doors/${puerta.id}/open`, admin, { method: "POST", body: { reason: "Prueba" } }));
    expect(personal).toMatchObject({ decision: "denied", reason: "PREVIOUS_UNCERTAIN" });
    expect(ordenes()).toBe(antes);
    // El panel la enseña como la que bloquea la puerta.
    const inc = (await ok(api("/access-incidents", admin))).find((i: { kind: string; eventId: string }) => i.kind === "open_unconfirmed" && i.eventId === incierta.eventId);
    expect(inc).toMatchObject({ blocksDoor: true, resolution: null, severity: "high" });
    // Aclararla: mantenimiento no puede; sin nota, no; con nota, sí, y no se manda nada al equipo.
    expect((await api(`/access-events/${incierta.eventId}/clear-uncertain`, mant, { method: "POST", body: { note: "Puerta cerrada" } })).status).toBe(403);
    expect((await api(`/access-events/${incierta.eventId}/clear-uncertain`, admin, { method: "POST", body: { note: "ok" } })).status).toBe(422);
    await ok(api(`/access-events/${incierta.eventId}/clear-uncertain`, admin, { method: "POST", body: { note: "Comprobada en persona: cerrada" } }));
    expect(ordenes()).toBe(antes);
    expect((await api(`/access-events/${incierta.eventId}/clear-uncertain`, admin, { method: "POST", body: { note: "Otra vez la misma" } })).status).toBe(409);
    const aclarada = (await ok(api("/access-incidents", admin))).find((i: { eventId: string }) => i.eventId === incierta.eventId);
    expect(aclarada).toMatchObject({ blocksDoor: false, resolution: { state: "checked_by_staff", note: "Comprobada en persona: cerrada" } });
    const { rows: aud } = await db.query(`SELECT action FROM self_storage_audit_logs WHERE empresa_id = $1 AND action = 'door.uncertain_open_cleared'`, [EMPRESA]);
    expect(aud).toHaveLength(1);
    // Ahora sí: UNA orden nueva.
    pasarela.limite.reiniciar();
    expect(await ok(abrir(AUTH_ANA, puerta.id))).toMatchObject({ outcome: "sent" });
    expect(ordenes()).toBe(antes + 1);
    // La aclaración no se puede cambiar ni borrar.
    await expect(db.query(`DELETE FROM self_storage_access_event_resolutions WHERE event_id = $1`, [incierta.eventId])).rejects.toThrow(/sólo inserción/);
    // Una orden que NO es incierta no se «aclara».
    const { rows: ev } = await db.query(`SELECT id FROM self_storage_access_events WHERE empresa_id = $1 AND execution_status = 'succeeded' LIMIT 1`, [EMPRESA]);
    expect((await api(`/access-events/${ev[0].id}/clear-uncertain`, admin, { method: "POST", body: { note: "No hace falta" } })).status).toBe(409);
  }, 30_000);

  it("27 · INC-07 bis · si la PASARELA sabe qué pasó con la orden incierta (consulta de sólo lectura), se aclara sola", async () => {
    await contratoActivo(ana.id);
    router.fallos.aperturaSinRespuesta = true;
    const incierta = await ok(abrir(AUTH_ANA, puerta.id));
    expect(incierta.executionStatus).toBe("timeout");
    router.fallos = {};
    pasarela.limite.reiniciar();
    // La pasarela de verdad la tiene como «desconocido»: sigue incierta.
    const real = new GatewayAdapter();
    const d = { connectionType: "gateway", gatewayKey: "reus-puerta-01" } as never;
    expect(await real.consultarApertura(d, { doorKey: "reus-principal", idempotencyKey: incierta.eventId })).toMatchObject({ resultado: "incierta" });
    expect(await real.consultarApertura(d, { doorKey: "reus-principal", idempotencyKey: "00000000-0000-4000-a000-000000000000" })).toMatchObject({ resultado: "no_encontrada" });
    // Si la pasarela dice que el impulso SÍ se confirmó, queda aclarada y se puede volver a abrir.
    class Confirma extends GatewayAdapter {
      override async consultarApertura() {
        return { resultado: "ejecutada" as const, operationId: "op-confirmada", codigo: null };
      }
    }
    fijarAdapter((x) => (x.connectionType === "gateway" ? new Confirma() : null));
    try {
      const antes = router.llamadas.filter((l) => l.operacion === "rest.change_state").length;
      expect(await ok(abrir(AUTH_ANA, puerta.id))).toMatchObject({ outcome: "sent" });
      expect(router.llamadas.filter((l) => l.operacion === "rest.change_state").length).toBe(antes + 1);
    } finally {
      fijarAdapter(null);
    }
    const { rows } = await db.query(`SELECT state, resolved_by, operation_id FROM self_storage_access_event_resolutions WHERE event_id = $1`, [incierta.eventId]);
    expect(rows[0]).toEqual({ state: "executed", resolved_by: "device", operation_id: "op-confirmada" });
    // Qué estados de la pasarela aclaran y cuáles no.
    expect(resultadoDeOperacion("impulso_confirmado", null)).toBe("ejecutada");
    expect(resultadoDeOperacion("error_comunicacion", "VPN")).toBe("no_ejecutada");
    expect(resultadoDeOperacion("rechazada", "HTTP_403")).toBe("no_ejecutada");
    expect(resultadoDeOperacion("rechazada", "HTTP_500")).toBe("incierta");
    expect(resultadoDeOperacion("desconocido", "SIN_CONFIRMAR")).toBe("incierta");
    expect(resultadoDeOperacion("recibida", null)).toBe("incierta");
  }, 30_000);
});
