/**
 * Mobilink Driver · añadir después lo que se dejó en blanco.
 *
 * Caso real del piloto (09/12/2026): el conductor mandó solo la ubicación de
 * una solicitud que pedía todo y el enlace se cerró sin dejarle añadir nada.
 * Ahora puede completar lo que falta con el mismo enlace mientras la central
 * no haya incorporado la respuesta. Se comprueba que:
 *
 *   · el portal sabe qué falta y si todavía se puede añadir;
 *   · solo entra lo que estaba vacío: lo ya contestado no se pisa;
 *   · es idempotente por clave, como la respuesta;
 *   · se pueden subir fotos después si no se mandó ninguna (y no si ya había);
 *   · incorporar con una revisión vieja (antes de lo añadido) se rechaza;
 *   · después de incorporar o caducar (o revocada), ya no se puede añadir.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

import express, { type NextFunction, type Request, type Response } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let base = "";
let servidor: Server;
let db: typeof import("../db.ts").default;

const sufijo = String(process.hrtime.bigint()).slice(-9);
const now = Date.now();
const taller = 910_000 + Number(sufijo.slice(-4));
let ast = 0;
let JPEG: Buffer = Buffer.alloc(0);

type R = { status: number; body: Record<string, any> };
async function api(ruta: string, opts: { method?: string; token?: string; body?: unknown; idem?: string } = {}): Promise<R> {
  const h: Record<string, string> = { "Content-Type": "application/json", "x-ambito": String(taller) };
  if (opts.token != null) h["x-driver-token"] = opts.token;
  if (opts.idem) h["idempotency-key"] = opts.idem;
  const res = await fetch(`${base}${ruta}`, {
    method: opts.method ?? "GET", headers: h,
    body: opts.body != null ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const tokenDe = (enlace: string) => enlace.split("#")[1];

async function crear(campos: string[]) {
  const r = await api(`/assist/expedientes/${ast}/solicitudes`, { method: "POST", body: { campos, canal: "copiar" } });
  expect(r.status).toBe(201);
  return { sid: Number(r.body.solicitud.id), token: tokenDe(r.body.enlace) };
}

async function subirFoto(token: string) {
  const fd = new FormData();
  fd.append("foto", new Blob([new Uint8Array(JPEG)]), "f.jpg");
  const res = await fetch(`${base}/pub/fotos`, { method: "POST", headers: { "x-driver-token": token }, body: fd });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}

const UBI = { lat: 41.12, lng: 1.24, precisionM: 10, direccion: null, fuente: "gps" };

describe.skipIf(!RUN)("Mobilink Driver · completar después lo que faltó", () => {
  beforeAll(async () => {
    process.env.DRIVER_ENVIO_REAL = "";
    process.env.DRIVER_ACTIVO = "1";
    process.env.DRIVER_ASSIST_TALLERES = String(taller);
    db = (await import("../db.ts")).default;
    const { initDb } = await import("../db.ts");
    const { initConnect } = await import("../connect/schema.ts");
    const { initEventLog } = await import("../eventlog/schema.ts");
    const { initDriver } = await import("./schema.ts");
    const { createDriverPublicoRouter, createDriverOperadorRouter } = await import("./router.ts");
    const { usarAlmacen, almacenEnMemoria } = await import("./almacen.ts");
    const { reiniciarLimites } = await import("../satisfaction/rateLimit.ts");
    await initDb(); await initConnect(); await initEventLog(); await initDriver();
    usarAlmacen(almacenEnMemoria() as Parameters<typeof usarAlmacen>[0]);
    reiniciarLimites();
    const sharp = (await import("sharp")).default;
    JPEG = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 10, g: 120, b: 40 } } }).jpeg().toBuffer();

    const r = await db.query(
      `INSERT INTO roadside_assistances ("trackingToken", "tallerId", plate, "customerName", "customerPhone",
         latitude, longitude, address, "createdAtMs", "updatedAtMs")
       VALUES ($1,$2,'6088FRG','Cliente','699000000',41.1,1.2,'AP-7 km 148',$3,$3) RETURNING id`,
      [`drv-comp-${sufijo}`, taller, now]);
    ast = Number(r.rows[0].id);

    const a = express();
    const ambitoDe = async (req: Request) => ({ todos: false, tenantId: Number(req.headers["x-ambito"]) });
    a.use("/pub", createDriverPublicoRouter());
    a.use("/assist", createDriverOperadorRouter({
      sistema: "assist",
      guarda: (_req: Request, _res: Response, next: NextFunction) => next(),
      ambitoDe,
      actorDe: () => ({ id: "t", nombre: "Prueba" }),
      baseUrl: () => "https://ejemplo.test",
    }));
    servidor = a.listen(0);
    await new Promise<void>((ok) => servidor.once("listening", () => ok()));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    if (!RUN) return;
    servidor?.closeAllConnections?.();
    servidor?.close();
    const { usarAlmacen } = await import("./almacen.ts");
    usarAlmacen(null);
    await db.query(`DELETE FROM driver_solicitudes WHERE sistema = 'assist' AND "expedienteId" = $1`, [ast]).catch(() => {});
    await db.query(`DELETE FROM assistance_events WHERE "assistanceId" = $1`, [ast]).catch(() => {});
    await db.query(`DELETE FROM roadside_assistances WHERE id = $1`, [ast]).catch(() => {});
  });

  it("el caso del piloto: solo la ubicación, luego añade matrícula, incidencia y fotos", async () => {
    const { sid, token } = await crear(["ubicacion", "matricula", "tipoIncidencia", "fotos", "observaciones"]);
    const r1 = await api("/pub/respuesta", { method: "POST", token, idem: "clave-respuesta-1", body: { datos: { ubicacion: UBI } } });
    expect(r1.status).toBe(200);

    // El portal sabe qué falta y que se puede añadir.
    const v = await api("/pub/solicitud", { token });
    expect(v.body.estado).toBe("respondida");
    // «Algo más» no cuenta como que falte: va aparte.
    expect(v.body.faltan).toEqual(["matricula", "tipoIncidencia", "fotos"]);
    expect(v.body.faltaObservaciones).toBe(true);
    expect(v.body.puedeCompletar).toBe(true);
    expect(v.body.revisada).toBe(false);
    // Ve la ubicación que mandó (y solo eso de lo enviado).
    expect(v.body.enviado).toEqual({ ubicacion: { lat: 41.12, lng: 1.24, direccion: null } });

    // Fotos después: permitido porque no mandó ninguna.
    const f = await subirFoto(token);
    expect(f.status).toBe(200);

    // Añade lo que falta. Intenta además cambiar la ubicación ya enviada: se ignora.
    const otraUbi = { ...UBI, lat: 40.0 };
    const c1 = await api("/pub/complemento", {
      method: "POST", token, idem: "clave-complemento-1",
      body: { datos: { matricula: "1234 abc", tipoIncidencia: "pinchazo", fotos: [f.body.id], ubicacion: otraUbi } },
    });
    expect(c1.status).toBe(200);
    expect(c1.body.campos.sort()).toEqual(["fotos", "matricula", "tipoIncidencia"]);

    // Reintento con la misma clave: misma respuesta, sin duplicar.
    const c1b = await api("/pub/complemento", {
      method: "POST", token, idem: "clave-complemento-1", body: { datos: { matricula: "9999ZZZ" } },
    });
    expect(c1b.status).toBe(200);
    expect(c1b.body.repetida).toBe(true);

    const rev = await api(`/assist/solicitudes/${sid}/revision`);
    expect(rev.body.respuesta.datos.ubicacion.lat).toBe(41.12);
    expect(rev.body.respuesta.datos.matricula).toBe("1234ABC");
    expect(rev.body.respuesta.datos.fotos).toEqual([f.body.id]);
    expect(rev.body.respuesta.version).toBe(1);
    expect(rev.body.respuesta.complementos).toHaveLength(1);

    // Con fotos ya enviadas, no se suben más por esta vía.
    expect((await subirFoto(token)).status).toBe(409);

    // Lo que queda: observaciones.
    const v2 = await api("/pub/solicitud", { token });
    // Solo queda «algo más»: no falta nada, pero se puede añadir.
    expect(v2.body.faltan).toEqual([]);
    expect(v2.body.faltaObservaciones).toBe(true);
    expect(v2.body.puedeCompletar).toBe(true);
    expect(v2.body.completadaAtMs).toBeGreaterThan(0);

    // El historial de la asistencia lo anota.
    const ev = await db.query(`SELECT "eventType" FROM assistance_events WHERE "assistanceId" = $1`, [ast]);
    expect(ev.rows.map((x) => x.eventType)).toContain("DRIVER_INFO_COMPLETED");
  });

  it("con GPS, «carretera, km y sentido» no falta; con la ubicación escrita, sí", async () => {
    const conGps = await crear(["ubicacion", "puntoCarretera", "matricula"]);
    await api("/pub/respuesta", { method: "POST", token: conGps.token, idem: "clave-respuesta-gps", body: { datos: { ubicacion: UBI } } });
    const a = await api("/pub/solicitud", { token: conGps.token });
    expect(a.body.faltan).toEqual(["matricula"]);
    // Pero si la quiere poner igualmente, se le acepta.
    expect((await api("/pub/complemento", {
      method: "POST", token: conGps.token, idem: "clave-complemento-gps",
      body: { datos: { puntoCarretera: { carretera: "AP-7", km: "148", sentido: "Barcelona" } } },
    })).status).toBe(200);

    const escrita = await crear(["ubicacion", "puntoCarretera"]);
    await api("/pub/respuesta", {
      method: "POST", token: escrita.token, idem: "clave-respuesta-txt",
      body: { datos: { ubicacion: { direccion: "Polígono Riu Clar", fuente: "texto", lat: null, lng: null, precisionM: null } } },
    });
    const b = await api("/pub/solicitud", { token: escrita.token });
    expect(b.body.faltan).toEqual(["puntoCarretera"]);
    expect(b.body.faltaObservaciones).toBe(false);
  });

  it("sin nada nuevo que añadir, o con datos no válidos, se rechaza", async () => {
    const { token } = await crear(["ubicacion", "matricula"]);
    await api("/pub/respuesta", { method: "POST", token, idem: "clave-respuesta-2", body: { datos: { ubicacion: UBI } } });
    expect((await api("/pub/complemento", { method: "POST", token, idem: "clave-complemento-2", body: { datos: {} } })).status).toBe(422);
    expect((await api("/pub/complemento", { method: "POST", token, idem: "clave-complemento-3", body: { datos: { matricula: "@@" } } })).status).toBe(422);
    expect((await api("/pub/complemento", { method: "POST", token, body: { datos: { matricula: "1234ABC" } } })).status).toBe(400);
    expect((await api("/pub/complemento", { method: "POST", token, idem: "clave-complemento-4", body: { datos: { matricula: "1234ABC" } } })).status).toBe(200);
    // Ya está todo: nada que completar.
    const v = await api("/pub/solicitud", { token });
    expect(v.body.faltan).toEqual([]);
    expect(v.body.puedeCompletar).toBe(false);
    expect((await api("/pub/complemento", { method: "POST", token, idem: "clave-complemento-5", body: { datos: { matricula: "5555BBB" } } })).status).toBe(409);
  });

  it("resumen para la lista: «respondida» hasta incorporar; «esperando» con el enlace vivo", async () => {
    const resumen = async () => {
      const r = await api("/assist/resumen");
      expect(r.status).toBe(200);
      return (r.body.expedientes as { id: number; estado: string; atMs: number | null }[]).find((x) => x.id === ast);
    };
    // Limpio de solicitudes vivas de otras pruebas en esta asistencia.
    await db.query(`UPDATE driver_solicitudes SET estado = 'incorporada' WHERE sistema = 'assist' AND "expedienteId" = $1`, [ast]);
    expect(await resumen()).toBeUndefined();

    const a = await crear(["ubicacion", "matricula"]);
    expect((await resumen())?.estado).toBe("esperando");

    await api("/pub/respuesta", { method: "POST", token: a.token, idem: "clave-respuesta-res", body: { datos: { ubicacion: UBI } } });
    const r1 = await resumen();
    expect(r1?.estado).toBe("respondida");
    expect(r1?.atMs).toBeGreaterThan(0);

    // Lo que añade después mueve la hora.
    await new Promise((ok) => setTimeout(ok, 5));
    await api("/pub/complemento", { method: "POST", token: a.token, idem: "clave-complemento-res", body: { datos: { matricula: "1234ABC" } } });
    expect((await resumen())!.atMs!).toBeGreaterThan(r1!.atMs!);

    // Al incorporar, deja de salir.
    const rev = await api(`/assist/solicitudes/${a.sid}/revision`);
    const dec = rev.body.filas.map((x: { campo: string; tieneColumna: boolean; actual: string }) =>
      ({ campo: x.campo, accion: "descartar" }));
    expect((await api(`/assist/solicitudes/${a.sid}/incorporar`, { method: "POST", body: { decisiones: dec, version: rev.body.respuesta.version } })).status).toBe(200);
    expect(await resumen()).toBeUndefined();

    // Caducada o revocada: ya no se espera.
    const b = await crear(["ubicacion"]);
    await db.query(`UPDATE driver_solicitudes SET "expiraAtMs" = $2 WHERE id = $1`, [b.sid, Date.now() - 1000]);
    expect(await resumen()).toBeUndefined();
  });

  it("antes de contestar no se puede «completar»", async () => {
    const { token } = await crear(["ubicacion", "matricula"]);
    const r = await api("/pub/complemento", { method: "POST", token, idem: "clave-complemento-6", body: { datos: { matricula: "1234ABC" } } });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("sin_respuesta");
  });

  it("incorporar con la revisión de antes de lo añadido se rechaza; con la nueva, entra todo", async () => {
    const { sid, token } = await crear(["ubicacion", "tipoIncidencia"]);
    await api("/pub/respuesta", { method: "POST", token, idem: "clave-respuesta-3", body: { datos: { ubicacion: UBI } } });
    const vieja = await api(`/assist/solicitudes/${sid}/revision`);
    expect(vieja.body.respuesta.version).toBe(0);

    await api("/pub/complemento", { method: "POST", token, idem: "clave-complemento-7", body: { datos: { tipoIncidencia: "bateria" } } });

    const decisiones = (filas: { campo: string; tieneColumna: boolean; actual: string }[]) =>
      filas.map((x) => ({ campo: x.campo, accion: "aceptar", ...(x.tieneColumna ? { actualVisto: x.actual } : {}) }));
    const mal = await api(`/assist/solicitudes/${sid}/incorporar`, {
      method: "POST", body: { decisiones: decisiones(vieja.body.filas), version: 0 },
    });
    expect(mal.status).toBe(409);
    expect(mal.body.error.code).toBe("respuesta_ampliada");
    // Sin versión (panel antiguo) tampoco pasa: lo añadido se perdería.
    expect((await api(`/assist/solicitudes/${sid}/incorporar`, {
      method: "POST", body: { decisiones: decisiones(vieja.body.filas) },
    })).status).toBe(409);

    const nueva = await api(`/assist/solicitudes/${sid}/revision`);
    const ok = await api(`/assist/solicitudes/${sid}/incorporar`, {
      method: "POST", body: { decisiones: decisiones(nueva.body.filas), version: nueva.body.respuesta.version },
    });
    expect(ok.status).toBe(200);
    const nota = await db.query(`SELECT notes FROM roadside_assistances WHERE id = $1`, [ast]);
    expect(String(nota.rows[0].notes)).toContain("Batería");

    // Incorporada: ya no se puede añadir, y el portal lo sabe.
    const v = await api("/pub/solicitud", { token });
    expect(v.body.revisada).toBe(true);
    expect(v.body.puedeCompletar).toBe(false);
  });

  it("después de incorporar, revocar o caducar, ya no se puede añadir", async () => {
    // Incorporada.
    const a = await crear(["ubicacion", "matricula"]);
    await api("/pub/respuesta", { method: "POST", token: a.token, idem: "clave-respuesta-4", body: { datos: { ubicacion: UBI } } });
    const rev = await api(`/assist/solicitudes/${a.sid}/revision`);
    const dec = rev.body.filas
      .filter((x: { marca: string }) => x.marca !== "pendiente")
      .map((x: { campo: string; tieneColumna: boolean; actual: string }) => ({ campo: x.campo, accion: "aceptar", ...(x.tieneColumna ? { actualVisto: x.actual } : {}) }));
    expect((await api(`/assist/solicitudes/${a.sid}/incorporar`, { method: "POST", body: { decisiones: dec, version: 0 } })).status).toBe(200);
    const ya = await api("/pub/complemento", { method: "POST", token: a.token, idem: "clave-complemento-8", body: { datos: { matricula: "1234ABC" } } });
    expect(ya.status).toBe(409);
    expect(ya.body.error.code).toBe("ya_revisada");

    // Revocada. Una contestada no se revoca desde el panel (sigue igual que
    // antes: se revisa o se descarta), pero si llegara a estarlo, no se añade.
    const b = await crear(["ubicacion", "matricula"]);
    await api("/pub/respuesta", { method: "POST", token: b.token, idem: "clave-respuesta-5", body: { datos: { ubicacion: UBI } } });
    expect((await api(`/assist/solicitudes/${b.sid}/revocar`, { method: "POST" })).status).toBe(409);
    await db.query(`UPDATE driver_solicitudes SET "revocadaAtMs" = $2 WHERE id = $1`, [b.sid, Date.now()]);
    expect((await api("/pub/complemento", { method: "POST", token: b.token, idem: "clave-complemento-9", body: { datos: { matricula: "1234ABC" } } })).status).toBe(404);

    // Caducada.
    const c = await crear(["ubicacion", "matricula", "fotos"]);
    await api("/pub/respuesta", { method: "POST", token: c.token, idem: "clave-respuesta-6", body: { datos: { ubicacion: UBI } } });
    await db.query(`UPDATE driver_solicitudes SET "expiraAtMs" = $2 WHERE id = $1`, [c.sid, Date.now() - 1000]);
    expect((await api("/pub/complemento", { method: "POST", token: c.token, idem: "clave-complemento-10", body: { datos: { matricula: "1234ABC" } } })).status).toBe(404);
    expect((await subirFoto(c.token)).status).toBe(409);
    const v = await api("/pub/solicitud", { token: c.token });
    expect(v.body.puedeCompletar).toBe(false);
  });
});
