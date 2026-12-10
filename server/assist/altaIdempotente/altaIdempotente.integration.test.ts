/**
 * Alta idempotente (A2), de punta a punta: el módulo del navegador
 * (`src/modules/altaSegura.ts`) hablando por HTTP de verdad con un servidor que
 * monta el módulo del servidor y una ruta de alta que hace lo mismo que la de
 * `server/index.ts` (INSERT, diario, push, aviso de seguimiento).
 *
 * Simula lo que pasa con un iPhone en carretera:
 *
 *   · doble pulsación de «Crear asistencia»;
 *   · cobertura lenta (el navegador se cansa de esperar);
 *   · la conexión se corta ANTES de que la petición llegue;
 *   · el servidor la crea y la respuesta se pierde;
 *   · se cierra Safari y se vuelve a abrir (otro «navegador», mismo almacén);
 *   · se recarga y se vuelve a pulsar;
 *   · se cambian los datos después de un envío incierto;
 *   · se pasa a WhatsApp y se vuelve con la petición todavía en vuelo;
 *   · una clave de más de 24 h.
 *
 * La regla que se comprueba en todos: NUNCA una segunda asistencia.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  crearAsistenciaSegura, leerPendiente, olvidarTodasLasPendientes, revisarPendiente,
  type Almacen, type ConsultaClave, type Dependencias,
} from "../../../src/modules/altaSegura.ts";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let db: typeof import("../../db.ts").default;
let modulo: typeof import("./index.ts");
let avisos: typeof import("../notificaciones/esquema.ts");

const VARIABLES = ["ASSIST_ALTA_IDEMPOTENTE", "ASSIST_WHATSAPP_MODO"] as const;
const antes: Record<string, string | undefined> = {};
const MARCA = `a2-${Date.now()}`;

/* ── El servidor de prueba ─────────────────────────────────────────────── */

let servidor: Server;
let base = "";
let pushes = 0;
/** Qué hacer con la próxima petición de alta: retrasar, cortar después de crear… */
let trampa: { retrasoMs?: number; cortarTrasCrear?: boolean } = {};

function montarApp() {
  const app = express();
  app.use(express.json());
  // Usuario por cabecera, solo en la prueba: en index.ts sale de la sesión.
  const usuarioDe = async (req: express.Request) => {
    const u = req.get("x-usuario-prueba");
    return u ? { userId: u, tallerId: req.get("x-taller-prueba") ? Number(req.get("x-taller-prueba")) : null } : null;
  };
  const identidad = (req: express.Request) => modulo.identidadDelAlta({ adminToken: undefined }, () => usuarioDe(req));

  app.post("/alta", async (req, res) => {
    const t = trampa;
    trampa = {};
    const body = req.body ?? {};
    const peticionIdem = modulo.altaIdempotenteActiva()
      ? { clave: req.get("idempotency-key"), cuerpo: body, identidad: await identidad(req) }
      : null;
    const alta = await modulo.altaIdempotente(
      peticionIdem,
      { quiereSeguimiento: body.sendTrackingWhatsapp === true, autorizadoPor: "prueba", urlSeguimiento: (f) => `https://x/seguimiento/${f.trackingToken}`, urlEstado: null },
      (c) => c.query(
        `INSERT INTO roadside_assistances ("customerName", "customerPhone", plate, "trackingToken", "createdAtMs", "updatedAtMs")
         VALUES ($1, $2, $3, $4, $5, $5) RETURNING *`,
        [body.customerName ?? "", body.customerPhone ?? "", `${MARCA}-${body.plate ?? ""}`, `tok-${MARCA}-${Math.random().toString(36).slice(2)}`, Date.now()],
      ),
    );
    if (alta.tipo === "repetida") return res.json({ ...alta.fila, altaRepetida: true });
    if (alta.tipo === "conflicto") return res.status(409).json({ error: alta.mensaje, codigo: "ALTA_YA_CREADA_CON_OTROS_DATOS", asistenciaId: alta.asistenciaId });
    const a = alta.resultado.rows[0];
    // Los efectos de después del INSERT, como en index.ts.
    await db.query(
      `INSERT INTO roadside_assistance_events ("assistanceId", status, note, "createdBy", "createdAtMs") VALUES ($1, 'pendiente', 'Asistencia creada desde oficina', 'prueba', $2)`,
      [a.id, Date.now()],
    );
    pushes++;
    await modulo.marcarAltaCompletada(peticionIdem);
    if (t.retrasoMs) await new Promise((r) => setTimeout(r, t.retrasoMs));
    if (t.cortarTrasCrear) { req.socket.destroy(); return; }
    res.json(a);
  });

  app.use("/api/assist/alta-idempotente", modulo.createAltaIdempotenteRouter({
    proteger: (_req, _res, next) => next(),
    identidad,
    normalizar: (f) => f,
  }));
  return app;
}

