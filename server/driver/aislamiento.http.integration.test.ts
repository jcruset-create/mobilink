/**
 * Mobilink Driver · aislamiento y seguridad por HTTP, contra PostgreSQL.
 *
 * Levanta los routers de verdad (el público y los dos de operador) con una
 * guarda de prueba que fija el ámbito por cabecera, igual que hace
 * `dispatch/aislamiento.integration.test.ts`. Comprueba:
 *
 *   · un taller no ve, no revoca, no revisa ni incorpora lo de otro taller;
 *   · una central no ve lo de otra central, ni lo de Assist por la otra puerta;
 *   · el enlace público solo da acceso a SU solicitud, y nada más;
 *   · la respuesta pública no lleva costes, notas ni datos de terceros;
 *   · caducado y revocado se comportan igual que inexistente;
 *   · reenviar invalida el enlace anterior;
 *   · la respuesta es idempotente y de un solo uso;
 *   · las fotos se validan por contenido;
 *   · incorporar no pisa una discrepancia sin decisión ni un dato que ha cambiado.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let base = "";
let servidor: Server;
let db: typeof import("../db.ts").default;

const sufijo = String(process.hrtime.bigint()).slice(-9);
const now = Date.now();
const tallerA = 900_000 + Number(sufijo.slice(-4));
const tallerB = tallerA + 1;
let astA = 0, astB = 0, centroA = 0, centroB = 0, cpA = 0, cpB = 0;

/** La guarda de verdad se sustituye por una que dice el ámbito por cabecera. */
function app(crearPublico: any, crearOperador: any) {
  const a = express();
  const ambitoDe = async (req: any) => {
    const v = String(req.headers["x-ambito"] ?? "");
    if (v === "todos") return { todos: true };
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? { todos: false, tenantId: n } : null;
  };
  const comun = {
    guarda: (_req: any, _res: any, next: any) => next(),
    ambitoDe,
    actorDe: () => ({ id: "t", nombre: "Prueba" }),
    baseUrl: () => "https://ejemplo.test",
  };
  a.use("/pub", crearPublico());
  a.use("/assist", crearOperador({ ...comun, sistema: "assist" }));
  a.use("/central", crearOperador({ ...comun, sistema: "central" }));
  return a;
}

type R = { status: number; body: any; headers: Headers };
async function api(ruta: string, opts: { method?: string; ambito?: string | number; token?: string; body?: unknown; idem?: string } = {}): Promise<R> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.ambito != null) h["x-ambito"] = String(opts.ambito);
  if (opts.token != null) h["x-driver-token"] = opts.token;
  if (opts.idem) h["idempotency-key"] = opts.idem;
  const res = await fetch(`${base}${ruta}`, {
    method: opts.method ?? "GET", headers: h,
    body: opts.body != null ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})), headers: res.headers };
}

const tokenDe = (enlace: string) => enlace.split("#")[1];

async function crear(sistema: "assist" | "central", id: number, ambito: string | number, campos: string[]) {
  return api(`/${sistema}/expedientes/${id}/solicitudes`, {
    method: "POST", ambito, body: { campos, telefono: "600112233", canal: "whatsapp", idioma: "es" },
  });
}

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);

