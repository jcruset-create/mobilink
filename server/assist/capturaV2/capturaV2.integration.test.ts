/**
 * Captura WhatsApp v2 (C3a) contra una base PostgreSQL de verdad.
 *
 * Las pruebas obligatorias del encargo, una por bloque:
 *   · dos operadores capturando a la vez;
 *   · el mismo teléfono intentando abrir dos capturas;
 *   · Assist v2, la captura tradicional y Central Pro a la vez;
 *   · mensajes retrasados y desordenados; mensajes dentro del margen;
 *   · reabrir; mensajes y adjuntos duplicados;
 *   · pérdida de conexión y reinicio del servidor (reconciliador);
 *   · alta repetida con la misma clave; caída durante el paso de archivos;
 *   · acceso a borradores ajenos; supervisor fuera de su ámbito;
 *   · revocar un teléfono; caducidad y recuperación de borradores;
 *   · el interruptor apagado deja todo como antes.
 *
 * Nada sale fuera: los adjuntos, la firma de enlaces y la IA son dobles.
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let db: typeof import("../../db.ts").default;
let v2: {
  esquema: typeof import("./esquema.ts");
  entrada: typeof import("./entrada.ts");
  telefonos: typeof import("./telefonos.ts");
  borradores: typeof import("./borradores.ts");
  capturas: typeof import("./capturas.ts");
  vinculo: typeof import("./vinculo.ts");
  analisis: typeof import("./analisis.ts");
  guardas: typeof import("./guardas.ts");
  identidad: typeof import("./identidad.ts");
  dependencias: typeof import("./dependencias.ts");
};
let a2: typeof import("../altaIdempotente/index.ts");

const MARCA = `c3a${Date.now().toString(36)}`;
const antes = process.env.ASSIST_CAPTURA_V2;
const antesA2 = process.env.ASSIST_ALTA_IDEMPOTENTE;
const MIN = 60_000;

/* ── Dobles ──────────────────────────────────────────────────────────── */

let adjuntoFalla = false;

let iaFalla = false;
let borrados: string[] = [];
let extraccion: Record<string, unknown> = { campos: {} };
let extracciones = 0;

function dobles() {
  v2.dependencias.registrarDependencias({
    guardarAdjunto: async (mediaUrl, ruta) => {
      if (adjuntoFalla) return { url: null, sha256: null, error: "almacén caído (prueba)" };
      // El contenido del fichero lo «decide» la URL: misma URL de Twilio, mismo fichero.
      return { url: `https://almacen.prueba/${ruta}.jpg`, sha256: createHash("sha256").update(mediaUrl).digest("hex"), error: null };
    },
    borrarAdjuntos: async (urls) => { borrados.push(...urls); },
    firmar: async (filas) => filas,
    alGuardarFichero: async () => {},
    transcribir: () => {},
    extraer: async () => { extracciones++; if (iaFalla) throw new Error("IA caída (prueba)"); return extraccion; },
    // Sin red: solo se «expande» el enlace corto de la prueba.
    expandirEnlace: async (url) => {
      if (url.endsWith("/C3bCorto")) return "https://www.google.com/maps/place/A-2/@40.512340,-3.401230,17z";
      throw new Error("sin red en las pruebas");
    },
  });
}

/* ── Ayudantes ───────────────────────────────────────────────────────── */

let nTel = 0;
/** Teléfono único por ejecución (la base de pruebas se comparte entre ejecuciones). */
function telefonoNuevo(): string {
  const base = parseInt(createHash("sha256").update(MARCA).digest("hex").slice(0, 6), 16) % 900_000;
  return `+3469${String(base + nTel++).padStart(7, "0")}`;
}

function operador(nombre: string, tallerId: number, esAdmin = false) {
  return v2.identidad.operadorDe({ userId: `${MARCA}-${nombre}`, username: nombre, tallerId, esAdmin })!;
}

let nSid = 0;
const sid = () => `SM${MARCA}${String(nSid++).padStart(5, "0")}`;

/** Lo que hace el webhook: guarda en whatsapp_messages y pregunta a la v2. */
async function entra(tel: string, t: number, extra: Record<string, unknown> = {}, opts: { soloGuardar?: boolean; messageSid?: string } = {}) {
  const MessageSid = opts.messageSid ?? sid();
  const payload = { From: `whatsapp:${tel}`, MessageSid, NumMedia: "0", ...extra };
  const ya = await db.query(`SELECT id FROM whatsapp_messages WHERE message_sid = $1`, [MessageSid]);
  const wmId = ya.rows[0]?.id ?? (await db.query(
    `INSERT INTO whatsapp_messages (message_sid, from_phone, body, num_media, raw_payload, created_at)
     VALUES ($1, $2, $3, 0, $4, $5) RETURNING id`,
    [MessageSid, payload.From, (extra.Body as string) ?? null, JSON.stringify(payload), t],
  )).rows[0].id;
  const consumido = opts.soloGuardar ? null : await v2.entrada.procesarEntradaV2({ payload, whatsappMessageId: Number(wmId), recibidoMs: t });
  return { MessageSid, consumido };
}

async function telefonoVerificado(op: ReturnType<typeof operador>, t = Date.now()) {
  const tel = telefonoNuevo();
  const { codigo } = await v2.telefonos.altaTelefono(op, tel, "móvil", t);
  const r = await entra(tel, t + 1, { Body: v2.telefonos.textoVerificacion(codigo) });
  expect(r.consumido).toBe(true);
  return tel;
}

async function mensajesDe(sesionId: number) {
  return (await db.query(
    `SELECT m.message_sid, m.text_content, v."repetidoDe" FROM whatsapp_capture_messages m
       JOIN assist_captura_mensajes v ON v."mensajeId" = m.id WHERE m.session_id = $1 ORDER BY m.received_at, m.id`,
    [sesionId],
  )).rows;
}

async function sinAsignar(messageSid: string) {
  return (await db.query(`SELECT * FROM assist_captura_sin_asignar WHERE "messageSid" = $1`, [messageSid])).rows[0];
}

