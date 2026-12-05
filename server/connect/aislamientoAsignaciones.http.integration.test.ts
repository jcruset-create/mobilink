/**
 * Central Pro · aceptar o rechazar una asignación exige que sea de una
 * asistencia de la propia central. Por HTTP, contra PostgreSQL. Plan de
 * seguridad, PR 3 (docs/seguridad/plan-aislamiento-central.md).
 *
 * El agujero: con el id de una asignación ajena, un operador de otra central
 * podía aceptarla (bloquea la tarifa, la inyecta en el core y cambia el
 * taller) o rechazarla (relanza la cascada y avisa al partner).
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
let taller = 0, asgA = 0, asgB = 0;

async function api(ruta: string, usuario: string, method = "GET", body?: unknown) {
  const res = await fetch(`${base}${ruta}`, {
    method,
    headers: { "x-usuario": usuario, "Content-Type": "application/json" },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) as any };
}



describe.skipIf(!RUN)("Central Pro · aislamiento de las asignaciones", () => {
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

    const w = await db.query(
      `INSERT INTO connect_workshops (name, latitude, longitude, "createdAtMs", "updatedAtMs")
       VALUES ($1, 41.1, 1.2, $2, $2) RETURNING id`,
      [`Taller prueba ${sufijo}`, now]);
    taller = Number(w.rows[0].id);
    for (const [asis, k] of [[asisA, "A"], [asisB, "B"]] as const) {
      const a = await db.query(
        `INSERT INTO connect_assignments ("assistanceId", "workshopId", status, "sentAtMs", "createdAtMs")
         VALUES ($1, $2, 'sent', $3, $3) RETURNING id`, [asis, taller, now]);
      if (k === "A") asgA = Number(a.rows[0].id); else asgB = Number(a.rows[0].id);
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
    await db.query(`DELETE FROM connect_rejections WHERE "assignmentId" = ANY($1)`, [[asgA, asgB]]).catch(() => {});
    await db.query(`DELETE FROM connect_assignments WHERE id = ANY($1)`, [[asgA, asgB]]).catch(() => {});
    await db.query(`DELETE FROM connect_workshops WHERE id = $1`, [taller]).catch(() => {});
    await db.query(`DELETE FROM connect_status_history WHERE "assistanceId" = ANY($1)`, [[asisA, asisB]]).catch(() => {});
    await db.query(`DELETE FROM connect_assistances WHERE id = ANY($1)`, [[asisA, asisB]]).catch(() => {});
    await db.query(`DELETE FROM connect_control_centers WHERE id = ANY($1)`, [[centroA, centroB]]).catch(() => {});
  });

  const RUTAS: [string, unknown][] = [
    ["/assignments/:id/accept", {}],
    ["/assignments/:id/reject", { reasonCode: "otro", comment: "prueba" }],
    ["/provider/offers/:id/accept", {}],
    ["/provider/offers/:id/reject", { reasonCode: "otro", comment: "prueba" }],
  ];

  for (const [ruta, cuerpo] of RUTAS) {
    it(`POST ${ruta} con una asignación de otra central → 404`, async () => {
      const r = await api(ruta.replace(":id", String(asgB)), OP_A, "POST", cuerpo);
      expect(r.status).toBe(404);
      expect(r.body.error?.message).toBe("Asignación no encontrada");
    });
  }

  it("la asignación ajena sigue enviada y sin rechazos tras esos intentos", async () => {
    const a = (await db.query(`SELECT status FROM connect_assignments WHERE id = $1`, [asgB])).rows[0];
    expect(a.status).toBe("sent");
    const n = (await db.query(`SELECT count(*)::int AS n FROM connect_rejections WHERE "assignmentId" = $1`, [asgB])).rows[0].n;
    expect(n).toBe(0);
  });

  it("con la asignación propia, y para el superadministrador, la guarda no corta", async () => {
    const guarda = (r: { body: any }) => r.body.error?.message === "Asignación no encontrada";
    expect(guarda(await api(`/assignments/${asgA}/reject`, OP_A, "POST", { reasonCode: "otro" }))).toBe(false);
    expect(guarda(await api(`/provider/offers/${asgB}/reject`, SUPER, "POST", { reasonCode: "otro" }))).toBe(false);
  });
});
