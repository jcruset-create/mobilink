/**
 * Self Storage · plano: vincular por número y plano PÚBLICO (web del centro),
 * por HTTP y contra PostgreSQL de verdad.
 *
 *   1  vincular por número: único, idempotente, permisos y aislamiento
 *   2  plano público: sólo si el centro se publica; sólo libre / no disponible
 *   3  nada privado sale en público (clientes, precios, notas, motivos)
 *   4  enlace «Ver precio y contratar» por empresa y por centro
 *   5  límite de peticiones por IP
 *
 * Sólo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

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

const EMPRESA_A = "00000000-0000-4000-a000-0000007700a1";
const EMPRESA_B = "00000000-0000-4000-a000-0000007700b1";
const EMPRESAS = [EMPRESA_A, EMPRESA_B];

type Quien = { usuario: string; empresa: string; nombre: string };
const adminA: Quien = { usuario: "00000000-0000-4000-a000-000000770001", empresa: EMPRESA_A, nombre: "Admin A" };
const empleadoA: Quien = { usuario: "00000000-0000-4000-a000-000000770002", empresa: EMPRESA_A, nombre: "Empleado A" };
const adminB: Quien = { usuario: "00000000-0000-4000-a000-000000770003", empresa: EMPRESA_B, nombre: "Admin B" };

type Respuesta = { status: number; body: any; headers: Headers };

function api(ruta: string, quien: Quien, init?: { method?: string; body?: unknown }): Promise<Respuesta> {
  return fetch(`${base}/api/self-storage/admin${ruta}`, {
    method: init?.method ?? "GET",
    headers: { "x-test-user": quien.usuario, "x-test-empresa": quien.empresa, "x-test-nombre": quien.nombre, "Content-Type": "application/json" },
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})), headers: r.headers }));
}

/** Sin cabeceras de sesión: como un visitante de la web. */
const publico = (centerId: string): Promise<Respuesta> =>
  fetch(`${base}/api/self-storage/public/centers/${centerId}/floor-plan`).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})), headers: r.headers }));

async function ok(p: Promise<Respuesta>, estado = 200): Promise<any> {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(estado);
  return r.body;
}

/** Un plano como el de un PDF exportado: letras en <defs> y formas box-N. */
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 20">
  <defs><g id="glyph-0-1"><path d="M0 0h1v1z"/></g></defs>
  <path id="box-1" d="M0 0h10v10z"/><path id="box-2" d="M10 0h10v10z"/><path id="box-3" d="M20 0h10v10z"/>
  <path id="box-4" d="M30 0h10v10z"/><path id="box-5" d="M40 0h10v10z"/><path id="box-99" d="M90 0h10v10z"/>
  <use xlink:href="#glyph-0-1" x="1" y="1"/>