/** Un alta como la de index.ts, por A2, con el vínculo en la misma transacción. */
/** El id de la asistencia que ha creado (o que ya existía para) un alta. */
function idDeAlta(r: Awaited<ReturnType<typeof alta>>): number {
  if (r.tipo === "nueva") return Number(r.resultado.rows[0].id);
  if (r.tipo === "repetida") return Number(r.fila?.id);
  throw new Error(`alta en conflicto: ${r.codigo}`);
}

async function alta(op: ReturnType<typeof operador>, borradorId: string, clave: string, opts: { fallarDespues?: boolean } = {}) {
  return a2.altaIdempotente({
    clave, identidad: { usuario: op.usuario, ambito: op.ambito }, cuerpo: { borradorCapturaId: borradorId },
    enTransaccion: async (c, fila) => {
      await v2.vinculo.vincularEnAlta(c, op, borradorId, clave, Number(fila.id));
      if (opts.fallarDespues) throw new Error("caída simulada dentro de la transacción");
    },
  }, { quiereSeguimiento: false, autorizadoPor: null, urlSeguimiento: () => "", urlEstado: null }, (c) => c.query(
    `INSERT INTO roadside_assistances ("customerName", "customerPhone", plate, "trackingToken", "createdAtMs", "updatedAtMs")
     VALUES ('Prueba C3a', '', $1, $2, $3, $3) RETURNING *`,
    [`${MARCA}`, `tok-${randomUUID()}`, Date.now()],
  ));
}

/* ── Preparación ─────────────────────────────────────────────────────── */

