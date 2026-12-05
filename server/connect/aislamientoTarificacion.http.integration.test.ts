/**
 * Central Pro · la tarificación de una asistencia (`/pricing/:id*`) solo la
 * ve y la toca su central. Por HTTP, contra PostgreSQL. Plan de seguridad,
 * PR 2 (docs/seguridad/plan-aislamiento-central.md).
 *
 * El agujero: con el id de una asistencia ajena se leían tarifas, costes y
 * márgenes, y se podía bloquear o cerrar su tarificación.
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

async function api(ruta: string, usuario: string, method = "GET", body?: unknown) {
  const res = await fetch(`${base}${ruta}`, {
    method,
    headers: { "x-usuario": usuario, "Content-Type": "application/json" },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) as any };
}



describe.skipIf(!RUN)("Central Pro · aislamiento de la tarificación", () => {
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
    await db.query(`DELETE FROM connect_status_history WHERE "assistanceId" = ANY($1)`, [[asisA, asisB]]).catch(() => {});
    await db.query(`DELETE FROM connect_assistances WHERE id = ANY($1)`, [[asisA, asisB]]).catch(() => {});
    await db.query(`DELETE FROM connect_control_centers WHERE id = ANY($1)`, [[centroA, centroB]]).catch(() => {});
  });

  const RUTAS: [string, string][] = [
    ["POST", "/estimate"], ["POST", "/lock"], ["POST", "/finalize"], ["GET", ""],
    ["GET", "/explain"], ["POST", "/tire"], ["GET", "/overrides"],
  ];

  for (const [method, sub] of RUTAS) {
    it(`${method} /pricing/:id${sub} con una asistencia de otra central → 404`, async () => {
      const r = await api(`/pricing/${asisB}${sub}`, OP_A, method, method === "GET" ? undefined : {});
      expect(r.status).toBe(404);
      expect(r.body.error?.message).toBe("Asistencia no encontrada"); // el de la guarda
    });
  }

  it("tras esos intentos no hay ninguna etapa de tarificación de la asistencia ajena", async () => {
    const r = await db.query(`SELECT count(*)::int AS n FROM connect_assistance_pricings WHERE "assistanceId" = $1`, [asisB]);
    expect(r.rows[0].n).toBe(0);
  });

  it("con la asistencia propia, y para el superadministrador, la guarda no corta", async () => {
    for (const [method, sub] of RUTAS.filter(([m]) => m === "GET")) {
      // Puede dar 404 «todavía no tiene tarifa», pero nunca el de la guarda.
      const guarda = (r: { body: any }) => r.body.error?.message === "Asistencia no encontrada";
      expect(guarda(await api(`/pricing/${asisA}${sub}`, OP_A, method)), `propia ${sub}`).toBe(false);
      expect(guarda(await api(`/pricing/${asisB}${sub}`, SUPER, method)), `super ${sub}`).toBe(false);
    }
  });
});
