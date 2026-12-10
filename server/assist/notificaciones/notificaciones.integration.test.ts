/**
 * Avisos de WhatsApp de Assist, contra una base de verdad.
 *
 * Lo que solo puede comprobar PostgreSQL: que el alta y su aviso van en la
 * misma transacción, que la clave y el índice de «uno en curso» impiden
 * duplicados aunque las peticiones lleguen a la vez, que dos workers no se
 * llevan el mismo aviso y que un envío interrumpido acaba «incierto» y no se
 * reintenta solo.
 *
 * NUNCA se llama a Twilio: el enviador se sustituye por un doble que cuenta
 * las llamadas. En modo simulado se comprueba además que ni siquiera se le
 * llama.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import twilio from "twilio";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let db: typeof import("../../db.ts").default;
let avisos: typeof import("./avisos.ts");
let repo: typeof import("./repositorio.ts");
let worker: typeof import("./worker.ts");
let enviador: typeof import("./enviador.ts");
let callback: typeof import("./callback.ts");
let esquema: typeof import("./esquema.ts");
let recuperacion: typeof import("./recuperacion.ts");

const SID_SEGUIMIENTO = `HX${"a".repeat(32)}`;
const SID_ASIGNADA = `HX${"b".repeat(32)}`;
const TOKEN_PRUEBA = "token-de-prueba-no-es-real";
const HOST = "pruebas.invalid";
const URL_ESTADO = `https://${HOST}/api/whatsapp/status`;

const VARIABLES = [
  "ASSIST_WHATSAPP_MODO", "ASSIST_WHATSAPP_TELEFONOS_PRUEBA", "ASSIST_WHATSAPP_MAX_HORA",
  "ASSIST_WHATSAPP_CADUCIDAD_MIN", "TWILIO_ROADSIDE_CONTENT_SID", "TWILIO_TEMPLATE_ASIGNADA", "TWILIO_TEMPLATE_EN_CAMINO",
  "TWILIO_AUTH_TOKEN", "PUBLIC_APP_URL", "TWILIO_TEMPLATE_FINALIZADA",
] as const;
const antes: Record<string, string | undefined> = {};

/** Doble del enviador: nunca sale nada a la red. */
let llamadas: Array<{ telefonoE164: string; contentSid: string; variables: Record<string, string> }> = [];
let respuesta: () => Promise<any> = async () => ({ tipo: "aceptado", sid: `SM${Date.now()}${Math.random()}`, estadoTwilio: "queued" });

async function crearAsistencia(telefono = "+34600111222"): Promise<any> {
  const ahora = Date.now();
  const r = await db.query(
    `INSERT INTO roadside_assistances ("customerName", "customerPhone", plate, "trackingToken", "createdAtMs", "updatedAtMs")
     VALUES ('Ana Prueba', $1, '1234ABC', $2, $3, $3) RETURNING *`,
    [telefono, `tok-avisos-${ahora}-${Math.random().toString(36).slice(2)}`, ahora],
  );
  return r.rows[0];
}

/** La vuelta inmediata que dispara `procesarAhora` puede estar en marcha: se espera a que acabe. */
async function calma(): Promise<void> {
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 20));
    if ((await worker.procesarCola()) === 0) return;
  }
}

function firmar(cuerpo: Record<string, string>): string {
  return twilio.getExpectedTwilioSignature(TOKEN_PRUEBA, URL_ESTADO, cuerpo);
}

