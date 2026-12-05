/**
 * Central Pro · la cola del operador (`GET /assistances/queues`) solo enseña
 * las asistencias de la central de quien pregunta. Por HTTP, contra
 * PostgreSQL. Plan de seguridad, PR 1 (docs/seguridad/plan-aislamiento-central.md).
 *
 * El agujero: la cola devolvía nombre, teléfono, dirección y coordenadas del
 * cliente de TODAS las centrales. El superadministrador sigue viéndolas todas.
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



describe.skipIf(!RUN)("Central Pro · aislamiento de la cola del operador", () => {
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

  it("cada central ve solo su cola, sin datos de clientes de la otra", async () => {
    await db.query(`UPDATE connect_assistances SET "customerPhone" = '699' || id::text, "customerName" = 'Cliente ' || id::text WHERE id = ANY($1)`, [[asisA, asisB]]);
    const rA = await api(`/assistances/queues`, OP_A);
    expect(rA.status).toBe(200);
    const idsA = rA.body.data.map((x: any) => Number(x.id));
    expect(idsA).toContain(asisA);
    expect(idsA).not.toContain(asisB);
    expect(JSON.stringify(rA.body)).not.toContain(`699${asisB}`);
    const rB = await api(`/assistances/queues`, OP_B);
    expect(rB.body.data.map((x: any) => Number(x.id))).toContain(asisB);
    expect(rB.body.data.map((x: any) => Number(x.id))).not.toContain(asisA);
  });

  it("el superadministrador sigue viendo las dos", async () => {
    const r = await api(`/assistances/queues`, SUPER);
    expect(r.body.data.map((x: any) => Number(x.id))).toEqual(expect.arrayContaining([asisA, asisB]));
  });

  it("la fila propia trae los mismos campos que antes (sin cambio de contrato)", async () => {
    const r = await api(`/assistances/queues`, OP_A);
    const fila = r.body.data.find((x: any) => Number(x.id) === asisA);
    for (const c of ["customerName", "customerPhone", "address", "status", "files", "timeline"]) expect(fila, c).toHaveProperty(c);
  });
});