</svg>`;

async function montar(quien: Quien) {
  const c = await ok(api("/centers", quien, { method: "POST", body: { code: "REUS", name: "Reus · Salou 131", city: "Reus" } }), 201);
  const z = await ok(api(`/centers/${c.id}/zones`, quien, { method: "POST", body: { code: "Z1", name: "Zona 1" } }), 201);
  const u: Record<string, any> = {};
  for (const code of ["1", "Box 2", "003", "4", "5"]) {
    u[code] = await ok(
      api("/units", quien, {
        method: "POST",
        body: { centerId: c.id, zoneId: z.id, code, widthCm: 100, lengthCm: 200, heightCm: 250, monthlyPriceGross: 61.71, notes: "nota interna secreta" },
      }),
      201
    );
  }
  await ok(api(`/centers/${c.id}/floor-plan`, quien, { method: "PUT", body: { svg: SVG, name: "Planta" } }), 201);
  return { c, z, u };
}

async function limpiar() {
  await db.query(`ALTER TABLE self_storage_audit_logs DISABLE TRIGGER self_storage_audit_logs_immutable`);
  await db.query(`DELETE FROM self_storage_audit_logs WHERE empresa_id = ANY($1)`, [EMPRESAS]);
  await db.query(`ALTER TABLE self_storage_audit_logs ENABLE TRIGGER self_storage_audit_logs_immutable`);
  await db.query(`ALTER TABLE self_storage_floor_plans DISABLE TRIGGER self_storage_floor_plans_immutable`);
  await db.query(`DELETE FROM self_storage_floor_plans WHERE empresa_id = ANY($1)`, [EMPRESAS]);
  await db.query(`ALTER TABLE self_storage_floor_plans ENABLE TRIGGER self_storage_floor_plans_immutable`);
  for (const t of ["self_storage_contracts", "self_storage_customers", "self_storage_units", "self_storage_zones", "self_storage_settings", "self_storage_centers"]) {
    await db.query(`DELETE FROM ${t} WHERE empresa_id = ANY($1)`, [EMPRESAS]);
  }
}

beforeAll(async () => {
  if (!RUN) return;
  db = (await import("../db.ts")).default;
  await db.query(`
    CREATE TABLE IF NOT EXISTS app_usuario_modulos (
      user_id UUID NOT NULL, modulo TEXT NOT NULL, rol TEXT NOT NULL, pantallas TEXT[],
      empresa_id UUID, centro_id UUID, UNIQUE (user_id, modulo)
    )`);
  // Lo mínimo de la plataforma (en producción ya existe; otras pruebas lo crean igual).
  // B no se da de alta: una empresa sin registro vigente no publica nada.
  await db.query(`CREATE TABLE IF NOT EXISTS app_empresas (id uuid PRIMARY KEY, nombre text)`);
  await db.query(`DO $$ BEGIN
    IF to_regprocedure('app_licencia_activa(uuid,text)') IS NULL THEN
      EXECUTE 'CREATE FUNCTION app_licencia_activa(p_empresa uuid, p_modulo text) RETURNS boolean LANGUAGE sql STABLE AS $f$ SELECT true $f$';
    END IF; END $$`);
  await db.query(`INSERT INTO app_empresas (id, nombre) VALUES ($1, 'Empresa A (plano)') ON CONFLICT (id) DO NOTHING`, [EMPRESA_A]);
  await db.query(`DELETE FROM app_empresas WHERE id = $1`, [EMPRESA_B]);
  for (const [u, rol] of [
    [adminA.usuario, "admin"],
    [empleadoA.usuario, "employee"],
    [adminB.usuario, "admin"],
  ]) {
    await db.query(
      `INSERT INTO app_usuario_modulos (user_id, modulo, rol) VALUES ($1,'self-storage',$2)
       ON CONFLICT (user_id, modulo) DO UPDATE SET rol = EXCLUDED.rol`,
      [u, rol]
    );
  }
  const { createSelfStorageAdminRouter } = await import("./router.ts");
  const { createPublicRouter } = await import("./modules/plano/publico.ts");
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  app.use("/api/self-storage/admin", createSelfStorageAdminRouter());
  app.use("/api/self-storage/public", createPublicRouter());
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
  await db?.query(`DELETE FROM app_empresas WHERE id = ANY($1)`, [EMPRESAS]).catch(() => {});
  await new Promise<void>((r) => servidor?.close(() => r()));
  await db?.end().catch(() => {});
});

describe.skipIf(!RUN)("Self Storage · plano público y vincular por número", () => {
  beforeEach(limpiar);

  it("1 · vincula cada forma con el trastero de su número, una sola vez y sólo quien gestiona el plano", async () => {
    const { c, u } = await montar(adminA);
    // Las letras del PDF no son formas vinculables.
    const antes = await ok(api(`/centers/${c.id}/floor-plan`, adminA));
    expect(antes.plan.shapeIds).toEqual(["box-1", "box-2", "box-3", "box-4", "box-5", "box-99"]);

    // «5» ya está vinculado a mano a otra forma: no se toca.
    await ok(api(`/units/${u["5"].id}/shape`, adminA, { method: "PUT", body: { shapeId: "box-99" } }));

    expect((await api(`/centers/${c.id}/floor-plan/auto-link`, empleadoA, { method: "POST" })).status).toBe(403);
    expect((await api(`/centers/${c.id}/floor-plan/auto-link`, adminB, { method: "POST" })).status).toBe(404);

    const r = await ok(api(`/centers/${c.id}/floor-plan/auto-link`, adminA, { method: "POST" }));
    // El código se guarda en mayúsculas («BOX 2»); el número es lo que casa.
    expect([...r.linked].sort((a: any, b: any) => a.shapeId.localeCompare(b.shapeId))).toEqual([
      { code: "1", shapeId: "box-1" },
      { code: "BOX 2", shapeId: "box-2" },
      { code: "003", shapeId: "box-3" },
      { code: "4", shapeId: "box-4" },
    ]);
    expect(r).toMatchObject({ ambiguous: [], shapesWithoutUnit: 1, unitsWithoutShape: 0 });

    const despues = await ok(api(`/centers/${c.id}/floor-plan`, adminA));
    expect(despues.unlinkedShapes).toEqual(["box-5"]);
    expect(despues.units.find((x: any) => x.id === u["5"].id).floorPlanShapeId).toBe("box-99");

    // Idempotente: la segunda vez no hay nada que hacer.
    expect((await ok(api(`/centers/${c.id}/floor-plan/auto-link`, adminA, { method: "POST" }))).linked).toEqual([]);
    const { rows } = await db.query(`SELECT count(*)::int AS n FROM self_storage_audit_logs WHERE empresa_id = $1 AND action = 'floor_plan.auto_linked'`, [EMPRESA_A]);
    expect(rows[0].n).toBe(2);
  });

  it("2 · el plano público sólo existe si el centro se publica, y dice libre o no disponible", async () => {
    const { c, u } = await montar(adminA);
    await ok(api(`/centers/${c.id}/floor-plan/auto-link`, adminA, { method: "POST" }));

    expect((await publico(c.id)).status).toBe(404); // centro sin publicar
    await ok(api(`/centers/${c.id}`, adminA, { method: "PATCH", body: { publicVisible: true } }));

    // Estados: 1 libre, «Box 2» alquilado, 003 en mantenimiento, 4 libre pero oculto en la web.
    await db.query(`UPDATE self_storage_units SET status = 'occupied' WHERE id = $1`, [u["Box 2"].id]);
    await ok(api(`/units/${u["003"].id}/status`, adminA, { method: "POST", body: { status: "maintenance", reason: "Puerta rota" } }));
    await ok(api(`/units/${u["4"].id}`, adminA, { method: "PATCH", body: { publicVisible: false } }));

    const r = await publico(c.id);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("public, max-age=30");
    expect(r.body.center).toEqual({ name: "Reus · Salou 131", address: null, city: "Reus" });
    expect(r.body.plan.svg).toMatch(/id="box-1"/);
    expect(r.body.units).toEqual([
      { shapeId: "box-1", code: "1", areaM2: 2, volumeM3: 5, available: true },
      { shapeId: "box-2", code: "BOX 2", areaM2: 2, volumeM3: 5, available: false },
      { shapeId: "box-3", code: "003", areaM2: 2, volumeM3: 5, available: false },
      { shapeId: "box-4", code: "4", areaM2: 2, volumeM3: 5, available: false },
      { shapeId: "box-5", code: "5", areaM2: 2, volumeM3: 5, available: true },
    ]);

    // Centro inactivo, id de otra cosa o inventado: «no existe».
    expect((await publico("00000000-0000-4000-a000-000000000000")).status).toBe(404);
    expect((await publico("no-es-un-id")).status).toBe(404);
    expect((await publico(u["1"].id)).status).toBe(404);
    await ok(api(`/centers/${c.id}`, adminA, { method: "PATCH", body: { status: "inactive" } }));
    expect((await publico(c.id)).status).toBe(404);

    // Una empresa sin alta vigente en la plataforma no publica, aunque marque el centro.
    const deB = await montar(adminB);
    await ok(api(`/centers/${deB.c.id}`, adminB, { method: "PATCH", body: { publicVisible: true } }));
    expect((await publico(deB.c.id)).status).toBe(404);
  });

  it("3 · nada privado sale en público", async () => {
    const { c, u } = await montar(adminA);
    await ok(api(`/centers/${c.id}/floor-plan/auto-link`, adminA, { method: "POST" }));
    await ok(api(`/centers/${c.id}`, adminA, { method: "PATCH", body: { publicVisible: true } }));
    const cl = await ok(
      api("/customers", adminA, {
        method: "POST",
        body: { customerType: "individual", firstName: "Marta", lastName: "Secreta", taxId: "12345678Z", phone: "600112233", email: "marta@example.com" },
      }),
      201
    );
    await db.query(
      `INSERT INTO self_storage_contracts (empresa_id, center_id, contract_number, customer_id, storage_unit_id, start_date,
         monthly_price, tax_rate, billing_day, status, signed_at, activated_at)
       VALUES ($1,$2,'C-1',$3,$4,current_date,51,21,1,'active',now(),now())`,
      [EMPRESA_A, c.id, cl.id, u["1"].id]
    );
    await db.query(`UPDATE self_storage_units SET status = 'occupied' WHERE id = $1`, [u["1"].id]);

    const texto = JSON.stringify((await publico(c.id)).body);
    for (const prohibido of ["Marta", "Secreta", "marta@example.com", "12345678Z", "C-1", "nota interna", "Price", "price", "51", "61.71", "notes", "status", "customer", "contractNumber", "contractId"]) {
      expect(texto, prohibido).not.toContain(prohibido);
    }
  });

  it("4 · el enlace para contratar: de la empresa, y el del centro gana", async () => {
    const { c } = await montar(adminA);
    await ok(api(`/centers/${c.id}`, adminA, { method: "PATCH", body: { publicVisible: true } }));
    expect((await publico(c.id)).body.contractUrl).toBeNull();

    expect((await api("/settings/public_plan.contract_url", adminA, { method: "PUT", body: { value: "http://inseguro.es" } })).status).toBe(422);
    expect((await api("/settings/public_plan.contract_url", adminA, { method: "PUT", body: { value: "javascript:alert(1)" } })).status).toBe(422);
    await ok(api("/settings/public_plan.contract_url", adminA, { method: "PUT", body: { value: "https://empresa.es/contratar" } }));
    expect((await publico(c.id)).body.contractUrl).toBe("https://empresa.es/contratar");

    await ok(api("/settings/public_plan.contract_url", adminA, { method: "PUT", body: { value: "https://empresa.es/reus", centerId: c.id } }));
    expect((await publico(c.id)).body.contractUrl).toBe("https://empresa.es/reus");
  });

  it("5 · se limita por IP", async () => {
    const { PETICIONES_POR_MINUTO } = await import("./modules/plano/publico.ts");
    const id = "00000000-0000-4000-a000-000000000001";
    let ultima: Respuesta | null = null;
    for (let i = 0; i <= PETICIONES_POR_MINUTO; i++) ultima = await publico(id);
    expect(ultima!.status).toBe(429);
    expect(ultima!.headers.get("retry-after")).toMatch(/^\d+$/);
  });
});
