/**
 * Central Pro · editar un cliente o una autorización exige que sea de la
 * central de quien edita. Por HTTP, contra PostgreSQL. Plan de seguridad,
 * PR 4 (docs/seguridad/plan-aislamiento-central.md).
 *
 * El agujero: `PATCH /clients/:id` y `PATCH /authorizations/:id` hacían el
 * UPDATE solo por id, así que un cc_admin de otra central podía cambiar los
 * datos fiscales de un cliente ajeno o excluir a su proveedor.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

/* eslint-disable @typescript-eslint/no-explicit-any -- respuestas JSON de prueba */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

vi.mock("../core/auth.ts", async (original) => {
  const real = await original<typeof import("../core/auth.ts")>();
  return {
    ...real,
    authenticate: ((req, _res, next) => {
      req.authCtx = {
        userId: String(req.headers["x-usuario"]),
        username: String(req.headers["x-usuario"]),
        nombre: "Prueba",
        empresaId: "00000000-0000-4000-a000-000000000000",
        esSuperadmin: false,
        esAdmin: false,
      };
      next();
    }) as typeof real.authenticate,
  };
});

const sufijo = String(process.hrtime.bigint()).slice(-9);
const now = Date.now();
const OP_A = `op-a-${sufijo}`;
const OP_B = `op-b-${sufijo}`;
const SUPER = `super-${sufijo}`;

let db: typeof import("../db.ts").default;
let servidor: Server;
let base = "";
let centroA = 0, centroB = 0, asisA = 0, asisB = 0;
let proveedor = 0, clienteA = 0, clienteB = 0, autA = 0, autB = 0;

async function api(ruta: string, usuario: string, method = "GET", body?: unknown) {
  const res = await fetch(`${base}${ruta}`, {
    method,
    headers: { "x-usuario": usuario, "Content-Type": "application/json" },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) as any };
}



