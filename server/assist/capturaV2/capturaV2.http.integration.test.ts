/**
 * Captura v2 (C3a) · las rutas por HTTP: la autorización se hace en el
 * SERVIDOR (sesión personal, propietario, ámbito, supervisor en solo lectura).
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;
const MARCA = `c3ah${Date.now().toString(36)}`;
const antes = process.env.ASSIST_CAPTURA_V2;

let servidor: Server;
let base = "";
let db: typeof import("../../db.ts").default;

type Quien = { id: string; taller: number; admin?: boolean } | null;
async function pide(quien: Quien, metodo: string, ruta: string, cuerpo?: unknown) {
  const r = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "content-type": "application/json", ...(quien ? { "x-prueba": JSON.stringify(quien) } : {}) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  return { status: r.status, // eslint-disable-next-line @typescript-eslint/no-explicit-any -- respuesta JSON libre de la API en pruebas
    json: await r.json().catch(() => null) as any };
}

const ana: Quien = { id: `${MARCA}-ana`, taller: 801 };
const bea: Quien = { id: `${MARCA}-bea`, taller: 801 };
const sup: Quien = { id: `${MARCA}-sup`, taller: 801, admin: true };
const supOtro: Quien = { id: `${MARCA}-sup2`, taller: 802, admin: true };

describe.skipIf(!RUN)("Captura v2 · rutas HTTP", () => {
  beforeAll(async () => {
    process.env.ASSIST_CAPTURA_V2 = "1";
    db = (await import("../../db.ts")).default;
    const { initCapturaV2 } = await import("./esquema.ts");
    const { marcarEsquemaListo } = await import("./entrada.ts");
    const { createCapturaV2Router } = await import("./router.ts");
    const { registrarDependencias } = await import("./dependencias.ts");
    await initCapturaV2();
    marcarEsquemaListo(true);
    registrarDependencias({ firmar: async (f) => f, extraer: async () => ({ campos: {} }) });
    const app = express();
    app.use(express.json());
    app.use("/api/assist/captura-v2", createCapturaV2Router({
      proteger: (_req, _res, next) => next(),
      usuarioDelPanel: async (req) => {
        const q = req.headers["x-prueba"];
        if (!q) return null;
        const u = JSON.parse(String(q));
        return { userId: u.id, username: u.id, tallerId: u.taller, esAdmin: u.admin === true };
      },
    }));
    servidor = app.listen(0);
    await new Promise((r) => servidor.once("listening", r));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    servidor?.close();
    const { restaurarDependencias } = await import("./dependencias.ts");
    restaurarDependencias();
    if (antes === undefined) delete process.env.ASSIST_CAPTURA_V2;
    else process.env.ASSIST_CAPTURA_V2 = antes;
  });

  it("sin sesión personal: 403 en todo lo que no es /estado", async () => {
    expect((await pide(null, "GET", "/api/assist/captura-v2/estado")).json).toMatchObject({ activa: true, sesionPersonal: false });
    for (const [m, r] of [["GET", "/borradores"], ["POST", "/borradores"], ["GET", "/telefonos"], ["GET", "/sin-asignar"], ["GET", "/supervision/borradores"]]) {
      expect((await pide(null, m, `/api/assist/captura-v2${r}`)).status, `${m} ${r}`).toBe(403);
    }
  });

  it("lo de otro operador es 404, igual que lo que no existe", async () => {
    const b = (await pide(ana, "POST", "/api/assist/captura-v2/borradores")).json.borrador;
    expect((await pide(ana, "GET", `/api/assist/captura-v2/borradores/${b.id}`)).status).toBe(200);
    for (const [m, r, c] of [
      ["GET", `/borradores/${b.id}`, undefined],
      ["PATCH", `/borradores/${b.id}`, { revision: b.revision, cambios: [{ campo: "carga", accion: { accion: "escribir", valor: "x" } }] }],
      ["POST", `/borradores/${b.id}/descartar`, {}],
      ["POST", `/borradores/${b.id}/enviar`, {}],
      ["POST", `/borradores/${b.id}/capturas`, {}],
      ["POST", `/borradores/${b.id}/analizar`, {}],
    ] as const) {
      expect((await pide(bea, m, `/api/assist/captura-v2${r}`, c)).status, `${m} ${r}`).toBe(404);
    }
    expect((await pide(ana, "GET", "/api/assist/captura-v2/borradores/no-existe")).status).toBe(404);
    expect((await pide(ana, "GET", "/api/assist/captura-v2/capturas/999999999")).status).toBe(404);
  });

  it("supervisor: lee su ámbito (registrado), nada fuera, y no puede modificar", async () => {
    const b = (await pide(ana, "POST", "/api/assist/captura-v2/borradores")).json.borrador;
    expect((await pide(ana, "GET", "/api/assist/captura-v2/supervision/borradores")).status).toBe(403); // no es supervisor
    const lista = await pide(sup, "GET", "/api/assist/captura-v2/supervision/borradores");
    expect(lista.status).toBe(200);
    expect(lista.json.borradores.map((x: { id: string }) => x.id)).toContain(b.id);
    const uno = await pide(sup, "GET", `/api/assist/captura-v2/supervision/borradores/${b.id}`);
    expect(uno.json).toMatchObject({ soloLectura: true });
    expect((await pide(supOtro, "GET", `/api/assist/captura-v2/supervision/borradores/${b.id}`)).status).toBe(404);
    expect((await pide(supOtro, "GET", "/api/assist/captura-v2/supervision/borradores")).json.borradores.map((x: { id: string }) => x.id)).not.toContain(b.id);
    // Modificar o quedárselo: por las rutas normales es «de otro», 404.
    expect((await pide(sup, "POST", `/api/assist/captura-v2/borradores/${b.id}/descartar`, {})).status).toBe(404);
    const reg = await db.query(
      `SELECT accion FROM assist_capturav2_registro WHERE usuario = $1 AND "recursoId" = $2`, [`usuario:${sup!.id}`, b.id],
    );
    expect(reg.rows.map((r) => r.accion)).toContain("supervision_borrador");
  });

  it("teléfonos: el código sale una vez y el de otro no se puede registrar", async () => {
    const tel = `+3468${String(parseInt(MARCA.slice(-5), 36) % 10_000_000).padStart(7, "0")}`;
    const a = await pide(ana, "POST", "/api/assist/captura-v2/telefonos", { telefono: tel, etiqueta: "móvil" });
    expect(a.status).toBe(201);
    expect(a.json.codigoVerificacion).toMatch(/^\d{6}$/);
    const lista = await pide(ana, "GET", "/api/assist/captura-v2/telefonos");
    expect(JSON.stringify(lista.json)).not.toContain(a.json.codigoVerificacion);
    const ajeno = await pide(bea, "POST", "/api/assist/captura-v2/telefonos", { telefono: tel });
    expect(ajeno.status).toBe(409);
    expect(ajeno.json).toMatchObject({ codigo: "TELEFONO_NO_DISPONIBLE" });
    expect(ajeno.json.codigoVerificacion).toBeUndefined();
    expect((await pide(bea, "POST", `/api/assist/captura-v2/telefonos/${a.json.telefono.id}/revocar`, {})).status).toBe(404);
  });

  it("iniciar captura sin teléfono verificado: 409 claro", async () => {
    const quien: Quien = { id: `${MARCA}-sintel`, taller: 801 };
    const b = (await pide(quien, "POST", "/api/assist/captura-v2/borradores")).json.borrador;
    const r = await pide(quien, "POST", `/api/assist/captura-v2/borradores/${b.id}/capturas`, {});
    expect(r.status).toBe(409);
    expect(r.json.codigo).toBe("SIN_TELEFONO_VERIFICADO");
  });

  it("con el interruptor apagado, 404", async () => {
    process.env.ASSIST_CAPTURA_V2 = "0";
    try {
      expect((await pide(ana, "GET", "/api/assist/captura-v2/borradores")).status).toBe(404);
      expect((await pide(ana, "GET", "/api/assist/captura-v2/estado")).json).toEqual({ activa: false });
    } finally {
      process.env.ASSIST_CAPTURA_V2 = "1";
    }
  });
});