/* ── El «navegador» ────────────────────────────────────────────────────── */

function almacenNuevo(): Almacen & { datos: Map<string, string> } {
  const datos = new Map<string, string>();
  return {
    datos,
    getItem: (k) => datos.get(k) ?? null,
    setItem: (k, v) => { datos.set(k, v); },
    removeItem: (k) => { datos.delete(k); },
    claves: () => [...datos.keys()],
  };
}

type Draft = { customerName: string; customerPhone: string; plate: string; sendTrackingWhatsapp?: boolean };

const clavesEnviadas: string[] = [];

function navegador(almacen: Almacen, usuario = "u-ana", opts: { timeoutMs?: number; sinRed?: boolean; taller?: string } = {}): Dependencias<Draft> {
  const cab = (extra: Record<string, string> = {}) => ({
    "content-type": "application/json", "x-usuario-prueba": usuario,
    ...(opts.taller ? { "x-taller-prueba": opts.taller } : {}), ...extra,
  });
  return {
    almacen, usuario,
    esperar: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 300))),
    enviar: async (draft, clave) => {
      clavesEnviadas.push(clave);
      if (opts.sinRed) throw new TypeError("Load failed"); // lo que dice Safari sin red
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 5_000);
      try {
        const r = await fetch(`${base}/alta`, { method: "POST", headers: cab({ "idempotency-key": clave }), body: JSON.stringify(draft), signal: ctl.signal });
        return { status: r.status, cuerpo: (await r.json().catch(() => null)) as Record<string, unknown> | null };
      } finally {
        clearTimeout(t);
      }
    },
    consultar: async (clave): Promise<ConsultaClave> => {
      try {
        const r = await fetch(`${base}/api/assist/alta-idempotente/clave/${clave}`, { headers: cab() });
        if (r.ok) return { estado: "creada", asistencia: ((await r.json()) as any).asistencia };
        if (r.status === 404) return ((await r.json()) as any).codigo === "IDEMPOTENCIA_APAGADA" ? { estado: "apagada" } : { estado: "no_consta" };
        return { estado: "sin_conexion" };
      } catch {
        return { estado: "sin_conexion" };
      }
    },
  };
}

async function asistenciasDe(plate: string): Promise<number> {
  const r = await db.query(`SELECT count(*)::int n FROM roadside_assistances WHERE plate = $1`, [`${MARCA}-${plate}`]);
  return r.rows[0].n;
}

async function eventosDeCreacion(plate: string): Promise<number> {
  const r = await db.query(
    `SELECT count(*)::int n FROM roadside_assistance_events e JOIN roadside_assistances a ON a.id = e."assistanceId" WHERE a.plate = $1`,
    [`${MARCA}-${plate}`],
  );
  return r.rows[0].n;
}

async function esperarA(cond: () => Promise<boolean>, ms = 3_000): Promise<void> {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
}

const borrador = (plate: string, extra: Partial<Draft> = {}): Draft => ({ customerName: "Transportes Ejemplo", customerPhone: "+34600111222", plate, ...extra });