describe.skipIf(!RUN)("Avisos de WhatsApp de Assist (outbox)", () => {
  beforeAll(async () => {
    for (const k of VARIABLES) antes[k] = process.env[k];
    db = (await import("../../db.ts")).default;
    esquema = await import("./esquema.ts");
    recuperacion = await import("./recuperacion.ts");
    avisos = await import("./avisos.ts");
    repo = await import("./repositorio.ts");
    worker = await import("./worker.ts");
    enviador = await import("./enviador.ts");
    callback = await import("./callback.ts");
    await esquema.initNotificacionesAssist();
    enviador.usarEnviador(async (p) => {
      llamadas.push({ telefonoE164: p.telefonoE164, contentSid: p.contentSid, variables: p.variables });
      return respuesta();
    });
  });

  beforeEach(async () => {
    await calma().catch(() => {});
    await db.query(`TRUNCATE assist_notificaciones, assist_notificacion_eventos RESTART IDENTITY`);
    llamadas = [];
    respuesta = async () => ({ tipo: "aceptado", sid: `SM${Date.now()}${Math.random().toString(36).slice(2)}`, estadoTwilio: "queued" });
    process.env.ASSIST_WHATSAPP_MODO = "simulado";
    process.env.TWILIO_ROADSIDE_CONTENT_SID = SID_SEGUIMIENTO;
    process.env.TWILIO_TEMPLATE_ASIGNADA = SID_ASIGNADA;
    process.env.TWILIO_AUTH_TOKEN = TOKEN_PRUEBA;
    process.env.PUBLIC_APP_URL = `https://${HOST}`;
    delete process.env.ASSIST_WHATSAPP_TELEFONOS_PRUEBA;
    delete process.env.ASSIST_WHATSAPP_MAX_HORA;
    delete process.env.ASSIST_WHATSAPP_CADUCIDAD_MIN;
  });

  afterEach(async () => {
    await calma().catch(() => {});
  });

  afterAll(async () => {
    enviador?.usarEnviador(null);
    for (const k of VARIABLES) {
      if (antes[k] === undefined) delete process.env[k];
      else process.env[k] = antes[k];
    }
  });

  /* ── Modo legado: nada nuevo ────────────────────────────────────────── */

  it("en modo legado el alta es el INSERT de siempre, con el pool y sin aviso", async () => {
    delete process.env.ASSIST_WHATSAPP_MODO;
    let recibido: unknown = null;
    const r = await avisos.altaConSeguimiento(
      { quiereSeguimiento: true, autorizadoPor: "x", urlSeguimiento: () => "https://x/t", urlEstado: null },
      async (c) => { recibido = c; return { rows: [{ id: 1 }] } as any; },
    );
    expect(recibido).toBe(db);
    expect(r.avisoSeguimiento).toBeUndefined();
    expect((await db.query(`SELECT count(*)::int n FROM assist_notificaciones`)).rows[0].n).toBe(0);
    expect(await worker.procesarCola()).toBe(0);
  });

  /* ── Alta atómica ───────────────────────────────────────────────────── */

  it("alta y aviso van juntos: si falla el aviso, la asistencia no queda creada", async () => {
    const token = `tok-atomica-${Date.now()}`;
    await expect(avisos.altaConSeguimiento(
      { quiereSeguimiento: true, autorizadoPor: "Oficina", urlSeguimiento: () => { throw new Error("fallo provocado"); }, urlEstado: URL_ESTADO },
      (c) => c.query(
        `INSERT INTO roadside_assistances ("customerName","customerPhone","trackingToken","createdAtMs","updatedAtMs")
         VALUES ('Ana','+34600111222',$1,1,1) RETURNING *`, [token]),
    )).rejects.toThrow("fallo provocado");
    const r = await db.query(`SELECT id FROM roadside_assistances WHERE "trackingToken" = $1`, [token]);
    expect(r.rowCount).toBe(0);
    expect((await db.query(`SELECT count(*)::int n FROM assist_notificaciones`)).rows[0].n).toBe(0);
  });

  it("alta con seguimiento en modo simulado: aviso encolado y simulado, sin llamar a Twilio", async () => {
    const token = `tok-sim-${Date.now()}`;
    const r = await avisos.altaConSeguimiento(
      { quiereSeguimiento: true, autorizadoPor: "Oficina", urlSeguimiento: (f) => `https://x/t/${f.trackingToken}`, urlEstado: URL_ESTADO },
      (c) => c.query(
        `INSERT INTO roadside_assistances ("customerName","customerPhone",plate,"trackingToken","createdAtMs","updatedAtMs")
         VALUES ('Ana','600111222','1234ABC',$1,1,1) RETURNING *`, [token]),
    );
    expect(r.avisoSeguimiento?.tipo).toBe("seguimiento");
    await calma();
    const [a] = await repo.avisosDe(db, r.rows[0].id);
    expect(a.clave).toBe(`seguimiento:alta:${r.rows[0].id}`);
    expect(a.estado).toBe("simulada");
    expect(a.telefonoE164).toBe("+34600111222");
    expect(a.variables).toEqual({ "1": "Ana", "2": "1234ABC", "3": `https://x/t/${token}`, "4": "pendiente de asignar" });
    expect(llamadas).toHaveLength(0);
  });

  /* ── Idempotencia ───────────────────────────────────────────────────── */

  it("el mismo aviso de estado pedido dos veces (o a la vez) solo se encola una", async () => {
    const asis = await crearAsistencia();
    const [x, y, z] = await Promise.all([
      avisos.encolarAvisoEstado(asis, "asignada", undefined, URL_ESTADO),
      avisos.encolarAvisoEstado(asis, "asignada", undefined, URL_ESTADO),
      avisos.encolarAvisoEstado(asis, "asignada", undefined, URL_ESTADO),
    ]);
    expect([x, y, z].filter((v) => v.aviso?.nuevo)).toHaveLength(1);
    await calma();
    expect(await repo.avisosDe(db, asis.id)).toHaveLength(1);
  });

  it("dos «reenviar seguimiento» simultáneos: uno se encola, el otro recibe 409", async () => {
    const asis = await crearAsistencia();
    const pedir = () => avisos.encolarSeguimientoManual({ asistencia: asis, autorizadoPor: "Oficina", urlSeguimiento: "https://x/t", urlEstado: URL_ESTADO });
    const rs = await Promise.all([pedir(), pedir(), pedir()]);
    expect(rs.map((r) => r.http).sort()).toEqual([202, 409, 409]);
    await calma();
    expect(await repo.avisosDe(db, asis.id)).toHaveLength(1);
  });

  /* ── Cola: concurrencia y recuperación ──────────────────────────────── */

  it("dos workers a la vez no se llevan el mismo aviso (SKIP LOCKED)", async () => {
    process.env.ASSIST_WHATSAPP_MODO = "real";
    const ahora = Date.now();
    const asis = await crearAsistencia();
    for (const t of ["asignada", "en_camino", "finalizada", "seguimiento"] as const) {
      await repo.encolar(db, {
        asistenciaId: asis.id, tipo: t, clave: `${t}:${asis.id}`, modo: "real", telefonoE164: "+34600111222",
        autorizadoPor: "t", plantillaVar: "X", contentSid: SID_SEGUIMIENTO, variables: { "1": "a" }, urlEstado: null, ahoraMs: ahora,
      });
    }
    const [l1, l2] = await Promise.all([repo.reclamar("real", 3, ahora), repo.reclamar("real", 3, ahora)]);
    const ids = [...l1, ...l2].map((a) => a.id);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    await db.query(`UPDATE assist_notificaciones SET estado = 'descartada'`);
  });

  it("un aviso «enviando» abandonado vuelve a la cola si no llegó a pedirse, y queda incierto si sí", async () => {
    process.env.ASSIST_WHATSAPP_MODO = "real";
    const ahora = Date.now();
    const a1 = await crearAsistencia();
    const a2 = await crearAsistencia();
    const base = { tipo: "asignada" as const, modo: "real" as const, telefonoE164: "+34600111222", autorizadoPor: "t",
      plantillaVar: "X", contentSid: SID_ASIGNADA, variables: { "1": "a" }, urlEstado: null, ahoraMs: ahora };
    await repo.encolar(db, { ...base, asistenciaId: a1.id, clave: "r1" });
    await repo.encolar(db, { ...base, asistenciaId: a2.id, clave: "r2" });
    const lote = await repo.reclamar("real", 5, ahora);
    expect(lote).toHaveLength(2);
    await repo.marcarPeticion(lote.find((a) => a.clave === "r2")!.id, ahora);

    expect(await repo.recuperarAtascados(ahora + 30_000)).toEqual({ aCola: 0, inciertos: 0 });
    expect(await repo.recuperarAtascados(ahora + 3 * 60_000)).toEqual({ aCola: 1, inciertos: 1 });
    const est = Object.fromEntries((await db.query(`SELECT clave, estado FROM assist_notificaciones`)).rows.map((r) => [r.clave, r.estado]));
    expect(est).toEqual({ r1: "pendiente", r2: "incierta" });

    // El incierto no lo vuelve a coger ningún worker.
    const otra = await repo.reclamar("real", 5, ahora + 3 * 60_000);
    expect(otra.map((a) => a.clave)).toEqual(["r1"]);
    await db.query(`UPDATE assist_notificaciones SET estado = 'descartada' WHERE clave = 'r1'`);
  });

  /* ── Modo real con frenos ───────────────────────────────────────────── */

  it("modo real con la lista de prueba vacía: no sale nada", async () => {
    process.env.ASSIST_WHATSAPP_MODO = "real";
    const asis = await crearAsistencia();
    await avisos.encolarAvisoEstado(asis, "asignada", undefined, URL_ESTADO);
    await calma();
    const [a] = await repo.avisosDe(db, asis.id);
    expect(a.estado).toBe("omitida");
    expect(llamadas).toHaveLength(0);
  });

  it("modo real: solo sale al teléfono de la lista, y sincroniza las columnas de siempre", async () => {
    process.env.ASSIST_WHATSAPP_MODO = "real";
    process.env.ASSIST_WHATSAPP_TELEFONOS_PRUEBA = "600111222";
    const dentro = await crearAsistencia("+34600111222");
    const fuera = await crearAsistencia("+34600999888");
    await avisos.encolarAvisoEstado(dentro, "asignada", undefined, URL_ESTADO);
    await avisos.encolarAvisoEstado(fuera, "asignada", undefined, URL_ESTADO);
    await calma();
    expect(llamadas.map((l) => l.telefonoE164)).toEqual(["+34600111222"]);
    expect(llamadas[0].contentSid).toBe(SID_ASIGNADA);
    expect((await repo.avisosDe(db, dentro.id))[0].estado).toBe("aceptada");
    expect((await repo.avisosDe(db, fuera.id))[0].estado).toBe("omitida");
    const r = await db.query(`SELECT "whatsappAsignadaSentAtMs" FROM roadside_assistances WHERE id = $1`, [dentro.id]);
    expect(r.rows[0].whatsappAsignadaSentAtMs).not.toBeNull();
  });

  it("si el teléfono de la asistencia cambia después de autorizar, el aviso no sale a ninguno", async () => {
    process.env.ASSIST_WHATSAPP_MODO = "real";
    process.env.ASSIST_WHATSAPP_TELEFONOS_PRUEBA = "todos";
    const asis = await crearAsistencia("+34600111222");
    // Se encola sin disparar la vuelta inmediata, para cambiar el teléfono antes.
    await repo.encolar(db, {
      asistenciaId: asis.id, tipo: "asignada", clave: `asignada:${asis.id}`, modo: "real", telefonoE164: "+34600111222",
      autorizadoPor: "t", plantillaVar: "X", contentSid: SID_ASIGNADA, variables: { "1": "a" }, urlEstado: null, ahoraMs: Date.now(),
    });
    await db.query(`UPDATE roadside_assistances SET "customerPhone" = '+34611000000' WHERE id = $1`, [asis.id]);
    await calma();
    const [a] = await repo.avisosDe(db, asis.id);
    expect(a.estado).toBe("omitida");
    expect(a.motivo).toMatch(/cambiado|distinto/i);
    expect(llamadas).toHaveLength(0);
  });

  it("modo real: el tope por hora frena, y lo caducado no sale nunca", async () => {
    process.env.ASSIST_WHATSAPP_MODO = "real";
    process.env.ASSIST_WHATSAPP_TELEFONOS_PRUEBA = "todos";
    process.env.ASSIST_WHATSAPP_MAX_HORA = "1";
    const a1 = await crearAsistencia();
    const a2 = await crearAsistencia();
    const viejo = await crearAsistencia();
    const base = { tipo: "asignada" as const, modo: "real" as const, telefonoE164: "+34600111222", autorizadoPor: "t",
      plantillaVar: "X", contentSid: SID_ASIGNADA, variables: { "1": "a" }, urlEstado: null };
    // Encolado hace una hora: al activar el modo real no debe salir.
    await repo.encolar(db, { ...base, asistenciaId: viejo.id, clave: "viejo", ahoraMs: Date.now() - 3_600_000 });
    await repo.encolar(db, { ...base, asistenciaId: a1.id, clave: "a1", ahoraMs: Date.now() });
    await repo.encolar(db, { ...base, asistenciaId: a2.id, clave: "a2", ahoraMs: Date.now() });
    await calma();
    expect(llamadas).toHaveLength(1);
    const est = Object.fromEntries((await db.query(`SELECT clave, estado FROM assist_notificaciones`)).rows.map((r) => [r.clave, r.estado]));
    expect(est).toEqual({ viejo: "caducada", a1: "aceptada", a2: "pendiente" });
    await db.query(`UPDATE assist_notificaciones SET estado = 'descartada' WHERE clave = 'a2'`);
  });

  it("modo real: un error incierto deja el aviso «incierta» y no se reintenta solo", async () => {
    process.env.ASSIST_WHATSAPP_MODO = "real";
    process.env.ASSIST_WHATSAPP_TELEFONOS_PRUEBA = "todos";
    respuesta = async () => ({ tipo: "incierto", errorTexto: "ETIMEDOUT" });
    const asis = await crearAsistencia();
    await avisos.encolarAvisoEstado(asis, "asignada", undefined, URL_ESTADO);
    await calma();
    await worker.procesarCola(Date.now() + 10 * 60_000);
    expect(llamadas).toHaveLength(1);
    const [a] = await repo.avisosDe(db, asis.id);
    expect(a.estado).toBe("incierta");

    // Mientras esté incierto, pedirlo otra vez no crea un segundo aviso.
    const otra = await avisos.encolarAvisoEstado(asis, "asignada", undefined, URL_ESTADO);
    expect(otra.aviso?.nuevo).toBe(false);
    expect(await repo.avisosDe(db, asis.id)).toHaveLength(1);

    // Solo una persona lo desbloquea.
    expect((await repo.resolverIncierta(a.id, "descartar", "Supervisor", "comprobado en consola", Date.now())).ok).toBe(true);
    const r2 = await repo.resolverIncierta(a.id, "reintentar", "Supervisor", null, Date.now());
    expect(r2).toMatchObject({ ok: false, http: 409 });
    expect(await repo.resolverIncierta(999_999, "descartar", "S", null, Date.now())).toMatchObject({ ok: false, http: 404 });
  });

  it("modo real: un 429 se reintenta con espera; un rechazo 4xx queda fallido", async () => {
    process.env.ASSIST_WHATSAPP_MODO = "real";
    process.env.ASSIST_WHATSAPP_TELEFONOS_PRUEBA = "todos";
    respuesta = async () => ({ tipo: "reintentable", errorTexto: "429" });
    const asis = await crearAsistencia();
    await avisos.encolarAvisoEstado(asis, "asignada", undefined, URL_ESTADO);
    await calma();
    let [a] = await repo.avisosDe(db, asis.id);
    expect(a.estado).toBe("pendiente");
    expect(a.proximoIntentoAtMs).toBeGreaterThan(Date.now());
    expect(llamadas).toHaveLength(1);

    respuesta = async () => ({ tipo: "rechazado", errorCode: "63016", errorTexto: "fuera de ventana" });
    await worker.procesarCola(a.proximoIntentoAtMs + 1);
    [a] = await repo.avisosDe(db, asis.id);
    expect(a.estado).toBe("fallida");
    expect(a.errorCode).toBe("63016");
  });

  /* ── Comprobaciones de cierre de A1 ─────────────────────────────────── */

  it("«en camino» sin enlace (send-eta) usa el del token de la asistencia y no queda omitido", async () => {
    process.env.TWILIO_TEMPLATE_EN_CAMINO = `HX${"e".repeat(32)}`;
    const asis = await crearAsistencia();
    const r = await avisos.encolarAvisoEstado(asis, "en_camino", undefined, URL_ESTADO);
    expect(r.status).toBe("queued");
    await calma();
    const [a] = await repo.avisosDe(db, asis.id);
    expect(a.variables["3"]).toBe(`https://${HOST}/seguimiento/${asis.trackingToken}`);
    expect(a.estado).toBe("simulada");
    delete process.env.TWILIO_TEMPLATE_EN_CAMINO;
  });

  it("si encolar un aviso de estado falla, queda guardado en la base y el worker lo reencola una sola vez", async () => {
    const asis = await crearAsistencia();
    await db.query(`ALTER TABLE assist_notificaciones RENAME TO assist_notificaciones_fuera`);
    let r;
    try {
      r = await avisos.encolarAvisoEstado(asis, "asignada", undefined, URL_ESTADO);
    } finally {
      await db.query(`ALTER TABLE assist_notificaciones_fuera RENAME TO assist_notificaciones`);
    }
    expect(r.status).toBe("queued");
    const ev = await db.query(`SELECT detalle FROM assist_notificacion_eventos WHERE tipo = 'encolado_fallido' AND aplicado = false`);
    expect(ev.rowCount).toBe(1);
    expect(ev.rows[0].detalle).toMatchObject({ asistenciaId: asis.id, tipo: "asignada", clave: `asignada:${asis.id}`, modo: "simulado" });

    await calma();
    await calma();
    const lista = await repo.avisosDe(db, asis.id);
    expect(lista).toHaveLength(1);
    expect(lista[0].estado).toBe("simulada");
    const fin = await db.query(`SELECT aplicado, "estadoDespues" FROM assist_notificacion_eventos WHERE tipo = 'encolado_fallido'`);
    expect(fin.rows[0]).toEqual({ aplicado: true, estadoDespues: "reencolada" });
  });

  it("si ni el fallo se puede guardar, encolarAvisoEstado devuelve failed: no queda nada solo en memoria", async () => {
    const asis = await crearAsistencia();
    await db.query(`ALTER TABLE assist_notificaciones RENAME TO assist_notificaciones_fuera`);
    await db.query(`ALTER TABLE assist_notificacion_eventos RENAME TO assist_notificacion_eventos_fuera`);
    let r;
    try {
      r = await avisos.encolarAvisoEstado(asis, "asignada", undefined, URL_ESTADO);
    } finally {
      await db.query(`ALTER TABLE assist_notificaciones_fuera RENAME TO assist_notificaciones`);
      await db.query(`ALTER TABLE assist_notificacion_eventos_fuera RENAME TO assist_notificacion_eventos`);
    }
    expect(r.status).toBe("failed");
  });

  /* ── Cambio de estado y aviso en una transacción ───────────────────── */

  const actualizarA = (id: number, estado: string) => (c: any) =>
    c.query(`UPDATE roadside_assistances SET status = $2, "updatedAtMs" = $3 WHERE id = $1 RETURNING *`, [id, estado, Date.now()]);
  const estadoDe = async (id: number) =>
    (await db.query(`SELECT status, "reportToken" FROM roadside_assistances WHERE id = $1`, [id])).rows[0];

  it("cambio de estado con aviso: los dos se guardan juntos y el aviso sale una vez", async () => {
    const asis = await crearAsistencia();
    const r = await avisos.cambiarEstadoConAviso(actualizarA(asis.id, "asignada"), () => ({ estado: "asignada" }), URL_ESTADO);
    expect(r.rows[0].status).toBe("asignada");
    // La llamada de después (la de siempre en index.ts) encuentra el aviso ya creado.
    const otra = await avisos.encolarAvisoEstado(r.rows[0], "asignada", undefined, URL_ESTADO);
    expect(otra.aviso?.nuevo).toBe(false);
    await calma();
    const lista = await repo.avisosDe(db, asis.id);
    expect(lista).toHaveLength(1);
    expect(lista[0].estado).toBe("simulada");
  });

  it("si la condición de la ruta no pide aviso, solo cambia el estado", async () => {
    const asis = await crearAsistencia();
    await avisos.cambiarEstadoConAviso(actualizarA(asis.id, "asignada"), () => null, URL_ESTADO);
    expect((await estadoDe(asis.id)).status).toBe("asignada");
    expect(await repo.avisosDe(db, asis.id)).toHaveLength(0);
  });

  it("si encolar falla dentro de la transacción, el estado cambia y el fallo queda guardado en ella; el worker lo reencola", async () => {
    const asis = await crearAsistencia();
    // Una plantilla que revienta al encolar: el aviso se deshace (savepoint), el estado no.
    await db.query(`ALTER TABLE assist_notificaciones RENAME TO assist_notificaciones_fuera`);
    try {
      await avisos.cambiarEstadoConAviso(actualizarA(asis.id, "asignada"), () => ({ estado: "asignada" }), URL_ESTADO);
    } finally {
      await db.query(`ALTER TABLE assist_notificaciones_fuera RENAME TO assist_notificaciones`);
    }
    expect((await estadoDe(asis.id)).status).toBe("asignada");
    const ev = await db.query(`SELECT detalle FROM assist_notificacion_eventos WHERE tipo = 'encolado_fallido' AND aplicado = false`);
    expect(ev.rowCount).toBe(1);
    await calma();
    await calma();
    expect(await repo.avisosDe(db, asis.id)).toHaveLength(1);
  });

  it("si ni el fallo se puede guardar, la transacción entera falla y el estado NO cambia", async () => {
    const asis = await crearAsistencia();
    await db.query(`ALTER TABLE assist_notificaciones RENAME TO assist_notificaciones_fuera`);
    await db.query(`ALTER TABLE assist_notificacion_eventos RENAME TO assist_notificacion_eventos_fuera`);
    let error: unknown = null;
    try {
      await avisos.cambiarEstadoConAviso(actualizarA(asis.id, "asignada"), () => ({ estado: "asignada" }), URL_ESTADO);
    } catch (e) {
      error = e;
    } finally {
      await db.query(`ALTER TABLE assist_notificaciones_fuera RENAME TO assist_notificaciones`);
      await db.query(`ALTER TABLE assist_notificacion_eventos_fuera RENAME TO assist_notificacion_eventos`);
    }
    expect(error).not.toBeNull();
    expect((await estadoDe(asis.id)).status).not.toBe("asignada");
  });

  it("una caída a mitad (antes del COMMIT) no deja estado sin aviso: no queda ninguno de los dos", async () => {
    const asis = await crearAsistencia();
    await expect(avisos.cambiarEstadoConAviso(actualizarA(asis.id, "asignada"), () => {
      throw new Error("proceso interrumpido");
    }, URL_ESTADO)).rejects.toThrow("proceso interrumpido");
    expect((await estadoDe(asis.id)).status).not.toBe("asignada");
    expect(await repo.avisosDe(db, asis.id)).toHaveLength(0);
  });

  it("al finalizar, el token del informe se genera en la misma transacción y el aviso lleva su enlace", async () => {
    process.env.TWILIO_TEMPLATE_FINALIZADA = `HX${"f".repeat(32)}`;
    const asis = await crearAsistencia();
    const r = await avisos.cambiarEstadoConAviso(actualizarA(asis.id, "finalizada"),
      (f) => (f.reportToken ? { estado: "finalizada" } : null), URL_ESTADO);
    const token = r.rows[0].reportToken;
    expect(token).toBeTruthy();
    expect((await estadoDe(asis.id)).reportToken).toBe(token);
    const [a] = await repo.avisosDe(db, asis.id);
    expect(Object.values(a.variables)).toContain(`https://${HOST}/informe/${token}`);
    delete process.env.TWILIO_TEMPLATE_FINALIZADA;
  });

  it("en modo legado cambiarEstadoConAviso es el UPDATE de siempre, con el pool y sin aviso", async () => {
    delete process.env.ASSIST_WHATSAPP_MODO;
    const asis = await crearAsistencia();
    let recibido: unknown = null;
    await avisos.cambiarEstadoConAviso(async (c) => { recibido = c; return actualizarA(asis.id, "asignada")(c); },
      () => ({ estado: "asignada" }), URL_ESTADO);
    expect(recibido).toBe(db);
    expect((await estadoDe(asis.id)).status).toBe("asignada");
    expect((await db.query(`SELECT count(*)::int n FROM assist_notificaciones`)).rows[0].n).toBe(0);
  });

  it("un fallo de encolado en simulado no se convierte en envío real al pasar a real; uno viejo caduca", async () => {
    const asis = await crearAsistencia();
    const base = { asistenciaId: asis.id, tipo: "asignada" as const, clave: `asignada:${asis.id}`,
      urls: { seguimiento: null, informe: null }, urlEstado: URL_ESTADO, error: "x" };
    await recuperacion.guardarFalloDeEncolado(db, { ...base, modo: "simulado", atMs: Date.now() });
    const otra = await crearAsistencia();
    await recuperacion.guardarFalloDeEncolado(db, { ...base, asistenciaId: otra.id, clave: `asignada:${otra.id}`, modo: "real", atMs: Date.now() - 3_600_000 });
    process.env.ASSIST_WHATSAPP_MODO = "real";
    process.env.ASSIST_WHATSAPP_TELEFONOS_PRUEBA = "todos";
    await calma();
    const est = (await db.query(`SELECT "estadoDespues" e FROM assist_notificacion_eventos WHERE tipo = 'encolado_fallido' ORDER BY id`)).rows.map((x) => x.e);
    expect(est).toEqual(["descartada", "caducada"]);
    expect((await db.query(`SELECT count(*)::int n FROM assist_notificaciones`)).rows[0].n).toBe(0);
    expect(llamadas).toHaveLength(0);
  });

  it("al activar el modo real no sale nada simulado ni antiguo", async () => {
    const asis = await crearAsistencia();
    // Encolado en simulado, sin dar tiempo a procesarlo.
    await repo.encolar(db, {
      asistenciaId: asis.id, tipo: "asignada", clave: "sim-pendiente", modo: "simulado", telefonoE164: "+34600111222",
      autorizadoPor: "t", plantillaVar: "X", contentSid: SID_ASIGNADA, variables: { "1": "a" }, urlEstado: null, ahoraMs: Date.now(),
    });
    process.env.ASSIST_WHATSAPP_MODO = "real";
    process.env.ASSIST_WHATSAPP_TELEFONOS_PRUEBA = "todos";
    await calma();
    await worker.procesarCola(Date.now() + 60 * 60_000);
    expect(llamadas).toHaveLength(0);
    expect((await repo.avisosDe(db, asis.id))[0].estado).toBe("caducada");
  });

  it("una caída con la petición ya hecha a Twilio no provoca un segundo envío, por muchas vueltas que pasen", async () => {
    process.env.ASSIST_WHATSAPP_MODO = "real";
    process.env.ASSIST_WHATSAPP_TELEFONOS_PRUEBA = "todos";
    const ahora = Date.now();
    const asis = await crearAsistencia();
    await repo.encolar(db, {
      asistenciaId: asis.id, tipo: "asignada", clave: "caida", modo: "real", telefonoE164: "+34600111222",
      autorizadoPor: "t", plantillaVar: "X", contentSid: SID_ASIGNADA, variables: { "1": "a" }, urlEstado: null, ahoraMs: ahora,
    });
    // El proceso reclama, marca la petición… y muere antes de saber la respuesta.
    const [a] = await repo.reclamar("real", 1, ahora);
    await repo.marcarPeticion(a.id, ahora);
    for (const t of [1, 3, 5, 10, 14]) await worker.procesarCola(ahora + t * 60_000);
    expect(llamadas).toHaveLength(0);
    expect((await repo.porId(db, a.id))!.estado).toBe("incierta");
  });

  /* ── Callbacks de Twilio ────────────────────────────────────────────── */

  async function avisoAceptado(): Promise<{ id: number; sid: string }> {
    process.env.ASSIST_WHATSAPP_MODO = "real";
    process.env.ASSIST_WHATSAPP_TELEFONOS_PRUEBA = "todos";
    const sid = `SM${"c".repeat(30)}${Math.floor(Math.random() * 100)}`;
    respuesta = async () => ({ tipo: "aceptado", sid, estadoTwilio: "queued" });
    const asis = await crearAsistencia();
    await avisos.encolarAvisoEstado(asis, "asignada", undefined, URL_ESTADO);
    await calma();
    const [a] = await repo.avisosDe(db, asis.id);
    expect(a.estado).toBe("aceptada");
    return { id: a.id, sid };
  }

  function llega(cuerpo: Record<string, string>, firma: string | undefined) {
    return callback.procesarCallbackAviso({ firma, host: HOST, reenviado: undefined, cuerpo });
  }

  it("callback sin firma válida: no cambia nada, pero queda anotado", async () => {
    const { id, sid } = await avisoAceptado();
    const cuerpo = { MessageSid: sid, MessageStatus: "delivered" };
    expect(await llega(cuerpo, undefined)).toEqual({ tipo: "firma_invalida" });
    expect(await llega(cuerpo, "firma-inventada")).toEqual({ tipo: "firma_invalida" });
    expect((await repo.porId(db, id))!.estado).toBe("aceptada");
    const ev = await db.query(`SELECT count(*)::int n FROM assist_notificacion_eventos WHERE "notificacionId" = $1 AND tipo = 'firma_invalida'`, [id]);
    expect(ev.rows[0].n).toBe(2);
  });

  it("callbacks firmados: avanzan, los duplicados y atrasados no retroceden", async () => {
    const { id, sid } = await avisoAceptado();
    const c = (s: string) => ({ MessageSid: sid, MessageStatus: s });
    expect(await llega(c("delivered"), firmar(c("delivered")))).toMatchObject({ tipo: "aplicado" });
    expect(await llega(c("delivered"), firmar(c("delivered")))).toMatchObject({ tipo: "no_aplicado" });
    expect(await llega(c("sent"), firmar(c("sent")))).toMatchObject({ tipo: "no_aplicado" });
    expect(await llega(c("read"), firmar(c("read")))).toMatchObject({ tipo: "aplicado" });
    const a = (await repo.porId(db, id))!;
    expect(a.estado).toBe("leida");
    expect(a.contradictorio).toBe(false);
  });

  it("un «failed» después de «delivered» no se aplica y se marca contradictorio", async () => {
    const { id, sid } = await avisoAceptado();
    const del = { MessageSid: sid, MessageStatus: "delivered" };
    const fail = { MessageSid: sid, MessageStatus: "failed", ErrorCode: "63003" };
    await llega(del, firmar(del));
    expect(await llega(fail, firmar(fail))).toMatchObject({ tipo: "no_aplicado", contradictorio: true });
    const a = (await repo.porId(db, id))!;
    expect(a.estado).toBe("entregada");
    expect(a.contradictorio).toBe(true);
  });

  it("un callback tardío resuelve un envío incierto", async () => {
    process.env.ASSIST_WHATSAPP_MODO = "real";
    const asis = await crearAsistencia();
    await repo.encolar(db, {
      asistenciaId: asis.id, tipo: "asignada", clave: "incierto-cb", modo: "real", telefonoE164: "+34600111222",
      autorizadoPor: "t", plantillaVar: "X", contentSid: SID_ASIGNADA, variables: { "1": "a" }, urlEstado: null, ahoraMs: Date.now(),
    });
    const sid = `SM${"d".repeat(32)}`;
    await db.query(`UPDATE assist_notificaciones SET estado = 'incierta', sid = $1 WHERE clave = 'incierto-cb'`, [sid]);
    const cuerpo = { MessageSid: sid, MessageStatus: "delivered" };
    expect(await llega(cuerpo, firmar(cuerpo))).toMatchObject({ tipo: "aplicado" });
    expect((await repo.avisosDe(db, asis.id))[0].estado).toBe("entregada");
  });

  it("callbacks de mensajes que no son avisos no tocan nada", async () => {
    const cuerpo = { MessageSid: "SMnoesnuestro", MessageStatus: "delivered" };
    expect(await llega(cuerpo, firmar(cuerpo))).toEqual({ tipo: "sin_aviso" });
  });

  /* ── A3: lectura en lote para el panel ─────────────────────────────── */

  it("el panel lee los avisos de varias asistencias en una petición, sin teléfonos completos", async () => {
    const express = (await import("express")).default;
    const { createAvisosAssistRouter } = await import("./router.ts");
    const app = express();
    app.use("/a", createAvisosAssistRouter((_q, _r, next) => next(), () => "prueba"));
    const srv = app.listen(0);
    await new Promise((r) => srv.once("listening", r));
    const url = `http://127.0.0.1:${(srv.address() as any).port}/a`;
    try {
      const a1 = await crearAsistencia();
      const a2 = await crearAsistencia("+34600999888");
      const a3 = await crearAsistencia();
      await avisos.encolarAvisoEstado(a1, "asignada", undefined, URL_ESTADO);
      await avisos.encolarAvisoEstado(a2, "asignada", undefined, URL_ESTADO);
      await calma();
      const j: any = await (await fetch(`${url}/?asistenciaIds=${a1.id},${a2.id},${a3.id}`)).json();
      expect(j.modo).toBe("simulado");
      expect(Object.keys(j.porAsistencia).sort()).toEqual([String(a1.id), String(a2.id)].sort());
      const v = j.porAsistencia[a2.id][0];
      expect(v).toMatchObject({ asistenciaId: a2.id, tipo: "asignada", estado: "simulada" });
      expect(v.telefono).not.toContain("600999888");
      expect(JSON.stringify(j)).not.toContain("variables");
      expect((await fetch(`${url}/?asistenciaIds=abc`)).status).toBe(400);
      const muchos = Array.from({ length: 201 }, (_, k) => k + 1).join(",");
      expect((await fetch(`${url}/?asistenciaIds=${muchos}`)).status).toBe(400);
      // En modo legado contesta vacío: las tablas ni se miran.
      delete process.env.ASSIST_WHATSAPP_MODO;
      expect(await (await fetch(`${url}/?asistenciaIds=${a1.id}`)).json()).toEqual({ modo: "legado", porAsistencia: {} });
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });
});