describe.skipIf(!RUN)("Mobilink Driver · aislamiento y seguridad por HTTP", () => {
  beforeAll(async () => {
    process.env.DRIVER_ENVIO_REAL = "";
    db = (await import("../db.ts")).default;
    const { initDb } = await import("../db.ts");
    const { initConnect } = await import("../connect/schema.ts");
    const { initEventLog } = await import("../eventlog/schema.ts");
    const { initDriver } = await import("./schema.ts");
    const { createDriverPublicoRouter, createDriverOperadorRouter } = await import("./router.ts");
    const { usarAlmacen, almacenEnMemoria } = await import("./almacen.ts");
    const { reiniciarLimites } = await import("../satisfaction/rateLimit.ts");
    await initDb(); await initConnect(); await initEventLog(); await initDriver();
    usarAlmacen(almacenEnMemoria());
    reiniciarLimites();

    for (const [taller, nota] of [[tallerA, "NOTA INTERNA A"], [tallerB, "NOTA INTERNA B"]] as const) {
      const r = await db.query(
        `INSERT INTO roadside_assistances ("trackingToken", "tallerId", plate, notes, "customerName",
           "customerPhone", latitude, longitude, address, "createdAtMs", "updatedAtMs")
         VALUES ($1,$2,'6088FRG',$3,'Cliente secreto','699000000',41.1,1.2,'AP-7 km 148',$4,$4) RETURNING id`,
        [`drv-${taller}-${sufijo}`, taller, nota, now]);
      if (taller === tallerA) astA = Number(r.rows[0].id); else astB = Number(r.rows[0].id);
    }
    for (const nombre of ["alfa", "beta"]) {
      const cc = await db.query(
        `INSERT INTO connect_control_centers (uuid, name, "createdAtMs", "updatedAtMs")
         VALUES ($1,$2,$3,$3) RETURNING id`, [`cc-drv-${nombre}-${sufijo}`, `Central ${nombre}`, now]);
      const id = Number(cc.rows[0].id);
      const asi = await db.query(
        `INSERT INTO connect_assistances ("controlCenterId", uuid, status, vehicle, "estimatedCost", "finalCost",
           "createdAtMs", "updatedAtMs")
         VALUES ($1,$2,'pending','{"plate":"1859MLD"}',123.45,678.9,$3,$3) RETURNING id`,
        [id, `cp-drv-${nombre}-${sufijo}`, now]);
      if (nombre === "alfa") { centroA = id; cpA = Number(asi.rows[0].id); }
      else { centroB = id; cpB = Number(asi.rows[0].id); }
    }

    servidor = app(createDriverPublicoRouter, createDriverOperadorRouter).listen(0);
    await new Promise<void>((ok) => servidor.once("listening", () => ok()));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    if (!RUN) return;
    servidor?.closeAllConnections?.();
    servidor?.close();
    const { usarAlmacen } = await import("./almacen.ts");
    usarAlmacen(null);
    await db.query(`DELETE FROM driver_solicitudes WHERE ("sistema" = 'assist' AND "expedienteId" = ANY($1)) OR ("sistema" = 'central' AND "expedienteId" = ANY($2))`,
      [[astA, astB], [cpA, cpB]]).catch(() => {});
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [[astA, astB]]).catch(() => {});
    await db.query(`DELETE FROM connect_assistances WHERE id = ANY($1)`, [[cpA, cpB]]).catch(() => {});
    await db.query(`DELETE FROM connect_control_centers WHERE id = ANY($1)`, [[centroA, centroB]]).catch(() => {});
  });

  /* ── Operador: aislamiento ─────────────────────────────────────────────── */

  it("un taller no puede crear, listar ni ver el contexto de una asistencia de otro taller", async () => {
    expect((await crear("assist", astB, tallerA, ["matricula"])).status).toBe(404);
    expect((await api(`/assist/expedientes/${astB}/solicitudes`, { ambito: tallerA })).status).toBe(404);
    expect((await api(`/assist/expedientes/${astB}/contexto`, { ambito: tallerA })).status).toBe(404);
    // Y su propio taller sí.
    expect((await api(`/assist/expedientes/${astA}/contexto`, { ambito: tallerA })).status).toBe(200);
  });

  it("sin ámbito (usuario sin taller y sin ser admin) no ve nada", async () => {
    expect((await api(`/assist/expedientes/${astA}/contexto`)).status).toBe(404);
  });

  it("un taller no puede revocar, reenviar, revisar ni incorporar una solicitud de otro taller", async () => {
    const c = await crear("assist", astB, tallerB, ["matricula"]);
    expect(c.status).toBe(201);
    const sid = c.body.solicitud.id;
    for (const [m, r] of [["POST", "revocar"], ["POST", "reenviar"], ["GET", "revision"], ["POST", "incorporar"]] as const) {
      const x = await api(`/assist/solicitudes/${sid}/${r}`, { method: m, ambito: tallerA, body: m === "POST" ? { decisiones: [] } : undefined });
      expect(x.status, `${r}`).toBe(404);
    }
    // Sigue viva: el intento ajeno no la ha revocado.
    expect((await api(`/assist/solicitudes/${sid}/revision`, { ambito: tallerB })).body.solicitud.estado).toBe("pendiente");
  });

  it("una central no ve lo de otra central, ni una solicitud de Assist por su puerta", async () => {
    expect((await crear("central", cpB, centroA, ["matricula"])).status).toBe(404);
    const c = await crear("assist", astA, tallerA, ["matricula"]);
    // Mismo número de solicitud, otra puerta: 404 aunque el ámbito sea «todos».
    expect((await api(`/central/solicitudes/${c.body.solicitud.id}/revision`, { ambito: "todos" })).status).toBe(404);
  });

  it("el tenant sale del expediente, no del cuerpo", async () => {
    const r = await api(`/assist/expedientes/${astA}/solicitudes`, {
      method: "POST", ambito: tallerA, body: { campos: ["matricula"], canal: "copiar", tenantId: tallerB, tallerId: tallerB },
    });
    expect(r.status).toBe(201);
    const fila = await db.query(`SELECT "tenantId" FROM driver_solicitudes WHERE id = $1`, [r.body.solicitud.id]);
    expect(Number(fila.rows[0].tenantId)).toBe(tallerA);
  });

  it("el panel nunca devuelve el hash del token ni el teléfono entero", async () => {
    await crear("assist", astA, tallerA, ["matricula"]);
    const l = await api(`/assist/expedientes/${astA}/solicitudes`, { ambito: tallerA });
    const json = JSON.stringify(l.body);
    expect(json).not.toContain("tokenHash");
    expect(json).not.toContain("600112233");
  });

  /* ── Público ───────────────────────────────────────────────────────────── */

  it("el enlace solo da lo pedido y nunca costes, notas ni datos del cliente", async () => {
    const c = await crear("central", cpA, centroA, ["matricula", "ubicacion"]);
    expect(c.body.envio.estado).toBe("simulado");
    const v = await api(`/pub/solicitud`, { token: tokenDe(c.body.enlace) });
    expect(v.status).toBe(200);
    expect(v.body.campos).toEqual(["ubicacion", "matricula"]);
    expect(v.body.confirmar).toEqual({ matricula: "1859MLD" });
    const json = JSON.stringify(v.body);
    for (const prohibido of ["123.45", "678.9", "estimatedCost", "finalCost", "Cliente secreto", "NOTA INTERNA", "699000000", "controlCenterId", "tenantId", "expedienteId"]) {
      expect(json, prohibido).not.toContain(prohibido);
    }
    expect(v.headers.get("referrer-policy")).toBe("no-referrer");
    expect(v.headers.get("cache-control")).toBe("no-store");
  });

  it("token inexistente, mal formado, revocado o caducado: el mismo 404", async () => {
    expect((await api(`/pub/solicitud`, { token: "x".repeat(43) })).status).toBe(404);
    expect((await api(`/pub/solicitud`, { token: "' OR 1=1 --" })).status).toBe(404);
    expect((await api(`/pub/solicitud`)).status).toBe(404);

    const c = await crear("assist", astA, tallerA, ["matricula"]);
    await api(`/assist/solicitudes/${c.body.solicitud.id}/revocar`, { method: "POST", ambito: tallerA });
    const rev = await api(`/pub/solicitud`, { token: tokenDe(c.body.enlace) });
    expect(rev.status).toBe(404);

    const d = await crear("assist", astA, tallerA, ["matricula"]);
    await db.query(`UPDATE driver_solicitudes SET "expiraAtMs" = $2 WHERE id = $1`, [d.body.solicitud.id, Date.now() - 1000]);
    const cad = await api(`/pub/solicitud`, { token: tokenDe(d.body.enlace) });
    expect(cad.status).toBe(404);
    expect(cad.body.error.code).toBe(rev.body.error.code);
    expect((await api(`/pub/respuesta`, { method: "POST", token: tokenDe(d.body.enlace), idem: "clave-123456", body: { datos: { matricula: "1234ABC" } } })).status).toBe(404);
  });

  it("reenviar cambia el enlace: el anterior deja de valer", async () => {
    const c = await crear("assist", astA, tallerA, ["matricula"]);
    const r = await api(`/assist/solicitudes/${c.body.solicitud.id}/reenviar`, { method: "POST", ambito: tallerA, body: {} });
    expect(r.status).toBe(200);
    expect(tokenDe(r.body.enlace)).not.toBe(tokenDe(c.body.enlace));
    expect((await api(`/pub/solicitud`, { token: tokenDe(c.body.enlace) })).status).toBe(404);
    expect((await api(`/pub/solicitud`, { token: tokenDe(r.body.enlace) })).status).toBe(200);
  });

  it("abrir el enlace queda registrado", async () => {
    const c = await crear("assist", astA, tallerA, ["matricula"]);
    await api(`/pub/solicitud`, { token: tokenDe(c.body.enlace) });
    const rv = await api(`/assist/solicitudes/${c.body.solicitud.id}/revision`, { ambito: tallerA });
    expect(rv.body.solicitud.estado).toBe("abierta");
    expect(rv.body.eventos.map((e: any) => e.tipo)).toContain("abierta");
  });

  it("respuesta idempotente y de un solo uso; lo no pedido se ignora", async () => {
    const c = await crear("assist", astA, tallerA, ["matricula", "observaciones"]);
    const t = tokenDe(c.body.enlace);
    const datos = { matricula: "6088 frg", observaciones: "rueda trasera", notes: "inyección", tallerId: tallerB };
    const r1 = await api(`/pub/respuesta`, { method: "POST", token: t, idem: "clave-aaaaaaaa", body: { datos } });
    expect(r1.status).toBe(200);
    expect(r1.body.repetida).toBe(false);
    const r2 = await api(`/pub/respuesta`, { method: "POST", token: t, idem: "clave-aaaaaaaa", body: { datos } });
    expect(r2.status).toBe(200);
    expect(r2.body.repetida).toBe(true);
    expect(r2.body.recibidaAtMs).toBe(r1.body.recibidaAtMs);
    const r3 = await api(`/pub/respuesta`, { method: "POST", token: t, idem: "clave-bbbbbbbb", body: { datos } });
    expect(r3.status).toBe(409);

    const guardada = await db.query(`SELECT datos, ignorados FROM driver_respuestas WHERE "solicitudId" = $1`, [c.body.solicitud.id]);
    expect(Object.keys(guardada.rows[0].datos).sort()).toEqual(["matricula", "observaciones"]);
    expect(guardada.rows[0].ignorados.sort()).toEqual(["notes", "tallerId"]);
    // Y en el expediente todavía no ha cambiado nada: falta que la central decida.
    const a = await db.query(`SELECT notes FROM roadside_assistances WHERE id = $1`, [astA]);
    expect(a.rows[0].notes).toBe("NOTA INTERNA A");
  });

  it("sin clave de idempotencia no se acepta la respuesta", async () => {
    const c = await crear("assist", astA, tallerA, ["matricula"]);
    const r = await api(`/pub/respuesta`, { method: "POST", token: tokenDe(c.body.enlace), body: { datos: { matricula: "1234ABC" } } });
    expect(r.status).toBe(400);
  });

  it("fotos: solo si se pidieron, y solo imágenes de verdad", async () => {
    const sinFotos = await crear("assist", astA, tallerA, ["matricula"]);
    const conFotos = await crear("assist", astA, tallerA, ["fotos"]);
    const subir = async (token: string, buf: Buffer, nombre = "f.jpg") => {
      const fd = new FormData();
      fd.append("foto", new Blob([new Uint8Array(buf)]), nombre);
      const res = await fetch(`${base}/pub/fotos`, { method: "POST", headers: { "x-driver-token": token }, body: fd });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
    };
    expect((await subir(tokenDe(sinFotos.body.enlace), JPEG)).status).toBe(403);
    expect((await subir(tokenDe(conFotos.body.enlace), Buffer.from("<html><script>alert(1)</script></html>"))).status).toBe(415);
    const ok = await subir(tokenDe(conFotos.body.enlace), JPEG);
    expect(ok.status).toBe(200);
    // La misma foto otra vez (reintento) devuelve la misma.
    const otra = await subir(tokenDe(conFotos.body.enlace), JPEG);
    expect(otra.body.id).toBe(ok.body.id);
    expect(otra.body.repetida).toBe(true);

    // Una foto de OTRA solicitud no se puede adjuntar.
    const ajena = await crear("assist", astA, tallerA, ["fotos"]);
    const r = await api(`/pub/respuesta`, { method: "POST", token: tokenDe(ajena.body.enlace), idem: "clave-fotos-1", body: { datos: { fotos: [ok.body.id] } } });
    expect(r.status).toBe(422);

    // Y la foto solo la sirve el operador de su ámbito.
    const enviar = await api(`/pub/respuesta`, { method: "POST", token: tokenDe(conFotos.body.enlace), idem: "clave-fotos-2", body: { datos: { fotos: [ok.body.id] } } });
    expect(enviar.status).toBe(200);
    const propia = await fetch(`${base}/assist/solicitudes/${conFotos.body.solicitud.id}/fotos/${ok.body.id}`, { headers: { "x-ambito": String(tallerA) } });
    expect(propia.status).toBe(200);
    expect(propia.headers.get("content-type")).toBe("image/jpeg");
    const deOtro = await fetch(`${base}/assist/solicitudes/${conFotos.body.solicitud.id}/fotos/${ok.body.id}`, { headers: { "x-ambito": String(tallerB) } });
    expect(deOtro.status).toBe(404);
  });

  /* ── Incorporación ─────────────────────────────────────────────────────── */

  it("no se incorpora una discrepancia sin decidir, ni sobre un dato que ha cambiado", async () => {
    const c = await crear("assist", astA, tallerA, ["matricula", "tipoIncidencia", "puedeCircular"]);
    const sid = c.body.solicitud.id;
    await api(`/pub/respuesta`, {
      method: "POST", token: tokenDe(c.body.enlace), idem: "clave-incorp-1",
      body: { datos: { matricula: "1111AAA", tipoIncidencia: "pinchazo", puedeCircular: "no" } },
    });
    const rv = await api(`/assist/solicitudes/${sid}/revision`, { ambito: tallerA });
    const m = Object.fromEntries(rv.body.filas.map((f: any) => [f.campo, f.marca]));
    expect(m).toEqual({ matricula: "discrepancia", tipoIncidencia: "aportado", puedeCircular: "aportado" });

    // 1) Aceptar todo «por omisión» no vale: la discrepancia exige decisión.
    const sinDecidir = await api(`/assist/solicitudes/${sid}/incorporar`, {
      method: "POST", ambito: tallerA,
      body: { decisiones: [{ campo: "tipoIncidencia", accion: "aceptar" }, { campo: "puedeCircular", accion: "aceptar" }] },
    });
    expect(sinDecidir.status).toBe(422);

    // 2) Alguien cambia la matrícula a mano mientras se revisa → 409 y nada aplicado.
    await db.query(`UPDATE roadside_assistances SET plate = '2222BBB' WHERE id = $1`, [astA]);
    const conflicto = await api(`/assist/solicitudes/${sid}/incorporar`, {
      method: "POST", ambito: tallerA,
      body: { decisiones: [
        { campo: "matricula", accion: "aceptar", actualVisto: "6088FRG" },
        { campo: "tipoIncidencia", accion: "aceptar" },
        { campo: "puedeCircular", accion: "aceptar" },
      ] },
    });
    expect(conflicto.status).toBe(409);
    let a = await db.query(`SELECT plate, notes FROM roadside_assistances WHERE id = $1`, [astA]);
    expect(a.rows[0].plate).toBe("2222BBB");
    expect(a.rows[0].notes).toBe("NOTA INTERNA A");

    // 3) Con la decisión tomada sobre el valor actual, se aplica todo junto.
    const ok = await api(`/assist/solicitudes/${sid}/incorporar`, {
      method: "POST", ambito: tallerA,
      body: { decisiones: [
        { campo: "matricula", accion: "aceptar", actualVisto: "2222BBB" },
        { campo: "tipoIncidencia", accion: "aceptar" },
        { campo: "puedeCircular", accion: "descartar" },
      ] },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.solicitud.estado).toBe("incorporada");
    a = await db.query(`SELECT plate, notes FROM roadside_assistances WHERE id = $1`, [astA]);
    expect(a.rows[0].plate).toBe("1111AAA");
    expect(a.rows[0].notes).toContain("NOTA INTERNA A");
    expect(a.rows[0].notes).toContain("Tipo de incidencia: Pinchazo / rueda");
    expect(a.rows[0].notes).not.toContain("Puede circular");

    // 4) Dos veces, no.
    const otra = await api(`/assist/solicitudes/${sid}/incorporar`, { method: "POST", ambito: tallerA, body: { decisiones: [] } });
    expect(otra.status).toBe(409);

    // 5) Y queda en el diario común de la asistencia.
    const ev = await db.query(
      `SELECT "eventType" FROM assistance_events WHERE "sourceSystem" = 'assist' AND "assistanceId" = $1 AND "dedupeKey" LIKE 'driver:%'`,
      [String(astA)]);
    const tipos = ev.rows.map((r) => r.eventType);
    expect(tipos).toContain("INFORMATION_REQUESTED");
    expect(tipos).toContain("DRIVER_INFO_RECEIVED");
    expect(tipos).toContain("DRIVER_INFO_INCORPORATED");
  });

  it("Central: la ubicación y la matrícula van a sus columnas sin tocar los costes", async () => {
    const c = await crear("central", cpA, centroA, ["ubicacion", "matricula", "observaciones"]);
    await api(`/pub/respuesta`, {
      method: "POST", token: tokenDe(c.body.enlace), idem: "clave-central-1",
      body: { datos: { ubicacion: { lat: 41.5, lng: 2.1, precisionM: 9, fuente: "gps" }, matricula: "1859MLD", observaciones: "en el arcén" } },
    });
    const ok = await api(`/central/solicitudes/${c.body.solicitud.id}/incorporar`, {
      method: "POST", ambito: centroA,
      body: { decisiones: [
        { campo: "ubicacion", accion: "aceptar", actualVisto: "" },
        { campo: "matricula", accion: "aceptar", actualVisto: "1859MLD" },
        { campo: "observaciones", accion: "aceptar" },
      ] },
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const a = await db.query(`SELECT latitude, longitude, vehicle, description, "estimatedCost", "finalCost" FROM connect_assistances WHERE id = $1`, [cpA]);
    expect(Number(a.rows[0].latitude)).toBe(41.5);
    expect(JSON.parse(a.rows[0].vehicle).plate).toBe("1859MLD");
    expect(a.rows[0].description).toContain("Observaciones: en el arcén");
    expect(Number(a.rows[0].estimatedCost)).toBe(123.45);
    expect(Number(a.rows[0].finalCost)).toBe(678.9);
  });

  it("límite de peticiones en la puerta pública", async () => {
    const { reiniciarLimites } = await import("../satisfaction/rateLimit.ts");
    reiniciarLimites();
    let ultimo = 0;
    for (let i = 0; i < 65; i++) ultimo = (await api(`/pub/solicitud`, { token: "y".repeat(43) })).status;
    expect(ultimo).toBe(429);
    reiniciarLimites();
  });
});
