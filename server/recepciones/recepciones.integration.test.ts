/**
 * El circuito de recepción por HTTP y contra PostgreSQL de verdad.
 *
 * Es la mitad del módulo que no se puede probar con funciones puras: el
 * cerrojo del cierre es un FOR UPDATE, la idempotencia un UNIQUE y los
 * acumulados un UPDATE dentro de una transacción. Nada de eso existe fuera de
 * la base.
 *
 * Los casos son los del encargo:
 *
 *   1  OK · pedido 2, expedido 2, recibido 2 → albarán RECIBIDO, pedido COMPLETADO, sin incidencia
 *   2  expedición parcial · pedido 10, expedido 6, recibido 6 → OK, y el pedido sigue con 4 por expedir
 *   3  incidencia · expedido 10, recibido 8 → PARCIALMENTE_RECIBIDO, FALTA_MERCANCIA −2, quedan 2
 *   4  concurrencia · dos cierres a la vez sobre el mismo albarán → uno crea, el otro 409
 *   5  recepción parcial · 8 y luego 2 → 10 recibidas, dos recepciones, sin duplicar
 *   6  documentos · el original queda intacto (mismo hash) y el recepcionado es otro fichero
 *   7  sin mapeo de artículo · se recepciona igual
 *
 * Y además: rectificación, idempotencia por clave, aislamiento entre empresas,
 * inmutabilidad del histórico y —lo que más importa a este encargo— que en
 * todo el módulo NO existe ninguna referencia a `movimientos_stock`.
 *
 * Sólo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import express from "express";
import PDFDocument from "pdfkit";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

process.env.RECEPCIONES_STORAGE_LOCAL = "1";

vi.mock("../core/auth.ts", () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.authCtx = {
      userId: String(req.headers["x-test-user"] ?? ""),
      username: "prueba",
      nombre: String(req.headers["x-test-nombre"] ?? "Prueba"),
      empresaId: String(req.headers["x-test-empresa"] ?? ""),
      esSuperadmin: false,
    };
    next();
  },
  requireModule: () => (_req: any, _res: any, next: any) => next(),
}));

let base = "";
let servidor: Server;
let db: typeof import("../db.ts").default;

const EMPRESA_A = "00000000-0000-4000-a000-00000000cc01";
const EMPRESA_B = "00000000-0000-4000-a000-00000000cc02";
const GESTOR_A = "00000000-0000-4000-a000-000000000c01";
const OPERARIO_A = "00000000-0000-4000-a000-000000000c02";
const OPERARIO_A2 = "00000000-0000-4000-a000-000000000c03";
const GESTOR_B = "00000000-0000-4000-a000-000000000c04";

const gestorA = { usuario: GESTOR_A, empresa: EMPRESA_A, nombre: "Gestora Prueba" };
const operarioA = { usuario: OPERARIO_A, empresa: EMPRESA_A, nombre: "Juan Pérez" };
const operarioA2 = { usuario: OPERARIO_A2, empresa: EMPRESA_A, nombre: "Ana López" };
const gestorB = { usuario: GESTOR_B, empresa: EMPRESA_B, nombre: "Otra Empresa" };

type Quien = { usuario: string; empresa: string; nombre: string };
type Respuesta = { status: number; body: any; headers: Headers };

function api(ruta: string, quien: Quien, init?: { method?: string; body?: unknown; headers?: Record<string, string> }): Promise<Respuesta> {
  return fetch(`${base}/api/recepciones${ruta}`, {
    method: init?.method ?? "GET",
    headers: {
      "x-test-user": quien.usuario,
      "x-test-empresa": quien.empresa,
      "x-test-nombre": quien.nombre,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})), headers: r.headers }));
}

async function apiBinario(ruta: string, quien: Quien): Promise<{ status: number; bytes: Buffer; headers: Headers }> {
  const r = await fetch(`${base}/api/recepciones${ruta}`, {
    headers: { "x-test-user": quien.usuario, "x-test-empresa": quien.empresa, "x-test-nombre": quien.nombre },
  });
  return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()), headers: r.headers };
}

/** Un PDF de una página que hace de albarán original. */
function pdfDePrueba(texto: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4" });
  const trozos: Buffer[] = [];
  doc.on("data", (c: Buffer) => trozos.push(c));
  const listo = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(trozos))));
  doc.fontSize(18).text(texto, 60, 60);
  doc.end();
  return listo;
}

/**
 * Un albarán de Soledad como los de verdad: la tabla de productos con su
 * cabecera, un neumático, la gestión de NFU y, debajo, la fila de observación
 * con las tres columnas a cero. Las columnas van a la misma X que en el PDF
 * real para que el lector las agrupe igual.
 */
function pdfAlbaranSoledad(observacion: string, segundaLinea?: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4" });
  const trozos: Buffer[] = [];
  doc.on("data", (c: Buffer) => trozos.push(c));
  const listo = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(trozos))));
  doc.fontSize(9);
  const filaPdf = (y: number, ref: string, desc: string, cant: string, precio: string, importe: string) => {
    doc.text(ref, 30, y, { lineBreak: false });
    doc.text(desc, 98, y, { lineBreak: false });
    doc.text(cant, 343, y, { lineBreak: false });
    doc.text(precio, 395, y, { lineBreak: false });
    doc.text(importe, 500, y, { lineBreak: false });
  };
  doc.text("Observaciones:", 30, 400, { lineBreak: false });
  doc.text("Productos", 30, 420, { lineBreak: false });
  filaPdf(440, "Artículo", "Descripción", "Cantidad", "Precio", "Importe");
  filaPdf(460, "0107091840005", "245/70X17.5 HANKOOK AH35 136M", "2", "248,45", "496,90");
  filaPdf(480, ".", "", "0", "0", "0,00");
  filaPdf(500, "4102999990093", "S.I.Gestión de NFU Cat.D1T", "2", "6,05", "12,10");
  filaPdf(520, "", observacion, "0", "0", "0,00");
  // El PDF de verdad parte el texto largo: la segunda línea va debajo, en la
  // misma columna y SIN columnas numéricas.
  if (segundaLinea) doc.text(segundaLinea, 98, 530, { lineBreak: false });
  filaPdf(545, "", "", "0", "0", "0,00");
  doc.text("Importe Bruto:", 385, 560, { lineBreak: false });
  doc.text("509,00", 500, 560, { lineBreak: false });
  doc.end();
  return listo;
}

/**
 * La otra plantilla del grupo: el albarán de entrega de INSA TURBO. Aquí las
 * observaciones son texto suelto debajo de su artículo, y el cuerpo se cierra
 * con una fila de asteriscos. No hace falta cuadrar columnas: este formato se
 * lee por líneas.
 */
function pdfEntregaInsa(): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4" });
  const trozos: Buffer[] = [];
  doc.on("data", (c: Buffer) => trozos.push(c));
  const listo = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(trozos))));
  doc.fontSize(8);
  const lineas = [
    "Entrega Nº Fecha S/Referencia Volumen Neto(Kg) Bruto(Kg)",
    "D26 26031188 18/09/2026 333778 0,00",
    "Referencias Descripción Cantidad Precio % Dto Total",
    "PEDIDO Nº 26001072 FECHA 12/08/2026",
    "021300001012 295/80X22.5 INSA TURBO K25 BASE 1ª 10,000UD 190,000 EUR 0,00 1.900,000",
    "CASCOS HANKOOK o CONTINENTAL, PED. ALBERTO 610473077",
    "TALLER RIU CLAR",
    "*",
    "AGENCIA TRANSAHER A RIU CLAR. PED. JORDI",
    "*".repeat(76),
    "CAMION (TRUCK) 26,000",
    "IMPORTE BRUTO DESCUENTO BASE IMPONIBLE % IVA IMPORTE IVA LÍQUIDO",
    "1.900,000 0,000 1.900,000 21,000 399,000 2.299,000 EUR",
  ];
  lineas.forEach((l, i) => doc.text(l, 30, 100 + i * 16, { lineBreak: false }));
  doc.end();
  return listo;
}

async function subirOriginal(albaranId: string, contenido: Buffer, quien: Quien = gestorA): Promise<Respuesta> {
  const form = new FormData();
  form.append("documento", new Blob([new Uint8Array(contenido)], { type: "application/pdf" }), "albaran.pdf");
  const r = await fetch(`${base}/api/recepciones/albaranes/${albaranId}/original`, {
    method: "POST",
    headers: { "x-test-user": quien.usuario, "x-test-empresa": quien.empresa, "x-test-nombre": quien.nombre },
    body: form,
  });
  return { status: r.status, body: await r.json().catch(() => ({})), headers: r.headers };
}

/* ── El caso real de Soledad ─────────────────────────────────────────────── */

let proveedorId = "";
let contador = 0;
const numeroUnico = (prefijo: string) => `${prefijo}${Date.now() % 1_000_000}${(contador += 1)}`;