describe.skipIf(!RUN)("Alta idempotente (A2) de punta a punta", () => {
  beforeAll(async () => {
    for (const k of VARIABLES) antes[k] = process.env[k];
    process.env.ASSIST_ALTA_IDEMPOTENTE = "1";
    db = (await import("../../db.ts")).default;
    modulo = await import("./index.ts");
    avisos = await import("../notificaciones/esquema.ts");
    await modulo.initAltaIdempotente();
    await avisos.initNotificacionesAssist();
    servidor = montarApp().listen(0);
    await new Promise((r) => servidor.once("listening", r));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    process.env.ASSIST_ALTA_IDEMPOTENTE = "1";
    process.env.ASSIST_WHATSAPP_MODO = "simulado";
    trampa = {};
    pushes = 0;
    clavesEnviadas.length = 0;
  });

  afterAll(async () => {
    await new Promise((r) => servidor?.close(r));
    for (const k of VARIABLES) {
      if (antes[k] === undefined) delete process.env[k];
      else process.env[k] = antes[k];
    }
  });

  it("doble pulsación: una asistencia, un evento de creación, un push y un aviso de seguimiento", async () => {
    const almacen = almacenNuevo();
    const nav = navegador(almacen);
    const d = borrador("DOBLE", { sendTrackingWhatsapp: true });
    const [r1, r2] = await Promise.all([crearAsistenciaSegura(d, nav), crearAsistenciaSegura(d, nav)]);
    expect(r1.tipo).toBe("creada");
    expect(r2.tipo).toBe("creada");
    expect(new Set(clavesEnviadas).size).toBe(1);
    expect(await asistenciasDe("DOBLE")).toBe(1);
    expect(await eventosDeCreacion("DOBLE")).toBe(1);
    expect(pushes).toBe(1);
    const id = (r1 as any).asistencia.id;
    const av = await db.query(`SELECT count(*)::int n FROM assist_notificaciones WHERE "asistenciaId" = $1`, [id]);
    expect(av.rows[0].n).toBe(1);
    expect(leerPendiente(almacen, "u-ana")).toBeNull();
  });

  it("cinco peticiones simultáneas con la misma clave: una sola asistencia", async () => {
    const clave = `clave-simultanea-${MARCA}`;
    const pedir = () => fetch(`${base}/alta`, {
      method: "POST", headers: { "content-type": "application/json", "x-usuario-prueba": "u-ana", "idempotency-key": clave },
      body: JSON.stringify(borrador("CINCO")),
    }).then((r) => r.json() as Promise<any>);
    const rs = await Promise.all([pedir(), pedir(), pedir(), pedir(), pedir()]);
    expect(new Set(rs.map((r) => r.id)).size).toBe(1);
    expect(rs.filter((r) => r.altaRepetida).length).toBe(4);
    expect(await asistenciasDe("CINCO")).toBe(1);
    expect(pushes).toBe(1);
  });

  it("cobertura lenta: el navegador se cansa de esperar, la asistencia se crea y se recupera sin duplicar", async () => {
    const almacen = almacenNuevo();
    trampa = { retrasoMs: 800 };
    const r = await crearAsistenciaSegura(borrador("LENTA"), navegador(almacen, "u-ana", { timeoutMs: 200 }));
    expect(r).toMatchObject({ tipo: "creada", recuperada: true });
    expect(await asistenciasDe("LENTA")).toBe(1);
    expect(leerPendiente(almacen, "u-ana")).toBeNull();
  });

  it("el servidor la crea y la respuesta se pierde: se recupera por la clave", async () => {
    const almacen = almacenNuevo();
    trampa = { cortarTrasCrear: true };
    const r = await crearAsistenciaSegura(borrador("CORTE"), navegador(almacen));
    expect(r).toMatchObject({ tipo: "creada", recuperada: true });
    expect(await asistenciasDe("CORTE")).toBe(1);
  });

  it("sin red antes de enviar: incierta, los datos se conservan y al reintentar se crea UNA con la misma clave", async () => {
    const almacen = almacenNuevo();
    const d = borrador("SINRED");
    const r1 = await crearAsistenciaSegura(d, navegador(almacen, "u-ana", { sinRed: true }));
    expect(r1.tipo).toBe("incierta");
    const p = leerPendiente<Draft>(almacen, "u-ana");
    expect(p?.draft).toEqual(d);
    expect(p?.estado).toBe("incierta");

    const r2 = await crearAsistenciaSegura(d, navegador(almacen));
    expect(r2.tipo).toBe("creada");
    expect(clavesEnviadas[0]).toBe(clavesEnviadas[1]);
    expect(await asistenciasDe("SINRED")).toBe(1);
  });

  it("cierre y reapertura de Safari con la petición perdida: al abrir, se recupera la creada", async () => {
    const almacen = almacenNuevo();
    trampa = { cortarTrasCrear: true };
    // Primera «pestaña»: se corta y, además, no puede consultar (se cerró Safari).
    const nav1 = { ...navegador(almacen), consultar: async () => ({ estado: "sin_conexion" }) as ConsultaClave };
    expect((await crearAsistenciaSegura(borrador("REABRE"), nav1)).tipo).toBe("incierta");
    // Safari se vuelve a abrir: mismo dispositivo, misma sesión.
    const r = await revisarPendiente(navegador(almacen));
    expect(r.tipo).toBe("creada");
    expect(leerPendiente(almacen, "u-ana")).toBeNull();
    expect(await asistenciasDe("REABRE")).toBe(1);
  });

  it("recargar la página tras un envío incierto que no llegó: restaura el borrador y al pulsar crea una", async () => {
    const almacen = almacenNuevo();
    const d = borrador("RECARGA");
    await crearAsistenciaSegura(d, navegador(almacen, "u-ana", { sinRed: true }));
    const r = await revisarPendiente<Draft>(navegador(almacen));
    expect(r.tipo).toBe("pendiente");
    expect((r as any).pendiente.draft).toEqual(d);
    expect((await crearAsistenciaSegura((r as any).pendiente.draft, navegador(almacen))).tipo).toBe("creada");
    expect(await asistenciasDe("RECARGA")).toBe(1);
  });

  it("cambiar los datos después de un envío incierto que SÍ se creó: 409 con la asistencia creada, sin segunda", async () => {
    const almacen = almacenNuevo();
    trampa = { cortarTrasCrear: true };
    const nav1 = { ...navegador(almacen), consultar: async () => ({ estado: "sin_conexion" }) as ConsultaClave };
    expect((await crearAsistenciaSegura(borrador("CAMBIO"), nav1)).tipo).toBe("incierta");
    const r = await crearAsistenciaSegura(borrador("CAMBIO", { customerName: "Otro nombre" }), navegador(almacen));
    expect(r.tipo).toBe("conflicto");
    expect((r as any).asistenciaId).toBeGreaterThan(0);
    expect(await asistenciasDe("CAMBIO")).toBe(1);
  });

  it("cambiar los datos después de un envío que NO llegó: se crea una con los datos nuevos", async () => {
    const almacen = almacenNuevo();
    await crearAsistenciaSegura(borrador("CAMBIO2"), navegador(almacen, "u-ana", { sinRed: true }));
    const r = await crearAsistenciaSegura(borrador("CAMBIO2", { customerName: "Nombre corregido" }), navegador(almacen));
    expect(r.tipo).toBe("creada");
    expect((r as any).asistencia.customerName).toBe("Nombre corregido");
    expect(await asistenciasDe("CAMBIO2")).toBe(1);
  });

  it("Safari → WhatsApp → Safari con la petición en vuelo: no consta todavía, luego se recupera", async () => {
    const almacen = almacenNuevo();
    trampa = { retrasoMs: 700, cortarTrasCrear: true };
    const envio = crearAsistenciaSegura(borrador("WHATSAPP"), {
      ...navegador(almacen), consultar: async () => ({ estado: "sin_conexion" }) as ConsultaClave,
    });
    // Al volver de WhatsApp, la pestaña revisa: el alta todavía va por el aire.
    await new Promise((r) => setTimeout(r, 50));
    const alVolver = await revisarPendiente(navegador(almacen));
    expect(["pendiente", "creada"]).toContain(alVolver.tipo);
    await envio;
    await esperarA(async () => (await asistenciasDe("WHATSAPP")) === 1);
    const otraVez = await revisarPendiente(navegador(almacen));
    expect(otraVez.tipo === "creada" || alVolver.tipo === "creada").toBe(true);
    expect(await asistenciasDe("WHATSAPP")).toBe(1);
  });

  it("la clave es de quien la usó: otro usuario con la misma clave no recupera nada ajeno", async () => {
    const clave = `clave-ajena-${MARCA}`;
    const cab = (u: string, t?: string) => ({ "content-type": "application/json", "x-usuario-prueba": u, ...(t ? { "x-taller-prueba": t } : {}), "idempotency-key": clave });
    const a: any = await (await fetch(`${base}/alta`, { method: "POST", headers: cab("u-ana", "1"), body: JSON.stringify(borrador("AJENA")) })).json();
    // Otro usuario, misma clave: es otra clave, no le devuelve la de Ana.
    const b: any = await (await fetch(`${base}/alta`, { method: "POST", headers: cab("u-otro", "2"), body: JSON.stringify(borrador("AJENA")) })).json();
    expect(b.id).not.toBe(a.id);
    expect(b.altaRepetida).toBeUndefined();
    // Recuperar por clave: solo quien la usó y desde su mismo taller.
    const ver = (u: string, t?: string) => fetch(`${base}/api/assist/alta-idempotente/clave/${clave}`, { headers: cab(u, t) });
    expect(((await (await ver("u-ana", "1")).json()) as any).asistencia.id).toBe(a.id);
    expect((await ver("u-ana", "9")).status).toBe(404);
    expect((await ver("u-nadie", "1")).status).toBe(404);
    expect((await ver("u-otro", "2")).status).toBe(200);
    expect(((await (await ver("u-otro", "2")).json()) as any).asistencia.id).toBe(b.id);
  });

  it("borrador con clave de más de 24 h: no se envía sin confirmar; confirmado, va con clave nueva", async () => {
    const almacen = almacenNuevo();
    const ahora = Date.now();
    await crearAsistenciaSegura(borrador("VIEJA"), { ...navegador(almacen, "u-ana", { sinRed: true }), ahora: () => ahora - 30 * 3_600_000 });
    const n = clavesEnviadas.length;
    const r = await crearAsistenciaSegura(borrador("VIEJA"), navegador(almacen));
    expect(r.tipo).toBe("clave_caducada");
    expect(clavesEnviadas.length).toBe(n);
    const ok = await crearAsistenciaSegura(borrador("VIEJA"), navegador(almacen), { confirmarClaveNueva: true });
    expect(ok.tipo).toBe("creada");
    expect(clavesEnviadas.at(-1)).not.toBe(clavesEnviadas[0]);
    expect(await asistenciasDe("VIEJA")).toBe(1);
  });

  it("un rechazo del servidor (4xx) no deja nada pendiente", async () => {
    const almacen = almacenNuevo();
    const nav = { ...navegador(almacen), enviar: async () => ({ status: 400, cuerpo: { error: "Indica cliente o telefono" } }) };
    const r = await crearAsistenciaSegura(borrador("RECHAZO"), nav);
    expect(r).toEqual({ tipo: "rechazada", mensaje: "Indica cliente o telefono" });
    expect(leerPendiente(almacen, "u-ana")).toBeNull();
  });

  it("al cerrar sesión se borran los borradores pendientes de todos los usuarios del dispositivo", async () => {
    const almacen = almacenNuevo();
    await crearAsistenciaSegura(borrador("SESION"), navegador(almacen, "u-ana", { sinRed: true }));
    await crearAsistenciaSegura(borrador("SESION"), navegador(almacen, "u-otro", { sinRed: true }));
    almacen.setItem("otra-cosa", "x");
    olvidarTodasLasPendientes(almacen);
    expect(almacen.claves()).toEqual(["otra-cosa"]);
  });

  it("apagada: la cabecera se ignora (como hoy) y la recuperación responde «apagada»", async () => {
    process.env.ASSIST_ALTA_IDEMPOTENTE = "0";
    const clave = `clave-apagada-${MARCA}`;
    const pedir = () => fetch(`${base}/alta`, {
      method: "POST", headers: { "content-type": "application/json", "x-usuario-prueba": "u-ana", "idempotency-key": clave },
      body: JSON.stringify(borrador("APAGADA")),
    });
    await pedir();
    await pedir();
    expect(await asistenciasDe("APAGADA")).toBe(2);
    const c = await navegador(almacenNuevo()).consultar(clave);
    expect(c).toEqual({ estado: "apagada" });
  });

  it("una reserva sin completar pasados 2 minutos se señala al reintentar", async () => {
    const clave = `clave-incompleta-${MARCA}`;
    const cuerpo = borrador("INCOMPLETA");
    await fetch(`${base}/alta`, { method: "POST", headers: { "content-type": "application/json", "x-usuario-prueba": "u-ana", "idempotency-key": clave }, body: JSON.stringify(cuerpo) });
    await db.query(`UPDATE assist_altas_idempotentes SET "completadaAtMs" = NULL, "creadaAtMs" = "creadaAtMs" - 600000 WHERE clave = $1`, [clave]);
    const r = await modulo.altaIdempotente(
      { clave, cuerpo, identidad: { usuario: "usuario:u-ana", ambito: "sin_taller" } },
      { quiereSeguimiento: false, autorizadoPor: null, urlSeguimiento: () => "", urlEstado: null },
      async () => { throw new Error("no debería insertar"); },
    );
    expect(r).toMatchObject({ tipo: "repetida", incompleta: true });
  });
});
