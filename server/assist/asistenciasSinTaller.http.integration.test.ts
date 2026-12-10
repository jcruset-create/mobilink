/**
 * Herramienta de asistencias sin taller, por HTTP contra la base de PRUEBAS.
 *
 * Lo que se comprueba es lo que se autorizó en la Fase 1.3:
 *   · lista con propuesta, evidencias y clase, sin asignar nada sola;
 *   · asignar exige confirmación, motivo y un taller activo, y nunca pisa un
 *     taller ya puesto;
 *   · cada asignación deja usuario, fecha y motivo en `app_auditoria`;
 *   · deshacer solo lo que hizo esta herramienta y si nadie lo ha cambiado;
 *   · solo administradores.
 *
 * La autenticación es de mentira: `x-rol` dice el rol, como hace
 * `requireAdminRole` con el rol real.
 */

import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { clasificar } from "./asistenciasSinTaller.ts";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;
const EMPRESA = "00000000-0000-4000-a000-0000005a7a11";
const sufijo = String(process.hrtime.bigint()).slice(-9);

describe("clasificar", () => {
  it("A: técnico y furgoneta del mismo taller", () => expect(clasificar(1, 1)).toEqual({ clase: "A", propuesta: 1 }));
  it("B: solo una evidencia", () => {
    expect(clasificar(2, null)).toEqual({ clase: "B", propuesta: 2 });
    expect(clasificar(null, 3)).toEqual({ clase: "B", propuesta: 3 });
  });
  it("C: conflicto, sin propuesta", () => expect(clasificar(1, 2)).toEqual({ clase: "C", propuesta: null }));
  it("D: sin evidencia", () => expect(clasificar(null, null)).toEqual({ clase: "D", propuesta: null }));
});