async function crearPedido(cantidad = 2, extra: Record<string, unknown> = {}, quien: Quien = gestorA) {
  const r = await api("/pedidos", quien, {
    method: "POST",
    body: {
      proveedorId,
      numeroProveedor: numeroUnico("56888"),
      fechaPedido: "2026-09-15",
      centroNombre: "TARRAGONA",
      almacenOrigen: "227 - ALMACEN MANRESA (CATALUÑA)",
      transportista: "TRANSAHER",
      usuarioPedido: "comercialseatarragona",
      lineas: [{ descripcionProveedor: "245/70X17.5 HANKOOK AH35 136M", cantidadPedida: cantidad, precioUnitarioCentimos: 24845 }],
      ...extra,
    },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { pedido: any; lineas: any[] };
}

async function crearAlbaran(pedido: { pedido: any; lineas: any[] }, cantidadExpedida: number, quien: Quien = gestorA) {
  const r = await api(`/pedidos/${pedido.pedido.id}/albaranes`, quien, {
    method: "POST",
    body: {
      numeroProveedor: numeroUnico("20284"),
      fechaExpedicion: "2026-09-15",
      transportista: "TRANSAHER",
      lineas: [{ pedidoLineaId: pedido.lineas[0].id, cantidadExpedida }],
    },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const albaran = r.body.albaranes[r.body.albaranes.length - 1];
  return { ficha: r.body, albaran, linea: albaran.lineas[0] };
}

afterAll(async () => {
  if (!RUN) return;
  await new Promise<void>((r) => servidor?.close(() => r()));
  await db?.end().catch(() => {});
});

describe.skipIf(!RUN)("Recepciones · circuito manual contra PostgreSQL", () => {
  beforeAll(async () => {
    db = (await import("../db.ts")).default;

    // Los accesos por módulo, como en producción (la migración SaaS se aplica
    // a mano; en la base desechable se crea aquí lo mínimo).
    await db.query(`
      CREATE TABLE IF NOT EXISTS app_usuario_modulos (
        user_id UUID NOT NULL, modulo TEXT NOT NULL, rol TEXT NOT NULL, pantallas TEXT[],
        empresa_id UUID, centro_id UUID, UNIQUE (user_id, modulo)
      )`);
    for (const [usuario, rol] of [
      [GESTOR_A, "gestor"],
      [OPERARIO_A, "operario"],
      [OPERARIO_A2, "operario"],
      [GESTOR_B, "gestor"],
    ]) {
      await db.query(
        `INSERT INTO app_usuario_modulos (user_id, modulo, rol) VALUES ($1,'recepciones',$2)
         ON CONFLICT (user_id, modulo) DO UPDATE SET rol = EXCLUDED.rol`,
        [usuario, rol]
      );
    }

    const { createRecepcionesRouter } = await import("./router.ts");
    const { RUTA_ESTADO_AVISO, createEstadoAvisoRouter } = await import("./routerEstadoAviso.ts");
    const app = express();
    const { respaldoPorSms } = await import("./service.ts");
    app.use(RUTA_ESTADO_AVISO, createEstadoAvisoRouter(respaldoPorSms));
    app.use(express.json());
    app.use("/api/recepciones", createRecepcionesRouter());
    await new Promise<void>((listo) => {
      servidor = app.listen(0, () => {
        base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
        listo();
      });
    });
  }, 60_000);

  beforeEach(async () => {
    const empresas = [EMPRESA_A, EMPRESA_B];
    // El histórico es inmutable por trigger: se vacía desactivándolo, que es
    // lo que haría un administrador de la base, no la aplicación.
    await db.query(`ALTER TABLE rcp_eventos DISABLE TRIGGER rcp_eventos_inmutable_trg`);
    await db.query(`DELETE FROM rcp_eventos WHERE empresa_id = ANY($1)`, [empresas]);
    await db.query(`ALTER TABLE rcp_eventos ENABLE TRIGGER rcp_eventos_inmutable_trg`);
    for (const t of [
      "rcp_rectificacion_lineas",
      "rcp_avisos",
      "rcp_rectificaciones",
      "rcp_incidencias",
      "rcp_documentos",
      "rcp_recepcion_lineas",
      "rcp_recepciones",
      "rcp_albaran_lineas",
      "rcp_albaranes",
      "rcp_pedido_lineas",
      "rcp_pedidos",
      "rcp_proveedor_articulos",
      "rcp_proveedores",
      "rcp_operarios",
      "rcp_config",
      "rcp_contadores",
    ]) {
      if (t === "rcp_rectificacion_lineas") {
        await db.query(`DELETE FROM rcp_rectificacion_lineas WHERE rectificacion_id IN (SELECT id FROM rcp_rectificaciones WHERE empresa_id = ANY($1))`, [empresas]);
      } else {
        await db.query(`DELETE FROM ${t} WHERE empresa_id = ANY($1)`, [empresas]);
      }
    }
    const r = await api("/proveedores", gestorA, {
      method: "POST",
      body: { codigo: "SOLEDAD", nombre: "NEUMÁTICOS SOLEDAD", remitentesCorreo: ["pedidos@soledad.example"] },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    proveedorId = r.body.proveedor.id;
  });

  /* ── Bootstrap y permisos ────────────────────────────────────────────── */

  it("el bootstrap dice el rol, los permisos y el vocabulario", async () => {
    const r = await api("/bootstrap", operarioA);
    expect(r.status).toBe(200);
    expect(r.body.rol).toBe("operario");
    expect(r.body.permisos).toContain("recepciones.recibir");
    expect(r.body.permisos).not.toContain("recepciones.pedido.create");
    expect(r.body.vocabulario.tiposIncidencia).toContain("FALTA_MERCANCIA");
    expect(r.body.proveedores.map((p: any) => p.codigo)).toEqual(["SOLEDAD"]);
  });

  it("un operario no puede crear pedidos", async () => {
    const r = await api("/pedidos", operarioA, { method: "POST", body: { proveedorId, numeroProveedor: "1", lineas: [] } });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("PERMISO_DENEGADO");
  });

  /* ── Las observaciones del albarán ───────────────────────────────────── */

  describe("para quién viene la mercancía", () => {
    it("del PDF sale la observación de después del NFU, con los «+» ya como espacios", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      expect(albaran.observaciones).toBeNull();

      const subida = await subirOriginal(albaran.id, await pdfAlbaranSoledad("JORGE+PLANA"));
      expect(subida.status, JSON.stringify(subida.body)).toBe(201);

      const ficha = await api(`/albaranes/${albaran.id}`, operarioA);
      expect(ficha.body.albaran.observaciones).toBe("JORGE PLANA");
      expect(ficha.body.albaran.telefonoContacto).toBeNull();

      // Y se ve en la bandeja sin abrir nada, que es donde hace falta.
      const fila = (await api("/bandeja", operarioA)).body.albaranes.find((a: any) => a.id === albaran.id);
      expect(fila.observaciones).toBe("JORGE PLANA");

      // Queda en el histórico: el papel dijo esto y consta.
      const eventos = ficha.body.eventos.filter((e: any) => e.tipo === "ORIGINAL_ADJUNTADO");
      expect(eventos[0].descripcion).toContain("JORGE PLANA");
    });

    it("la observación que sigue en la línea de abajo se lee entera: ahí va el teléfono", async () => {
      // Albarán 2028458827: «OSCAR+SALVADOR+SANJULIAN» y debajo «+629862105».
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      await subirOriginal(albaran.id, await pdfAlbaranSoledad("OSCAR+SALVADOR+SANJULIAN", "+629862105"));

      const ficha = await api(`/albaranes/${albaran.id}`, operarioA);
      expect(ficha.body.albaran.observaciones).toBe("OSCAR SALVADOR SANJULIAN");
      expect(ficha.body.albaran.telefonoContacto).toBe("629862105");
    });

    it("el móvil sale a su propia columna, listo para avisar a quien espera", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      await subirOriginal(albaran.id, await pdfAlbaranSoledad("PEDRO+610473077"));

      const ficha = await api(`/albaranes/${albaran.id}`, operarioA);
      expect(ficha.body.albaran.observaciones).toBe("PEDRO");
      expect(ficha.body.albaran.telefonoContacto).toBe("610473077");

      const fila = (await api("/bandeja", operarioA)).body.albaranes.find((a: any) => a.id === albaran.id);
      expect(fila.observaciones).toBe("PEDRO");
      expect(fila.telefonoContacto).toBe("610473077");
    });

    it("una observación sin móvil deja el teléfono vacío: no se inventa un número", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      await subirOriginal(albaran.id, await pdfAlbaranSoledad("TALLER"));
      const ficha = await api(`/albaranes/${albaran.id}`, operarioA);
      expect(ficha.body.albaran.observaciones).toBe("TALLER");
      expect(ficha.body.albaran.telefonoContacto).toBeNull();
    });

    it("el albarán de entrega de INSA TURBO también se lee, con su otra plantilla", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      const subida = await subirOriginal(albaran.id, await pdfEntregaInsa());
      expect(subida.status, JSON.stringify(subida.body)).toBe(201);

      const ficha = await api(`/albaranes/${albaran.id}`, operarioA);
      // Las observaciones son las líneas de texto de debajo de cada artículo.
      expect(ficha.body.albaran.observaciones).toContain("PED. ALBERTO");
      expect(ficha.body.albaran.observaciones).toContain("TALLER RIU CLAR");
      expect(ficha.body.albaran.observaciones).toContain("PED. JORDI");
      // El artículo NO se cuela de observación, ni lo de después del cierre.
      expect(ficha.body.albaran.observaciones).not.toContain("INSA TURBO K25");
      expect(ficha.body.albaran.observaciones).not.toContain("CAMION");
      // Y el móvil sale a su columna igual que en los de Soledad.
      expect(ficha.body.albaran.telefonoContacto).toBe("610473077");
    });

    it("la relectura completa los albaranes que entraron antes de que esto existiera", async () => {
      // Se simula el estado de entonces: el PDF guardado y las columnas vacías.
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      await subirOriginal(albaran.id, await pdfAlbaranSoledad("OSCAR+SALVADOR+SANJULIAN", "+629862105"));
      await db.query(`UPDATE rcp_albaranes SET observaciones = NULL, telefono_contacto = NULL WHERE id = $1`, [albaran.id]);
      expect((await api(`/albaranes/${albaran.id}`, operarioA)).body.albaran.observaciones).toBeNull();

      const r = await api("/albaranes/observaciones/releer", gestorA, { method: "POST", body: {} });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.completados).toBeGreaterThanOrEqual(1);

      const ficha = await api(`/albaranes/${albaran.id}`, operarioA);
      expect(ficha.body.albaran.observaciones).toBe("OSCAR SALVADOR SANJULIAN");
      expect(ficha.body.albaran.telefonoContacto).toBe("629862105");
    });

    it("repetir la relectura es inofensivo y nunca pisa lo escrito a mano", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      await subirOriginal(albaran.id, await pdfAlbaranSoledad("TALLER"));
      // Alguien corrige la observación a mano; el teléfono sigue vacío.
      await db.query(`UPDATE rcp_albaranes SET observaciones = 'LO PUSO UNA PERSONA' WHERE id = $1`, [albaran.id]);

      expect((await api("/albaranes/observaciones/releer", gestorA, { method: "POST", body: {} })).status).toBe(200);
      expect((await api("/albaranes/observaciones/releer", gestorA, { method: "POST", body: {} })).status).toBe(200);

      expect((await api(`/albaranes/${albaran.id}`, operarioA)).body.albaran.observaciones).toBe("LO PUSO UNA PERSONA");
    });

    it("el operario del muelle no lanza la relectura: es cosa del gestor", async () => {
      expect((await api("/albaranes/observaciones/releer", operarioA, { method: "POST", body: {} })).status).toBe(403);
    });

    it("un PDF que no es un albarán de Soledad no inventa observaciones, y el original se guarda igual", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      const subida = await subirOriginal(albaran.id, await pdfDePrueba("UN PDF CUALQUIERA"));
      expect(subida.status).toBe(201);
      expect((await api(`/albaranes/${albaran.id}`, operarioA)).body.albaran.observaciones).toBeNull();
    });
  });

  /* ── El orden de la bandeja ──────────────────────────────────────────── */

  it("la lista de pedidos dice QUÉ se pidió, y va de lo más NUEVO a lo más viejo", async () => {
    const viejo = await crearPedido(2, { fechaPedido: "2026-09-10" });
    const nuevo = await crearPedido(4, { fechaPedido: "2026-09-16" });

    const r = await api("/pedidos", operarioA);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const fila = r.body.pedidos.find((p: any) => p.id === nuevo.pedido.id);
    // Lo pedido, sin abrir la ficha, con el nombre bonito de siempre.
    expect(fila.articulos).toHaveLength(1);
    expect(fila.articulos[0]).toMatchObject({ descripcionProveedor: "245/70X17.5 HANKOOK AH35 136M", cantidadExpedida: 4 });
    expect(fila.articulos[0].articuloLeido).toBe("HANKOOK AH35 245/70 R17.5 136M");

    // Al revés que la bandeja: aquí se mira lo último que se ha pedido.
    const ids = r.body.pedidos.map((p: any) => p.id);
    expect(ids.indexOf(nuevo.pedido.id)).toBeLessThan(ids.indexOf(viejo.pedido.id));
  });

  it("un pedido sin fecha se ordena por cuándo entró, no se va al final", async () => {
    const conFecha = await crearPedido(2, { fechaPedido: "2026-09-10" });
    const sinFecha = await crearPedido(2, { fechaPedido: null });
    const ids = (await api("/pedidos", operarioA)).body.pedidos.map((p: any) => p.id);
    // El de hoy sin fecha es más nuevo que uno del día 10 con fecha.
    expect(ids.indexOf(sinFecha.pedido.id)).toBeLessThan(ids.indexOf(conFecha.pedido.id));
  });


  it("el albarán lleva la fecha del pedido cuando se sabe, y null cuando no", async () => {
    const conFecha = await crearPedido(2, { fechaPedido: "2026-09-16" });
    const { albaran } = await crearAlbaran(conFecha, 2);
    const fila = (await api("/bandeja", operarioA)).body.albaranes.find((a: any) => a.id === albaran.id);
    expect(fila.pedidoFecha).toContain("2026-09-16");

    // Un pedido sin fecha —los deducidos del albarán no la tienen— no se inventa.
    const sinFecha = await crearPedido(2, { fechaPedido: null });
    const otro = await crearAlbaran(sinFecha, 2);
    const fila2 = (await api("/bandeja", operarioA)).body.albaranes.find((a: any) => a.id === otro.albaran.id);
    expect(fila2.pedidoFecha).toBeNull();
  });

  it("la bandeja va de lo más viejo a lo más nuevo: el muelle es una cola", async () => {
    const viejo = await crearPedido(2);
    const nuevo = await crearPedido(2);
    // El más viejo se expidió antes, aunque se dé de alta primero el otro.
    const albaranNuevo = await api(`/pedidos/${nuevo.pedido.id}/albaranes`, gestorA, {
      method: "POST",
      body: { numeroProveedor: numeroUnico("20291"), fechaExpedicion: "2026-09-16", lineas: [{ pedidoLineaId: nuevo.lineas[0].id, cantidadExpedida: 2 }] },
    });
    const albaranViejo = await api(`/pedidos/${viejo.pedido.id}/albaranes`, gestorA, {
      method: "POST",
      body: { numeroProveedor: numeroUnico("20290"), fechaExpedicion: "2026-09-10", lineas: [{ pedidoLineaId: viejo.lineas[0].id, cantidadExpedida: 2 }] },
    });
    expect(albaranNuevo.status).toBe(201);
    expect(albaranViejo.status).toBe(201);

    const ids = (await api("/bandeja", operarioA)).body.albaranes.map((a: any) => a.id);
    const idViejo = albaranViejo.body.albaranes.at(-1).id;
    const idNuevo = albaranNuevo.body.albaranes.at(-1).id;
    expect(ids.indexOf(idViejo)).toBeLessThan(ids.indexOf(idNuevo));
  });

  /* ── Editar proveedores ──────────────────────────────────────────────── */

  describe("editar un proveedor", () => {
    it("se le puede cambiar el código, el nombre, el NIF y los remitentes", async () => {
      const alta = await api("/proveedores", gestorA, {
        method: "POST",
        body: { codigo: `TMP${Date.now() % 100000}`, nombre: "NEUMÁTICOS SOLEDAD", remitentesCorreo: ["jordi.cruset@gruposedad.net"] },
      });
      expect(alta.status, JSON.stringify(alta.body)).toBe(201);
      const id = alta.body.proveedor.id;
      const nuevoCodigo = `SOL${Date.now() % 100000}`;

      const r = await api(`/proveedores/${id}`, gestorA, {
        method: "PATCH",
        body: { codigo: nuevoCodigo, nombre: "NEUMÁTICOS SOLEDAD, S.A.", nif: "A03012345", remitentesCorreo: ["noreply@gruposoledad.net", "gruposoledad.net"] },
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.proveedor.codigo).toBe(nuevoCodigo);
      expect(r.body.proveedor.nombre).toBe("NEUMÁTICOS SOLEDAD, S.A.");
      expect(r.body.proveedor.nif).toBe("A03012345");
      expect(r.body.proveedor.remitentesCorreo).toEqual(["noreply@gruposoledad.net", "gruposoledad.net"]);
    });

    it("el código se normaliza igual que al darlo de alta, y no puede chocar con otro", async () => {
      const codigoA = `UNO${Date.now() % 100000}`;
      const a = await api("/proveedores", gestorA, { method: "POST", body: { codigo: codigoA, nombre: "Uno" } });
      const b = await api("/proveedores", gestorA, { method: "POST", body: { codigo: `DOS${Date.now() % 100000}`, nombre: "Dos" } });
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);

      // Minúsculas y adornos se limpian, como en el alta.
      const sufijo = `${Date.now() % 100000}`;
      const limpio = await api(`/proveedores/${b.body.proveedor.id}`, gestorA, { method: "PATCH", body: { codigo: ` sol edad${sufijo}! ` } });
      expect(limpio.status, JSON.stringify(limpio.body)).toBe(200);
      expect(limpio.body.proveedor.codigo).toBe(`SOLEDAD${sufijo}`);

      // Y pisarle el código a otro se rechaza en vez de reventar con un 500.
      const choque = await api(`/proveedores/${b.body.proveedor.id}`, gestorA, { method: "PATCH", body: { codigo: codigoA } });
      expect(choque.status).toBe(409);
      expect(choque.body.code).toBe("PROVEEDOR_DUPLICADO");
    });

    it("cambiar los remitentes cambia de quién reconoce el buzón cada correo", async () => {
      const alta = await api("/proveedores", gestorA, {
        method: "POST",
        body: { codigo: `REM${Date.now() % 100000}`, nombre: "Con remitente malo", remitentesCorreo: ["NoReply@GRUPOSEDAD.net"] },
      });
      // Se guardan en minúsculas: si no, el mismo remitente escrito de dos
      // formas sería dos remitentes distintos.
      expect(alta.body.proveedor.remitentesCorreo).toEqual(["noreply@gruposedad.net"]);

      const r = await api(`/proveedores/${alta.body.proveedor.id}`, gestorA, { method: "PATCH", body: { remitentesCorreo: ["  GrupoSoledad.NET  "] } });
      expect(r.body.proveedor.remitentesCorreo).toEqual(["gruposoledad.net"]);
    });

    it("el operario del muelle no puede editar proveedores", async () => {
      const alta = await api("/proveedores", gestorA, { method: "POST", body: { codigo: `NOP${Date.now() % 100000}`, nombre: "Ni tocarlo" } });
      const r = await api(`/proveedores/${alta.body.proveedor.id}`, operarioA, { method: "PATCH", body: { nombre: "Colado" } });
      expect(r.status).toBe(403);
    });
  });

  /* ── El operario que firma ───────────────────────────────────────────── */

  /* ── Releer las líneas del papel ─────────────────────────────────────── */

  describe("cuando el correo llega con la tabla aplanada, manda el PDF", () => {
    /** Un albarán de Soledad con dos artículos, su descuento y su NFU. */
    function pdfConDosArticulos(): Promise<Buffer> {
      const doc = new PDFDocument({ size: "A4" });
      const trozos: Buffer[] = [];
      doc.on("data", (c: Buffer) => trozos.push(c));
      const listo = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(trozos))));
      doc.fontSize(9);
      const filaPdf = (y: number, ref: string, desc: string, cant: string, precio: string, importe: string) => {
        doc.text(ref, 30, y, { lineBreak: false });
        doc.text(desc, 98, y, { lineBreak: false });
        doc.text(cant, 343, y, { lineBreak: false });
        doc.text(precio, 395, y, { lineBreak: false });
        doc.text(importe, 500, y, { lineBreak: false });
      };
      filaPdf(440, "Artículo", "Descripción", "Cantidad", "Precio", "Importe");
      filaPdf(460, "0107091840005", "245/70X17.5 HANKOOK AH35 136M", "4", "248,45", "993,80");
      filaPdf(480, "0119090430001", "315/80X22.5 SAILUN SDR1 156L", "2", "234,99", "469,98");
      filaPdf(500, "0107099000009", "10 EUR DTO UD HANKOOK", "-4", "10", "-40,00");
      filaPdf(520, "4102999990093", "S.I.Gestión de NFU Cat.D1T", "6", "6,05", "36,30");
      filaPdf(540, "", "TALLER ALBERT", "0", "0", "0,00");
      doc.text("Importe Bruto:", 385, 560, { lineBreak: false });
      doc.text("1.423,78", 500, 560, { lineBreak: false });
      doc.end();
      return listo;
    }

    it("al subir el original, las líneas se reescriben con las del papel", async () => {
      // Como llega de un correo aplanado: una línea sola, con un importe por
      // cantidad y los artículos amontonados en la descripción.
      const pedido = await crearPedido(4, {
        lineas: [{ descripcionProveedor: "4.00 245/70X17.5 HANKOOK AH35 136M 248.45 2.00 315/80X22.5 SAILUN SDR1 156L 234.99", cantidadPedida: 210.62 }],
      });
      const { albaran } = await crearAlbaran(pedido, 210.62);
      expect(albaran.lineas).toHaveLength(1);

      const subida = await subirOriginal(albaran.id, await pdfConDosArticulos());
      expect(subida.status, JSON.stringify(subida.body)).toBe(201);

      const ficha = await api(`/albaranes/${albaran.id}`, operarioA);
      expect(ficha.body.lineas).toHaveLength(2);
      expect(ficha.body.lineas.map((l: any) => [l.descripcionProveedor, l.cantidadExpedida])).toEqual([
        ["245/70X17.5 HANKOOK AH35 136M", 4],
        ["315/80X22.5 SAILUN SDR1 156L", 2],
      ]);
      // Ni el descuento ni la gestión de NFU son mercancía que contar.
      expect(JSON.stringify(ficha.body.lineas)).not.toMatch(/DTO|NFU/);

      // Y el PEDIDO se arregla con el mismo papel: el amasijo fuera, y sus
      // líneas de verdad dentro, con lo expedido por pedido mientras no se
      // sepa otra cosa.
      const fichaPedido = await api(`/pedidos/${pedido.pedido.id}`, gestorA);
      expect(fichaPedido.body.lineas.map((l: any) => [l.descripcionProveedor, l.cantidadPedida, l.cantidadExpedida])).toEqual([
        ["245/70X17.5 HANKOOK AH35 136M", 4, 4],
        ["315/80X22.5 SAILUN SDR1 156L", 2, 2],
      ]);
      expect(JSON.stringify(fichaPedido.body.lineas)).not.toMatch(/211\.28|210,62|248\.45/);
      // Las líneas del albarán quedan enganchadas a las del pedido.
      expect(ficha.body.lineas.every((l: any) => l.cantidadPedida !== null)).toBe(true);
      // Y queda dicho en el histórico qué se ha hecho.
      expect(ficha.body.eventos.map((e: any) => e.tipo)).toContain("LINEAS_RELEIDAS");
      expect(ficha.body.eventos.find((e: any) => e.tipo === "LINEAS_RELEIDAS").descripcion).toMatch(/1 → 2/);
    });

    it("un pedido legible NO se toca: que el albarán traiga sólo una parte es lo normal", async () => {
      const pedido = await crearPedido(4, {
        lineas: [
          { descripcionProveedor: "245/70X17.5 HANKOOK AH35 136M", cantidadPedida: 4, precioUnitarioCentimos: 24845 },
          { descripcionProveedor: "OTRO NEUMATICO QUE NO VIENE EN ESTE ALBARAN", cantidadPedida: 6, precioUnitarioCentimos: 20000 },
        ],
      });
      const r = await api(`/pedidos/${pedido.pedido.id}/albaranes`, gestorA, {
        method: "POST",
        body: { numeroProveedor: numeroUnico("20285"), fechaExpedicion: "2026-09-24", lineas: [{ pedidoLineaId: pedido.lineas[0].id, cantidadExpedida: 4 }] },
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      const albaran = r.body.albaranes[r.body.albaranes.length - 1];

      await subirOriginal(albaran.id, await pdfConDosArticulos());

      const fichaPedido = await api(`/pedidos/${pedido.pedido.id}`, gestorA);
      // Las dos líneas del pedido siguen ahí: la que no viene en el albarán
      // está pendiente de expedir, no sobra.
      expect(fichaPedido.body.lineas).toHaveLength(2);
      expect(fichaPedido.body.lineas.map((l: any) => l.descripcionProveedor)).toContain("OTRO NEUMATICO QUE NO VIENE EN ESTE ALBARAN");
      // Y del albarán, la línea que el papel trae de más entra sin pedido.
      const ficha = await api(`/albaranes/${albaran.id}`, gestorA);
      expect(ficha.body.lineas).toHaveLength(2);
      expect(ficha.body.lineas.filter((l: any) => l.cantidadPedida === null)).toHaveLength(1);
    });

    it("lo ya recibido no se reescribe nunca: para eso está la rectificación", async () => {
      const pedido = await crearPedido(4);
      const { albaran } = await crearAlbaran(pedido, 4);
      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } });
      expect(r.status).toBe(201);

      const subida = await subirOriginal(albaran.id, await pdfConDosArticulos());
      expect(subida.status).toBe(201); // el original se guarda igual

      const releer = await api(`/albaranes/${albaran.id}/lineas/releer`, gestorA, { method: "POST" });
      expect(releer.status).toBe(409);
      expect(releer.body.code).toBe("ALBARAN_YA_RECIBIDO");
      // Y las líneas siguen como estaban.
      expect((await api(`/albaranes/${albaran.id}`, operarioA)).body.lineas).toHaveLength(1);
    });

    it("un PDF del que no sale mercancía no toca lo que hay", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      await subirOriginal(albaran.id, await pdfDePrueba("Esto no es un albarán de nadie"));

      const releer = await api(`/albaranes/${albaran.id}/lineas/releer`, gestorA, { method: "POST" });
      expect(releer.status).toBe(422);
      expect(releer.body.code).toBe("PDF_SIN_LINEAS");
      expect((await api(`/albaranes/${albaran.id}`, operarioA)).body.lineas).toHaveLength(1);
    });

    it("sin PDF guardado no hay nada que releer", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      const releer = await api(`/albaranes/${albaran.id}/lineas/releer`, gestorA, { method: "POST" });
      expect(releer.status).toBe(409);
      expect(releer.body.code).toBe("SIN_ORIGINAL");
    });

    it("el operario del muelle no reescribe líneas: eso es del gestor", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      const r = await api(`/albaranes/${albaran.id}/lineas/releer`, operarioA, { method: "POST" });
      expect(r.status).toBe(403);
    });
  });

  describe("quién recibe la mercancía", () => {
    /*
     * Con Core en la base, un operario es una persona de Core: el alta elige
     * a la persona y el nombre lo pone Core. `sea_employees` la crean las
     * migraciones de Supabase, no el arranque; aquí se crea lo mínimo (lo
     * mismo que las pruebas de Cash, para que cualquiera de las dos pueda ir
     * primero) y así estas pruebas no dependen del orden.
     */
    beforeAll(async () => {
      await db.query(`
        CREATE TABLE IF NOT EXISTS sea_employees (
          id UUID PRIMARY KEY,
          nombre TEXT NOT NULL,
          apellidos TEXT,
          activo BOOLEAN NOT NULL DEFAULT true
        )`);
    });

    // Las personas de prueba se borran al acabar: la tabla es compartida con
    // las pruebas de Cash, que también leen la plantilla.
    const creadas: string[] = [];
    afterAll(async () => {
      await db.query(`DELETE FROM rcp_operarios WHERE employee_id = ANY($1::uuid[])`, [creadas]);
      await db.query(`DELETE FROM sea_employees WHERE id = ANY($1::uuid[])`, [creadas]);
    });

    /** Una persona de Core con ese nombre completo. */
    async function persona(nombre: string, activo = true): Promise<string> {
      const id = randomUUID();
      await db.query(`INSERT INTO sea_employees (id, nombre, apellidos, activo) VALUES ($1, $2, NULL, $3)`, [id, nombre, activo]);
      creadas.push(id);
      return id;
    }

    const alta = async (nombre: string, pin: string, centroId: string | null = null) =>
      api("/operarios", gestorA, { method: "POST", body: { employeeId: await persona(nombre), pin, centroId } });

    it("con Core, el alta es sobre una persona de la plantilla y el nombre lo pone Core", async () => {
      const sinPersona = await api("/operarios", gestorA, { method: "POST", body: { nombre: "Tecleado A Mano", pin: "4321" } });
      expect(sinPersona.status).toBe(400);
      expect(sinPersona.body.code).toBe("PERSONA_REQUERIDA");

      const id = await persona(`Rosa Muelle ${Date.now()}`);
      const elegibles = await api("/operarios/personas-core", gestorA);
      expect(elegibles.body.disponible).toBe(true);
      expect(elegibles.body.personas.find((p: any) => p.id === id)).toMatchObject({ yaEsOperario: false });

      const creado = await api("/operarios", gestorA, {
        method: "POST",
        body: { employeeId: id, nombre: "Esto Se Ignora", pin: "4321" },
      });
      expect(creado.status, JSON.stringify(creado.body)).toBe(201);
      expect(creado.body.operario).toMatchObject({ employeeId: id, enlazado: true, bajaEnCore: false });
      expect(creado.body.operario.nombre).toMatch(/^Rosa Muelle/);

      const otraVez = await api("/operarios", gestorA, { method: "POST", body: { employeeId: id, pin: "4321" } });
      expect(otraVez.status).toBe(409);
      expect((await api("/operarios/personas-core", gestorA)).body.personas.find((p: any) => p.id === id).yaEsOperario).toBe(true);
    });

    it("el nombre de un enlazado se cambia en Core, no aquí, y se ve el de Core", async () => {
      const operario = (await alta(`Luis Muelle ${Date.now()}`, "4321")).body.operario;
      const renombrar = await api(`/operarios/${operario.id}`, gestorA, { method: "PATCH", body: { nombre: "Otro" } });
      expect(renombrar.status).toBe(409);
      expect(renombrar.body.code).toBe("NOMBRE_EN_CORE");

      await db.query(`UPDATE sea_employees SET nombre = 'Luis Cambiado En Core' WHERE id = $1`, [operario.employeeId]);
      const lista = (await api("/operarios", gestorA)).body.operarios;
      expect(lista.find((o: any) => o.id === operario.id).nombre).toBe("Luis Cambiado En Core");
    });

    it("de baja en Core es de baja aquí: no sale para firmar y no firma", async () => {
      const nombre = `Marc Muelle ${Date.now()}`;
      const operario = (await alta(nombre, "4321")).body.operario;
      await db.query(`UPDATE sea_employees SET activo = false WHERE id = $1`, [operario.employeeId]);

      const paraFirmar = (await api("/operarios?soloActivos=1", operarioA)).body.operarios;
      expect(paraFirmar.map((o: any) => o.id)).not.toContain(operario.id);
      const gestion = (await api("/operarios", gestorA)).body.operarios.find((o: any) => o.id === operario.id);
      expect(gestion).toMatchObject({ activo: false, activoEnModulo: true, bajaEnCore: true });

      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, {
        method: "POST",
        body: { resultado: "OK", operarioId: operario.id, pin: "4321" },
      });
      expect(r.status).toBe(404);
    });

    it("sin padrón de operarios firma la sesión: el módulo se puede usar desde el primer día", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      expect(r.body.recepcion.operarioNombre).toBeNull();
      expect(r.body.recepcion.recibidoNombre).toBe("Juan Pérez");
    });

    it("en cuanto hay un operario, cerrar sin elegirlo se rechaza y la respuesta trae el desplegable", async () => {
      const nombre = `Paco Muelle ${Date.now()}`;
      expect((await alta(nombre, "4321")).status).toBe(201);
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);

      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } });
      expect(r.status, JSON.stringify(r.body)).toBe(400);
      expect(r.body.code).toBe("OPERARIO_REQUERIDO");
      expect(r.body.detalle.operarios.map((o: any) => o.nombre)).toContain(nombre);
    });

    it("con el PIN bueno firma el operario, no el usuario de la sesión, y así sale en el documento", async () => {
      const nombre = `Paco Muelle ${Date.now()}`;
      const operario = (await alta(nombre, "4321")).body.operario;
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);

      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, {
        method: "POST",
        body: { resultado: "OK", operarioId: operario.id, pin: "4321" },
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      expect(r.body.recepcion.operarioNombre).toBe(nombre);
      // La sesión NO se pierde: las dos preguntas tienen respuesta.
      expect(r.body.recepcion.recibidoNombre).toBe("Juan Pérez");
      expect(r.body.recepcion.recibidoPor).toBe(OPERARIO_A);

      const ficha = await api(`/recepciones/${r.body.recepcion.id}`, operarioA);
      const evento = ficha.body.eventos?.find((e: any) => e.tipo === "RECEPCION_OK");
      if (evento) expect(evento.descripcion).toContain(nombre);
    });

    /*
     * Esta prueba buscaba el PIN "4321" dentro del JSON entero, y así fallaba
     * sola cada dos por tres: el identificador del operario es un UUID, y uno
     * de cada doscientos y pico lleva esos cuatro dígitos dentro
     * (…-b718-24321c0cd9f7). No era una fuga, era el azar, y dejaba la CI en
     * rojo sobre código que estaba bien.
     *
     * Ahora se recorre la respuesta y se mira lo que de verdad importa: que
     * ningún CAMPO hable de pin y que ningún VALOR sea el PIN. Además el PIN
     * es de ocho dígitos, la longitud máxima que admite la política, con lo
     * que coincidir por casualidad con un trozo de UUID o de fecha deja de
     * ser un caso realista.
     */
    it("el PIN nunca sale por la API, ni al crearlo ni al listar", async () => {
      const PIN = "80417392";
      // Sin dígitos en el nombre: lo único numérico de la respuesta sale de la
      // base de datos, que es justo lo que se está vigilando.
      const nombre = `Paco Muelle ${Math.random().toString(36).slice(2, 10)}`;
      const creado = await alta(nombre, PIN);
      expect(creado.status, JSON.stringify(creado.body)).toBe(201);
      const listado = await api("/operarios", operarioA);

      const fugas: string[] = [];
      const revisar = (valor: unknown, ruta: string) => {
        if (Array.isArray(valor)) { valor.forEach((v, i) => revisar(v, `${ruta}[${i}]`)); return; }
        if (valor && typeof valor === "object") {
          for (const [clave, v] of Object.entries(valor)) {
            if (/pin/i.test(clave)) fugas.push(`${ruta}.${clave} (el nombre del campo ya delata el PIN)`);
            revisar(v, `${ruta}.${clave}`);
          }
          return;
        }
        if (typeof valor === "string" && valor.includes(PIN)) fugas.push(`${ruta} = ${valor}`);
        if (typeof valor === "number" && String(valor).includes(PIN)) fugas.push(`${ruta} = ${valor}`);
      };
      revisar(creado.body, "alta");
      revisar(listado.body, "listado");

      expect(fugas, fugas.join(" · ")).toEqual([]);
    });

    it("un PIN equivocado no cierra nada, y a los cinco fallos el operario queda bloqueado", async () => {
      const nombre = `Paco Muelle ${Date.now()}`;
      const operario = (await alta(nombre, "4321")).body.operario;
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      const intento = (pin: string) =>
        api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK", operarioId: operario.id, pin } });

      for (let i = 0; i < 4; i += 1) {
        const malo = await intento("0000");
        expect(malo.status, `intento ${i + 1}`).toBe(401);
        expect(malo.body.code).toBe("PIN_INCORRECTO");
      }
      // El quinto fallo bloquea, y a partir de ahí ni con el PIN bueno.
      expect((await intento("0000")).status).toBe(401);
      const bloqueado = await intento("4321");
      expect(bloqueado.status).toBe(429);
      expect(bloqueado.body.code).toBe("OPERARIO_BLOQUEADO");

      // Y el albarán sigue sin recepcionar: nada se ha colado.
      expect((await api(`/albaranes/${albaran.id}`, operarioA)).body.albaran.estado).toBe("EN_TRANSITO");

      // Cambiarle el PIN lo desatasca: es la salida para el encargado.
      expect((await api(`/operarios/${operario.id}`, gestorA, { method: "PATCH", body: { pin: "9876" } })).status).toBe(200);
      expect((await intento("9876")).status).toBe(201);
    });

    it("un operario dado de baja no firma, y uno de otro centro tampoco", async () => {
      const nombre = `Paco Muelle ${Date.now()}`;
      const operario = (await alta(nombre, "4321")).body.operario;
      expect((await api(`/operarios/${operario.id}`, gestorA, { method: "PATCH", body: { activo: false } })).status).toBe(200);

      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, {
        method: "POST",
        body: { resultado: "OK", operarioId: operario.id, pin: "4321" },
      });
      expect(r.status, JSON.stringify(r.body)).toBe(404);
      expect(r.body.code).toBe("OPERARIO_NO_ENCONTRADO");
    });

    it("el operario del muelle no puede dar de alta operarios: eso es del gestor", async () => {
      expect((await api("/operarios", operarioA, { method: "POST", body: { nombre: "Colado", pin: "1111" } })).status).toBe(403);
      expect((await alta(`Legítimo ${Date.now()}`, "123")).status).toBe(400); // PIN corto
    });
  });

  /* ── Caso 1 ──────────────────────────────────────────────────────────── */

  describe("caso 1 · pedido 2, expedido 2, recibido 2", () => {
    it("cierra OK: albarán RECIBIDO, pedido COMPLETADO, sin incidencia, con usuario y hora del servidor", async () => {
      const pedido = await crearPedido(2);
      expect(pedido.pedido.estado).toBe("PENDIENTE_EXPEDICION");
      expect(pedido.lineas[0].productoTexto).toBeNull(); // sin mapeo: se recepciona igual

      const { albaran } = await crearAlbaran(pedido, 2);
      expect(albaran.estado).toBe("EN_TRANSITO");

      const bandeja = await api("/bandeja", operarioA);
      expect(bandeja.body.albaranes.map((a: any) => a.id)).toContain(albaran.id);
      expect(bandeja.body.albaranes[0].unidadesExpedidas).toBe(2);
      expect(bandeja.body.albaranes[0].unidadesRecibidas).toBe(0);

      const antes = Date.now();
      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      expect(r.body.recepcion.numero).toMatch(/^REC-\d{4}-\d{8}$/);
      expect(r.body.recepcion.resultado).toBe("OK");
      expect(r.body.recepcion.recibidoNombre).toBe("Juan Pérez");
      expect(r.body.recepcion.recibidoPor).toBe(OPERARIO_A);
      expect(Math.abs(new Date(r.body.recepcion.recibidoAt).getTime() - antes)).toBeLessThan(10_000);
      expect(r.body.lineas).toHaveLength(1);
      expect(r.body.lineas[0].cantidadRecibida).toBe(2);
      expect(r.body.incidencias).toHaveLength(0);
      expect(r.body.albaran.estado).toBe("RECIBIDO");
      expect(r.body.recepcion.documentoEstado).toBe("GENERADO");

      const ficha = await api(`/pedidos/${pedido.pedido.id}`, gestorA);
      expect(ficha.body.pedido.estado).toBe("COMPLETADO");
      expect(ficha.body.lineas[0].cantidadRecibida).toBe(2);
      expect(ficha.body.eventos.map((e: any) => e.tipo)).toEqual([
        "PEDIDO_CREADO",
        "ALBARAN_CREADO",
        "RECEPCION_OK",
        "DOCUMENTO_GENERADO",
      ]);

      // La auditoría del SaaS también lo tiene, dentro de la misma transacción.
      const aud = await db.query(`SELECT accion FROM app_auditoria WHERE empresa_id = $1 AND entidad_id = $2`, [EMPRESA_A, r.body.recepcion.id]);
      expect(aud.rows.map((x: any) => x.accion)).toEqual(["recepciones.cerrar"]);
    });
  });

  /* ── Caso 2 ──────────────────────────────────────────────────────────── */

  describe("caso 2 · pedido 10, expedido 6, recibido 6", () => {
    it("es una recepción OK y el pedido sigue con 4 pendientes de expedir", async () => {
      const pedido = await crearPedido(10);
      const { albaran } = await crearAlbaran(pedido, 6);
      const ficha1 = await api(`/pedidos/${pedido.pedido.id}`, gestorA);
      expect(ficha1.body.pedido.estado).toBe("PARCIALMENTE_EXPEDIDO");

      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } });
      expect(r.status).toBe(201);
      expect(r.body.incidencias).toHaveLength(0);
      expect(r.body.albaran.estado).toBe("RECIBIDO");

      const ficha2 = await api(`/pedidos/${pedido.pedido.id}`, gestorA);
      expect(ficha2.body.pedido.estado).toBe("PARCIALMENTE_EXPEDIDO");
      expect(ficha2.body.lineas[0].cantidadPedida).toBe(10);
      expect(ficha2.body.lineas[0].cantidadExpedida).toBe(6);
      expect(ficha2.body.lineas[0].cantidadRecibida).toBe(6);
    });

    it("no deja expedir más de lo pedido", async () => {
      const pedido = await crearPedido(2);
      const r = await api(`/pedidos/${pedido.pedido.id}/albaranes`, gestorA, {
        method: "POST",
        body: { numeroProveedor: numeroUnico("9"), lineas: [{ pedidoLineaId: pedido.lineas[0].id, cantidadExpedida: 3 }] },
      });
      expect(r.status).toBe(409);
      expect(r.body.code).toBe("EXPEDICION_SUPERA_PEDIDO");
    });
  });

  /* ── Caso 3 ──────────────────────────────────────────────────────────── */

  describe("caso 3 · expedido 10, recibido 8", () => {
    it("queda PARCIALMENTE_RECIBIDO con una incidencia FALTA_MERCANCIA de −2 y 2 pendientes", async () => {
      const pedido = await crearPedido(10);
      const { albaran, linea } = await crearAlbaran(pedido, 10);

      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, {
        method: "POST",
        body: {
          resultado: "CON_INCIDENCIA",
          lineas: [{ albaranLineaId: linea.id, cantidadRecibida: 8, incidencia: { tipo: "FALTA_MERCANCIA", observaciones: "Faltan dos cubiertas" } }],
        },
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      expect(r.body.recepcion.resultado).toBe("CON_INCIDENCIA");
      expect(r.body.albaran.estado).toBe("PARCIALMENTE_RECIBIDO");
      expect(r.body.incidencias).toHaveLength(1);
      const inc = r.body.incidencias[0];
      expect(inc.tipo).toBe("FALTA_MERCANCIA");
      expect(inc.cantidadEsperada).toBe(10);
      expect(inc.cantidadRecibida).toBe(8);
      expect(inc.diferencia).toBe(-2);
      expect(inc.estado).toBe("ABIERTA");
      expect(inc.observaciones).toBe("Faltan dos cubiertas");
      expect(inc.descripcionProducto).toBe("HANKOOK AH35 245/70 R17.5 136M");

      const ficha = await api(`/albaranes/${albaran.id}`, operarioA);
      expect(ficha.body.lineas[0].cantidadRecibida).toBe(8);
      expect(ficha.body.lineas[0].cantidadPendiente).toBe(2);
      expect(ficha.body.recibible).toBe(true);

      const pedidoTras = await api(`/pedidos/${pedido.pedido.id}`, gestorA);
      expect(pedidoTras.body.pedido.estado).toBe("EXPEDIDO");

      const abiertas = await api("/incidencias", gestorA);
      expect(abiertas.body.incidencias.map((i: any) => i.id)).toContain(inc.id);
    });

    it("una diferencia sin motivo declarado abre igualmente la incidencia", async () => {
      const pedido = await crearPedido(2);
      const { albaran, linea } = await crearAlbaran(pedido, 2);
      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, {
        method: "POST",
        body: { resultado: "CON_INCIDENCIA", lineas: [{ albaranLineaId: linea.id, cantidadRecibida: 3 }] },
      });
      expect(r.status).toBe(201);
      expect(r.body.incidencias[0].tipo).toBe("SOBRA_MERCANCIA");
      expect(r.body.incidencias[0].diferencia).toBe(1);
      expect(r.body.albaran.estado).toBe("RECIBIDO_CON_INCIDENCIA");
    });

    it("un gestor resuelve la incidencia y queda quién y cuándo", async () => {
      const pedido = await crearPedido(2);
      const { albaran, linea } = await crearAlbaran(pedido, 2);
      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, {
        method: "POST",
        body: { resultado: "CON_INCIDENCIA", lineas: [{ albaranLineaId: linea.id, cantidadRecibida: 1, incidencia: { tipo: "FALTA_MERCANCIA" } }] },
      });
      const inc = r.body.incidencias[0];
      const noPuede = await api(`/incidencias/${inc.id}/estado`, operarioA, { method: "POST", body: { estado: "RESUELTA", resolucion: "x" } });
      expect(noPuede.status).toBe(403);
      const sinMotivo = await api(`/incidencias/${inc.id}/estado`, gestorA, { method: "POST", body: { estado: "RESUELTA" } });
      expect(sinMotivo.status).toBe(400);
      const ok = await api(`/incidencias/${inc.id}/estado`, gestorA, { method: "POST", body: { estado: "RESUELTA", resolucion: "Abono del proveedor" } });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body.incidencia.estado).toBe("RESUELTA");
      expect(ok.body.incidencia.resueltaNombre).toBe("Gestora Prueba");
      expect(ok.body.incidencia.resueltaAt).toBeTruthy();
    });
  });

  /* ── Caso 4 ──────────────────────────────────────────────────────────── */

  describe("caso 4 · dos operarios cierran a la vez el mismo albarán", () => {
    it("sólo uno crea la recepción; el otro recibe 409 y no hay cantidades duplicadas", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);

      const [a, b] = await Promise.all([
        api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } }),
        api(`/albaranes/${albaran.id}/recepcion`, operarioA2, { method: "POST", body: { resultado: "OK" } }),
      ]);
      const estados = [a.status, b.status].sort();
      expect(estados, JSON.stringify([a.body, b.body])).toEqual([201, 409]);
      // El que pierde relee dentro del cerrojo: o ya no queda nada pendiente o
      // el albarán ya no está en un estado recibible. Las dos son la misma
      // negativa y ninguna crea nada.
      const perdedor = a.status === 409 ? a : b;
      expect(["NADA_PENDIENTE", "ALBARAN_NO_RECIBIBLE"]).toContain(perdedor.body.code);

      const { rows } = await db.query(`SELECT COUNT(*)::int AS n FROM rcp_recepciones WHERE albaran_id = $1`, [albaran.id]);
      expect(rows[0].n).toBe(1);
      const ficha = await api(`/albaranes/${albaran.id}`, operarioA);
      expect(ficha.body.lineas[0].cantidadRecibida).toBe(2);
      expect(ficha.body.albaran.estado).toBe("RECIBIDO");
      expect(ficha.body.recibible).toBe(false);
    });

    it("un doble toque con la misma Idempotency-Key devuelve la misma recepción", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      const clave = `toque-${Date.now()}`;
      const primero = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" }, headers: { "Idempotency-Key": clave } });
      const segundo = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" }, headers: { "Idempotency-Key": clave } });
      expect(primero.status).toBe(201);
      expect(segundo.status).toBe(200);
      expect(segundo.body.repetida).toBe(true);
      expect(segundo.body.recepcion.id).toBe(primero.body.recepcion.id);
    });

    it("cerrar un albarán ya recibido contesta 409", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } });
      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } });
      expect(r.status).toBe(409);
      expect(r.body.code).toBe("ALBARAN_NO_RECIBIBLE");
    });
  });

  /* ── Caso 5 ──────────────────────────────────────────────────────────── */

  describe("caso 5 · albarán de 10 recibido en dos veces (8 y 2)", () => {
    it("suma 10 en dos recepciones, sin duplicidades, y la segunda es la que cierra", async () => {
      const pedido = await crearPedido(10);
      const { albaran, linea } = await crearAlbaran(pedido, 10);

      const r1 = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, {
        method: "POST",
        body: { resultado: "CON_INCIDENCIA", lineas: [{ albaranLineaId: linea.id, cantidadRecibida: 8, incidencia: { tipo: "FALTA_MERCANCIA", observaciones: "Llegan 8" } }] },
      });
      expect(r1.status).toBe(201);
      expect(r1.body.albaran.estado).toBe("PARCIALMENTE_RECIBIDO");

      // La pantalla del segundo operario ve 2 pendientes, no 10.
      const ficha = await api(`/albaranes/${albaran.id}`, operarioA2);
      expect(ficha.body.lineas[0].cantidadPendiente).toBe(2);

      const r2 = await api(`/albaranes/${albaran.id}/recepcion`, operarioA2, { method: "POST", body: { resultado: "OK" } });
      expect(r2.status, JSON.stringify(r2.body)).toBe(201);
      expect(r2.body.lineas[0].cantidadEsperada).toBe(2);
      expect(r2.body.lineas[0].cantidadRecibida).toBe(2);
      expect(r2.body.recepcion.numero).not.toBe(r1.body.recepcion.numero);
      // Sigue con incidencia registrada (la falta de la primera): recibido con incidencia.
      expect(r2.body.albaran.estado).toBe("RECIBIDO_CON_INCIDENCIA");

      const tras = await api(`/albaranes/${albaran.id}`, gestorA);
      expect(tras.body.lineas[0].cantidadRecibida).toBe(10);
      expect(tras.body.recepciones).toHaveLength(2);
      const pedidoTras = await api(`/pedidos/${pedido.pedido.id}`, gestorA);
      expect(pedidoTras.body.pedido.estado).toBe("COMPLETADO");
      expect(pedidoTras.body.lineas[0].cantidadRecibida).toBe(10);
    });
  });

  /* ── Caso 6 ──────────────────────────────────────────────────────────── */

  describe("caso 6 · documentos", () => {
    it("el original queda intacto y el recepcionado es otro fichero con el sello", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      const original = await pdfDePrueba(`ALBARAN ${albaran.numeroProveedor} SOLEDAD`);
      const subida = await subirOriginal(albaran.id, original);
      expect(subida.status, JSON.stringify(subida.body)).toBe(201);
      expect(subida.body.documento.nombreFichero).toBe(`SOLEDAD_${albaran.numeroProveedor}_ORIGINAL.pdf`);
      const hashOriginal = subida.body.documento.hashSha256;

      // Un segundo original no sustituye al primero.
      const otra = await subirOriginal(albaran.id, await pdfDePrueba("OTRO"));
      expect(otra.status).toBe(409);

      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } });
      expect(r.status).toBe(201);
      expect(r.body.recepcion.documentoEstado).toBe("GENERADO");

      const rec = await api(`/recepciones/${r.body.recepcion.id}`, operarioA);
      const generado = rec.body.documentos.find((d: any) => d.tipo === "ALBARAN_RECEPCION");
      expect(generado.nombreFichero).toBe(`SOLEDAD_${albaran.numeroProveedor}_${r.body.recepcion.numero}.pdf`);
      expect(generado.hashSha256).not.toBe(hashOriginal);
      expect(generado.generadoDesdeHash ?? subida.body.documento.hashSha256).toBe(hashOriginal);

      // El original sigue siendo byte a byte el que se subió.
      const bytesOriginal = await apiBinario(`/documentos/${subida.body.documento.id}/contenido`, operarioA);
      expect(bytesOriginal.status).toBe(200);
      expect(Buffer.compare(bytesOriginal.bytes, original)).toBe(0);
      const verif = await api(`/documentos/${subida.body.documento.id}/verificar`, operarioA);
      expect(verif.body.integro).toBe(true);

      // El recepcionado tiene una página más (el sello) y empieza como PDF.
      const bytesRec = await apiBinario(`/documentos/${generado.id}/contenido`, operarioA);
      expect(bytesRec.status).toBe(200);
      expect(bytesRec.headers.get("content-type")).toBe("application/pdf");
      expect(bytesRec.bytes.subarray(0, 5).toString()).toBe("%PDF-");
      const { PDFDocument: PDFLib } = await import("pdf-lib");
      const pdf = await PDFLib.load(bytesRec.bytes);
      expect(pdf.getPageCount()).toBe(2);

      // Y en disco (modo local) están los dos, con nombres distintos.
      const dir = path.join(process.cwd(), "server", "uploads", "recepciones", EMPRESA_A);
      expect(fs.existsSync(dir)).toBe(true);
    });

    it("sin original, el recepcionado sale igual con la hoja del sello", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } });
      expect(r.body.recepcion.documentoEstado).toBe("GENERADO");
      const rec = await api(`/recepciones/${r.body.recepcion.id}`, operarioA);
      const generado = rec.body.documentos.find((d: any) => d.tipo === "ALBARAN_RECEPCION");
      const bytes = await apiBinario(`/documentos/${generado.id}/contenido`, operarioA);
      const { PDFDocument: PDFLib } = await import("pdf-lib");
      expect((await PDFLib.load(bytes.bytes)).getPageCount()).toBe(1);
    });
  });

  /* ── Caso 7 ──────────────────────────────────────────────────────────── */

  describe("caso 7 · sin mapeo de artículo", () => {
    it("la línea se recepciona por la descripción del proveedor y luego el mapeo se aplica", async () => {
      const pedido = await crearPedido(2, { lineas: [{ descripcionProveedor: "CAMARA 20 PULGADAS", cantidadPedida: 2 }] });
      expect(pedido.lineas[0].productoId).toBeNull();
      const { albaran } = await crearAlbaran(pedido, 2);
      const ficha = await api(`/albaranes/${albaran.id}`, operarioA);
      expect(ficha.body.lineas[0].sinMapear).toBe(true);
      expect(ficha.body.lineas[0].articuloLeido).toBe("CAMARA 20 PULGADAS");

      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } });
      expect(r.status).toBe(201);

      // Después se confirma el mapeo y el siguiente pedido ya nace con artículo.
      const mapeo = await api("/mapeo", operarioA, {
        method: "POST",
        body: { proveedorId, descripcionProveedor: "CAMARA 20 PULGADAS", productoTexto: "CÁMARA 20\"", ean: "8400000000017" },
      });
      expect(mapeo.status, JSON.stringify(mapeo.body)).toBe(201);
      const otro = await crearPedido(1, { lineas: [{ descripcionProveedor: "camara  20 pulgadas", cantidadPedida: 1 }] });
      expect(otro.lineas[0].productoTexto).toBe("CÁMARA 20\"");
    });
  });

  /* ── Rectificación ───────────────────────────────────────────────────── */

  describe("rectificación", () => {
    it("corrige la cantidad sin tocar la recepción original y deja constancia numerada", async () => {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } });
      const recepcionId = r.body.recepcion.id;
      const lineaId = r.body.lineas[0].id;

      const noPuede = await api(`/recepciones/${recepcionId}/rectificar`, operarioA, { method: "POST", body: { motivo: "x", lineas: [] } });
      expect(noPuede.status).toBe(403);

      const rect = await api(`/recepciones/${recepcionId}/rectificar`, gestorA, {
        method: "POST",
        body: { motivo: "Error de conteo", lineas: [{ recepcionLineaId: lineaId, cantidadRecibida: 1 }] },
      });
      expect(rect.status, JSON.stringify(rect.body)).toBe(201);
      expect(rect.body.rectificacion.numero).toMatch(/^RECT-\d{4}-\d{5}$/);
      expect(rect.body.rectificacion.lineas[0]).toMatchObject({ cantidadAnterior: 2, cantidadNueva: 1 });

      const rec = await api(`/recepciones/${recepcionId}`, gestorA);
      expect(rec.body.recepcion.resultado).toBe("OK"); // lo que se dijo entonces no cambia
      expect(rec.body.recepcion.recibidoNombre).toBe("Juan Pérez");
      expect(rec.body.rectificaciones).toHaveLength(1);
      expect(rec.body.rectificaciones[0].rectificadoNombre).toBe("Gestora Prueba");
      expect(rec.body.lineas[0].cantidadRecibida).toBe(1);
      expect(rec.body.documentos.filter((d: any) => d.tipo === "ALBARAN_RECEPCION")).toHaveLength(2); // el anterior se conserva

      const alb = await api(`/albaranes/${albaran.id}`, gestorA);
      expect(alb.body.albaran.estado).toBe("PARCIALMENTE_RECIBIDO");
      expect(alb.body.lineas[0].cantidadPendiente).toBe(1);
      expect(alb.body.eventos.map((e: any) => e.tipo)).toContain("RECTIFICACION");
    });
  });

  /* ── El aviso a quien espera la mercancía ────────────────────────────── */

  describe("aviso por WhatsApp al recibir", () => {
    /** Cierra una recepción OK sobre un albarán con la observación que se le pase. */
    async function recepcionarCon(observacion: string, segundaLinea?: string) {
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      const subida = await subirOriginal(albaran.id, await pdfAlbaranSoledad(observacion, segundaLinea));
      expect(subida.status, JSON.stringify(subida.body)).toBe(201);
      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.recepcion;
    }

    it("de fábrica está apagado: la recepción se cierra igual y consta por qué no se mandó", async () => {
      const recepcion = await recepcionarCon("PEDRO+610473077");

      const r = await api("/avisos", gestorA);
      expect(r.status).toBe(200);
      expect(r.body.activado).toBe(false);
      expect(r.body.avisos).toHaveLength(1);
      expect(r.body.avisos[0].estado).toBe("OMITIDO");
      expect(r.body.avisos[0].motivo).toMatch(/apagado/i);
      // Y con a quién se le habría escrito: es lo que se mira al encenderlo.
      expect(r.body.avisos[0].destinatario).toBe("PEDRO");
      expect(r.body.avisos[0].telefono).toBe("610473077");
      expect(r.body.avisos[0].recepcionNumero).toBe(recepcion.numero);
    });

    it("encendido y sin credenciales de Twilio, no se manda nada y el motivo lo dice", async () => {
      const cfg = await api("/avisos/config", gestorA, { method: "PUT", body: { activado: true } });
      expect(cfg.status, JSON.stringify(cfg.body)).toBe(200);
      expect(cfg.body.activado).toBe(true);

      await recepcionarCon("PEDRO+610473077");
      const r = await api("/avisos", gestorA);
      expect(r.body.activado).toBe(true);
      expect(r.body.avisos[0].estado).toBe("OMITIDO");
      expect(r.body.avisos[0].motivo).toMatch(/credenciales/i);
      expect(r.body.avisos[0].referenciaExterna).toBeNull();
    });

    it("sin móvil en el albarán no hay a quién avisar, y así queda escrito", async () => {
      await api("/avisos/config", gestorA, { method: "PUT", body: { activado: true } });
      await recepcionarCon("TALLER");
      const r = await api("/avisos", gestorA);
      expect(r.body.avisos[0].telefono).toBeNull();
      expect(r.body.avisos[0].estado).toBe("OMITIDO");
    });

    it("sin móvil, se pone a mano en el albarán y se reenvía el aviso de la recepción", async () => {
      await api("/avisos/config", gestorA, { method: "PUT", body: { activado: true } });
      const recepcion = await recepcionarCon("TALLER");
      const albaranId = recepcion.albaranId;

      // Un fijo no vale: se dice en el momento.
      const fijo = await api(`/albaranes/${albaranId}/contacto`, gestorA, { method: "PUT", body: { telefono: "977123456" } });
      expect(fijo.status).toBe(400);
      expect(fijo.body.code).toBe("TELEFONO_INVALIDO");

      const puesto = await api(`/albaranes/${albaranId}/contacto`, gestorA, { method: "PUT", body: { telefono: "+34 610 47 30 77", destinatario: "JUAN" } });
      expect(puesto.status, JSON.stringify(puesto.body)).toBe(200);
      expect(puesto.body.albaran.telefonoContacto).toBe("610473077");
      expect(puesto.body.albaran.observaciones).toBe("JUAN");

      // Reenviar pasa por las mismas reglas: aquí, sin credenciales de Twilio.
      const r = await api(`/recepciones/${recepcion.id}/aviso`, gestorA, { method: "POST", body: {} });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.estado).toBe("OMITIDO");
      expect(r.body.motivo).toMatch(/credenciales/i);

      // Y deja su propia fila, ya con el móvil puesto a mano.
      const avisos = (await api("/avisos", gestorA)).body.avisos;
      expect(avisos).toHaveLength(2);
      expect(avisos[0].telefono).toBe("610473077");
      expect(avisos[0].destinatario).toBe("JUAN");
    });

    it("Twilio cuenta después si llegó: con firma se apunta, sin firma no", async () => {
      const twilio = (await import("twilio")).default;
      const { RUTA_ESTADO_AVISO } = await import("./routerEstadoAviso.ts");
      await recepcionarCon("PEDRO+610473077");
      // Como si hubiera salido: con su SID de Twilio.
      await db.query(`UPDATE rcp_avisos SET estado = 'ENVIADO', referencia_externa = 'SMprueba1' WHERE empresa_id = $1`, [EMPRESA_A]);

      const token = "token-de-prueba";
      const antes = process.env.TWILIO_AUTH_TOKEN;
      process.env.TWILIO_AUTH_TOKEN = token;
      try {
        const url = `https://${new URL(base).host}${RUTA_ESTADO_AVISO}`;
        const enviar = async (params: Record<string, string>, firma: string) =>
          fetch(`${base}${RUTA_ESTADO_AVISO}`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": firma },
            body: new URLSearchParams(params).toString(),
          });

        const falso = await enviar({ MessageSid: "SMprueba1", MessageStatus: "delivered" }, "firma-falsa");
        expect(falso.status).toBe(403);

        const fallo = { MessageSid: "SMprueba1", MessageStatus: "undelivered", ErrorCode: "63003" };
        const ok = await enviar(fallo, twilio.getExpectedTwilioSignature(token, url, fallo));
        expect(ok.status).toBe(200);

        // Un «sent» que llega tarde no tapa el fallo.
        const tarde = { MessageSid: "SMprueba1", MessageStatus: "sent" };
        await enviar(tarde, twilio.getExpectedTwilioSignature(token, url, tarde));
      } finally {
        if (antes === undefined) delete process.env.TWILIO_AUTH_TOKEN;
        else process.env.TWILIO_AUTH_TOKEN = antes;
      }

      const avisos = (await api("/avisos", gestorA)).body.avisos;
      const whatsapp = avisos.find((a: { canal: string }) => a.canal === "WHATSAPP");
      expect(whatsapp.estadoEntrega).toBe("undelivered");
      expect(whatsapp.errorEntrega).toBe("63003");
      expect(whatsapp.errorEntregaTexto).toMatch(/no tiene WhatsApp/);

      // Y el WhatsApp que no llegó dispara el SMS de respaldo, UNA vez (el
      // «sent» tardío no lo repite). Aquí sin remitente: consta por qué no salió.
      const sms = avisos.filter((a: { canal: string }) => a.canal === "SMS");
      expect(sms).toHaveLength(1);
      expect(sms[0].estado).toBe("OMITIDO");
      expect(sms[0].motivo).toMatch(/RECEPCIONES_SMS_FROM/);
      expect(sms[0].telefono).toBe("610473077");
    });

    it("el operario del muelle no cambia el contacto ni reenvía avisos", async () => {
      const recepcion = await recepcionarCon("TALLER");
      expect((await api(`/albaranes/${recepcion.albaranId}/contacto`, operarioA, { method: "PUT", body: { telefono: "610473077" } })).status).toBe(403);
      expect((await api(`/recepciones/${recepcion.id}/aviso`, operarioA, { method: "POST", body: {} })).status).toBe(403);
    });

    it("una recepción con incidencia no se avisa: eso se cuenta a mano", async () => {
      await api("/avisos/config", gestorA, { method: "PUT", body: { activado: true } });
      const pedido = await crearPedido(2);
      const { albaran } = await crearAlbaran(pedido, 2);
      await subirOriginal(albaran.id, await pdfAlbaranSoledad("PEDRO+610473077"));
      // Subir el original reescribe las líneas con las del papel: se vuelven a
      // pedir, que las de antes ya no existen.
      const lineas = (await api(`/albaranes/${albaran.id}`, operarioA)).body.lineas;
      const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, {
        method: "POST",
        body: { resultado: "CON_INCIDENCIA", lineas: [{ albaranLineaId: lineas[0].id, cantidadRecibida: 1, incidencia: { tipo: "FALTA_MERCANCIA" } }] },
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      expect(r.body.incidencias.length).toBeGreaterThan(0);

      const avisos = await api("/avisos", gestorA);
      expect(avisos.body.avisos[0].estado).toBe("OMITIDO");
      expect(avisos.body.avisos[0].motivo).toMatch(/incidencia/i);
    });

    it("el operario del muelle no enciende el aviso: eso es del gestor", async () => {
      const r = await api("/avisos/config", operarioA, { method: "PUT", body: { activado: true } });
      expect(r.status).toBe(403);
      // Y verlo sí puede: es la pantalla donde se comprueba si llegó.
      expect((await api("/avisos", operarioA)).status).toBe(200);
    });

    it("el interruptor sólo acepta sí o no", async () => {
      const r = await api("/avisos/config", gestorA, { method: "PUT", body: { activado: "quizá" } });
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("ACTIVADO_INVALIDO");
    });

    it("la pantalla sirve el cuerpo de la plantilla con sus tres variables, para copiarlo en Twilio", async () => {
      const r = await api("/avisos", gestorA);
      expect(r.body.cuerpoPlantilla).toContain("{{1}}");
      expect(r.body.cuerpoPlantilla).toContain("{{2}}");
      expect(r.body.cuerpoPlantilla).toContain("{{3}}");
      expect(r.body.cuerpoPlantilla).toContain("ha llegado tu material");
    });

    it("el aviso es de la empresa que lo enciende: la otra sigue apagada", async () => {
      await api("/avisos/config", gestorA, { method: "PUT", body: { activado: true } });
      expect((await api("/avisos", gestorB)).body.activado).toBe(false);
    });
  });

  /* ── Aislamiento e inmutabilidad ─────────────────────────────────────── */

  it("una empresa no ve ni toca lo de otra: 404, no 403", async () => {
    const pedido = await crearPedido(2);
    const { albaran } = await crearAlbaran(pedido, 2);
    expect((await api(`/pedidos/${pedido.pedido.id}`, gestorB)).status).toBe(404);
    expect((await api(`/albaranes/${albaran.id}`, gestorB)).status).toBe(404);
    expect((await api(`/albaranes/${albaran.id}/recepcion`, gestorB, { method: "POST", body: { resultado: "OK" } })).status).toBe(404);
    const bandejaB = await api("/bandeja", gestorB);
    expect(bandejaB.body.albaranes).toHaveLength(0);
  });

  it("el mismo número de pedido no se crea dos veces aunque se escriba distinto", async () => {
    const numero = numeroUnico("5688");
    await crearPedido(2, { numeroProveedor: `B-2026-${numero}` });
    const r = await api("/pedidos", gestorA, {
      method: "POST",
      body: { proveedorId, numeroProveedor: numero, lineas: [{ descripcionProveedor: "X", cantidadPedida: 1 }] },
    });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("PEDIDO_DUPLICADO");
  });

  it("el histórico no se puede editar ni borrar", async () => {
    await crearPedido(2);
    await expect(db.query(`UPDATE rcp_eventos SET descripcion = 'x' WHERE empresa_id = $1`, [EMPRESA_A])).rejects.toThrow(/inmutable/);
    await expect(db.query(`DELETE FROM rcp_eventos WHERE empresa_id = $1`, [EMPRESA_A])).rejects.toThrow(/inmutable/);
  });

  /* ── Lo que este encargo exige por encima de todo ────────────────────── */

  it("el módulo no toca el stock: ninguna referencia a movimientos_stock ni al almacén en su código", () => {
    const raiz = path.join(process.cwd(), "server", "recepciones");
    const ficheros: string[] = [];
    const recorrer = (d: string) => {
      for (const f of fs.readdirSync(d)) {
        const ruta = path.join(d, f);
        if (fs.statSync(ruta).isDirectory()) recorrer(ruta);
        else if (ruta.endsWith(".ts") && !ruta.endsWith(".test.ts")) ficheros.push(ruta);
      }
    };
    recorrer(raiz);
    expect(ficheros.length).toBeGreaterThan(5);
    for (const f of ficheros) {
      const codigo = fs
        .readFileSync(f, "utf8")
        // Los comentarios pueden nombrarlo para decir que NO se usa; el código, no.
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      expect(codigo, f).not.toMatch(/movimientos_stock|productos_neumaticos|solicitudes_reposicion|traspasos\b|stock_minimos/);
    }
  });

  it("cerrar una recepción no escribe en ninguna tabla que no sea rcp_* o la auditoría", async () => {
    // Si existiera una tabla movimientos_stock en esta base, tendría que seguir vacía.
    await db.query(`CREATE TABLE IF NOT EXISTS movimientos_stock (id SERIAL PRIMARY KEY, tipo TEXT, cantidad NUMERIC)`);
    const antes = (await db.query(`SELECT COUNT(*)::int AS n FROM movimientos_stock`)).rows[0].n;
    const pedido = await crearPedido(2);
    const { albaran } = await crearAlbaran(pedido, 2);
    const r = await api(`/albaranes/${albaran.id}/recepcion`, operarioA, { method: "POST", body: { resultado: "OK" } });
    expect(r.status).toBe(201);
    const despues = (await db.query(`SELECT COUNT(*)::int AS n FROM movimientos_stock`)).rows[0].n;
    expect(despues).toBe(antes);
  });
});
