/**
 * Conector Teltonika y API del panel, contra PostgreSQL con las migraciones
 * de Telemática aplicadas.
 *
 * Los datos son de prueba, insertados a mano: demuestran que el conector y el
 * panel leen bien lo que guarda el receptor y que no se cruzan empresas, NO
 * que el FMC650 real mande lo que aquí se inserta.
 */

import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { crearPoolAdministrador, prepararBase, RUN } from "../../../../telematica/pruebasBd.ts";
import * as V from "../../../../telematica/protocolo/vectoresOficiales.ts";
import { montarTeltonika } from "../../../api/teltonika.ts";
import { TELEMATICS_CAPABILITIES } from "../../../domain/telematics.ts";
import { TeltonikaConnector } from "./TeltonikaConnector.ts";

let admin: pg.Pool;
let servidor: ReturnType<express.Express["listen"]>;
let url: string;

const empresaA = randomUUID();
const empresaB = randomUUID();
let semilla = Date.now() % 1_000_000;

/** IMEI de 15 dígitos con el dígito de control (Luhn) correcto. */
function imei(): string {
  semilla += 1;
  const base = ("35" + String(process.pid % 1000).padStart(3, "0") + String(semilla).padStart(9, "0")).slice(0, 14);
  let suma = 0;
  for (let i = 0; i < 14; i++) {
    let d = Number(base[i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    suma += d;
  }
  return base + String((10 - (suma % 10)) % 10);
}

const I = { a1: imei(), a2: imei(), aSim: imei(), b1: imei(), sinEmpresa: imei(), aCero: imei() };
const ids: Record<string, string> = {};
const T0 = Date.UTC(2026, 11, 10, 8, 0, 0);

async function equipo(clave: keyof typeof I, empresa: string | null, estado = "autorizado", simulado = false) {
  const { rows } = await admin.query(
    "insert into tel_dispositivos (imei, empresa_id, estado, simulado, notas) values ($1, $2, $3, $4, 'prueba conector') returning id",
    [I[clave], empresa, estado, simulado],
  );
  ids[clave] = rows[0].id;
}

async function registro(clave: keyof typeof I, ms: number, lat: number, lng: number, velocidad: number, io: object) {
  await admin.query(
    `insert into tel_registros (dispositivo_id, momento, huella, paquete_id, prioridad, latitud, longitud, altitud, rumbo, satelites, velocidad, evento_io_id, io)
     values ($1, to_timestamp($2 / 1000.0), $3, $4, 0, $5, $6, 100, 90, $7, $8, 0, $9::jsonb)`,
    [ids[clave], ms, randomUUID(), randomUUID(), lat, lng, lat === 0 && lng === 0 ? 0 : 9, velocidad, JSON.stringify(io)],
  );
}

async function estado(clave: keyof typeof I, ms: number, lat: number | null, lng: number | null) {
  await admin.query(
    `insert into tel_estado_actual (dispositivo_id, ultimo_contacto_en, ultimo_momento, prioridad, velocidad, satelites, io,
                                    posicion_momento, latitud, longitud, altitud, rumbo, paquetes_total, registros_total)
     values ($1, now(), to_timestamp($2 / 1000.0), 0, 54, 9, $3::jsonb,
             case when $4::float8 is null then null else to_timestamp($2 / 1000.0) end, $4, $5, 100, 90, 3, 3)`,
    [ids[clave], ms, JSON.stringify({ "1": { "239": 1 }, "4": { "216": 123456 }, x: {} }), lat, lng],
  );
}

const ctx = (tenantId: string) => ({ tenantId, correlationId: "IH-PRUEBA" as never });

beforeAll(async () => {
  if (!RUN) return;
  admin = crearPoolAdministrador();
  await prepararBase(admin);
  // Si tc_empresas existía al migrar, hay clave ajena: las empresas tienen que existir.
  if ((await admin.query("select to_regclass('public.tc_empresas') is not null as hay")).rows[0].hay) {
    await admin.query("insert into tc_empresas (id) values ($1), ($2) on conflict do nothing", [empresaA, empresaB]);
  }
  await equipo("a1", empresaA);
  await equipo("a2", empresaA, "baja");
  await equipo("aSim", empresaA, "autorizado", true);
  await equipo("b1", empresaB);
  await equipo("sinEmpresa", null);
  await equipo("aCero", empresaA);

  await registro("a1", T0, 41.1189, 1.2445, 0, { "4": { "216": 1000 }, x: {} });
  await registro("a1", T0 + 60_000, 41.12, 1.25, 50, { "4": { "216": 1800 }, x: {} });
  await registro("a1", T0 + 120_000, 41.13, 1.26, 60, { "2": { "65000": 7 }, "4": { "216": 2600 }, x: {} });
  await estado("a1", T0 + 120_000, 41.13, 1.26);
  await registro("b1", T0, 40.4, -3.7, 30, { x: {} });
  await estado("b1", T0, 40.4, -3.7);
  await estado("aSim", T0, 41.0, 1.0);
  await registro("aCero", T0, 0, 0, 0, { x: {} });
  await estado("aCero", T0, 0, 0);

  await admin.query(
    `insert into tel_paquetes (id, dispositivo_id, codec, resultado, registros, registros_nuevos, ack_registros, bruto, estado_proceso)
     values ($1, $2, 8, 'aceptado', 1, 1, 1, $3, 'pendiente'), ($4, $2, 12, 'otro_codec', 0, 0, null, $5, 'no_aplica')`,
    [randomUUID(), ids.a1, Buffer.from(V.CODEC8_UN_REGISTRO, "hex"), randomUUID(), Buffer.from(V.CODEC12_RESPUESTA, "hex")],
  );

  const app = express();
  app.use(express.json());
  const router = express.Router();
  montarTeltonika(router, { quien: () => "prueba automática", db: admin });
  app.use(router);
  servidor = app.listen(0, "127.0.0.1");
  await new Promise((r) => servidor.once("listening", r));
  url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/admin/telematics/teltonika`;
}, 60_000);

afterAll(async () => {
  if (!RUN) return;
  await new Promise((r) => servidor.close(r));
  await admin.end();
});

describe.skipIf(!RUN)("TeltonikaConnector", () => {
  const conector = () => new TeltonikaConnector({ db: admin });

  it("no declara ni da odómetro ni combustible", async () => {
    const c = conector();
    expect(c.info.capabilities).not.toContain(TELEMATICS_CAPABILITIES.ODOMETER);
    expect(c.info.capabilities).not.toContain(TELEMATICS_CAPABILITIES.FUEL);
    const l = await c.getCurrentTelemetry(ctx(empresaA), I.a1);
    expect(l).not.toBeNull();
    expect(l!.odometerKm).toBeUndefined();
    expect(l!.fuelLevelPct).toBeUndefined();
    // El valor del equipo sigue disponible en crudo, sin convertir.
    expect((l!.raw!.io as { "4": Record<string, number> })["4"]["216"]).toBe(123456);
  });

  it("solo lista los equipos de la empresa, sin simulados ni bajas", async () => {
    const v = await conector().listVehicles(ctx(empresaA));
    expect(v.map((x) => x.providerVehicleId).sort()).toEqual([I.a1, I.aCero].sort());
    expect(await conector().listVehicles(ctx("default"))).toEqual([]);
  });

  it("no da datos de un equipo de otra empresa", async () => {
    expect(await conector().getCurrentTelemetry(ctx(empresaA), I.b1)).toBeNull();
    expect(await conector().getTelemetryHistory(ctx(empresaA), I.b1, { from: new Date(T0 - 1), to: new Date(T0 + 1) })).toEqual([]);
    expect(await conector().getCurrentTelemetry(ctx(empresaB), I.b1)).not.toBeNull();
  });

  it("lectura actual con posición y velocidad", async () => {
    const l = await conector().getCurrentTelemetry(ctx(empresaA), I.a1);
    expect(l).toMatchObject({ provider: "teltonika", providerVehicleId: I.a1, latitude: 41.13, longitude: 1.26, speedKmh: 54 });
    expect(l!.capturedAt.getTime()).toBe(T0 + 120_000);
  });

  it("una posición 0,0 no se da como posición", async () => {
    const l = await conector().getCurrentTelemetry(ctx(empresaA), I.aCero);
    expect(l!.latitude).toBeUndefined();
    expect((await conector().getFleetPositions(ctx(empresaA))).map((x) => x.providerVehicleId)).toEqual([I.a1]);
  });

  it("histórico en orden y lectura más cercana sin interpolar", async () => {
    const h = await conector().getTelemetryHistory(ctx(empresaA), I.a1, { from: new Date(T0), to: new Date(T0 + 120_000) });
    expect(h.map((x) => x.capturedAt.getTime())).toEqual([T0, T0 + 60_000, T0 + 120_000]);
    const cerca = await conector().getTelemetryAt(ctx(empresaA), I.a1, new Date(T0 + 70_000), 5);
    expect(cerca!.capturedAt.getTime()).toBe(T0 + 60_000);
    expect(await conector().getTelemetryAt(ctx(empresaA), I.a1, new Date(T0 + 3_600_000), 5)).toBeNull();
  });

  it("probar conexión dice cuántos equipos hay y que no cambia el kilometraje", async () => {
    const r = await conector().testConnection(ctx(empresaA));
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/2 equipo\(s\)/);
    expect(r.message).toMatch(/Sin odómetro/);
    expect((await conector().testConnection(ctx(randomUUID()))).ok).toBe(false);
  });
});

describe.skipIf(!RUN)("API del panel de Teltonika", () => {
  const pedir = async (ruta: string, init?: RequestInit) => {
    const r = await fetch(url + ruta, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- respuestas JSON de prueba, se comprueban campo a campo
    return { status: r.status, body: (await r.json()) as any };
  };

  it("sin empresa, o con el tenant 'default', no enseña nada", async () => {
    expect((await pedir("/equipos")).status).toBe(400);
    expect((await pedir("/equipos?tenantId=default")).status).toBe(400);
  });

  it("con una empresa, solo sus equipos; con «todas», todos y los rechazos", async () => {
    const a = await pedir(`/equipos?tenantId=${empresaA}`);
    expect(a.status).toBe(200);
    const imeis = a.body.equipos.map((e: { imei: string }) => e.imei);
    expect(imeis).toContain(I.a1);
    expect(imeis).not.toContain(I.b1);
    expect(imeis).not.toContain(I.sinEmpresa);
    expect(a.body.rechazos).toEqual([]);
    const sim = a.body.equipos.find((e: { imei: string }) => e.imei === I.aSim);
    expect(sim.simulado).toBe(true);

    // La base de pruebas acumula equipos de otras pruebas: se busca cada uno.
    for (const i of [I.a1, I.b1, I.sinEmpresa]) {
      const todas = await pedir(`/equipos?todas=1&imei=${i}`);
      expect(todas.body.equipos.map((e: { imei: string }) => e.imei)).toEqual([i]);
      expect(Array.isArray(todas.body.rechazos)).toBe(true);
    }
    expect((await pedir(`/equipos?tenantId=${empresaA}&imei=${I.b1}`)).body.equipos).toEqual([]);
  });

  it("el detalle de un equipo de otra empresa es 404", async () => {
    expect((await pedir(`/equipos/${I.b1}?tenantId=${empresaA}`)).status).toBe(404);
    const d = await pedir(`/equipos/${I.a1}?tenantId=${empresaA}`);
    expect(d.status).toBe(200);
    expect(d.body.ultimoRegistro.elementos.find((e: { id: number }) => e.id === 239)).toBeTruthy();
  });

  it("paquetes con el hex original y lo que se lee de él", async () => {
    const r = await pedir(`/equipos/${I.a1}/paquetes?tenantId=${empresaA}`);
    expect(r.status).toBe(200);
    const avl = r.body.paquetes.find((p: { codec: number }) => p.codec === 8);
    expect(avl.hex).toBe(V.CODEC8_UN_REGISTRO);
    expect(avl.decodificado.tipo).toBe("avl");
    expect(avl.decodificado.registros[0].momento).toBe("2019-06-10T10:04:46.000Z");
    const c12 = r.body.paquetes.find((p: { codec: number }) => p.codec === 12);
    expect(c12.decodificado).toMatchObject({ tipo: "codec12", tipoMensaje: "respuesta", mensaje: "DI1:1 DI2:0 DI3:0 AIN1:0 AIN2:16924 DO1:0 DO2:1" });
  });

  it("los identificadores fuera del catálogo se señalan sin perder el valor", async () => {
    const r = await pedir(`/equipos/${I.a1}/identificadores?tenantId=${empresaA}`);
    const raro = r.body.identificadores.find((x: { id: number }) => x.id === 65000);
    expect(raro).toMatchObject({ enCatalogo: false, ultimoCrudo: 7, ultimoValor: null });
    const odo = r.body.identificadores.find((x: { id: number }) => x.id === 216);
    expect(odo).toMatchObject({ enCatalogo: true, veces: 3, ultimoCrudo: 2600 });
  });

  it("comandos: solo de lectura, y quedan en cola", async () => {
    const malo = await pedir(`/equipos/${I.a1}/comandos?tenantId=${empresaA}`, { method: "POST", body: JSON.stringify({ comando: "cpureset" }) });
    expect(malo.status).toBe(400);
    const can = await pedir(`/equipos/${I.a1}/comandos?tenantId=${empresaA}`, { method: "POST", body: JSON.stringify({ comando: "can_info" }) });
    expect(can.status).toBe(400);
    const ajeno = await pedir(`/equipos/${I.b1}/comandos?tenantId=${empresaA}`, { method: "POST", body: JSON.stringify({ comando: "getver" }) });
    expect(ajeno.status).toBe(404);
    const ok = await pedir(`/equipos/${I.a1}/comandos?tenantId=${empresaA}`, { method: "POST", body: JSON.stringify({ comando: "getver" }) });
    expect(ok.status).toBe(201);
    const { rows } = await admin.query("select comando, estado, solicitado_por from tel_comandos where id = $1", [ok.body.id]);
    expect(rows[0]).toEqual({ comando: "getver", estado: "pendiente", solicitado_por: "prueba automática" });
    const cancelado = await pedir(`/comandos/${ok.body.id}/cancelar?tenantId=${empresaB}`, { method: "POST" });
    expect(cancelado.status).toBe(409);
    expect((await pedir(`/comandos/${ok.body.id}/cancelar?tenantId=${empresaA}`, { method: "POST" })).body.estado).toBe("cancelado");
  });

  it("alta de un IMEI: dígito de control, queda en 'alta' y no se repite", async () => {
    expect((await pedir("/equipos", { method: "POST", body: JSON.stringify({ imei: "356307042441014" }) })).status).toBe(400);
    const nuevo = imei();
    const r = await pedir("/equipos", { method: "POST", body: JSON.stringify({ imei: nuevo, empresaId: empresaA }) });
    expect(r.status).toBe(201);
    expect(r.body.estado).toBe("alta");
    expect((await pedir("/equipos", { method: "POST", body: JSON.stringify({ imei: nuevo }) })).status).toBe(409);
  });

  it("cambiar de empresa solo desde «todas»; el estado sí desde la empresa", async () => {
    const mover = await pedir(`/equipos/${I.a2}?tenantId=${empresaA}`, { method: "PATCH", body: JSON.stringify({ empresaId: empresaB }) });
    expect(mover.status).toBe(403);
    const est = await pedir(`/equipos/${I.a2}?tenantId=${empresaA}`, { method: "PATCH", body: JSON.stringify({ estado: "bloqueado" }) });
    expect(est.body.estado).toBe("bloqueado");
    expect((await pedir(`/equipos/${I.a2}?tenantId=${empresaA}`, { method: "PATCH", body: JSON.stringify({ estado: "borrado" }) })).status).toBe(400);
    const desdeTodas = await pedir(`/equipos/${I.sinEmpresa}?todas=1`, { method: "PATCH", body: JSON.stringify({ empresaId: empresaB }) });
    expect(desdeTodas.body.empresa_id).toBe(empresaB);
    const { rows } = await admin.query("select notas from tel_dispositivos where imei = $1", [I.sinEmpresa]);
    expect(rows[0].notas).toMatch(/prueba automática: empresa_id/);
  });

  it("enseña el vehículo enlazado en la conciliación, dentro de su empresa", async () => {
    const hay = (await admin.query("select to_regclass('public.integration_mappings') is not null as hay")).rows[0].hay;
    if (!hay) return;
    const vehiculo = randomUUID();
    await admin.query(
      `insert into integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, account_key, active, created_at_ms, updated_at_ms)
       values ($1, 'vehicle', 'teltonika', $2, $3, 'default', true, 0, 0)`,
      [empresaA, I.a1, vehiculo],
    );
    const r = await pedir(`/equipos?tenantId=${empresaA}`);
    expect(r.body.equipos.find((e: { imei: string }) => e.imei === I.a1).vehiculo.vehiculoId).toBe(vehiculo);
  });
});
