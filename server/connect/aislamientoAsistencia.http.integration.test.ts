/**
 * Central Pro · toda ruta que actúa sobre UNA asistencia respeta el centro de
 * control de quien llama. Por HTTP, contra PostgreSQL.
 *
 * El agujero: `GET /assistances/:id/timeline` —y otras 21 rutas por id— leían
 * o escribían la asistencia sin mirar de qué centro era. Las pantallas no lo
 * dejaban ver porque la lista y la ficha sí filtran, pero con la API y un id
 * ajeno se leía el historial, los costes o las comunicaciones de otra central,
 * y se podía cancelarla o cambiarle los costes.
 *
 * Aquí se monta el router de verdad con la autenticación sustituida por una
 * que fija el usuario por cabecera; el usuario de Connect y su centro salen de
 * `connect_users`, como en producción.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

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

/** Todas las rutas del backoffice que actúan sobre una asistencia por id. */
const RUTAS: [string, string][] = [
  ["GET", "/route"], ["GET", "/lite"], ["POST", "/manual-status"], ["GET", "/backoffice"],
  ["PUT", "/backoffice"], ["POST", "/backoffice/ai-extract"], ["GET", "/report.pdf"], ["POST", "/report"],
  ["GET", ""], ["GET", "/timeline"], ["GET", "/recorrido"], ["POST", "/recorrido/aplicar"], ["PATCH", ""],
  ["PATCH", "/vehicle"], ["POST", "/submit"], ["POST", "/search-provider"], ["GET", "/candidates"],
  ["GET", "/assignments"], ["POST", "/assign"], ["POST", "/reassign"], ["POST", "/cancel"], ["PATCH", "/costs"],
  ["GET", "/communications"], ["POST", "/communications"],
];

describe.skipIf(!RUN)("Central Pro · aislamiento de las rutas por asistencia", () => {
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

  describe("timeline", () => {
    it("expediente propio: 200 con su historial", async () => {
      const r = await api(`/assistances/${asisA}/timeline`, OP_A);
      expect(r.status).toBe(200);
      expect(r.body.data).toHaveLength(1);
    });
    it("expediente ajeno: 404 y sin datos", async () => {
      const r = await api(`/assistances/${asisB}/timeline`, OP_A);
      expect(r.status).toBe(404);
      expect(r.body.data).toBeUndefined();
    });
    it("id inexistente: 404", async () => {
      expect((await api(`/assistances/999999999/timeline`, OP_A)).status).toBe(404);
    });
    it("superadministrador: ve los dos", async () => {
      expect((await api(`/assistances/${asisA}/timeline`, SUPER)).body.data).toHaveLength(1);
      expect((await api(`/assistances/${asisB}/timeline`, SUPER)).body.data).toHaveLength(1);
    });
  });

  describe("el resto de rutas por id", () => {
    for (const [method, sub] of RUTAS) {
      it(`${method} /assistances/:id${sub} con id ajeno → 404`, async () => {
        const r = await api(`/assistances/${asisB}${sub}`, OP_A, method, method === "GET" ? undefined : {});
        expect(r.status).toBe(404);
      });
    }

    it("la asistencia ajena no ha cambiado tras todos esos intentos", async () => {
      const r = await db.query(`SELECT status, "estimatedCost" FROM connect_assistances WHERE id = $1`, [asisB]);
      expect(r.rows[0].status).toBe("pending");
      expect(Number(r.rows[0].estimatedCost)).toBe(100);
    });

    it("tablero y mapa: cada central ve solo las suyas; el superadministrador, todas", async () => {
      await db.query(`UPDATE connect_assistances SET latitude = 41.1, longitude = 1.2 WHERE id = ANY($1)`, [[asisA, asisB]]);
      const ids = (b: any) => [...b.pending, ...b.assigning, ...b.active, ...b.attention].map((x: any) => Number(x.id));
      const tA = await api(`/control-center`, OP_A);
      expect(ids(tA.body)).toContain(asisA);
      expect(ids(tA.body)).not.toContain(asisB);
      const mA = await api(`/map`, OP_A);
      expect(mA.body.assistances.map((x: any) => Number(x.id))).not.toContain(asisB);
      const tS = await api(`/control-center`, SUPER);
      expect(ids(tS.body)).toEqual(expect.arrayContaining([asisA, asisB]));
    });

    it("con un expediente propio las lecturas siguen funcionando", async () => {
      for (const sub of ["", "/timeline", "/assignments", "/communications", "/backoffice"]) {
        const r = await api(`/assistances/${asisA}${sub}`, OP_A);
        expect(r.status, sub || "/").toBe(200);
      }
    });
  });
});