describe.skipIf(!RUN)("Central Pro · aislamiento de clientes y autorizaciones", () => {
  beforeAll(async () => {
    db = (await import("../db.ts")).default;
    const { initDb } = await import("../db.ts");
    const { initConnect } = await import("./schema.ts");
    await initDb(); await initConnect();

    for (const nombre of ["alfa", "beta"]) {
      const cc = await db.query(
        `INSERT INTO connect_control_centers (uuid, name, "createdAtMs", "updatedAtMs")
         VALUES ($1,$2,$3,$3) RETURNING id`, [`cc-ais-${nombre}-${sufijo}`, `Central ${nombre}`, now]);
      const id = Number(cc.rows[0].id);
      const a = await db.query(
        `INSERT INTO connect_assistances ("controlCenterId", uuid, status, "estimatedCost", "createdAtMs", "updatedAtMs")
         VALUES ($1,$2,'pending',100,$3,$3) RETURNING id`, [id, `asi-cc-${nombre}-${sufijo}`, now]);
      await db.query(
        `INSERT INTO connect_status_history ("assistanceId", "fromStatus", "toStatus", "occurredAtMs")
         VALUES ($1, NULL, 'pending', $2)`, [a.rows[0].id, now]);
      if (nombre === "alfa") { centroA = id; asisA = Number(a.rows[0].id); }
      else { centroB = id; asisB = Number(a.rows[0].id); }
    }
    for (const [u, centro, rol] of [[OP_A, centroA, "cc_admin"], [OP_B, centroB, "cc_admin"], [SUPER, null, "superadmin"]] as const) {
      await db.query(
        `INSERT INTO connect_users ("controlCenterId", "supabaseUserId", email, name, role, "createdAtMs", "updatedAtMs")
         VALUES ($1,$2,$3,'Prueba',$4,$5,$5)`, [centro, u, `${u}@prueba.test`, rol, now]);
    }

    const pc = await db.query(
      `INSERT INTO connect_provider_companies (uuid, name, "createdAtMs", "updatedAtMs") VALUES ($1, 'Proveedor prueba', $2, $2) RETURNING id`,
      [`pc-cli-${sufijo}`, now]);
    proveedor = Number(pc.rows[0].id);
    for (const [centro, k] of [[centroA, "A"], [centroB, "B"]] as const) {
      const c = await db.query(
        `INSERT INTO connect_clients ("controlCenterId", name, "createdAtMs", "updatedAtMs") VALUES ($1, $2, $3, $3) RETURNING id`,
        [centro, `Cliente ${k} ${sufijo}`, now]);
      const au = await db.query(
        `INSERT INTO connect_provider_authorizations ("controlCenterId", "providerCompanyId", "createdAtMs", "updatedAtMs")
         VALUES ($1, $2, $3, $3) RETURNING id`, [centro, proveedor, now]);
      if (k === "A") { clienteA = Number(c.rows[0].id); autA = Number(au.rows[0].id); }
      else { clienteB = Number(c.rows[0].id); autB = Number(au.rows[0].id); }
    }

    const { createConnectBackofficeRouter } = await import("./backoffice.ts");
    const app = express();
    app.use("/bo", createConnectBackofficeRouter());
    servidor = app.listen(0);
    await new Promise<void>((ok) => servidor.once("listening", () => ok()));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/bo`;
  }, 60_000);

  afterAll(async () => {
    if (!RUN) return;
    servidor?.closeAllConnections?.();
    servidor?.close();
    await db.query(`DELETE FROM connect_users WHERE "supabaseUserId" = ANY($1)`, [[OP_A, OP_B, SUPER]]).catch(() => {});
    await db.query(`DELETE FROM connect_clients WHERE id = ANY($1)`, [[clienteA, clienteB]]).catch(() => {});
    await db.query(`DELETE FROM connect_provider_authorizations WHERE id = ANY($1)`, [[autA, autB]]).catch(() => {});
    await db.query(`DELETE FROM connect_provider_companies WHERE id = $1`, [proveedor]).catch(() => {});
    await db.query(`DELETE FROM connect_status_history WHERE "assistanceId" = ANY($1)`, [[asisA, asisB]]).catch(() => {});
    await db.query(`DELETE FROM connect_assistances WHERE id = ANY($1)`, [[asisA, asisB]]).catch(() => {});
    await db.query(`DELETE FROM connect_control_centers WHERE id = ANY($1)`, [[centroA, centroB]]).catch(() => {});
  });

  it("editar un cliente de otra central: 404 y no cambia", async () => {
    const r = await api(`/clients/${clienteB}`, OP_A, "PATCH", { name: "Cambiado por A", taxId: "B00000000" });
    expect(r.status).toBe(404);
    const f = await db.query(`SELECT name, "taxId" FROM connect_clients WHERE id = $1`, [clienteB]);
    expect(f.rows[0].name).toBe(`Cliente B ${sufijo}`);
    expect(f.rows[0].taxId ?? null).toBeNull();
  });

  it("editar una autorización de otra central: 404 y no cambia", async () => {
    const antes = (await db.query(`SELECT excluded, status FROM connect_provider_authorizations WHERE id = $1`, [autB])).rows[0];
    const r = await api(`/authorizations/${autB}`, OP_A, "PATCH", { excluded: true, status: "inactive" });
    expect(r.status).toBe(404);
    const f = (await db.query(`SELECT excluded, status FROM connect_provider_authorizations WHERE id = $1`, [autB])).rows[0];
    expect(f).toEqual(antes);
  });

  it("lo propio se sigue editando, y el superadministrador edita cualquiera", async () => {
    expect((await api(`/clients/${clienteA}`, OP_A, "PATCH", { notes: "nota de A" })).status).toBe(200);
    expect((await api(`/authorizations/${autA}`, OP_A, "PATCH", { preferred: true })).status).toBe(200);
    expect((await api(`/clients/${clienteB}`, SUPER, "PATCH", { notes: "nota del super" })).status).toBe(200);
    expect((await api(`/authorizations/${autB}`, SUPER, "PATCH", { preferred: true })).status).toBe(200);
  });
});