describe.skipIf(!RUN)("Captura WhatsApp v2 (C3a) · base real", () => {
  beforeAll(async () => {
    process.env.ASSIST_CAPTURA_V2 = "1";
    process.env.ASSIST_ALTA_IDEMPOTENTE = "1"; // la v2 crea siempre por A2
    db = (await import("../../db.ts")).default;
    a2 = await import("../altaIdempotente/index.ts");
    v2 = {
      esquema: await import("./esquema.ts"),
      entrada: await import("./entrada.ts"),
      telefonos: await import("./telefonos.ts"),
      borradores: await import("./borradores.ts"),
      capturas: await import("./capturas.ts"),
      vinculo: await import("./vinculo.ts"),
      analisis: await import("./analisis.ts"),
      guardas: await import("./guardas.ts"),
      identidad: await import("./identidad.ts"),
      dependencias: await import("./dependencias.ts"),
    };
    await a2.initAltaIdempotente();
    await v2.esquema.initCapturaV2();
    await v2.esquema.initCapturaV2(); // repetible
    v2.entrada.marcarEsquemaListo(true);
    v2.guardas.olvidarTabla();
    dobles();
  });

  beforeEach(() => {
    adjuntoFalla = false;
    extraccion = { campos: {} };
  });

  afterAll(async () => {
    v2?.dependencias.restaurarDependencias();
    v2?.entrada.marcarEsquemaListo(false);
    if (antes === undefined) delete process.env.ASSIST_CAPTURA_V2;
    else process.env.ASSIST_CAPTURA_V2 = antes;
    if (antesA2 === undefined) delete process.env.ASSIST_ALTA_IDEMPOTENTE;
    else process.env.ASSIST_ALTA_IDEMPOTENTE = antesA2;
  });

  it("el CHECK admite V2 y la ampliación es repetible; las tablas nuevas no están abiertas a la API pública", async () => {
    expect(await v2.esquema.ampliarEstadoV2()).toBe("ya");
    const def = (await db.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'whatsapp_capture_sessions_status_check'`)).rows[0].d;
    expect(def).toContain("V2");
    const rls = await db.query(`SELECT relname, relrowsecurity FROM pg_class WHERE relname = ANY($1)`, [[...v2.esquema.TABLAS_V2]]);
    expect(rls.rows).toHaveLength(v2.esquema.TABLAS_V2.length);
    expect(rls.rows.every((r) => r.relrowsecurity)).toBe(true);
  });

  /* ── Teléfonos ─────────────────────────────────────────────────────── */

  it("verificación por código entrante: incorrecto, correcto, ya verificado y de otro operador", async () => {
    const a = operador("tel-a", 901);
    const b = operador("tel-b", 901);
    const tel = telefonoNuevo();
    const t = Date.now();
    const { codigo, telefono } = await v2.telefonos.altaTelefono(a, tel, "móvil", t);
    expect(telefono.estado).toBe("pendiente");
    const malo = codigo === "000000" ? "111111" : "000000";
    expect((await entra(tel, t + 1, { Body: v2.telefonos.textoVerificacion(malo) })).consumido).toBe(true); // un intento de código no se cuela en ninguna captura
    // Las seis cifras sueltas ya no son un código.
    expect(await v2.telefonos.verificarPorMensaje(tel, codigo, t + 2)).toBe("no_aplica");
    expect(await v2.telefonos.verificarPorMensaje(tel, v2.telefonos.textoVerificacion(codigo), t + 2)).toBe("verificado");
    // Un solo uso: el mismo mensaje otra vez (o reenviado por otro) no vale.
    expect(await v2.telefonos.verificarPorMensaje(tel, v2.telefonos.textoVerificacion(codigo), t + 3)).toBe("reutilizado");
    await expect(v2.telefonos.altaTelefono(a, tel, null, t + 3)).rejects.toMatchObject({ codigo: "TELEFONO_YA_VERIFICADO" });
    await expect(v2.telefonos.altaTelefono(b, tel, null, t + 3)).rejects.toMatchObject({ codigo: "TELEFONO_NO_DISPONIBLE" });
    // El registro no guarda ni el teléfono completo ni el código.
    const reg = await db.query(`SELECT detalle::text AS d FROM assist_capturav2_registro WHERE usuario = $1`, [a.usuario]);
    for (const r of reg.rows) {
      expect(r.d ?? "").not.toContain(tel);
      expect(r.d ?? "").not.toContain(codigo);
    }
  });

  it("el quinto código incorrecto anula el código", async () => {
    const a = operador("tel-c", 901);
    const tel = telefonoNuevo();
    const { codigo } = await v2.telefonos.altaTelefono(a, tel, null);
    const malo = codigo === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) expect(await v2.telefonos.verificarPorMensaje(tel, v2.telefonos.textoVerificacion(malo))).toBe("incorrecto");
    expect(await v2.telefonos.verificarPorMensaje(tel, v2.telefonos.textoVerificacion(codigo))).toBe("sin_codigo");
  });

  /* ── Capturas ──────────────────────────────────────────────────────── */

  it("dos operadores capturando a la vez: cada uno recibe solo lo de su teléfono", async () => {
    const a = operador("dos-a", 901);
    const b = operador("dos-b", 901);
    const T = Date.now();
    const telA = await telefonoVerificado(a, T);
    const telB = await telefonoVerificado(b, T);
    const ba = await v2.borradores.crearBorrador(a, T);
    const bb = await v2.borradores.crearBorrador(b, T);
    const ca = await v2.capturas.iniciarCaptura(a, ba.id, {}, T + 10);
    const cb = await v2.capturas.iniciarCaptura(b, bb.id, {}, T + 10);
    expect(ca.nueva && cb.nueva).toBe(true);
    await entra(telA, T + 20, { Body: "camión de A" });
    await entra(telB, T + 21, { Body: "camión de B" });
    await entra(telA, T + 22, { Body: "más de A" });
    expect((await mensajesDe(ca.sesionId)).map((m) => m.text_content)).toEqual(["camión de A", "más de A"]);
    expect((await mensajesDe(cb.sesionId)).map((m) => m.text_content)).toEqual(["camión de B"]);
    // Iniciar otra vez la misma: idempotente.
    expect(await v2.capturas.iniciarCaptura(a, ba.id, {}, T + 30)).toMatchObject({ sesionId: ca.sesionId, nueva: false });
    // Lo de A no existe para B.
    await expect(v2.capturas.capturaPropia(db, b, ca.sesionId)).rejects.toMatchObject({ http: 404 });
  });

  it("el mismo teléfono no alimenta dos capturas: 409 o se pausa la otra a sabiendas", async () => {
    const a = operador("mismo", 901);
    const T = Date.now();
    const tel = await telefonoVerificado(a, T);
    const b1 = await v2.borradores.crearBorrador(a, T);
    const b2 = await v2.borradores.crearBorrador(a, T);
    const c1 = await v2.capturas.iniciarCaptura(a, b1.id, {}, T + 10);
    await expect(v2.capturas.iniciarCaptura(a, b2.id, {}, T + 20)).rejects.toMatchObject({ codigo: "TELEFONO_EN_OTRA_CAPTURA" });
    const c2 = await v2.capturas.iniciarCaptura(a, b2.id, { pausarOtra: true }, T + 30);
    const estado1 = (await db.query(`SELECT estado FROM assist_capturas WHERE "sesionId" = $1`, [c1.sesionId])).rows[0].estado;
    expect(estado1).toBe("pausada");
    // Justo después del cambio (dentro del margen) es ambiguo: a pendientes, no a ninguna de las dos.
    const amb = await entra(tel, T + 31 + MIN, { Body: "¿de cuál soy?" });
    expect((await sinAsignar(amb.MessageSid))?.motivo).toBe("ambiguo");
    // Pasado el margen, a la activa.
    await entra(tel, T + 30 + 11 * MIN, { Body: "para la segunda" });
    expect((await mensajesDe(c2.sesionId)).map((m) => m.text_content)).toEqual(["para la segunda"]);
    expect(await mensajesDe(c1.sesionId)).toEqual([]);
    // Dos inicios simultáneos con el mismo teléfono: solo uno gana.
    const b3 = await v2.borradores.crearBorrador(a, T);
    const b4 = await v2.borradores.crearBorrador(a, T);
    const r = await Promise.allSettled([
      v2.capturas.iniciarCaptura(a, b3.id, { pausarOtra: true }, T + 40),
      v2.capturas.iniciarCaptura(a, b4.id, { pausarOtra: true }, T + 40),
    ]);
    const abiertas = await db.query(
      `SELECT count(*)::int AS n FROM assist_captura_autorizaciones WHERE telefono = $1 AND "hastaMs" IS NULL`, [tel],
    );
    expect(abiertas.rows[0].n).toBe(1);
    expect(r.filter((x) => x.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
  });

  it("Assist v2, la captura tradicional y Central a la vez: nadie se queda lo de otro", async () => {
    const a = operador("conv", 901);
    const T = Date.now();
    const tel = await telefonoVerificado(a, T);
    const b = await v2.borradores.crearBorrador(a, T);
    const c = await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    // Una captura tradicional (o de Central) ACTIVA a la vez.
    const v1 = (await db.query(
      `INSERT INTO whatsapp_capture_sessions (job_id, status, started_at, created_by, purpose) VALUES (NULL, 'ACTIVE', $1, 'prueba', 'assistance') RETURNING id`,
      [T],
    )).rows[0].id;
    try {
      // La v2 no se ve desde las consultas «status = 'ACTIVE'» de la v1 y Central.
      const activas = await db.query(`SELECT id FROM whatsapp_capture_sessions WHERE status = 'ACTIVE'`);
      expect(activas.rows.map((x) => x.id)).not.toContain(c.sesionId);
      expect(c.capturaTradicionalActiva).toBe(false);
      // El teléfono de reenvío va a la v2; otro número, al camino de siempre.
      expect((await entra(tel, T + 20, { Body: "a la v2" })).consumido).toBe(true);
      expect((await entra(telefonoNuevo(), T + 21, { Body: "cliente cualquiera" })).consumido).toBe(false);
      // Guardas de las rutas antiguas.
      expect(await v2.guardas.esCapturaAssistV2(c.sesionId)).toBe(true);
      expect(await v2.guardas.esCapturaAssistV2(v1)).toBe(false);
      expect(await v2.guardas.esCapturaAssistV2("abc")).toBe(false);
    } finally {
      await db.query(`DELETE FROM whatsapp_capture_sessions WHERE id = $1`, [v1]);
    }
  });

  it("mensajes retrasados, desordenados y dentro del margen", async () => {
    const a = operador("margen", 901);
    const T = Date.now() - 60 * MIN;
    const tel = await telefonoVerificado(a, T);
    const b = await v2.borradores.crearBorrador(a, T);
    const c = await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    // Desordenados: llegan antes los de después; se ordenan por la hora de recepción.
    await entra(tel, T + 3000, { Body: "tercero" });
    await entra(tel, T + 1000, { Body: "primero" });
    await entra(tel, T + 2000, { Body: "segundo" });
    expect((await mensajesDe(c.sesionId)).map((m) => m.text_content)).toEqual(["primero", "segundo", "tercero"]);
    await v2.capturas.cerrarCaptura(a, c.sesionId, T + 5 * MIN);
    // Dentro del margen tras cerrar: a pendientes («tras el cierre»), no a la captura ni a la tradicional.
    const tarde = await entra(tel, T + 7 * MIN, { Body: "llegó tarde" });
    expect(tarde.consumido).toBe(true);
    expect((await sinAsignar(tarde.MessageSid))?.motivo).toBe("tras_cierre");
    // Pasado el margen: ya no es de ninguna captura; sigue el camino de siempre.
    expect((await entra(tel, T + 16 * MIN, { Body: "mucho después" })).consumido).toBe(false);
    // El operador ve el pendiente y lo asigna a mano (queda registrado).
    const pend = await v2.capturas.sinAsignarDe(a);
    expect(pend.map((p) => p.messageSid)).toContain(tarde.MessageSid);
    await v2.capturas.asignarSinAsignar(a, tarde.MessageSid, c.sesionId);
    expect((await mensajesDe(c.sesionId)).map((m) => m.text_content)).toContain("llegó tarde");
    await expect(v2.capturas.asignarSinAsignar(a, tarde.MessageSid, c.sesionId)).rejects.toMatchObject({ http: 404 });
  });

  it("reabrir una captura cerrada: lo nuevo entra, lo de antes no se duplica", async () => {
    const a = operador("reabrir", 901);
    const T = Date.now() - 60 * MIN;
    const tel = await telefonoVerificado(a, T);
    const b = await v2.borradores.crearBorrador(a, T);
    const c = await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    await entra(tel, T + 1000, { Body: "antes" });
    await v2.capturas.cerrarCaptura(a, c.sesionId, T + 2000);
    expect((await db.query(`SELECT status FROM whatsapp_capture_sessions WHERE id = $1`, [c.sesionId])).rows[0].status).toBe("CLOSED");
    await v2.capturas.reanudarCaptura(a, c.sesionId, {}, T + 20 * MIN);
    expect((await db.query(`SELECT status FROM whatsapp_capture_sessions WHERE id = $1`, [c.sesionId])).rows[0].status).toBe("V2");
    await entra(tel, T + 21 * MIN, { Body: "después" });
    expect((await mensajesDe(c.sesionId)).map((m) => m.text_content)).toEqual(["antes", "después"]);
  });

  it("mensajes y adjuntos duplicados: el mismo SID una vez; el mismo fichero se marca repetido", async () => {
    const a = operador("dup", 901);
    const T = Date.now();
    const tel = await telefonoVerificado(a, T);
    const b = await v2.borradores.crearBorrador(a, T);
    const c = await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    const foto = { NumMedia: "1", MediaContentType0: "image/jpeg", MediaUrl0: `https://api.twilio.invalid/${MARCA}/foto1` };
    const uno = await entra(tel, T + 100, foto);
    await entra(tel, T + 100, foto, { messageSid: uno.MessageSid }); // Twilio reintenta
    await v2.entrada.procesarEntradaV2({ payload: { From: `whatsapp:${tel}`, MessageSid: uno.MessageSid, ...foto }, whatsappMessageId: null, recibidoMs: T + 100 });
    await entra(tel, T + 200, foto); // reenviada otra vez: otro SID, mismo fichero
    const ms = await mensajesDe(c.sesionId);
    expect(ms).toHaveLength(2);
    expect(ms[0].repetidoDe).toBeNull();
    expect(ms[1].repetidoDe).not.toBeNull();
  });

  it("pérdida de conexión o reinicio: el reconciliador recupera lo guardado y no duplica", async () => {
    const a = operador("reinicio", 901);
    const T = Date.now() - 10 * MIN;
    const tel = await telefonoVerificado(a, T);
    const b = await v2.borradores.crearBorrador(a, T);
    const c = await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    // El webhook guardó en whatsapp_messages y el proceso cayó antes de la v2.
    await entra(tel, T + 1000, { Body: "perdido 1" }, { soloGuardar: true });
    await entra(tel, T + 2000, { Body: "perdido 2" }, { soloGuardar: true });
    // Una verificación nunca entra por aquí; seis cifras sueltas sí (son contenido).
    await entra(tel, T + 3000, { Body: "MOBILINK VERIFICAR 123456" }, { soloGuardar: true });
    await entra(tel, T + 4000, { Body: "123456" }, { soloGuardar: true });
    expect(await v2.entrada.reconciliarEntradas(Date.now())).toBeGreaterThanOrEqual(2);
    expect(await v2.entrada.reconciliarEntradas(Date.now())).toBe(0);
    expect((await mensajesDe(c.sesionId)).map((m) => m.text_content)).toEqual(["perdido 1", "perdido 2", "123456"]);
  });

  /* ── Alta ──────────────────────────────────────────────────────────── */

  it("alta repetida con la misma clave: una asistencia, borrador convertido, capturas enlazadas", async () => {
    const a = operador("alta", 901);
    const T = Date.now();
    const tel = await telefonoVerificado(a, T);
    const b = await v2.borradores.crearBorrador(a, T);
    const c = await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    await entra(tel, T + 100, { Body: "Pinchazo en la A-2" });
    await entra(tel, T + 200, { NumMedia: "1", MediaContentType0: "image/jpeg", MediaUrl0: `https://api.twilio.invalid/${MARCA}/alta` });
    const { claveAlta } = await v2.borradores.prepararEnvio(a, b.id);
    const [r1, r2] = await Promise.all([alta(a, b.id, claveAlta), alta(a, b.id, claveAlta)]);
    const ids = [r1, r2].map(idDeAlta);
    expect(ids[0]).toBe(ids[1]);
    const asistenciaId = ids[0];
    const bor = (await db.query(`SELECT estado, "asistenciaId" FROM assist_borradores_alta WHERE id = $1`, [b.id])).rows[0];
    expect(bor).toMatchObject({ estado: "convertido", asistenciaId });
    const cap = (await db.query(`SELECT "asistenciaId", archivado FROM assist_capturas WHERE "sesionId" = $1`, [c.sesionId])).rows[0];
    expect(cap).toMatchObject({ asistenciaId, archivado: "pendiente" });
    // Paso al expediente: idempotente.
    await v2.vinculo.archivarCaptura(c.sesionId);
    await v2.vinculo.archivarCaptura(c.sesionId);
    const files = await db.query(`SELECT count(*)::int AS n FROM roadside_assistance_files WHERE "assistanceId" = $1`, [asistenciaId]);
    expect(files.rows[0].n).toBe(1);
    const notas = (await db.query(`SELECT notes FROM roadside_assistances WHERE id = $1`, [asistenciaId])).rows[0].notes;
    expect(notas.match(/Pinchazo en la A-2/g)).toHaveLength(1);
    expect((await db.query(`SELECT archivado FROM assist_capturas WHERE "sesionId" = $1`, [c.sesionId])).rows[0].archivado).toBe("completo");
    // Un borrador ya convertido no se vuelve a convertir con otra clave.
    await expect(alta(a, b.id, randomUUID())).rejects.toMatchObject({ codigo: "CLAVE_NO_COINCIDE" });
  });

  it("si el vínculo falla, no queda asistencia; con discrepancias sin revisar, no se crea", async () => {
    const a = operador("vinc", 901);
    const T = Date.now();
    const b = await v2.borradores.crearBorrador(a, T);
    const antesN = (await db.query(`SELECT count(*)::int AS n FROM roadside_assistances WHERE plate = $1`, [MARCA])).rows[0].n;
    await expect(alta(a, b.id, b.claveAlta, { fallarDespues: true })).rejects.toThrow("caída simulada");
    expect((await db.query(`SELECT count(*)::int AS n FROM roadside_assistances WHERE plate = $1`, [MARCA])).rows[0].n).toBe(antesN);
    expect((await db.query(`SELECT estado FROM assist_borradores_alta WHERE id = $1`, [b.id])).rows[0].estado).toBe("abierto");
    // Otra persona con la misma clave: no es su borrador.
    const otro = operador("vinc-otro", 901);
    await expect(alta(otro, b.id, b.claveAlta)).rejects.toMatchObject({ codigo: "BORRADOR_NO_ENCONTRADO" });
    // Discrepancia sensible sin revisar.
    await db.query(
      `UPDATE assist_borradores_alta SET datos = $2 WHERE id = $1`,
      [b.id, JSON.stringify({ plate: { valor: "1234ABC", estado: "discrepante", origen: "ia_captura", evidencia: [], revisionObligatoria: true, propuestas: [], actualizadoAtMs: T } })],
    );
    await expect(v2.borradores.prepararEnvio(a, b.id)).rejects.toMatchObject({ codigo: "REVISION_PENDIENTE" });
    await expect(alta(a, b.id, b.claveAlta)).rejects.toMatchObject({ codigo: "REVISION_PENDIENTE" });
  });

  it("caída durante el paso de archivos: queda pendiente, nunca «completo», y se termina sin duplicar", async () => {
    const a = operador("archivo", 901);
    const T = Date.now();
    const tel = await telefonoVerificado(a, T);
    const b = await v2.borradores.crearBorrador(a, T);
    const c = await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    adjuntoFalla = true; // el adjunto no se pudo copiar al llegar
    await entra(tel, T + 100, { NumMedia: "1", MediaContentType0: "image/jpeg", MediaUrl0: `https://api.twilio.invalid/${MARCA}/caida` });
    await entra(tel, T + 200, { Body: "nota que sí" });
    const r = await alta(a, b.id, b.claveAlta);
    const asistenciaId = idDeAlta(r);
    expect(await v2.vinculo.archivarCaptura(c.sesionId)).toBe(1); // el adjunto sigue sin copia
    expect((await db.query(`SELECT archivado FROM assist_capturas WHERE "sesionId" = $1`, [c.sesionId])).rows[0].archivado).toBe("pendiente");
    adjuntoFalla = false;
    expect(await v2.vinculo.archivarCaptura(c.sesionId)).toBe(0);
    expect((await db.query(`SELECT archivado FROM assist_capturas WHERE "sesionId" = $1`, [c.sesionId])).rows[0].archivado).toBe("completo");
    const files = await db.query(`SELECT count(*)::int AS n FROM roadside_assistance_files WHERE "assistanceId" = $1`, [asistenciaId]);
    expect(files.rows[0].n).toBe(1);
    const notas = (await db.query(`SELECT notes FROM roadside_assistances WHERE id = $1`, [asistenciaId])).rows[0].notes;
    expect(notas.match(/nota que sí/g)).toHaveLength(1);
  });

  /* ── Acceso ────────────────────────────────────────────────────────── */

  it("borradores ajenos: 404; el supervisor lee solo su ámbito y queda registrado", async () => {
    const a = operador("acc-a", 901);
    const b = operador("acc-b", 901);
    const sup = operador("acc-sup", 901, true);
    const supFuera = operador("acc-sup2", 902, true);
    const bor = await v2.borradores.crearBorrador(a);
    await expect(v2.borradores.borradorPropio(db, b, bor.id)).rejects.toMatchObject({ http: 404 });
    await expect(v2.borradores.cambiarCampos(b, bor.id, bor.revision, [{ campo: "carga", accion: { accion: "escribir", valor: "x" } }])).rejects.toMatchObject({ http: 404 });
    await expect(v2.borradores.descartarBorrador(sup, bor.id)).rejects.toMatchObject({ http: 404 }); // el supervisor no modifica
    expect(await v2.borradores.borradorDelAmbito(sup.ambito, bor.id)).not.toBeNull();
    expect(await v2.borradores.borradorDelAmbito(supFuera.ambito, bor.id)).toBeNull();
    expect((await v2.borradores.borradoresDelAmbito(supFuera.ambito)).map((x) => x.id)).not.toContain(bor.id);
  });

  it("revisión optimista: dos pestañas no se pisan", async () => {
    const a = operador("rev", 901);
    const bor = await v2.borradores.crearBorrador(a);
    const r1 = await v2.borradores.cambiarCampos(a, bor.id, bor.revision, [{ campo: "carga", accion: { accion: "escribir", valor: "Fruta" } }]);
    await expect(v2.borradores.cambiarCampos(a, bor.id, bor.revision, [{ campo: "carga", accion: { accion: "escribir", valor: "Vacío" } }])).rejects.toMatchObject({ codigo: "BORRADOR_CAMBIADO" });
    expect(r1.datos.carga).toMatchObject({ valor: "Fruta", estado: "confirmado", origen: "manual" });
  });

  it("revocar un teléfono: deja de alimentar al momento y la captura se pausa", async () => {
    const a = operador("revocar", 901);
    const T = Date.now() - 60 * MIN;
    const tel = await telefonoVerificado(a, T);
    const b = await v2.borradores.crearBorrador(a, T);
    const c = await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    const id = (await db.query(`SELECT id FROM assist_telefonos_reenvio WHERE telefono = $1 AND estado = 'verificado'`, [tel])).rows[0].id;
    expect(await v2.telefonos.revocarTelefono(a, id, T + 1000)).toBe(true);
    expect((await db.query(`SELECT estado FROM assist_capturas WHERE "sesionId" = $1`, [c.sesionId])).rows[0].estado).toBe("pausada");
    expect((await entra(tel, T + 2000, { Body: "tras revocar" })).consumido).toBe(false);
    expect(await mensajesDe(c.sesionId)).toEqual([]);
    // Otro operador puede registrarlo después, y no ve lo de antes.
    const otro = operador("revocar-2", 901);
    await v2.telefonos.altaTelefono(otro, tel, null);
    expect(await v2.capturas.sinAsignarDe(otro)).toEqual([]);
  });

  /* ── Caducidad, recuperación, purga ────────────────────────────────── */

  it("caduca a las 72 h, se recupera dentro de los 30 días y luego se purga; «enviando» nunca", async () => {
    const a = operador("cad", 901);
    const T = Date.now();
    const tel = await telefonoVerificado(a, T);
    const b = await v2.borradores.crearBorrador(a, T);
    const c = await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    await entra(tel, T + 100, { NumMedia: "1", MediaContentType0: "image/jpeg", MediaUrl0: `https://api.twilio.invalid/${MARCA}/cad` });
    const incierto = await v2.borradores.crearBorrador(a, T);
    await v2.borradores.prepararEnvio(a, incierto.id);
    // Con captura activa no caduca.
    await v2.borradores.caducarBorradores(T + 73 * 3600_000);
    expect((await db.query(`SELECT estado FROM assist_borradores_alta WHERE id = $1`, [b.id])).rows[0].estado).toBe("abierto");
    await v2.capturas.pausarCaptura(a, c.sesionId, T + 200);
    await v2.borradores.caducarBorradores(T + 73 * 3600_000);
    expect((await db.query(`SELECT estado FROM assist_borradores_alta WHERE id = $1`, [b.id])).rows[0].estado).toBe("caducado");
    expect((await db.query(`SELECT estado FROM assist_borradores_alta WHERE id = $1`, [incierto.id])).rows[0].estado).toBe("enviando");
    // Recuperar.
    const rec = await v2.borradores.recuperarBorrador(a, b.id, T + 74 * 3600_000);
    expect(rec.estado).toBe("abierto");
    // Caduca otra vez y pasa la conservación: se purga con sus adjuntos.
    await v2.borradores.caducarBorradores(T + 200 * 3600_000);
    borrados = [];
    await v2.borradores.purgarBorradores(async (urls) => { borrados.push(...urls); }, T + 200 * 3600_000 + 31 * 24 * 3600_000);
    expect((await db.query(`SELECT estado, datos FROM assist_borradores_alta WHERE id = $1`, [b.id])).rows[0]).toMatchObject({ estado: "purgado", datos: {} });
    expect(await mensajesDe(c.sesionId)).toEqual([]);
    expect(borrados.some((u) => u.includes("capturav2/"))).toBe(true);
    expect((await db.query(`SELECT estado FROM assist_borradores_alta WHERE id = $1`, [incierto.id])).rows[0].estado).toBe("enviando");
    await expect(v2.borradores.borradorPropio(db, a, b.id)).rejects.toMatchObject({ http: 404 });
  });

  it("si el almacén falla al purgar, no se borran los mensajes (se reintenta)", async () => {
    const a = operador("purga-falla", 901);
    const T = Date.now();
    const tel = await telefonoVerificado(a, T);
    const b = await v2.borradores.crearBorrador(a, T);
    const c = await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    await entra(tel, T + 100, { NumMedia: "1", MediaContentType0: "image/jpeg", MediaUrl0: `https://api.twilio.invalid/${MARCA}/pf` });
    await v2.capturas.cerrarCaptura(a, c.sesionId, T + 200);
    await v2.borradores.descartarBorrador(a, b.id, T + 300);
    const despues = T + 300 + 31 * 24 * 3600_000;
    await v2.borradores.purgarBorradores(async () => { throw new Error("almacén caído"); }, despues);
    expect(await mensajesDe(c.sesionId)).toHaveLength(1);
    await v2.borradores.purgarBorradores(async () => {}, despues);
    expect(await mensajesDe(c.sesionId)).toEqual([]);
  });

  /* ── IA ────────────────────────────────────────────────────────────── */

  it("análisis: no pisa lo confirmado, no duplica con los mismos mensajes y descarta lo inventado", async () => {
    const a = operador("ia", 901);
    const T = Date.now();
    const tel = await telefonoVerificado(a, T);
    const b = await v2.borradores.crearBorrador(a, T);
    await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    await entra(tel, T + 100, { Body: "Matrícula 1234ABC, avería: pinchazo. Conductor 611223344" });
    const conf = await v2.borradores.cambiarCampos(a, b.id, b.revision, [{ campo: "descripcionAveria", accion: { accion: "escribir", valor: "Rueda reventada" } }]);
    extraccion = {
      campos: {
        plate: { valor: "1234ABC", evidencia: ["M1"], tipo: "literal" },
        descripcionAveria: { valor: "Pinchazo", evidencia: ["M1"], tipo: "literal" },
        conductorTelefono: { valor: "611223344", evidencia: ["M1"], tipo: "literal" },
        solicitanteTelefono: { valor: tel, evidencia: ["M1"], tipo: "literal" }, // el del operador: fuera
        plateRemolque: { valor: "R9999ZZZ", evidencia: ["M1"], tipo: "literal" }, // inventado: fuera
      },
    };
    const n0 = extracciones;
    const p = await v2.analisis.pedirAnalisis(a, b.id, Date.now(), false);
    await v2.analisis.ejecutarAnalisis(a, p.id);
    const d = (await v2.borradores.borradorPropio(db, a, b.id)).datos;
    expect(d.plate).toMatchObject({ valor: "1234ABC", estado: "recibido", origen: "ia_captura" });
    expect(d.conductorTelefono.valor).toBe("+34611223344");
    expect(d.solicitanteTelefono).toBeUndefined();
    expect(d.plateRemolque).toBeUndefined();
    expect(d.descripcionAveria).toMatchObject({ valor: "Rueda reventada", estado: "discrepante", base: "confirmado", revisionObligatoria: true });
    expect(d.descripcionAveria.propuestas.map((x) => x.valor)).toEqual(["Pinchazo"]);
    // Mismos mensajes: no se repite ni cambia nada.
    const rev = (await v2.borradores.borradorPropio(db, a, b.id)).revision;
    const otra = await v2.analisis.pedirAnalisis(a, b.id, Date.now(), false);
    expect(otra.repetido).toBe(true);
    expect(extracciones - n0).toBe(1);
    expect((await v2.borradores.borradorPropio(db, a, b.id)).revision).toBe(rev);
    expect(conf.revision).toBeLessThan(rev);
  });

  it("ubicación: el mismo lector que el alta; enlace corto expandido, fuente siempre visible y sin pisar la confirmada", async () => {
    const a = operador("ubic", 901);
    const T = Date.now();
    const tel = await telefonoVerificado(a, T);
    extraccion = { campos: {} };
    // Enlace corto en un texto: se expande en el análisis y queda como «enlace_maps».
    const b = await v2.borradores.crearBorrador(a, T);
    await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    await entra(tel, T + 100, { Body: "Estoy aquí https://maps.app.goo.gl/C3bCorto" });
    await v2.analisis.ejecutarAnalisis(a, (await v2.analisis.pedirAnalisis(a, b.id, Date.now(), false)).id);
    let d = (await v2.borradores.borradorPropio(db, a, b.id)).datos!;
    expect(d.ubicacion).toMatchObject({ estado: "recibido", valor: { lat: 40.51234, lng: -3.40123, fuente: "enlace_maps", enlace: "https://maps.app.goo.gl/C3bCorto" } });
    // Grados, minutos y segundos en otro borrador: fuente «dms».
    const b2 = await v2.borradores.crearBorrador(a, T);
    await v2.capturas.iniciarCaptura(a, b2.id, { pausarOtra: true }, T + 200);
    // Lejos del cambio de captura (dentro del margen, el mensaje sería ambiguo y no se asignaría).
    await entra(tel, T + 1_200_000, { Body: `40°25'00.5"N 3°42'13.7"W` });
    await v2.analisis.ejecutarAnalisis(a, (await v2.analisis.pedirAnalisis(a, b2.id, Date.now(), false)).id);
    d = (await v2.borradores.borradorPropio(db, a, b2.id)).datos!;
    expect(d.ubicacion?.valor).toMatchObject({ fuente: "dms" });
    // La confirmada no se pisa: llega una ubicación nativa distinta y queda en discrepancia.
    const actual = await v2.borradores.borradorPropio(db, a, b2.id);
    await v2.borradores.cambiarCampos(a, b2.id, actual.revision, [{ campo: "ubicacion", accion: { accion: "confirmar" } }]);
    await entra(tel, T + 1_300_000, { Latitude: "41.3879", Longitude: "2.16992", Address: "Barcelona" });
    await v2.analisis.ejecutarAnalisis(a, (await v2.analisis.pedirAnalisis(a, b2.id, Date.now(), false)).id);
    d = (await v2.borradores.borradorPropio(db, a, b2.id)).datos!;
    expect(d.ubicacion).toMatchObject({ estado: "discrepante", valor: { fuente: "dms" }, revisionObligatoria: true });
    expect(d.ubicacion!.propuestas!.map((x) => (x.valor as { fuente: string }).fuente)).toEqual(["whatsapp_gps"]);
    // El GPS del iPhone del operador solo con la confirmación de estar junto al vehículo.
    const r = (await v2.borradores.borradorPropio(db, a, b.id)).revision;
    await expect(v2.borradores.cambiarCampos(a, b.id, r, [{ campo: "ubicacion", accion: { accion: "escribir", valor: { lat: 40.1, lng: -3.1, fuente: "gps_operador" } } }]))
      .rejects.toMatchObject({ codigo: "GPS_SIN_CONFIRMAR" });
    await v2.borradores.cambiarCampos(a, b.id, r, [{ campo: "ubicacion", accion: { accion: "escribir", valor: { lat: 40.1, lng: -3.1, fuente: "gps_operador", junto: true } } }]);
    expect((await v2.borradores.borradorPropio(db, a, b.id)).datos!.ubicacion).toMatchObject({ estado: "confirmado", valor: { fuente: "gps_operador" } });
  });

  it("si la IA falla, la ubicación por GPS se aplica igual y el análisis queda como error, repetible", async () => {
    const a = operador("iacaida", 901);
    const T = Date.now();
    const tel = await telefonoVerificado(a, T);
    const b = await v2.borradores.crearBorrador(a, T);
    await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    await entra(tel, T + 100, { Body: "Matrícula 1234 ABC" });
    await entra(tel, T + 200, { Latitude: "41.1234", Longitude: "1.2345", Address: "AP-7 km 245" });
    iaFalla = true;
    try {
      const id = (await v2.analisis.pedirAnalisis(a, b.id, Date.now(), false)).id;
      await v2.analisis.ejecutarAnalisis(a, id);
      const d = (await v2.borradores.borradorPropio(db, a, b.id)).datos!;
      expect(d.ubicacion).toMatchObject({ valor: { lat: 41.1234, lng: 1.2345, fuente: "whatsapp_gps" } });
      expect(d.plate).toBeUndefined(); // lo que necesita IA no se inventa
      const fila = (await db.query(`SELECT estado, error FROM assist_captura_analisis WHERE id = $1`, [id])).rows[0];
      expect(fila.estado).toBe("error");
      expect(fila.error).toMatch(/IA no disponible.*ubicacion/);
    } finally {
      iaFalla = false;
    }
    // Repetir con la IA de vuelta completa lo demás.
    extraccion = { campos: { plate: { valor: "1234ABC", evidencia: ["M1"], tipo: "literal" } } };
    await v2.analisis.ejecutarAnalisis(a, (await v2.analisis.pedirAnalisis(a, b.id, Date.now(), false)).id);
    expect((await v2.borradores.borradorPropio(db, a, b.id)).datos!.plate).toMatchObject({ valor: "1234ABC" });
  });

  it("guardas: protegen capturas v2 activas, pausadas, cerradas y vinculadas, también con el interruptor apagado", async () => {
    const a = operador("guardas", 901);
    const T = Date.now();
    await telefonoVerificado(a, T);
    const ids: Record<string, number> = {};
    for (const estado of ["activa", "pausada", "cerrada", "vinculada"]) {
      const b = await v2.borradores.crearBorrador(a, T);
      const c = await v2.capturas.iniciarCaptura(a, b.id, { pausarOtra: true }, T + 10);
      if (estado === "pausada") await v2.capturas.pausarCaptura(a, c.sesionId, T + 20);
      if (estado === "cerrada") await v2.capturas.cerrarCaptura(a, c.sesionId, T + 20);
      if (estado === "vinculada") {
        await v2.capturas.cerrarCaptura(a, c.sesionId, T + 20);
        await alta(a, b.id, b.claveAlta);
      }
      ids[estado] = c.sesionId;
    }
    process.env.ASSIST_CAPTURA_V2 = "0";
    v2.guardas.olvidarTabla();
    try {
      for (const [estado, id] of Object.entries(ids)) expect(await v2.guardas.esCapturaAssistV2(id), estado).toBe(true);
    } finally {
      process.env.ASSIST_CAPTURA_V2 = "1";
    }
  });

  it("el reconciliador nunca lleva un mensaje retrasado a OTRA captura distinta de la suya", async () => {
    const a = operador("recon-otra", 901);
    const T = Date.now() - 30 * MIN;
    const tel = await telefonoVerificado(a, T);
    const b1 = await v2.borradores.crearBorrador(a, T);
    const b2 = await v2.borradores.crearBorrador(a, T);
    const c1 = await v2.capturas.iniciarCaptura(a, b1.id, {}, T + 10);
    // Llegó con la captura 1 activa, pero el proceso cayó antes de guardarlo.
    const perdido = await entra(tel, T + 1000, { Body: "era de la 1" }, { soloGuardar: true });
    // Después el operador cambia a la captura 2.
    const c2 = await v2.capturas.iniciarCaptura(a, b2.id, { pausarOtra: true }, T + 5 * MIN);
    await v2.entrada.reconciliarEntradas(Date.now());
    expect(await mensajesDe(c2.sesionId)).toEqual([]);
    // La 1 ya no está activa: va a «sin asignar» con la 1 como única candidata, para que decida una persona.
    const s = await sinAsignar(perdido.MessageSid);
    expect(s).toMatchObject({ motivo: "captura_no_activa" });
    expect(s.candidatas.map(Number)).toEqual([c1.sesionId]);
  });

  it("la purga nunca toca lo incorporado a una asistencia ni lo pendiente de resolver", async () => {
    const a = operador("purga-segura", 901);
    const T = Date.now();
    const tel = await telefonoVerificado(a, T);
    // Convertido en asistencia.
    const bConv = await v2.borradores.crearBorrador(a, T);
    const cConv = await v2.capturas.iniciarCaptura(a, bConv.id, {}, T + 10);
    await entra(tel, T + 100, { Body: "incorporado" });
    await v2.capturas.cerrarCaptura(a, cConv.sesionId, T + 200);
    await alta(a, bConv.id, bConv.claveAlta);
    // Enviando (alta incierta) desde hace meses.
    const bEnv = await v2.borradores.crearBorrador(a, T);
    await v2.borradores.prepararEnvio(a, bEnv.id);
    // Abierto con una reserva de A2 sin resolver.
    const bRes = await v2.borradores.crearBorrador(a, T);
    await db.query(
      `INSERT INTO assist_altas_idempotentes (usuario, clave, ambito, huella, "creadaAtMs", estado) VALUES ($1, $2, $3, 'x', $4, 'reservada')`,
      [a.usuario, bRes.claveAlta, a.ambito, T],
    );
    const lejos = T + 400 * 86_400_000;
    await v2.borradores.caducarBorradores(lejos);
    await v2.borradores.purgarBorradores(async () => {}, lejos + 40 * 86_400_000);
    const estados = await db.query(`SELECT id, estado FROM assist_borradores_alta WHERE id = ANY($1)`, [[bConv.id, bEnv.id, bRes.id]]);
    const de = Object.fromEntries(estados.rows.map((r) => [r.id, r.estado]));
    expect(de[bConv.id]).toBe("convertido");
    expect(de[bEnv.id]).toBe("enviando");
    expect(de[bRes.id]).toBe("abierto");
    expect((await mensajesDe(cConv.sesionId)).map((m) => m.text_content)).toEqual(["incorporado"]);
  });

  it("con el interruptor apagado, la v2 no consume nada y las rutas antiguas siguen igual", async () => {
    const a = operador("apagado", 901);
    const T = Date.now();
    const tel = await telefonoVerificado(a, T);
    const b = await v2.borradores.crearBorrador(a, T);
    const c = await v2.capturas.iniciarCaptura(a, b.id, {}, T + 10);
    process.env.ASSIST_CAPTURA_V2 = "0";
    try {
      expect((await entra(tel, T + 100, { Body: "con la v2 apagada" })).consumido).toBe(false);
      expect(await v2.entrada.reconciliarEntradas(Date.now() + 2 * MIN)).toBe(0);
      // La guarda sigue protegiendo las capturas v2 que ya existen.
      expect(await v2.guardas.esCapturaAssistV2(c.sesionId)).toBe(true);
    } finally {
      process.env.ASSIST_CAPTURA_V2 = "1";
    }
  });
});