/* eslint-disable @typescript-eslint/no-explicit-any */
describe.skipIf(!RUN)("asistencias sin taller (HTTP)", () => {
  let db: typeof import("../db.ts").default;
  let servidor: Server;
  let base = "";
  let T1 = 0;
  let T2 = 0;
  let TINACTIVO = 0;
  const ids: Record<"A" | "B" | "C" | "D" | "CON", number> = { A: 0, B: 0, C: 0, D: 0, CON: 0 };

  const pedir = async (metodo: string, ruta: string, cuerpo?: unknown, rol = "admin") => {
    const res = await fetch(`${base}${ruta}`, {
      method: metodo,
      headers: { "x-rol": rol, "Content-Type": "application/json" },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const tallerDe = async (id: number) =>
    (await db.query(`SELECT "tallerId" FROM roadside_assistances WHERE id = $1`, [id])).rows[0].tallerId;
  const auditoria = async (id: number) =>
    (await db.query(
      `SELECT accion, user_id, detalle, created_at FROM app_auditoria
        WHERE entidad = 'roadside_assistance' AND entidad_id = $1 ORDER BY id`,
      [String(id)],
    )).rows;

  beforeAll(async () => {
    const { initDb } = await import("../db.ts");
    db = (await import("../db.ts")).default;
    await initDb();
    await (await import("../core/auditoriaSchema.ts")).initAuditoria();
    await (await import("./tallerAutomatico.ts")).initTallerAutomatico();
    const ahora = Date.now();
    const taller = async (nombre: string, activo = true) =>
      Number((await db.query(
        `INSERT INTO assist_talleres (nombre, activo, "createdAtMs", "updatedAtMs") VALUES ($1, $2, $3, $3) RETURNING id`,
        [`${nombre}-${sufijo}`, activo, ahora],
      )).rows[0].id);
    T1 = await taller("SinTaller-T1");
    T2 = await taller("SinTaller-T2");
    TINACTIVO = await taller("SinTaller-inactivo", false);
    const tec = async (nombre: string, tallerId: number) =>
      db.query(`INSERT INTO techs (name, status, "tallerId") VALUES ($1, 'active', $2)`, [`${nombre}-${sufijo}`, tallerId]);
    const fur = async (nombre: string, tallerId: number) =>
      db.query(
        `INSERT INTO roadside_vehicles (name, "tallerId", "createdAtMs", "updatedAtMs") VALUES ($1, $2, $3, $3)`,
        [`${nombre}-${sufijo}`, tallerId, ahora],
      );
    await tec("tecT1", T1);
    await tec("tecT2", T2);
    await fur("furT1", T1);
    await fur("furT2", T2);
    const asis = async (tecnico: string | null, furgoneta: string | null, tallerId: number | null = null) =>
      Number((await db.query(
        `INSERT INTO roadside_assistances ("trackingToken", "createdAtMs", "updatedAtMs", plate, status,
                                           "assignedTechName", "assignedVehicleName", "tallerId", "customerPhone")
         VALUES ($1, $2, $2, '0000TST', 'finished', $3, $4, $5, '699000111') RETURNING id`,
        [`tok-${sufijo}-${Math.random()}`, ahora, tecnico && `${tecnico}-${sufijo}`, furgoneta && `${furgoneta}-${sufijo}`, tallerId],
      )).rows[0].id);
    ids.A = await asis("tecT1", "furT1");
    ids.B = await asis("tecT2", null);
    ids.C = await asis("tecT1", "furT2");
    ids.D = await asis(null, null);
    ids.CON = await asis("tecT1", "furT1", T2); // ya tiene taller: no debe salir ni tocarse

    const { routerAsistenciasSinTaller } = await import("./asistenciasSinTaller.ts");
    const app = express();
    app.use(routerAsistenciasSinTaller({
      db,
      requireAdmin: (req, res, next) => (req.headers["x-rol"] === "admin" ? next() : res.status(403).json({ error: "Permisos insuficientes" })),
      quien: async () => ({ userId: "00000000-0000-4000-a000-00000000ad01", nombre: "admin-prueba", via: "sesion" }),
      empresaId: () => EMPRESA,
    }));
    servidor = app.listen(0);
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    servidor?.close();
    if (!db) return;
    const todas = Object.values(ids);
    // app_auditoria es inmutable (trigger): sus líneas de prueba se quedan.
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1::int[])`, [todas]);
    await db.query(`DELETE FROM techs WHERE name LIKE $1`, [`%-${sufijo}`]);
    await db.query(`DELETE FROM roadside_vehicles WHERE name LIKE $1`, [`%-${sufijo}`]);
    await db.query(`DELETE FROM assist_talleres WHERE id = ANY($1::int[])`, [[T1, T2, TINACTIVO]]);
  });

  it("solo administradores", async () => {
    expect((await pedir("GET", "/api/assist-sin-taller", undefined, "supervisor")).status).toBe(403);
    expect((await pedir("POST", `/api/assist-sin-taller/${ids.A}/asignar`, { tallerId: T1, motivo: "prueba", confirmar: true }, "supervisor")).status).toBe(403);
    expect(await tallerDe(ids.A)).toBeNull();
  });

  it("lista con clase, propuesta y evidencias, sin datos de contacto y sin asignar nada", async () => {
    const r = await pedir("GET", "/api/assist-sin-taller");
    expect(r.status).toBe(200);
    const fila = (id: number) => r.body.asistencias.find((a: any) => a.id === id);
    expect(fila(ids.A)).toMatchObject({ clase: "A", propuesta: { tallerId: T1 } });
    expect(fila(ids.A).evidencias).toEqual({
      tecnico: { tallerId: T1, taller: `SinTaller-T1-${sufijo}` },
      furgoneta: { tallerId: T1, taller: `SinTaller-T1-${sufijo}` },
    });
    expect(fila(ids.B)).toMatchObject({ clase: "B", propuesta: { tallerId: T2 } });
    expect(fila(ids.C)).toMatchObject({ clase: "C", propuesta: null });
    expect(fila(ids.D)).toMatchObject({ clase: "D", propuesta: null });
    expect(fila(ids.CON)).toBeUndefined();
    expect(JSON.stringify(r.body)).not.toContain("699000111");
    for (const id of [ids.A, ids.B, ids.C, ids.D]) expect(await tallerDe(id)).toBeNull();
  });

  it("asignar exige confirmación, motivo y un taller activo", async () => {
    const url = `/api/assist-sin-taller/${ids.A}/asignar`;
    expect((await pedir("POST", url, { tallerId: T1, motivo: "técnico y furgoneta del T1" })).status).toBe(400);
    expect((await pedir("POST", url, { tallerId: T1, motivo: "x", confirmar: true })).status).toBe(400);
    expect((await pedir("POST", url, { tallerId: TINACTIVO, motivo: "taller inactivo", confirmar: true })).status).toBe(400);
    expect(await tallerDe(ids.A)).toBeNull();
    expect(await auditoria(ids.A)).toEqual([]);
  });

  it("asigna una, deja la traza en la misma operación y no se puede repetir", async () => {
    const r = await pedir("POST", `/api/assist-sin-taller/${ids.A}/asignar`, { tallerId: T1, motivo: "Técnico y furgoneta del T1", confirmar: true });
    expect(r.status).toBe(200);
    expect(await tallerDe(ids.A)).toBe(T1);
    const fila = (await db.query(`SELECT "tallerOrigen", "tallerRevisar" FROM roadside_assistances WHERE id = $1`, [ids.A])).rows[0];
    expect(fila).toEqual({ tallerOrigen: "herramienta_sin_taller", tallerRevisar: null });
    const [a] = await auditoria(ids.A);
    expect(a.accion).toBe("assist.taller_asignado");
    expect(a.user_id).toBe("00000000-0000-4000-a000-00000000ad01");
    expect(a.created_at).toBeTruthy();
    expect(a.detalle).toMatchObject({
      tallerId: T1, motivo: "Técnico y furgoneta del T1", usuario: "admin-prueba",
      clase: "A", propuesta: T1, coincideConPropuesta: true, evidencias: { tecnico: T1, furgoneta: T1 },
    });
    // Repetir, o asignar a otro taller: 409 y no cambia nada.
    expect((await pedir("POST", `/api/assist-sin-taller/${ids.A}/asignar`, { tallerId: T2, motivo: "otro taller", confirmar: true })).status).toBe(409);
    expect(await tallerDe(ids.A)).toBe(T1);
    expect(await auditoria(ids.A)).toHaveLength(1);
  });

  it("nunca pisa un taller ya puesto", async () => {
    const r = await pedir("POST", `/api/assist-sin-taller/${ids.CON}/asignar`, { tallerId: T1, motivo: "intento de pisar", confirmar: true });
    expect(r.status).toBe(409);
    expect(await tallerDe(ids.CON)).toBe(T2);
  });

  it("se puede asignar distinto de la propuesta, y queda anotado", async () => {
    const r = await pedir("POST", `/api/assist-sin-taller/${ids.D}/asignar`, { tallerId: T2, motivo: "Revisado con el jefe de taller", confirmar: true });
    expect(r.status).toBe(200);
    const [a] = await auditoria(ids.D);
    expect(a.detalle).toMatchObject({ clase: "D", propuesta: null, coincideConPropuesta: false });
  });

  it("la lista enseña las asignadas para poder deshacerlas", async () => {
    const r = await pedir("GET", "/api/assist-sin-taller");
    const a = r.body.asignadas.find((x: any) => x.id === ids.A);
    expect(a).toMatchObject({ tallerId: T1, motivo: "Técnico y furgoneta del T1", usuario: "admin-prueba", sePuedeDeshacer: true });
    expect(r.body.asistencias.find((x: any) => x.id === ids.A)).toBeUndefined();
  });

  it("deshacer: con confirmación y motivo, deja traza y vuelve a la lista", async () => {
    const url = `/api/assist-sin-taller/${ids.A}/deshacer`;
    expect((await pedir("POST", url, { motivo: "Era de otro taller" })).status).toBe(400);
    const r = await pedir("POST", url, { motivo: "Era de otro taller", confirmar: true });
    expect(r.status).toBe(200);
    expect(await tallerDe(ids.A)).toBeNull();
    expect((await db.query(`SELECT "tallerOrigen" FROM roadside_assistances WHERE id = $1`, [ids.A])).rows[0].tallerOrigen).toBeNull();
    const traza = await auditoria(ids.A);
    expect(traza.map((t: any) => t.accion)).toEqual(["assist.taller_asignado", "assist.taller_desasignado"]);
    expect(traza[1].detalle).toMatchObject({ tallerIdQuitado: T1, motivo: "Era de otro taller", usuario: "admin-prueba" });
    // Deshacer dos veces no hace nada.
    expect((await pedir("POST", url, { motivo: "otra vez", confirmar: true })).status).toBe(409);
    const lista = await pedir("GET", "/api/assist-sin-taller");
    expect(lista.body.asistencias.find((x: any) => x.id === ids.A)).toMatchObject({ clase: "A" });
    expect(lista.body.asignadas.find((x: any) => x.id === ids.A)).toBeUndefined();
  });

  it("no deshace lo que no asignó esta herramienta", async () => {
    const r = await pedir("POST", `/api/assist-sin-taller/${ids.CON}/deshacer`, { motivo: "no es nuestra", confirmar: true });
    expect(r.status).toBe(409);
    expect(await tallerDe(ids.CON)).toBe(T2);
  });

  it("no deshace si alguien cambió el taller después", async () => {
    await db.query(`UPDATE roadside_assistances SET "tallerId" = $2 WHERE id = $1`, [ids.D, T1]);
    const r = await pedir("POST", `/api/assist-sin-taller/${ids.D}/deshacer`, { motivo: "ya no coincide", confirmar: true });
    expect(r.status).toBe(409);
    expect(await tallerDe(ids.D)).toBe(T1);
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */
