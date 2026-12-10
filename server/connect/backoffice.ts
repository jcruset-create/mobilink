/**
 * Connect Pro — API del backoffice del centro de control (/api/connect/bo).
 *
 * Autenticación: sesión unificada Supabase + rol Connect (rbac.ts).
 * Sprint 1: me, resumen del dashboard, empresas proveedoras (+delegaciones,
 * talleres, autorizaciones), usuarios, catálogos y auditoría.
 */

import crypto from "node:crypto";
import { Router, json, type Request, type RequestHandler, type Response } from "express";
import multer from "multer";
import sharp from "sharp";
import db from "../db.ts";
import { supabase, SUPABASE_ROADSIDE_BUCKET } from "../supabase.ts";
import { requireConnectRole, auditConnect, type ConnectRole } from "./rbac.ts";
import {
  createAssistance, submitDraft, assignAssistance, transition, InvalidTransitionError,
  findCandidates, offerToWorkshop, acceptAssignment, rejectAssignment, withdrawAndReassign,
} from "./service.ts";
import { requireProviderUser, requireConnectUser } from "./rbac.ts";
import { assistanceKpis, hashPin, newPinSalt } from "./lite.ts";
import { liteMetrics } from "./liteMetrics.ts";
import { aMensajeTaller, conEstado } from "./liteMensajes.ts";
import {
  WORKSHOP_INTEGRATION_TYPES, WORKSHOP_TIER, LITE_STATUS_LABELS, computeLiteKpis, statusQualityScore,
} from "./liteRules.ts";
import { buscarDuplicados, normalizarPropuesta } from "./workshopImport.ts";
import { interpretarBusqueda, talleresCercanos } from "./geoSearch.ts";
import { notifyLiteUser, notifyLiteWorkshop } from "./litePush.ts";
import { connectBus, publish } from "./bus.ts";
import { setManualStatus } from "./mobileunits.ts";
import { kpiDashboard, demandOutlook } from "./intelligence.ts";
import { createAlert } from "./alerts.ts";
import { drivingRoute } from "./routing.ts";
import { buildConnectReportPdf, generarYGuardarInforme } from "./report.ts";
import { clasificarCola, ESTADOS_CERRADOS, type Cola } from "./queues.ts";
import { evidenciasDeAsistencia, firmaDeAsistencia } from "./evidence.ts";
import { normalizarVehiculo, descripcionVehiculo } from "./vehicle.ts";
import { formatear } from "./pricing/money.ts";
import { puede as puedeEconomico } from "./pricing/permissions.ts";
import type { ResultadoTarifa } from "./pricing/types.ts";
import { extractJson, hasAi, AI_IMAGE_RULES, AI_BACKOFFICE_PROMPT } from "../core/ai.ts";
import { leerBackoffice, guardarBackoffice } from "./backofficeData.ts";
import { esCapturaAssistV2 } from "../assist/capturaV2/guardas.ts";
import {
  activeCaptureSession, captureMessages, saveCaptureAnalysis, normalize as normalizeCapture,
} from "../core/whatsappCapture.ts";

function err(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

/**
 * Centro de control por el que hay que filtrar, o null si se ven todos.
 *
 * El superadministrador del hub atraviesa los centros a propósito: es quien da
 * de alta y da soporte a las centrales. Cualquier otro rol ve el suyo y solo el
 * suyo. Es el mismo criterio que ya usaban clientes, usuarios y auditoría; lo
 * que faltaba era aplicarlo también a las asistencias y a la facturación, que
 * es donde están los importes.
 */
function centroDe(req: { connectUser?: { role: string; controlCenterId: number | null } }): number | null {
  const u = req.connectUser;
  if (!u || u.role === "superadmin") return null;
  return u.controlCenterId;
}

/**
 * Guarda para toda ruta que actúa sobre UNA asistencia por su id.
 *
 * Aplica la misma regla que ya usaba la ficha (`GET /assistances/:id`): el
 * superadministrador atraviesa centros (`centroDe` = null) y el resto solo
 * llega a las asistencias de su centro. Lo que no es suyo es 404, no 403:
 * no se confirma que exista.
 *
 * Va DESPUÉS de `requireConnectRole`, que es quien deja `req.connectUser`.
 * Un id que no es un entero positivo se deja pasar: la ruta ya respondía a
 * eso como antes y aquí no hay nada que comprobar.
 */
/**
 * Guarda de las rutas que actúan sobre una ASIGNACIÓN por id (aceptar y
 * rechazar): la asignación tiene que colgar de una asistencia de la central de
 * quien llama. El superadministrador pasa; el usuario de proveedor
 * (`provider_user`) también, porque a él ya se le comprueba la empresa.
 */
const asignacionDeMiCentro: RequestHandler = async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return next();
    if ((req as { connectUser?: { role: string } }).connectUser?.role === "provider_user") return next();
    const centro = centroDe(req);
    if (centro == null) return next();
    const r = await db.query(
      `SELECT 1 FROM connect_assignments a JOIN connect_assistances ca ON ca.id = a."assistanceId"
        WHERE a.id = $1 AND ca."controlCenterId" = $2`,
      [id, centro],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Asignación no encontrada");
    next();
  } catch (e: any) {
    console.error("[Connect] asignacionDeMiCentro:", e?.message);
    err(res, 500, "internal_error", "Error comprobando la asignación");
  }
};

const deMiCentro: RequestHandler = async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return next();
    const centro = centroDe(req);
    if (centro == null) return next();
    const r = await db.query(
      `SELECT 1 FROM connect_assistances WHERE id = $1 AND "controlCenterId" = $2`,
      [id, centro],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");
    next();
  } catch (e: any) {
    console.error("[Connect] deMiCentro:", e?.message);
    err(res, 500, "internal_error", "Error comprobando la asistencia");
  }
};

/**
 * El centro sobre el que se está operando, para las rutas que necesitan uno
 * concreto: configurar un tarifario, aplicar una plantilla, marcar facturado.
 *
 * `centroDe` devuelve null para el superadministrador a propósito, porque en
 * los LISTADOS eso significa «los ve todos». Pero configurar no es listar: no
 * existe «publicar la tarifa de todas las centrales a la vez». Así que aquí el
 * superadministrador tiene que decir en cuál está, y lo dice con
 * `controlCenterId`.
 *
 * Se acepta tanto en la query como en el cuerpo porque las rutas de
 * administración son mitad GET y mitad POST/PUT, y obligar a cada pantalla a
 * recordar cuál toca es una fuente de fallos sin ninguna ventaja.
 */
function centroPedido(req: Request): number | null {
  const propio = centroDe(req);
  if (propio != null) return propio;
  const pedido = req.query?.controlCenterId ?? req.body?.controlCenterId;
  if (pedido == null || pedido === "") return null;
  const n = Number(pedido);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Resultado del motor listo para JSON.
 *
 * Los importes salen como TEXTO con dos decimales. Convertirlos a `number`
 * aquí devolvería la coma flotante que se ha quitado a conciencia en todo el
 * motor, y el panel solo tiene que pintarlos.
 *
 * Y se recorta según el rol de quien pregunta: el margen no lo ve todo el
 * mundo. Se recorta al SALIR y no al calcular, porque el motor necesita las
 * dos patas para el margen aunque quien pregunte no vaya a verlo.
 */
function paraApi(r: ResultadoTarifa, role?: ConnectRole) {
  const t = (d: bigint | null) => (d == null ? null : formatear(d, 2));
  const verVenta = role == null || puedeEconomico(role, "ver_venta");
  const verCompra = role == null || puedeEconomico(role, "ver_compra");
  const verMargen = role == null || puedeEconomico(role, "ver_margen");
  const si = (ok: boolean, v: string | null) => (ok ? v : null);

  return {
    etapa: r.etapa, estado: r.estado, currency: r.currency,
    saleTotal: si(verVenta, t(r.ventaTotal)), purchaseTotal: si(verCompra, t(r.compraTotal)),
    grossMargin: si(verMargen, t(r.margen)), grossMarginPct: si(verMargen, t(r.margenPct)),
    tariff: r.venta?.tariffPlanName ?? r.compra?.tariffPlanName ?? null,
    version: r.venta?.version ?? r.compra?.version ?? null,
    rule: r.venta?.regla?.name ?? r.compra?.regla?.name ?? null,
    lines: r.lineas.map((l) => ({
      lineNumber: l.numero, kind: l.tipo, description: l.descripcion,
      quantity: l.cantidad, unit: l.unidad,
      saleUnitPrice: si(verVenta, t(l.ventaUnitaria)), saleTotal: si(verVenta, t(l.ventaTotal)),
      purchaseUnitPrice: si(verCompra, t(l.compraUnitaria)), purchaseTotal: si(verCompra, t(l.compraTotal)),
    })),
    warnings: r.avisos,
    explanation: r.explicacion,
    engineVersion: r.engineVersion,
  };
}

/** Columnas JSON: según el driver llegan ya parseadas o como texto. */
function leerJson(value: unknown): Record<string, any> {
  if (value == null) return {};
  if (typeof value !== "string") return value as Record<string, any>;
  try { return JSON.parse(value); } catch { return {}; }
}

/**
 * Archiva lo recibido por WhatsApp en la asistencia de Central Pro: las fotos,
 * audios y documentos pasan a ser evidencias, y los textos y ubicaciones se
 * añaden como comunicaciones. Es idempotente: reabrir y volver a cerrar una
 * sesión no duplica nada.
 */
async function archivarCaptura(sessionId: number, assistanceId: number): Promise<void> {
  const mensajes = await captureMessages(sessionId);
  const now = Date.now();
  const ws = await db.query(`SELECT "workshopId" FROM connect_assistances WHERE id = $1`, [assistanceId]);
  const workshopId = ws.rows[0]?.workshopId ?? null;

  for (const m of mensajes) {
    const url = m.media_stored_url || m.media_url;
    if (url && ["image", "video", "audio", "document"].includes(m.message_type)) {
      await db.query(
        `INSERT INTO connect_assistance_files
           ("assistanceId", "workshopId", category, url, "fileName", "mimeType", "deviceTsMs", "createdAtMs")
         SELECT $1, $2, 'other', $3, $4, $5, $6, $7
          WHERE NOT EXISTS (SELECT 1 FROM connect_assistance_files WHERE "assistanceId" = $1 AND url = $3)`,
        [
          assistanceId, workshopId, url,
          `WhatsApp ${m.message_type} ${new Date(m.received_at).toLocaleTimeString("es-ES")}`,
          m.message_type === "image" ? "image/jpeg" : null, m.received_at, now,
        ],
      ).catch((e: any) => console.error("[Connect] archivar evidencia:", e?.message));
    }

    const texto =
      m.message_type === "text" ? m.text_content :
      m.message_type === "location" ? `Ubicación: ${m.address ?? `${m.latitude}, ${m.longitude}`}` :
      m.message_type === "contact" ? `Contacto: ${m.contact_name ?? ""} ${m.contact_phone ?? ""}`.trim() :
      m.message_type === "audio" && m.transcript ? `Audio: ${m.transcript}` : null;
    if (texto) {
      await db.query(
        `INSERT INTO connect_communications ("assistanceId", channel, direction, body, "byName", "createdAtMs")
         SELECT $1, 'whatsapp', 'inbound', $2, $3, $4
          WHERE NOT EXISTS (
            SELECT 1 FROM connect_communications
             WHERE "assistanceId" = $1 AND body = $2 AND channel = 'whatsapp')`,
        [assistanceId, String(texto).slice(0, 2000), m.from_phone ?? "WhatsApp", m.received_at],
      ).catch((e: any) => console.error("[Connect] archivar mensaje:", e?.message));
    }
  }
}

/** Código corto e irrepetible que el taller Lite teclea en la APK (p. ej. TALLERSUR-7431). */
async function generateLiteCode(name: string): Promise<string> {
  const base = String(name || "taller")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10) || "TALLER";
  for (let i = 0; i < 20; i++) {
    const code = `${base}-${crypto.randomInt(1000, 9999)}`;
    const hit = await db.query(`SELECT 1 FROM connect_workshops WHERE "liteCode" = $1`, [code]);
    if (!hit.rows[0]) return code;
  }
  return `${base}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

/* Las fotos del vehículo llegan por multipart y se guardan en memoria: se
 * normalizan y se suben a Supabase, nunca tocan el disco del servidor. */
const subida = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 1 },
});
const IMAGENES_ADMITIDAS = new Set([
  "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif",
]);

const FOTOS_TALLER = ["fachada", "accesos", "interior", "otros"] as const;

/* Qué es cada empresa para nosotros. Un tipo que no esté en la lista se
 * ignora en vez de escribirse: el color del mapa se lee como una decisión. */
/**
 * Listas de la ficha del taller (provincias, códigos postales, tipos de
 * vehículo). El panel las manda como texto separado por comas y se guardan
 * como JSON, igual que `services`. Devuelve null cuando no viene nada, para
 * que el COALESCE de la consulta conserve lo que ya hubiera.
 */
/**
 * Congela cómo eran proveedor, taller y contacto en el momento del servicio.
 *
 * La asistencia sigue apuntando a las fichas vivas —para navegar y para los
 * informes de hoy—, pero si mañana el taller cambia de email o de dirección,
 * una asistencia de hace seis meses tiene que seguir contando con qué datos se
 * gestionó. Se guarda como JSON en una sola columna para que la ficha pueda
 * crecer sin ir añadiendo columnas espejo.
 *
 * Es best-effort a propósito: si falla, la asistencia NO se cae. Perder el
 * snapshot es molesto; no poder dar de alta el servicio es mucho peor.
 */
async function guardarSnapshotPartes(assistanceId: number) {
  try {
    const r = await db.query(
      `SELECT
         pc.name AS "proveedorNombre", pc."legalName" AS "proveedorRazonSocial",
         pc."taxId" AS "proveedorCif",
         w.name AS "tallerNombre", w.address AS "tallerDireccion",
         w."postalCode" AS "tallerCp", w.city AS "tallerPoblacion", w.province AS "tallerProvincia",
         w.phone AS "tallerTelefono", w."emergencyPhone" AS "tallerUrgencias",
         COALESCE(w."assistanceEmail", w.email) AS "tallerEmail",
         c.name AS "contactoNombre", c.surname AS "contactoApellidos",
         c.phone AS "contactoTelefono", c.mobile AS "contactoMovil", c.email AS "contactoEmail"
       FROM connect_assistances a
       LEFT JOIN connect_provider_companies pc ON pc.id = a."providerCompanyId"
       LEFT JOIN connect_workshops w ON w.id = a."workshopId"
       LEFT JOIN connect_workshop_contacts c ON c.id = a."contactId"
       WHERE a.id = $1`,
      [assistanceId],
    );
    const fila = r.rows[0];
    if (!fila) return;
    // Solo lo informado: un snapshot lleno de nulos no cuenta nada.
    const datos = Object.fromEntries(Object.entries(fila).filter(([, v]) => v != null));
    if (Object.keys(datos).length === 0) return;
    await db.query(
      `UPDATE connect_assistances
          SET "partiesSnapshot" = $2, "partiesSnapshotAtMs" = $3
        WHERE id = $1`,
      [assistanceId, JSON.stringify(datos), Date.now()],
    );
  } catch (e: any) {
    console.error("[Connect] snapshot de partes:", e?.message);
  }
}

/** Fichas a las que puede colgarse un contacto. */
const TIPOS_CONTACTO_OWNER = ["workshop", "provider", "client"] as const;

/**
 * Valida un email de contacto. Devuelve el mensaje de error o null si vale.
 * No se exige el email —hay contactos que solo dan teléfono—, pero si lo
 * escriben mal el aviso no llega y nadie se entera hasta que hace falta.
 */
function emailInvalido(valor: unknown): string | null {
  const email = String(valor ?? "").trim();
  if (!email) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? null : `El email "${email}" no es válido`;
}

function listaJson(valor: unknown): string | null {
  if (valor == null) return null;
  if (Array.isArray(valor)) return JSON.stringify(valor.map((v) => String(v).trim()).filter(Boolean));
  const texto = String(valor).trim();
  if (!texto) return "[]"; // vaciarla a propósito sí es una orden
  return JSON.stringify(texto.split(",").map((v) => v.trim()).filter(Boolean));
}

const TIPOS_EMPRESA: string[] = ["grupo", "colaboradora", "externa"];

/**
 * Deja una foto lista y subida: reorienta —la del móvil viene girada—,
 * comprime y la sube al almacén. Devuelve lo que hay que guardar en la ficha,
 * o el error tal cual para responderlo sin inventarse un 500.
 */
async function subirFoto(archivo: Express.Multer.File, carpeta: string): Promise<
  | { ok: true; url: string; ruta: string; bytes: number; sha256: string }
  | { ok: false; estado: number; codigo: string; mensaje: string }
> {
  if (!IMAGENES_ADMITIDAS.has(archivo.mimetype)) {
    return { ok: false, estado: 415, codigo: "unsupported_media",
             mensaje: "Formato no admitido (usa JPG, PNG o WEBP)" };
  }
  let buffer: Buffer;
  try {
    buffer = await sharp(archivo.buffer)
      .rotate()
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();
  } catch {
    return { ok: false, estado: 422, codigo: "invalid_image", mensaje: "El archivo no es una imagen válida" };
  }
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  const ruta = `${carpeta}/${Date.now()}_${sha256.slice(0, 8)}.jpg`;
  const { error: upErr } = await supabase.storage
    .from(SUPABASE_ROADSIDE_BUCKET)
    .upload(ruta, buffer, { contentType: "image/jpeg", upsert: false });
  if (upErr) {
    console.error("[Connect] subida de foto:", upErr.message);
    return { ok: false, estado: 502, codigo: "upload_failed",
             mensaje: "No se pudo guardar la fotografía; reintenta" };
  }
  const { data: pub } = supabase.storage.from(SUPABASE_ROADSIDE_BUCKET).getPublicUrl(ruta);
  return { ok: true, url: pub.publicUrl, ruta, bytes: buffer.length, sha256 };
}

export function createConnectBackofficeRouter(): Router {
  const router = Router();
  router.use(json({ limit: "1mb" }));

  // ── Sesión ────────────────────────────────────────────────

  router.get("/me", ...requireConnectUser(), async (req, res) => {
    const u = req.connectUser!;
    const cc = u.controlCenterId
      ? (await db.query(`SELECT id, name FROM connect_control_centers WHERE id = $1`, [u.controlCenterId])).rows[0]
      : null;
    res.json({ user: u, controlCenter: cc });
  });

  // ── Dashboard (resumen mínimo Sprint 1) ───────────────────

  router.get("/stats/overview", ...requireConnectRole("analyst"), async (_req, res) => {
    const now = Date.now();
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const [byStatus, today, providers, workshops] = await Promise.all([
      db.query(`SELECT status, COUNT(*)::int AS n FROM connect_assistances GROUP BY status`),
      db.query(
        `SELECT
           COUNT(*) FILTER (WHERE status IN ('finished','at_workshop'))::int AS finished,
           COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
           COUNT(*)::int AS created
         FROM connect_assistances WHERE "createdAtMs" >= $1`,
        [dayStart.getTime()],
      ),
      db.query(`SELECT COUNT(*)::int AS n FROM connect_provider_companies WHERE status = 'active' AND "deletedAtMs" IS NULL`),
      db.query(`SELECT COUNT(*)::int AS n FROM connect_workshops WHERE "connectStatus" = 'active'`),
    ]);
    const statusMap: Record<string, number> = {};
    for (const r of byStatus.rows) statusMap[r.status] = r.n;
    const active = (statusMap.assigned ?? 0) + (statusMap.technician_assigned ?? 0) +
      (statusMap.en_route ?? 0) + (statusMap.arrived ?? 0) + (statusMap.in_progress ?? 0);
    res.json({
      generated_at: now,
      cards: {
        active,
        pending: (statusMap.pending ?? 0) + (statusMap.searching ?? 0),
        unassigned_failed: (statusMap.assignment_failed ?? 0) + (statusMap.no_coverage ?? 0),
        en_route: statusMap.en_route ?? 0,
        in_progress: statusMap.in_progress ?? 0,
        finished_today: today.rows[0].finished,
        cancelled_today: today.rows[0].cancelled,
        created_today: today.rows[0].created,
        providers_active: providers.rows[0].n,
        workshops_active: workshops.rows[0].n,
      },
      by_status: statusMap,
    });
  });

  // ── Tiempo real y alertas (Fase 2) ────────────────────────

  // SSE: EventSource no admite cabeceras → el token viaja en ?access_token
  router.get(
    "/events",
    (req, _res, next) => {
      if (req.query.access_token && !req.headers.authorization) {
        req.headers.authorization = `Bearer ${String(req.query.access_token)}`;
      }
      next();
    },
    ...requireConnectRole("analyst"),
    (req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.write(`event: hello\ndata: {}\n\n`);
      const onPush = (push: unknown) => res.write(`event: push\ndata: ${JSON.stringify(push)}\n\n`);
      connectBus.on("push", onPush);
      const heartbeat = setInterval(() => res.write(`: ping\n\n`), 25_000);
      req.on("close", () => {
        clearInterval(heartbeat);
        connectBus.off("push", onPush);
      });
    },
  );

  router.get("/alerts", ...requireConnectRole("analyst"), async (req, res) => {
    const onlyUnread = req.query.unread === "true";
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const [rows, unread] = await Promise.all([
      db.query(
        `SELECT * FROM connect_alerts WHERE $1::bool = false OR status = 'unread' ORDER BY id DESC LIMIT $2`,
        [onlyUnread, limit],
      ),
      db.query(`SELECT COUNT(*)::int AS n FROM connect_alerts WHERE status = 'unread'`),
    ]);
    res.json({ data: rows.rows, unread: unread.rows[0].n });
  });

  router.post("/alerts/:id/read", ...requireConnectRole("operator"), async (req, res) => {
    await db.query(
      `UPDATE connect_alerts SET status = 'read', "readAtMs" = $1, "readByUserId" = $2 WHERE id = $3 AND status = 'unread'`,
      [Date.now(), req.connectUser!.id, Number(req.params.id)],
    );
    res.json({ ok: true });
  });

  router.post("/alerts/read-all", ...requireConnectRole("operator"), async (req, res) => {
    await db.query(
      `UPDATE connect_alerts SET status = 'read', "readAtMs" = $1, "readByUserId" = $2 WHERE status = 'unread'`,
      [Date.now(), req.connectUser!.id],
    );
    res.json({ ok: true });
  });

  // ── Centro de Inteligencia Operacional ────────────────────

  router.get("/oi/dashboard", ...requireConnectRole("analyst"), async (_req, res) => {
    res.json({ kpis: await kpiDashboard(), generated_at: Date.now() });
  });

  router.get("/oi/kpis/history", ...requireConnectRole("analyst"), async (req, res) => {
    const days = Math.min(Number(req.query.days) || 30, 120);
    const r = await db.query(
      `SELECT "kpiCode", "periodDate", value FROM connect_kpi_values
        WHERE "periodDate" >= to_char(now() - ($1 || ' days')::interval, 'YYYY-MM-DD')
        ORDER BY "periodDate"`,
      [days],
    );
    res.json({ data: r.rows });
  });

  router.patch("/oi/kpis/:code", ...requireConnectRole("cc_admin"), async (req, res) => {
    const b = req.body ?? {};
    const r = await db.query(
      `UPDATE connect_kpi_definitions SET
         "targetValue" = COALESCE($1, "targetValue"),
         "warningThreshold" = COALESCE($2, "warningThreshold"),
         "criticalThreshold" = COALESCE($3, "criticalThreshold"),
         active = COALESCE($4, active)
       WHERE code = $5 RETURNING *`,
      [b.targetValue ?? null, b.warningThreshold ?? null, b.criticalThreshold ?? null,
       b.active ?? null, String(req.params.code)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "KPI no encontrado");
    await auditConnect({ req, action: "oi.kpi_configured", detail: { code: req.params.code, ...b } });
    res.json(r.rows[0]);
  });

  router.get("/oi/demand", ...requireConnectRole("analyst"), async (_req, res) => {
    res.json(await demandOutlook());
  });

  router.get("/oi/recommendations", ...requireConnectRole("analyst"), async (req, res) => {
    const status = req.query.status ? String(req.query.status) : "open";
    const r = await db.query(
      `SELECT * FROM connect_recommendations
        WHERE $1 = 'all' OR status = $1 ORDER BY priority = 'high' DESC, id DESC LIMIT 100`,
      [status],
    );
    res.json({ data: r.rows });
  });

  router.post("/oi/recommendations/:id/accept", ...requireConnectRole("operator"), async (req, res) => {
    const u = req.connectUser!;
    const r = await db.query(
      `UPDATE connect_recommendations
          SET status = 'accepted', "resolvedByUserId" = $1, "resolvedByName" = $2, "resolvedAtMs" = $3
        WHERE id = $4 AND status = 'open' RETURNING *`,
      [u.id, u.name, Date.now(), Number(req.params.id)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Recomendación no encontrada o ya resuelta");
    await auditConnect({ req, action: "oi.recommendation_accepted", resourceType: "recommendation", resourceId: Number(req.params.id) });
    res.json(r.rows[0]);
  });

  router.post("/oi/recommendations/:id/reject", ...requireConnectRole("operator"), async (req, res) => {
    const u = req.connectUser!;
    const reason = String(req.body?.reason || "").trim();
    const r = await db.query(
      `UPDATE connect_recommendations
          SET status = 'rejected', "resolvedByUserId" = $1, "resolvedByName" = $2,
              "resolvedAtMs" = $3, "rejectionReason" = $4
        WHERE id = $5 AND status = 'open' RETURNING *`,
      [u.id, u.name, Date.now(), reason || null, Number(req.params.id)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Recomendación no encontrada o ya resuelta");
    await auditConnect({ req, action: "oi.recommendation_rejected", resourceType: "recommendation", resourceId: Number(req.params.id), detail: { reason } });
    res.json(r.rows[0]);
  });

  // ── Estadísticas (Sprint 6) ───────────────────────────────

  router.get("/stats/providers", ...requireConnectRole("analyst"), async (req, res) => {
    const days = Math.min(Number(req.query.days) || 90, 365);
    const since = Date.now() - days * 24 * 3600_000;
    const r = await db.query(
      `SELECT w.id AS "workshopId", w.name AS "workshopName", w."currentScore",
              pc.id AS "providerCompanyId", pc.name AS "providerName",
              (SELECT COUNT(*)::int FROM connect_assignments a WHERE a."workshopId" = w.id AND a."sentAtMs" >= $1) AS offered,
              (SELECT COUNT(*)::int FROM connect_assignments a WHERE a."workshopId" = w.id AND a."sentAtMs" >= $1 AND a.status = 'accepted') AS accepted,
              (SELECT COUNT(*)::int FROM connect_assignments a WHERE a."workshopId" = w.id AND a."sentAtMs" >= $1 AND a.status = 'rejected') AS rejected,
              (SELECT COUNT(*)::int FROM connect_assignments a WHERE a."workshopId" = w.id AND a."sentAtMs" >= $1 AND a.status = 'expired') AS expired,
              (SELECT COUNT(*)::int FROM connect_assistances ca WHERE ca."workshopId" = w.id AND ca."createdAtMs" >= $1 AND ca.status IN ('finished','at_workshop')) AS finished,
              (SELECT COUNT(*)::int FROM connect_assistances ca WHERE ca."workshopId" = w.id AND ca.status IN ('assigned','technician_assigned','en_route','arrived','in_progress')) AS active,
              (SELECT COUNT(*)::int FROM connect_incidents i WHERE i."workshopId" = w.id AND i."createdAtMs" >= $1) AS incidents,
              (SELECT AVG((a."respondedAtMs" - a."sentAtMs") / 60000.0)
                 FROM connect_assignments a
                WHERE a."workshopId" = w.id AND a."sentAtMs" >= $1 AND a.status = 'accepted' AND a.mode = 'offer') AS "avgAcceptMin",
              (SELECT AVG((arr."occurredAtMs" - asg."occurredAtMs") / 60000.0)
                 FROM connect_assistances ca
                 JOIN connect_status_history asg ON asg."assistanceId" = ca.id AND asg."toStatus" = 'assigned'
                 JOIN connect_status_history arr ON arr."assistanceId" = ca.id AND arr."toStatus" = 'arrived'
                WHERE ca."workshopId" = w.id AND ca."createdAtMs" >= $1) AS "avgArrivalMin",
              sc.components AS "scoreComponents", sc.confidence, sc.tier, sc."sampleSize"
         FROM connect_workshops w
         LEFT JOIN connect_provider_companies pc ON pc.id = w."providerCompanyId"
         LEFT JOIN LATERAL (
           SELECT components, confidence, tier, "sampleSize"
             FROM connect_workshop_scores WHERE "workshopId" = w.id ORDER BY id DESC LIMIT 1
         ) sc ON true
        ORDER BY w."currentScore" DESC`,
      [since],
    );
    res.json({ data: r.rows, window_days: days });
  });

  router.get("/stats/evolution", ...requireConnectRole("analyst"), async (req, res) => {
    const days = Math.min(Number(req.query.days) || 14, 90);
    const since = Date.now() - days * 24 * 3600_000;
    const [daily, byService] = await Promise.all([
      db.query(
        `SELECT to_char(to_timestamp("createdAtMs" / 1000), 'YYYY-MM-DD') AS day,
                COUNT(*)::int AS created,
                COUNT(*) FILTER (WHERE status IN ('finished','at_workshop'))::int AS finished,
                COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled
           FROM connect_assistances
          WHERE "createdAtMs" >= $1 AND status <> 'draft'
          GROUP BY day ORDER BY day`,
        [since],
      ),
      db.query(
        `SELECT "serviceType", COUNT(*)::int AS n
           FROM connect_assistances
          WHERE "createdAtMs" >= $1 AND status <> 'draft'
          GROUP BY "serviceType" ORDER BY n DESC`,
        [since],
      ),
    ]);
    res.json({ daily: daily.rows, by_service: byService.rows, window_days: days });
  });

  // ── Centro de control operativo (Sprint 4) ────────────────

  router.get("/control-center", ...requireConnectRole("operator"), async (req, res) => {
    const now = Date.now();
    const r = await db.query(
      `SELECT ca.id, ca.uuid, ca.status, ca.priority, ca."serviceType", ca.address,
              ca."customerName", ca."customerPhone", ca."expedientNumber", ca."externalReference",
              ca."clientName", ca.origin, ca."slaDeadlineAtMs", ca."createdAtMs", ca."updatedAtMs",
              ca.latitude, ca.longitude,
              p.name AS "partnerName", w.name AS "workshopName",
              ra."assignedTechName", ra.status AS "coreStatus",
              asg."acceptDeadlineMs"
         FROM connect_assistances ca
         LEFT JOIN connect_partners p ON p.id = ca."partnerId"
         LEFT JOIN connect_workshops w ON w.id = ca."workshopId"
         LEFT JOIN roadside_assistances ra ON ra.id = ca."coreAssistanceId"
         LEFT JOIN LATERAL (
           SELECT "acceptDeadlineMs" FROM connect_assignments
            WHERE "assistanceId" = ca.id AND status = 'sent' ORDER BY id DESC LIMIT 1
         ) asg ON true
        WHERE ca.status NOT IN ('finished', 'at_workshop', 'cancelled')
          -- Solo las de su centro (el superadministrador, todas): las mismas
          -- que deja abrir la ficha y que admiten las acciones (deMiCentro).
          AND ($1::int IS NULL OR ca."controlCenterId" = $1)
        ORDER BY ca.priority = 'urgente' DESC, ca."createdAtMs" ASC`,
      [centroDe(req)],
    );

    const colas: Record<Cola, any[]> = { pending: [], assigning: [], active: [], attention: [] };
    for (const a of r.rows) {
      const { cola, slaRisk, slaBreached } = clasificarCola(a, now);
      colas[cola].push({ ...a, cola, slaRisk, slaBreached });
    }
    res.json({ generated_at: now, ...colas });
  });

  // Mapa operativo: asistencias activas + talleres + posición de técnicos
  router.get("/map", ...requireConnectRole("operator"), async (req, res) => {
    const [assistances, workshops] = await Promise.all([
      db.query(
        // La posición de la unidad asignada puede venir de tres sitios, según
        // el producto del taller: el móvil del operario Lite, el móvil del
        // técnico de Mobilink Assist (core) o el GPS de la unidad (Webfleet).
        `SELECT ca.id, ca.status, ca.priority, ca."serviceType", ca.address, ca."customerName",
                ca.latitude, ca.longitude, w.name AS "workshopName", ra."assignedTechName",
                ra."webfleetVehicleId",
                COALESCE(ca."operatorLat", ra."operatorLat", mu.latitude)               AS "vehicleLat",
                COALESCE(ca."operatorLng", ra."operatorLng", mu.longitude)              AS "vehicleLng",
                COALESCE(ca."operatorLocationAtMs", ra."operatorLocationAtMs", mu."lastReportAtMs") AS "vehicleAtMs",
                ca."operatorSpeedKmh"                                                   AS "vehicleSpeedKmh",
                COALESCE(ca."liteUserName", ra."assignedTechName")                      AS "operatorName",
                COALESCE(ra."assignedVehicleName", mu.name)                             AS "vehicleName",
                COALESCE(mu.plate, rv.plate)                                            AS "vehiclePlate",
                mu."connectionStatus"                                                   AS "vehicleConnection",
                CASE
                  WHEN ca."operatorLat" IS NOT NULL THEN 'lite'
                  WHEN ra."operatorLat" IS NOT NULL THEN 'assist'
                  WHEN mu.latitude IS NOT NULL THEN 'unit'
                END                                                                     AS "vehicleSource"
           FROM connect_assistances ca
           LEFT JOIN connect_workshops w ON w.id = ca."workshopId"
           LEFT JOIN roadside_assistances ra ON ra.id = ca."coreAssistanceId"
           LEFT JOIN connect_mobile_units mu ON mu."activeAssistanceId" = ca.id
           -- Matrícula del vehículo del core: por id de Webfleet o por nombre.
           -- LATERAL con LIMIT 1 para que un nombre repetido no duplique filas.
           LEFT JOIN LATERAL (
             SELECT v.plate FROM roadside_vehicles v
              WHERE (ra."webfleetVehicleId" IS NOT NULL AND v."webfleetVehicleId" = ra."webfleetVehicleId")
                 OR (ra."assignedVehicleName" IS NOT NULL AND v.name = ra."assignedVehicleName")
              LIMIT 1
           ) rv ON true
          WHERE ca.status NOT IN ('finished', 'at_workshop', 'cancelled', 'draft')
            AND ca.latitude IS NOT NULL
            -- Solo las de su centro (el superadministrador, todas). Los
            -- talleres de abajo son la red común y se siguen viendo todos.
            AND ($1::int IS NULL OR ca."controlCenterId" = $1)`,
        [centroDe(req)],
      ),
      db.query(
        `SELECT w.id, w.name, w.latitude, w.longitude, w."radiusKm", w."connectStatus",
                w."currentScore", pc.name AS "providerName", pc."companyType"
           FROM connect_workshops w
           LEFT JOIN connect_provider_companies pc ON pc.id = w."providerCompanyId"`,
      ),
    ]);
    res.json({ assistances: assistances.rows, workshops: workshops.rows });
  });

  /**
   * Ruta por carretera de la unidad asignada hasta el punto de la asistencia.
   * Devuelve `route: null` cuando no hay clave de Google o no hay ruta: el mapa
   * cae a la línea recta y lo dice, en vez de fingir un trazado.
   */
  router.get("/assistances/:id/route", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const id = Number(req.params.id);
    const r = await db.query(
      `SELECT ca.latitude, ca.longitude,
              COALESCE(ca."operatorLat", ra."operatorLat", mu.latitude)  AS "vehicleLat",
              COALESCE(ca."operatorLng", ra."operatorLng", mu.longitude) AS "vehicleLng"
         FROM connect_assistances ca
         LEFT JOIN roadside_assistances ra ON ra.id = ca."coreAssistanceId"
         LEFT JOIN connect_mobile_units mu ON mu."activeAssistanceId" = ca.id
        WHERE ca.id = $1`,
      [id],
    );
    const a = r.rows[0];
    if (!a) return err(res, 404, "not_found", "Asistencia no encontrada");
    if (a.latitude == null || a.vehicleLat == null) return res.json({ route: null });

    const route = await drivingRoute(
      id,
      { lat: Number(a.vehicleLat), lng: Number(a.vehicleLng) },
      { lat: Number(a.latitude), lng: Number(a.longitude) },
    );
    res.json({ route });
  });

  // ── Empresas proveedoras ──────────────────────────────────

  /**
   * Proveedores. Con `q` busca por lo que uno tiene a mano cuando llama un
   * taller: nombre, razón social, CIF, población, provincia, teléfono… y
   * también por el código con el que ese proveedor existe en el ERP, que es
   * lo único que aparece en muchas facturas.
   */
  router.get("/providers", ...requireConnectRole("analyst"), async (req, res) => {
    const q = String(req.query.q ?? "").trim();
    const r = await db.query(
      `SELECT pc.*,
              -- Estado frente al ERP. Mientras no haya ERP configurado no hay
              -- fila en integration_mappings y sale "no sincronizado", que es
              -- la verdad. El tenant del hub se toma como el id del centro de
              -- control en texto: es la convención que hay que respetar al
              -- crear las configuraciones de ERP, porque hoy el hub recibe el
              -- tenant por cabecera y nadie lo ata todavía a un centro.
              m.system AS "erpSystem", m.external_code AS "erpCode",
              m.external_company AS "erpCompany",
              COALESCE(m.sync_status, 'not_synced') AS "erpSyncStatus",
              m.last_sync_at_ms AS "erpLastSyncAtMs", m.last_sync_error AS "erpLastSyncError",
              (SELECT COUNT(*)::int FROM connect_branches b WHERE b."providerCompanyId" = pc.id AND b."deletedAtMs" IS NULL) AS branches,
              (SELECT COUNT(*)::int FROM connect_workshops w WHERE w."providerCompanyId" = pc.id) AS workshops
         FROM connect_provider_companies pc
         LEFT JOIN LATERAL (
           SELECT * FROM integration_mappings im
            WHERE im.entity_type = 'provider' AND im.mobilink_id = pc.id::text
            ORDER BY im.updated_at_ms DESC LIMIT 1
         ) m ON true
        WHERE pc."deletedAtMs" IS NULL
          AND ($1 = '' OR pc.name ILIKE '%' || $1 || '%'
                       OR pc."legalName" ILIKE '%' || $1 || '%'
                       OR pc."commercialName" ILIKE '%' || $1 || '%'
                       OR pc."taxId" ILIKE '%' || $1 || '%'
                       OR pc.city ILIKE '%' || $1 || '%'
                       OR pc.province ILIKE '%' || $1 || '%'
                       OR pc."contactPhone" ILIKE '%' || $1 || '%'
                       OR EXISTS (
                            SELECT 1 FROM integration_mappings m
                             WHERE m.entity_type = 'provider'
                               AND m.mobilink_id = pc.id::text
                               AND (m.external_code ILIKE '%' || $1 || '%'
                                 OR COALESCE(m.external_id, '') ILIKE '%' || $1 || '%')))
        ORDER BY pc.name`,
      [q],
    );
    res.json({ data: r.rows });
  });

  router.post("/providers", ...requireConnectRole("cc_admin"), async (req, res) => {
    const { name, contactEmail, contactPhone, licenseUuid, notes } = req.body ?? {};
    if (!name?.trim()) return err(res, 422, "validation_failed", "El nombre es obligatorio");
    const now = Date.now();
    const r = await db.query(
      `INSERT INTO connect_provider_companies (uuid, name, "licenseUuid", "contactEmail", "contactPhone", notes, "createdAtMs", "updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING *`,
      [crypto.randomUUID(), name.trim(), licenseUuid ?? null, contactEmail ?? null, contactPhone ?? null, notes ?? null, now],
    );
    await auditConnect({ req, action: "provider.created", resourceType: "provider", resourceId: r.rows[0].id, detail: { name } });
    res.status(201).json(r.rows[0]);
  });

  router.patch("/providers/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const id = Number(req.params.id);
    const b = req.body ?? {};
    const r = await db.query(
      `UPDATE connect_provider_companies
          SET name = COALESCE($1, name), "contactEmail" = COALESCE($2, "contactEmail"),
              "contactPhone" = COALESCE($3, "contactPhone"), status = COALESCE($4, status),
              notes = COALESCE($5, notes),
              "legalName" = COALESCE($6, "legalName"), "taxId" = COALESCE($7, "taxId"),
              address = COALESCE($8, address), city = COALESCE($9, city),
              "postalCode" = COALESCE($10, "postalCode"), province = COALESCE($11, province),
              web = COALESCE($12, web), "billingEmail" = COALESCE($13, "billingEmail"),
              "companyType" = COALESCE($16, "companyType"),
              country = COALESCE($17, country),
              "commercialName" = COALESCE($18, "commercialName"),
              "paymentTerms" = COALESCE($19, "paymentTerms"),
              "paymentMethod" = COALESCE($20, "paymentMethod"),
              "updatedAtMs" = $14
        WHERE id = $15 AND "deletedAtMs" IS NULL RETURNING *`,
      // Los campos nuevos se añaden AL FINAL a propósito: renumerar una lista
      // posicional mete cada dato en la columna de al lado sin dar ningún error.
      [b.name ?? null, b.contactEmail ?? null, b.contactPhone ?? null, b.status ?? null, b.notes ?? null,
       b.legalName ?? null, b.taxId ?? null, b.address ?? null, b.city ?? null,
       b.postalCode ?? null, b.province ?? null, b.web ?? null, b.billingEmail ?? null,
       Date.now(), id,
       TIPOS_EMPRESA.includes(String(b.companyType)) ? String(b.companyType) : null,
       b.country ?? null, b.commercialName ?? null, b.paymentTerms ?? null, b.paymentMethod ?? null],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Empresa no encontrada");
    await auditConnect({ req, action: "provider.updated", resourceType: "provider", resourceId: id, detail: req.body });
    res.json(r.rows[0]);
  });

  /**
   * Ficha completa de la empresa: datos, autorización vigente, talleres con
   * su producto, resumen de unidades y operarios, KPIs y facturación del mes.
   */
  router.get("/providers/:id", ...requireConnectRole("analyst"), async (req, res) => {
    const id = Number(req.params.id);
    const p = await db.query(
      `SELECT * FROM connect_provider_companies WHERE id = $1 AND "deletedAtMs" IS NULL`, [id],
    );
    if (!p.rows[0]) return err(res, 404, "not_found", "Empresa no encontrada");

    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
    const since30 = Date.now() - 30 * 24 * 3600_000;
    const [auth, workshops, units, stats, billing, incidents] = await Promise.all([
      db.query(
        `SELECT a.*
           FROM connect_provider_authorizations a
          WHERE a."providerCompanyId" = $1 AND a."branchId" IS NULL
          ORDER BY a.id DESC LIMIT 1`,
        [id],
      ),
      db.query(
        `SELECT w.*,
                -- Solo lo compartido, como la tabla: un recuento de lo que no
                -- se ve sigue diciendo cuantas furgonetas tiene la empresa.
                (SELECT COUNT(*)::int FROM connect_mobile_units mu
                  WHERE mu."workshopId" = w.id AND mu."sharedWithCentral" = true) AS units,
                (SELECT COUNT(*)::int FROM connect_lite_users lu WHERE lu."workshopId" = w.id AND lu.active) AS "liteUsers",
                (SELECT COUNT(*)::int FROM connect_assistances ca
                  WHERE ca."workshopId" = w.id
                    AND ca.status IN ('assigned','technician_assigned','en_route','arrived','in_progress','returning_to_workshop')) AS "activeAssistances"
           FROM connect_workshops w WHERE w."providerCompanyId" = $1 ORDER BY w.name`,
        [id],
      ),
      db.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status IN ('available','at_base'))::int AS available,
                COUNT(*) FILTER (WHERE "connectionStatus" = 'offline')::int AS offline
           FROM connect_mobile_units
          WHERE "providerCompanyId" = $1 AND "sharedWithCentral" = true`,
        [id],
      ),
      db.query(
        `SELECT COUNT(*)::int AS services,
                COUNT(*) FILTER (WHERE ca.status IN ('finished','at_workshop'))::int AS finished,
                COUNT(*) FILTER (WHERE ca."slaDeadlineAtMs" IS NOT NULL) ::int AS "withSla"
           FROM connect_assistances ca
           JOIN connect_workshops w ON w.id = ca."workshopId"
          WHERE w."providerCompanyId" = $1 AND ca."createdAtMs" > $2`,
        [id, since30],
      ),
      db.query(
        `SELECT COUNT(*)::int AS services,
                COALESCE(SUM(COALESCE(ca."finalCost", ca."estimatedCost")), 0) AS amount,
                COUNT(*) FILTER (WHERE ca."invoicedAtMs" IS NOT NULL)::int AS invoiced
           FROM connect_assistances ca
           JOIN connect_workshops w ON w.id = ca."workshopId"
          WHERE w."providerCompanyId" = $1 AND ca.status IN ('finished','at_workshop')
            AND ca."createdAtMs" >= $2`,
        [id, monthStart],
      ),
      db.query(
        `SELECT COUNT(*)::int AS open FROM connect_incidents
          WHERE "providerCompanyId" = $1 AND status NOT IN ('resolved','closed')`,
        [id],
      ),
    ]);

    const scores = workshops.rows.map((w: any) => Number(w.currentScore)).filter((s: number) => Number.isFinite(s));
    res.json({
      provider: p.rows[0],
      authorization: auth.rows[0] ?? null,
      workshops: workshops.rows,
      summary: {
        units: units.rows[0],
        last30d: stats.rows[0],
        billingMonth: billing.rows[0],
        openIncidents: incidents.rows[0].open,
        avgScore: scores.length ? Math.round(scores.reduce((a: number, b: number) => a + b, 0) / scores.length) : null,
      },
    });
  });

  /** Ficha de un taller (cabecera de la página de taller). */
  router.get("/workshops/:id", ...requireConnectRole("analyst"), async (req, res) => {
    const r = await db.query(
      `SELECT w.*, pc.name AS "providerName"
         FROM connect_workshops w
         LEFT JOIN connect_provider_companies pc ON pc.id = w."providerCompanyId"
        WHERE w.id = $1`,
      [Number(req.params.id)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Taller no encontrado");
    res.json(r.rows[0]);
  });

  /** Unidades móviles de un taller (misma forma que /mobile-units). */
  router.get("/workshops/:id/mobile-units", ...requireConnectRole("operator"), async (req, res) => {
    const r = await db.query(
      `SELECT mu.*, pc.name AS "providerName", ca."expedientNumber"
         FROM connect_mobile_units mu
         LEFT JOIN connect_provider_companies pc ON pc.id = mu."providerCompanyId"
         LEFT JOIN connect_assistances ca ON ca.id = mu."activeAssistanceId"
        WHERE mu."workshopId" = $1 AND mu."sharedWithCentral" = true
        ORDER BY mu.name`,
      [Number(req.params.id)],
    );
    res.json({ data: r.rows });
  });

  /**
   * Alta manual de una furgoneta de asistencia.
   *
   * Las de Mobilink Assist llegan solas por el sincronismo con el core, con su
   * GPS de flota. Un taller Lite no tiene nada de eso —la posición sale del
   * móvil del operario durante la asistencia—, así que sus furgonetas se dan
   * de alta aquí a mano. Nacen marcadas como 'manual' para que el sincronismo,
   * que solo toca las que trae del core, no las pise ni las borre.
   */
  router.post("/workshops/:id/mobile-units", ...requireConnectRole("cc_admin"), async (req, res) => {
    const b = req.body ?? {};
    const nombre = String(b.name ?? "").trim();
    if (!nombre) return err(res, 422, "validation_failed", "La furgoneta necesita un nombre");

    const w = await db.query(
      `SELECT id, "providerCompanyId" FROM connect_workshops WHERE id = $1`,
      [Number(req.params.id)],
    );
    if (!w.rows[0]) return err(res, 404, "not_found", "Taller no encontrado");
    if (!w.rows[0].providerCompanyId) {
      return err(res, 422, "validation_failed", "El taller no está asignado a ninguna empresa");
    }

    const now = Date.now();
    const r = await db.query(
      `INSERT INTO connect_mobile_units
         ("providerCompanyId", "workshopId", name, plate, make, model, notes,
          "workshopVan", "truckTyreMachine",
          status, origin, "sharedWithCentral", "createdAtMs", "updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'unknown','manual',true,$10,$10) RETURNING *`,
      [w.rows[0].providerCompanyId, w.rows[0].id, nombre,
       b.plate?.trim() || null, b.make?.trim() || null, b.model?.trim() || null,
       b.notes?.trim() || null, b.workshopVan === true, b.truckTyreMachine === true, now],
    );
    await db.query(
      `INSERT INTO connect_mobile_unit_events ("unitId", "fromStatus", "toStatus", reason, "createdAtMs")
       VALUES ($1, NULL, 'unknown', 'alta manual desde el panel', $2)`,
      [r.rows[0].id, now],
    );
    await auditConnect({
      req, action: "mobile_unit.created", resourceType: "mobile_unit",
      resourceId: Number(r.rows[0].id), detail: { workshopId: w.rows[0].id, name: nombre },
    });
    res.status(201).json(r.rows[0]);
  });

  /** Baja de una furgoneta dada de alta a mano. Las del core no se borran aquí:
   *  volverían a aparecer en el siguiente sincronismo. */
  router.delete("/mobile-units/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const id = Number(req.params.id);
    const u = await db.query(`SELECT id, origin, name FROM connect_mobile_units WHERE id = $1`, [id]);
    if (!u.rows[0]) return err(res, 404, "not_found", "Unidad no encontrada");
    if (u.rows[0].origin !== "manual") {
      return err(res, 409, "not_manual",
        "Esta furgoneta viene del sincronismo con Mobilink Assist: se da de baja allí, aquí volvería a aparecer.");
    }
    await db.query(`DELETE FROM connect_mobile_units WHERE id = $1`, [id]);
    await auditConnect({
      req, action: "mobile_unit.deleted", resourceType: "mobile_unit",
      resourceId: id, detail: { name: u.rows[0].name },
    });
    res.json({ ok: true });
  });

  /**
   * Coordenadas de una dirección.
   *
   * La latitud y la longitud son obligatorias para dar de alta un taller —de
   * ellas dependen el reparto por cercanía y el radio de cobertura— y hasta
   * ahora había que ir a buscarlas a Google y pegarlas a mano, que es como se
   * cuelan las de otro sitio.
   *
   * Si no se encuentra, se dice: no se devuelve un punto aproximado. Unas
   * coordenadas inventadas mandarían la asistencia a donde no es, y eso no se
   * descubre hasta que alguien conduce hasta allí.
   */
  router.post("/geocode", ...requireConnectRole("operator"), async (req, res) => {
    const b = req.body ?? {};
    if (!String(b.address ?? "").trim() && !String(b.city ?? "").trim() && !String(b.postalCode ?? "").trim()) {
      return err(res, 422, "validation_failed", "Indica al menos la dirección, el municipio o el código postal");
    }
    try {
      const { geocodificar } = await import("./seedWorkshops.ts");
      const punto = await geocodificar({
        address: b.address ?? null, postalCode: b.postalCode ?? null,
        city: b.city ?? null, province: b.province ?? null,
      });
      if (!punto) {
        return err(res, 404, "not_found",
          "No se ha encontrado esa dirección. Revísala, o pon las coordenadas a mano desde Google Maps.");
      }
      res.json(punto);
    } catch (e: any) {
      // Sin clave configurada o Google caído: se dice, no se inventa
      console.error("[Connect] geocodificar:", e?.message);
      return err(res, 502, "geocoding_failed",
        "No se ha podido consultar el mapa ahora mismo. Prueba de nuevo o pon las coordenadas a mano.");
    }
  });

  // ── Fotos del taller ──────────────────────────────────────
  //
  // Quien decide a qué taller manda un camión a las tres de la mañana
  // necesita ver el ACCESO, no la fachada bonita; y el conductor que llega
  // necesita reconocer la puerta. Por eso la foto lleva categoría.

  router.get("/workshops/:id/photos", ...requireConnectRole("operator"), async (req, res) => {
    const r = await db.query(
      `SELECT id, category, url, "fileName", "sizeBytes", caption, "uploadedBy", "createdAtMs"
         FROM connect_workshop_photos WHERE "workshopId" = $1
        ORDER BY category, id`,
      [Number(req.params.id)],
    );
    res.json({ data: r.rows });
  });

  router.post(
    "/workshops/:id/photos",
    ...requireConnectRole("cc_admin"),
    subida.single("file"),
    async (req, res) => {
      const id = Number(req.params.id);
      const u = req.connectUser!;
      const w = await db.query(`SELECT id FROM connect_workshops WHERE id = $1`, [id]);
      if (!w.rows[0]) return err(res, 404, "not_found", "Taller no encontrado");
      if (!req.file) return err(res, 400, "no_file", "No se recibió ninguna foto");

      const categoria = (FOTOS_TALLER as readonly string[]).includes(String(req.body?.category))
        ? String(req.body.category) : "otros";
      const foto = await subirFoto(req.file, `connect-workshops/${id}/${categoria}`);
      if (foto.ok === false) return err(res, foto.estado, foto.codigo, foto.mensaje);

      const r = await db.query(
        `INSERT INTO connect_workshop_photos
           ("workshopId", category, url, "storagePath", "fileName", "sizeBytes", sha256,
            caption, "uploadedBy", "createdAtMs")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING id, category, url, "fileName", "sizeBytes", caption, "uploadedBy", "createdAtMs"`,
        [id, categoria, foto.url, foto.ruta,
         String(req.file.originalname || "foto.jpg").slice(0, 120),
         foto.bytes, foto.sha256, String(req.body?.caption ?? "").trim() || null, u.name, Date.now()],
      );
      await auditConnect({
        req, action: "workshop.photo_added", resourceType: "workshop",
        resourceId: id, detail: { category: categoria, sha256: foto.sha256 },
      });
      res.status(201).json(r.rows[0]);
    },
  );

  router.delete("/workshops/photos/:photoId", ...requireConnectRole("cc_admin"), async (req, res) => {
    const r = await db.query(
      `DELETE FROM connect_workshop_photos WHERE id = $1 RETURNING "workshopId", "storagePath"`,
      [Number(req.params.photoId)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Foto no encontrada");
    await supabase.storage.from(SUPABASE_ROADSIDE_BUCKET).remove([r.rows[0].storagePath])
      .catch(() => {});
    await auditConnect({
      req, action: "workshop.photo_deleted", resourceType: "workshop",
      resourceId: Number(r.rows[0].workshopId),
    });
    res.json({ ok: true });
  });

  // ── Fotos del vehículo de asistencia ──────────────────────

  router.get("/mobile-units/:id/photos", ...requireConnectRole("operator"), async (req, res) => {
    const r = await db.query(
      `SELECT id, url, "fileName", "sizeBytes", caption, "uploadedBy", "createdAtMs"
         FROM connect_mobile_unit_photos WHERE "unitId" = $1 ORDER BY id`,
      [Number(req.params.id)],
    );
    res.json({ data: r.rows });
  });

  router.post(
    "/mobile-units/:id/photos",
    ...requireConnectRole("cc_admin"),
    subida.single("file"),
    async (req, res) => {
      const id = Number(req.params.id);
      const u = req.connectUser!;
      const unidad = await db.query(`SELECT id FROM connect_mobile_units WHERE id = $1`, [id]);
      if (!unidad.rows[0]) return err(res, 404, "not_found", "Unidad no encontrada");
      if (!req.file) return err(res, 400, "no_file", "No se recibió ninguna foto");

      const foto = await subirFoto(req.file, `connect-units/${id}`);
      if (foto.ok === false) return err(res, foto.estado, foto.codigo, foto.mensaje);

      const r = await db.query(
        `INSERT INTO connect_mobile_unit_photos
           ("unitId", url, "storagePath", "fileName", "sizeBytes", sha256, caption, "uploadedBy", "createdAtMs")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING id, url, "fileName", "sizeBytes", caption, "uploadedBy", "createdAtMs"`,
        [id, foto.url, foto.ruta, String(req.file.originalname || "foto.jpg").slice(0, 120),
         foto.bytes, foto.sha256, String(req.body?.caption ?? "").trim() || null, u.name, Date.now()],
      );
      await auditConnect({
        req, action: "mobile_unit.photo_added", resourceType: "mobile_unit",
        resourceId: id, detail: { sha256: foto.sha256 },
      });
      res.status(201).json(r.rows[0]);
    },
  );

  router.delete("/mobile-units/photos/:photoId", ...requireConnectRole("cc_admin"), async (req, res) => {
    const r = await db.query(
      `DELETE FROM connect_mobile_unit_photos WHERE id = $1 RETURNING "unitId", "storagePath"`,
      [Number(req.params.photoId)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Foto no encontrada");
    // El fichero se borra después: si fallara, la ficha ya no lo enseña y el
    // huérfano en el almacén es preferible a una foto que sigue a la vista.
    await supabase.storage.from(SUPABASE_ROADSIDE_BUCKET).remove([r.rows[0].storagePath])
      .catch(() => {});
    await auditConnect({
      req, action: "mobile_unit.photo_deleted", resourceType: "mobile_unit",
      resourceId: Number(r.rows[0].unitId),
    });
    res.json({ ok: true });
  });

  /**
   * Ficha de la unidad: moverla de taller y sus datos de vehículo.
   *
   * El taller SOLO se toca si viene en la petición. Antes se escribía siempre,
   * así que guardar la matrícula sin mandar el taller dejaba la furgoneta sin
   * taller y desaparecía de la ficha donde se estaba editando.
   */
  router.patch("/mobile-units/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const id = Number(req.params.id);
    const b = req.body ?? {};
    const mueve = Object.prototype.hasOwnProperty.call(b, "workshopId");
    const workshopId = mueve && b.workshopId != null ? Number(b.workshopId) : null;
    if (mueve && workshopId != null) {
      const w = await db.query(`SELECT id FROM connect_workshops WHERE id = $1`, [workshopId]);
      if (!w.rows[0]) return err(res, 404, "not_found", "Taller no encontrado");
    }
    const texto = (v: unknown) => (v == null ? null : String(v).trim());
    const r = await db.query(
      `UPDATE connect_mobile_units SET
         "workshopId" = CASE WHEN $1 THEN $2 ELSE "workshopId" END,
         name = COALESCE($3, name), plate = COALESCE($4, plate),
         make = COALESCE($5, make), model = COALESCE($6, model),
         notes = COALESCE($7, notes),
         "workshopVan" = COALESCE($10, "workshopVan"),
         "truckTyreMachine" = COALESCE($11, "truckTyreMachine"),
         "updatedAtMs" = $8
       WHERE id = $9 RETURNING *`,
      [mueve, workshopId, texto(b.name) || null, texto(b.plate), texto(b.make),
       texto(b.model), texto(b.notes), Date.now(), id,
       typeof b.workshopVan === "boolean" ? b.workshopVan : null,
       typeof b.truckTyreMachine === "boolean" ? b.truckTyreMachine : null],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Unidad no encontrada");
    await auditConnect({
      req, action: mueve ? "unit.workshop_changed" : "mobile_unit.updated",
      resourceType: "mobile_unit", resourceId: id, detail: b,
    });
    res.json(r.rows[0]);
  });

  /**
   * Operarios del taller, unificados: los `techs` reales de Mobilink Assist
   * (mismo id y estado en vivo), los usuarios Lite o los contactos manuales.
   */
  router.get("/workshops/:id/operators", ...requireConnectRole("operator"), async (req, res) => {
    const id = Number(req.params.id);
    const w = await db.query(
      `SELECT "integrationType", "coreWorkshopId" FROM connect_workshops WHERE id = $1`, [id],
    );
    if (!w.rows[0]) return err(res, 404, "not_found", "Taller no encontrado");
    const { integrationType, coreWorkshopId } = w.rows[0];

    const operators: any[] = [];

    if (integrationType === "assist" && coreWorkshopId) {
      const techs = await db.query(
        `SELECT t.id, t.name, t.phone, t.status, t.blocked, t."roadsideCapable", t.es_supervisor,
                t."currentRoadsideAssistanceId", ra."trackingToken",
                ca.id AS "connectAssistanceId", ca."expedientNumber"
           FROM techs t
           LEFT JOIN roadside_assistances ra ON ra.id = t."currentRoadsideAssistanceId"
           LEFT JOIN connect_assistances ca ON ca."coreAssistanceId" = t."currentRoadsideAssistanceId"
          WHERE t."workshopId" = $1 AND t."compartidoCentral" = true
          ORDER BY t.name`,
        [String(coreWorkshopId)],
      );
      for (const t of techs.rows) {
        operators.push({
          source: "assist", id: t.id, name: t.name, phone: t.phone,
          role: t.es_supervisor ? "Supervisor" : t.roadsideCapable ? "Operario de carretera" : "Operario de taller",
          status: t.blocked ? "blocked" : t.currentRoadsideAssistanceId ? "on_assistance" : t.status,
          expedientNumber: t.expedientNumber ?? null,
          connectAssistanceId: t.connectAssistanceId ?? null,
        });
      }
    }

    if (integrationType === "lite") {
      const lite = await db.query(
        `SELECT u.id, u.name, u.phone, u.email, u.role, u.active, u."lastLoginAtMs",
                (SELECT COUNT(*)::int FROM connect_lite_devices d
                  WHERE d."userId" = u.id AND d."revokedAtMs" IS NULL) AS devices,
                (SELECT ca."expedientNumber" FROM connect_assistances ca
                  WHERE ca."liteUserId" = u.id
                    AND ca.status IN ('technician_assigned','en_route','arrived','in_progress','returning_to_workshop')
                  ORDER BY ca.id DESC LIMIT 1) AS "expedientNumber"
           FROM connect_lite_users u WHERE u."workshopId" = $1 ORDER BY u.name`,
        [id],
      );
      for (const u of lite.rows) {
        operators.push({
          source: "lite", id: u.id, name: u.name, phone: u.phone, email: u.email,
          role: u.role === "workshop_admin" ? "Administrador del taller" : "Operario",
          status: !u.active ? "blocked" : u.expedientNumber ? "on_assistance" : "libre",
          expedientNumber: u.expedientNumber ?? null,
          lastLoginAtMs: u.lastLoginAtMs ? Number(u.lastLoginAtMs) : null,
          devices: u.devices,
        });
      }
    }

    const contacts = await db.query(
      `SELECT id, name, phone, role, notes FROM connect_workshop_contacts
        WHERE "workshopId" = $1 AND active ORDER BY name`,
      [id],
    );
    for (const c of contacts.rows) {
      operators.push({ source: "contact", id: c.id, name: c.name, phone: c.phone, role: c.role ?? "Contacto", notes: c.notes, status: null });
    }

    res.json({ integrationType, data: operators });
  });

  /** Contacto manual del taller (encargado, centralita, guardia…). */
  router.post("/workshops/:id/contacts", ...requireConnectRole("operator"), async (req, res) => {
    const id = Number(req.params.id);
    const name = String(req.body?.name || "").trim();
    if (!name) return err(res, 422, "validation_failed", "El nombre es obligatorio");
    const now = Date.now();
    const emailMal = emailInvalido(req.body?.email);
    if (emailMal) return err(res, 422, "validation_failed", emailMal);
    const r = await db.query(
      `INSERT INTO connect_workshop_contacts
         ("workshopId", "ownerType", "ownerId", name, phone, role, notes, "createdAtMs", "updatedAtMs")
       VALUES ($1,'workshop',$1,$2,$3,$4,$5,$6,$6) RETURNING *`,
      [id, name, req.body?.phone ?? null, req.body?.role ?? null, req.body?.notes ?? null, now],
    );
    await auditConnect({ req, action: "workshop.contact_added", resourceType: "workshop", resourceId: id, detail: { name } });
    res.status(201).json(r.rows[0]);
  });

  /**
   * Contactos de cualquier ficha: taller, proveedor o cliente. Es la misma
   * tabla que ya usaban los talleres (connect_workshop_contacts), con
   * ownerType/ownerId; por eso la edición y el borrado siguen siendo
   * /workshop-contacts/:id, que ya existía y está en uso.
   */
  router.get("/contacts", ...requireConnectRole("operator"), async (req, res) => {
    const ownerType = String(req.query.ownerType || "");
    const ownerId = Number(req.query.ownerId);
    if (!TIPOS_CONTACTO_OWNER.includes(ownerType as any)) {
      return err(res, 422, "validation_failed", "ownerType debe ser workshop, provider o client");
    }
    if (!Number.isFinite(ownerId)) return err(res, 422, "validation_failed", "ownerId no válido");
    const r = await db.query(
      `SELECT * FROM connect_workshop_contacts
        WHERE "ownerType" = $1 AND "ownerId" = $2
        ORDER BY "isPrimary" DESC, active DESC, name`,
      [ownerType, ownerId],
    );
    res.json({ data: r.rows });
  });

  router.post("/contacts", ...requireConnectRole("operator"), async (req, res) => {
    const b = req.body ?? {};
    const ownerType = String(b.ownerType || "");
    const ownerId = Number(b.ownerId);
    const name = String(b.name || "").trim();
    if (!TIPOS_CONTACTO_OWNER.includes(ownerType as any)) {
      return err(res, 422, "validation_failed", "ownerType debe ser workshop, provider o client");
    }
    if (!Number.isFinite(ownerId)) return err(res, 422, "validation_failed", "ownerId no válido");
    if (!name) return err(res, 422, "validation_failed", "El nombre es obligatorio");
    const emailMal = emailInvalido(b.email);
    if (emailMal) return err(res, 422, "validation_failed", emailMal);

    const now = Date.now();
    const r = await db.query(
      `INSERT INTO connect_workshop_contacts
         ("ownerType", "ownerId", "workshopId", name, surname, role, phone, mobile, email,
          "contactType", "isPrimary", "forAssistance", "forAdmin", "forBilling", "forEmergency",
          notes, "createdAtMs", "updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17) RETURNING *`,
      [ownerType, ownerId,
       // Se conserva workshopId en los de taller: lo que ya consultaba por esa
       // columna sigue encontrándolos sin cambiar ni una consulta.
       ownerType === "workshop" ? ownerId : null,
       name, b.surname ?? null, b.role ?? null, b.phone ?? null, b.mobile ?? null, b.email ?? null,
       b.contactType ?? null,
       b.isPrimary === true, b.forAssistance === true, b.forAdmin === true,
       b.forBilling === true, b.forEmergency === true,
       b.notes ?? null, now],
    );

    // Un solo principal por ficha: al marcar uno, se desmarca el anterior.
    if (b.isPrimary === true) {
      await db.query(
        `UPDATE connect_workshop_contacts SET "isPrimary" = false
          WHERE "ownerType" = $1 AND "ownerId" = $2 AND id <> $3`,
        [ownerType, ownerId, r.rows[0].id],
      );
    }
    await auditConnect({
      req, action: "contact.added", resourceType: ownerType, resourceId: ownerId,
      detail: { name, contactType: b.contactType ?? null },
    });
    res.status(201).json(r.rows[0]);
  });

  router.patch("/workshop-contacts/:id", ...requireConnectRole("operator"), async (req, res) => {
    const b = req.body ?? {};
    const r = await db.query(
      `UPDATE connect_workshop_contacts SET
         name = COALESCE($1, name), phone = COALESCE($2, phone), role = COALESCE($3, role),
         notes = COALESCE($4, notes), active = COALESCE($5, active), "updatedAtMs" = $6,
         surname = COALESCE($8, surname), email = COALESCE($9, email),
         mobile = COALESCE($10, mobile), "contactType" = COALESCE($11, "contactType"),
         "isPrimary" = COALESCE($12, "isPrimary"),
         "forAssistance" = COALESCE($13, "forAssistance"),
         "forAdmin" = COALESCE($14, "forAdmin"),
         "forBilling" = COALESCE($15, "forBilling"),
         "forEmergency" = COALESCE($16, "forEmergency")
       WHERE id = $7 RETURNING *`,
      [b.name ?? null, b.phone ?? null, b.role ?? null, b.notes ?? null,
       typeof b.active === "boolean" ? b.active : null, Date.now(), Number(req.params.id),
       b.surname ?? null, b.email ?? null, b.mobile ?? null, b.contactType ?? null,
       typeof b.isPrimary === "boolean" ? b.isPrimary : null,
       typeof b.forAssistance === "boolean" ? b.forAssistance : null,
       typeof b.forAdmin === "boolean" ? b.forAdmin : null,
       typeof b.forBilling === "boolean" ? b.forBilling : null,
       typeof b.forEmergency === "boolean" ? b.forEmergency : null],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Contacto no encontrado");
    await auditConnect({ req, action: "workshop.contact_updated", resourceType: "workshop", resourceId: r.rows[0].workshopId, detail: b });
    res.json(r.rows[0]);
  });

  /** Mover un operario de Assist a otro taller (por coreWorkshopId). */
  router.patch("/techs/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const id = Number(req.params.id);
    const workshopId = Number(req.body?.workshopId);
    const w = await db.query(
      `SELECT "coreWorkshopId" FROM connect_workshops WHERE id = $1 AND "integrationType" = 'assist'`,
      [workshopId],
    );
    if (!w.rows[0]?.coreWorkshopId) return err(res, 422, "validation_failed", "El taller de destino no está integrado con Mobilink Assist");
    const r = await db.query(
      `UPDATE techs SET "workshopId" = $1 WHERE id = $2 RETURNING id, name`,
      [String(w.rows[0].coreWorkshopId), id],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Operario no encontrado");
    await auditConnect({ req, action: "tech.workshop_changed", resourceType: "tech", resourceId: id, detail: { workshopId } });
    res.json({ ok: true });
  });

  // Las delegaciones (connect_branches) han desaparecido de la interfaz:
  // solo quedan talleres. La tabla se conserva por los datos históricos.

  router.get("/providers/:id/workshops", ...requireConnectRole("analyst"), async (req, res) => {
    const r = await db.query(`SELECT * FROM connect_workshops WHERE "providerCompanyId" = $1 ORDER BY name`, [Number(req.params.id)]);
    res.json({ data: r.rows });
  });

  /**
   * Búsqueda de ubicación del mapa operativo: municipio, código postal, punto
   * kilométrico de carretera, coordenadas o enlace de Google Maps. Devuelve el
   * punto y los talleres más cercanos, que es la pregunta real ("¿a quién le
   * mando esto?").
   *
   * La geocodificación se hace en el servidor y no en el navegador para no
   * publicar la clave de Google en el panel.
   */
  router.get("/geo/search", ...requireConnectRole("operator"), async (req, res) => {
    const consulta = String(req.query.q ?? "");
    const plan = interpretarBusqueda(consulta);
    if (!plan) return err(res, 422, "validation_failed", "Escribe una localidad, un código postal o un punto kilométrico");

    const talleres = await db.query(
      `SELECT w.id, w.name, w.latitude, w.longitude, w."radiusKm", w.phone, w."integrationType",
              w."connectStatus", w."networkParticipation", w.city, w.province, pc.name AS "providerName"
         FROM connect_workshops w
         LEFT JOIN connect_provider_companies pc ON pc.id = w."providerCompanyId"`,
    );
    const responder = (punto: { lat: number; lng: number }, etiqueta: string, precision: string, avisos: string[]) =>
      res.json({
        punto, etiqueta, tipo: plan.tipo, precision, avisos,
        workshops: talleresCercanos(punto, talleres.rows.map((w: any) => ({
          ...w, latitude: Number(w.latitude), longitude: Number(w.longitude), radiusKm: Number(w.radiusKm),
        }))),
      });

    // Coordenadas y enlaces no hace falta preguntárselos a nadie
    if (plan.punto) return responder(plan.punto, plan.etiqueta, "exacta", plan.avisos);
    if (!plan.consultas.length) {
      return err(res, 422, "not_geocodable", plan.avisos[0] ?? "No se puede situar eso en el mapa");
    }

    const apiKey = process.env.GOOGLE_MAPS_API_KEY;
    if (!apiKey) return err(res, 503, "geocoder_unavailable", "GOOGLE_MAPS_API_KEY no configurada en el servidor");

    // Se prueban las consultas en orden: de la más precisa a la de repliegue
    for (let i = 0; i < plan.consultas.length; i++) {
      const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
      url.searchParams.set("address", plan.consultas[i]);
      url.searchParams.set("key", apiKey);
      url.searchParams.set("language", "es");
      if (plan.componentes) url.searchParams.set("components", plan.componentes);

      let data: any;
      try {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        data = await r.json();
      } catch (e: any) {
        console.error("[Connect] geocodificación:", e?.message);
        return err(res, 502, "geocoder_error", "El geocodificador no responde ahora mismo");
      }
      if (data.status === "ZERO_RESULTS") continue;
      if (data.status !== "OK" || !data.results?.[0]) {
        // Sin `error_message`: Google repite en él la dirección consultada, que
        // es la ubicación del cliente, y acabaría en los registros del servidor.
        console.error(`[Connect] geocodificación: ${data.status}`);
        return err(res, 502, "geocoder_error", `El geocodificador devolvió ${data.status}`);
      }

      const r0 = data.results[0];
      const avisos = [...plan.avisos];
      // Un repliegue ya no es lo que pidió el operador: hay que decírselo
      if (i > 0) avisos.unshift(`No se encontró "${plan.consultas[0]}"; se muestra "${r0.formatted_address}".`);
      const precision = r0.geometry?.location_type === "ROOFTOP" ? "exacta"
        : r0.geometry?.location_type === "RANGE_INTERPOLATED" ? "interpolada"
        : "aproximada";
      if (precision === "aproximada" && plan.tipo === "punto_kilometrico") {
        avisos.push("Google no ha situado el kilómetro exacto: el punto es orientativo.");
      }
      return responder(
        { lat: r0.geometry.location.lat, lng: r0.geometry.location.lng },
        r0.formatted_address ?? plan.etiqueta,
        precision,
        avisos,
      );
    }

    return err(res, 404, "not_found", `No se ha encontrado "${consulta}"`);
  });

  // ── Talleres de la red ────────────────────────────────────

  router.get("/workshops", ...requireConnectRole("analyst"), async (_req, res) => {
    const r = await db.query(
      `SELECT w.*, pc.name AS "providerName", b.name AS "branchName"
         FROM connect_workshops w
         LEFT JOIN connect_provider_companies pc ON pc.id = w."providerCompanyId"
         LEFT JOIN connect_branches b ON b.id = w."branchId"
        ORDER BY w.name`,
    );
    res.json({ data: r.rows });
  });

  /**
   * Propuestas de alta leídas de una captura de WhatsApp, ya en el formato de
   * `connect_workshops` y con los posibles duplicados marcados. No crea nada:
   * el alta la sigue confirmando el operador campo a campo.
   */
  router.get("/whatsapp-capture/:id/workshops", ...requireConnectRole("operator"), async (req, res) => {
    if (await esCapturaAssistV2(req.params.id)) return err(res, 404, "not_found", "Sesión no encontrada"); // C3a: captura de Assist v2, no de Central
    const r = await db.query(
      `SELECT ai_suggestions, ai_status, ai_error FROM whatsapp_capture_sessions WHERE id = $1`,
      [Number(req.params.id)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Sesión no encontrada");

    let bruto = r.rows[0].ai_suggestions;
    if (typeof bruto === "string") { try { bruto = JSON.parse(bruto); } catch { bruto = null; } }
    if (!bruto) {
      return res.json({
        data: [], avisos: [], resumen: null,
        aiStatus: r.rows[0].ai_status, aiError: r.rows[0].ai_error,
      });
    }

    const existentes = await db.query(
      `SELECT id, name, phone, address, latitude, longitude FROM connect_workshops`,
    );
    const data = (Array.isArray(bruto.talleres) ? bruto.talleres : []).map((t: any) => {
      const campos = normalizarPropuesta(t);
      return {
        campos,
        duplicados: buscarDuplicados(campos, existentes.rows),
        datosDetectados: Array.isArray(t.datosDetectados) ? t.datosDetectados : [],
        confidence: ["high", "medium", "low"].includes(t.confidence) ? t.confidence : null,
      };
    });

    res.json({
      data,
      avisos: Array.isArray(bruto.avisos) ? bruto.avisos : [],
      resumen: typeof bruto.resumen === "string" ? bruto.resumen : null,
      aiStatus: r.rows[0].ai_status,
      aiError: r.rows[0].ai_error,
    });
  });

  router.post("/workshops", ...requireConnectRole("cc_admin"), async (req, res) => {
    const b = req.body ?? {};
    if (!b.name?.trim() || typeof b.latitude !== "number" || typeof b.longitude !== "number") {
      return err(res, 422, "validation_failed", "name, latitude y longitude son obligatorios");
    }
    const now = Date.now();
    const r = await db.query(
      `INSERT INTO connect_workshops
         ("coreWorkshopId", "providerCompanyId", "branchId", name, phone, latitude, longitude, "radiusKm", services, "integrationType",
          address, "postalCode", city, province, email, "commercialNetwork", "openingHours", notes,
          "createdAtMs", "updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$19) RETURNING *`,
      [
        b.coreWorkshopId ?? null, b.providerCompanyId ?? null, b.branchId ?? null,
        b.name.trim(), b.phone ?? null, b.latitude, b.longitude, Number(b.radiusKm) || 60,
        JSON.stringify(Array.isArray(b.services) && b.services.length ? b.services : []),
        WORKSHOP_INTEGRATION_TYPES.includes(b.integrationType) ? b.integrationType : "assist",
        b.address ?? null, b.postalCode ?? null, b.city ?? null, b.province ?? null,
        b.email ?? null, b.commercialNetwork ?? null, b.openingHours ?? null, b.notes ?? null,
        now,
      ],
    );
    // Los talleres Lite necesitan un código corto para el login de la APK
    if (r.rows[0].integrationType === "lite") {
      await db.query(`UPDATE connect_workshops SET "liteCode" = $1 WHERE id = $2 AND "liteCode" IS NULL`,
        [await generateLiteCode(r.rows[0].name), r.rows[0].id]);
    }
    await auditConnect({ req, action: "workshop.created", resourceType: "workshop", resourceId: r.rows[0].id });
    res.status(201).json(r.rows[0]);
  });

  // Actualizar taller (posición GPS desde el mapa, radio, teléfono…)
  router.patch("/workshops/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const b = req.body ?? {};
    if ((b.latitude != null && typeof b.latitude !== "number") || (b.longitude != null && typeof b.longitude !== "number")) {
      return err(res, 422, "validation_failed", "latitude y longitude deben ser numéricos");
    }
    const u = req.connectUser!;
    const now = Date.now();
    const r = await db.query(
      `UPDATE connect_workshops SET
         name = COALESCE($1, name), phone = COALESCE($2, phone),
         latitude = COALESCE($3, latitude), longitude = COALESCE($4, longitude),
         "radiusKm" = COALESCE($5, "radiusKm"),
         "integrationType" = COALESCE($6, "integrationType"),
         "networkParticipation" = COALESCE($7, "networkParticipation"),
         "networkChangedBy" = CASE WHEN $7 IS NOT NULL THEN $8 ELSE "networkChangedBy" END,
         "networkChangedAtMs" = CASE WHEN $7 IS NOT NULL THEN $9 ELSE "networkChangedAtMs" END,
         "liteSettings" = COALESCE($11, "liteSettings"),
         features = COALESCE($12, features),
         "coreWorkshopId" = COALESCE($13, "coreWorkshopId"),
         address = COALESCE($14, address),
         "postalCode" = COALESCE($15, "postalCode"),
         city = COALESCE($16, city),
         province = COALESCE($17, province),
         email = COALESCE($18, email),
         "commercialNetwork" = COALESCE($19, "commercialNetwork"),
         "openingHours" = COALESCE($20, "openingHours"),
         notes = COALESCE($21, notes),
         -- Lo que el taller sabe hacer: decide si se le puede mandar el vehiculo
         services = COALESCE($22, services),
         -- Ficha ampliada. Los campos nuevos van AL FINAL: la lista es
         -- posicional y renumerarla desplazaria los datos sin dar error.
         country = COALESCE($23, country),
         "emergencyPhone" = COALESCE($24, "emergencyPhone"),
         "assistanceEmail" = COALESCE($25, "assistanceEmail"),
         "adminEmail" = COALESCE($26, "adminEmail"),
         "billingEmail" = COALESCE($27, "billingEmail"),
         "deliveryNoteEmail" = COALESCE($28, "deliveryNoteEmail"),
         "open24h" = COALESCE($29, "open24h"),
         active = COALESCE($30, active),
         "coverageProvinces" = COALESCE($31, "coverageProvinces"),
         "coveragePostalCodes" = COALESCE($32, "coveragePostalCodes"),
         "vehicleTypes" = COALESCE($33, "vehicleTypes"),
         "avgResponseMinutes" = COALESCE($34, "avgResponseMinutes"),
         "authorizationLimit" = COALESCE($35, "authorizationLimit"),
         "updatedAtMs" = $9
       WHERE id = $10 RETURNING *`,
      [b.name ?? null, b.phone ?? null, b.latitude ?? null, b.longitude ?? null,
       b.radiusKm != null ? Number(b.radiusKm) : null,
       WORKSHOP_INTEGRATION_TYPES.includes(b.integrationType) ? b.integrationType : null,
       typeof b.networkParticipation === "boolean" ? b.networkParticipation : null,
       u.name, now, Number(req.params.id),
       b.liteSettings ? JSON.stringify(b.liteSettings) : null,
       b.features ? JSON.stringify(b.features) : null,
       b.coreWorkshopId != null ? String(b.coreWorkshopId) : null,
       b.address ?? null, b.postalCode ?? null, b.city ?? null, b.province ?? null,
       b.email ?? null, b.commercialNetwork ?? null, b.openingHours ?? null, b.notes ?? null,
       // Llega ya como texto JSON desde el panel; una lista tambien vale
       b.services == null ? null : (typeof b.services === "string" ? b.services : JSON.stringify(b.services)),
       b.country ?? null, b.emergencyPhone ?? null, b.assistanceEmail ?? null,
       b.adminEmail ?? null, b.billingEmail ?? null, b.deliveryNoteEmail ?? null,
       typeof b.open24h === "boolean" ? b.open24h : null,
       typeof b.active === "boolean" ? b.active : null,
       listaJson(b.coverageProvinces), listaJson(b.coveragePostalCodes), listaJson(b.vehicleTypes),
       b.avgResponseMinutes != null && b.avgResponseMinutes !== "" ? Number(b.avgResponseMinutes) : null,
       b.authorizationLimit != null && b.authorizationLimit !== "" ? Number(b.authorizationLimit) : null],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Taller no encontrado");
    // Cambiar a Lite (o volver) no toca datos: solo el producto habilitado
    if (r.rows[0].integrationType === "lite" && !r.rows[0].liteCode) {
      const code = await generateLiteCode(r.rows[0].name);
      await db.query(`UPDATE connect_workshops SET "liteCode" = $1 WHERE id = $2`, [code, r.rows[0].id]);
      r.rows[0].liteCode = code;
    }
    if (b.integrationType) {
      await auditConnect({
        req, action: "workshop.tier_changed", resourceType: "workshop", resourceId: Number(req.params.id),
        detail: { integrationType: r.rows[0].integrationType, tier: WORKSHOP_TIER[r.rows[0].integrationType] },
      });
    }
    if (typeof b.networkParticipation === "boolean") {
      await auditConnect({
        req, action: b.networkParticipation ? "workshop.network_enabled" : "workshop.network_disabled",
        resourceType: "workshop", resourceId: Number(req.params.id),
      });
    }
    await auditConnect({ req, action: "workshop.updated", resourceType: "workshop", resourceId: Number(req.params.id), detail: b });
    res.json(r.rows[0]);
  });

  // ── Mobilink Assist Lite: operarios, dispositivos y seguimiento ──────────

  /** Operarios del taller Lite (equivalente a los técnicos de un taller FULL). */
  router.get("/workshops/:id/lite-users", ...requireConnectRole("analyst"), async (req, res) => {
    const r = await db.query(
      `SELECT u.id, u.name, u.username, u.email, u.phone, u.role, u.active, u."lastLoginAtMs", u."createdAtMs",
              (SELECT COUNT(*) FROM connect_lite_devices d WHERE d."userId" = u.id AND d."revokedAtMs" IS NULL) AS "devices"
         FROM connect_lite_users u WHERE u."workshopId" = $1 ORDER BY u.name`,
      [Number(req.params.id)],
    );
    res.json({ data: r.rows });
  });

  router.post("/workshops/:id/lite-users", ...requireConnectRole("cc_admin"), async (req, res) => {
    const workshopId = Number(req.params.id);
    const b = req.body ?? {};
    const name = String(b.name || "").trim();
    const username = String(b.username || "").trim().toLowerCase();
    const pin = String(b.pin || "").trim();
    if (!name || !username) return err(res, 422, "validation_failed", "name y username son obligatorios");
    if (!/^\d{4,8}$/.test(pin)) return err(res, 422, "validation_failed", "El PIN debe tener entre 4 y 8 dígitos");

    const w = await db.query(`SELECT id, "integrationType", "liteCode" FROM connect_workshops WHERE id = $1`, [workshopId]);
    if (!w.rows[0]) return err(res, 404, "not_found", "Taller no encontrado");
    if (w.rows[0].integrationType !== "lite") {
      return err(res, 409, "not_lite", "El taller no tiene Mobilink Assist Lite habilitado");
    }
    const salt = newPinSalt();
    const now = Date.now();
    try {
      const r = await db.query(
        `INSERT INTO connect_lite_users
           (uuid, "workshopId", "providerCompanyId", name, username, email, phone, "pinHash", "pinSalt", role, "createdAtMs", "updatedAtMs")
         SELECT $1, $2, w."providerCompanyId", $3, $4, $5, $6, $7, $8, $9, $10, $10
           FROM connect_workshops w WHERE w.id = $2
         RETURNING id, name, username, role, active, "createdAtMs"`,
        [
          crypto.randomUUID(), workshopId, name, username, b.email ?? null, b.phone ?? null,
          hashPin(pin, salt), salt, b.role === "workshop_admin" ? "workshop_admin" : "operator", now,
        ],
      );
      await auditConnect({ req, action: "lite.user_created", resourceType: "lite_user", resourceId: r.rows[0].id, detail: { workshopId, username } });
      res.status(201).json({ ...r.rows[0], workshopCode: w.rows[0].liteCode });
    } catch (e: any) {
      if (String(e?.message).includes("duplicate")) {
        return err(res, 409, "duplicate", "Ya existe un usuario con ese nombre de acceso en el taller");
      }
      throw e;
    }
  });

  router.patch("/lite-users/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const id = Number(req.params.id);
    const b = req.body ?? {};
    const pin = b.pin != null ? String(b.pin).trim() : null;
    if (pin != null && !/^\d{4,8}$/.test(pin)) {
      return err(res, 422, "validation_failed", "El PIN debe tener entre 4 y 8 dígitos");
    }
    const salt = pin != null ? newPinSalt() : null;
    const r = await db.query(
      `UPDATE connect_lite_users SET
         name = COALESCE($1, name), role = COALESCE($2, role), active = COALESCE($3, active),
         email = COALESCE($4, email), phone = COALESCE($5, phone),
         "pinHash" = COALESCE($6, "pinHash"), "pinSalt" = COALESCE($7, "pinSalt"),
         "updatedAtMs" = $8
       WHERE id = $9 RETURNING id, name, username, role, active`,
      [
        b.name ?? null,
        b.role === "workshop_admin" || b.role === "operator" ? b.role : null,
        typeof b.active === "boolean" ? b.active : null,
        b.email ?? null, b.phone ?? null,
        pin != null && salt ? hashPin(pin, salt) : null, salt, Date.now(), id,
      ],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Usuario no encontrado");
    // Desactivar o cambiar el PIN cierra las sesiones abiertas
    if (b.active === false || pin != null) {
      await db.query(`UPDATE connect_lite_devices SET "revokedAtMs" = $1 WHERE "userId" = $2 AND "revokedAtMs" IS NULL`,
        [Date.now(), id]);
    }
    await auditConnect({
      req, action: pin != null ? "lite.user_pin_reset" : "lite.user_updated",
      resourceType: "lite_user", resourceId: id, detail: { active: b.active, role: b.role },
    });
    res.json(r.rows[0]);
  });

  router.get("/workshops/:id/lite-devices", ...requireConnectRole("analyst"), async (req, res) => {
    const r = await db.query(
      `SELECT d.id, d."deviceId", d.platform, d."osVersion", d."appVersion",
              d."gpsPermission", d."cameraPermission", d."notifPermission",
              d."fcmToken" IS NOT NULL AS "pushEnabled", d."lastSeenAtMs", d."revokedAtMs", d."createdAtMs",
              u.name AS "userName", u.id AS "userId"
         FROM connect_lite_devices d JOIN connect_lite_users u ON u.id = d."userId"
        WHERE d."workshopId" = $1 ORDER BY d."lastSeenAtMs" DESC NULLS LAST LIMIT 100`,
      [Number(req.params.id)],
    );
    res.json({ data: r.rows });
  });

  router.post("/lite-devices/:id/revoke", ...requireConnectRole("cc_admin"), async (req, res) => {
    const r = await db.query(
      `UPDATE connect_lite_devices SET "revokedAtMs" = $1, "fcmToken" = NULL
        WHERE id = $2 AND "revokedAtMs" IS NULL RETURNING id`,
      [Date.now(), Number(req.params.id)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Dispositivo no encontrado o ya revocado");
    await auditConnect({ req, action: "lite.device_revoked", resourceType: "lite_device", resourceId: Number(req.params.id) });
    res.json({ ok: true });
  });

  /**
   * Salud de la red Lite: lo que el encargo pide vigilar y hasta ahora no se
   * medía. La mitad sale de los contadores del proceso (última hora) y la otra
   * mitad de la base, que es donde vive el estado de los dispositivos.
   */
  router.get("/lite/health", ...requireConnectRole("analyst"), async (_req, res) => {
    const now = Date.now();
    const metricas = liteMetrics.snapshot(now);

    const versiones = await db.query(
      `SELECT COALESCE(d."appVersion", 'desconocida') AS version,
              COUNT(*)::int AS dispositivos,
              MAX(d."lastSeenAtMs") AS "ultimoUsoMs"
         FROM connect_lite_devices d
         JOIN connect_lite_users u ON u.id = d."userId"
        WHERE d."revokedAtMs" IS NULL AND u.active
          AND d."lastSeenAtMs" > $1
        GROUP BY 1 ORDER BY 2 DESC`,
      [now - 30 * 24 * 3600_000],
    );

    // Cola atascada: la APK dice que le quedan cosas por subir y su último
    // parte ya no es reciente, o arrastra evidencias que ha dado por fallidas.
    const colas = await db.query(
      `SELECT d.id, d."deviceId", d."appVersion", d."queuePending", d."queueFailed",
              d."queueOldestAtMs", d."queueReportedAtMs", d."lastSeenAtMs",
              u.name AS "userName", w.id AS "workshopId", w.name AS "workshopName"
         FROM connect_lite_devices d
         JOIN connect_lite_users u ON u.id = d."userId"
         JOIN connect_workshops w ON w.id = d."workshopId"
        WHERE d."revokedAtMs" IS NULL
          AND (COALESCE(d."queueFailed", 0) > 0
               OR (COALESCE(d."queuePending", 0) > 0 AND d."queueOldestAtMs" < $1))
        ORDER BY COALESCE(d."queueFailed", 0) DESC, d."queueOldestAtMs" LIMIT 50`,
      [now - 30 * 60_000],
    );

    // Dispositivos activos sin token push: no recibirán ningún aviso, por muy
    // bien que funcione el envío.
    const sinPush = await db.query(
      `SELECT COUNT(*)::int AS total
         FROM connect_lite_devices d JOIN connect_lite_users u ON u.id = d."userId"
        WHERE d."revokedAtMs" IS NULL AND u.active AND d."fcmToken" IS NULL
          AND d."lastSeenAtMs" > $1`,
      [now - 7 * 24 * 3600_000],
    );

    // Servicios en curso cuyo seguimiento se ha quedado mudo.
    const seguimientoMudo = await db.query(
      `SELECT ca.id, ca."expedientNumber", ca.status, ca."liteUserName",
              w.id AS "workshopId", w.name AS "workshopName", ca."operatorLocationAtMs"
         FROM connect_assistances ca
         JOIN connect_workshops w ON w.id = ca."workshopId"
        WHERE w."integrationType" = 'lite'
          AND ca.status IN ('en_route','in_progress','returning_to_workshop')
          AND (ca."operatorLocationAtMs" IS NULL OR ca."operatorLocationAtMs" < $1)
        ORDER BY ca."updatedAtMs" DESC LIMIT 50`,
      [now - 15 * 60_000],
    );

    res.json({
      generadoEnMs: now,
      metricas,
      versiones: versiones.rows,
      colasAtascadas: colas.rows,
      dispositivosSinPush: sinPush.rows[0]?.total ?? 0,
      seguimientoMudo: seguimientoMudo.rows,
    });
  });

  /** Todo lo que el taller ha reportado: rastro GPS, evidencias, firma y KPIs. */
  router.get("/assistances/:id/lite", ...requireConnectRole("analyst"), deMiCentro, async (req, res) => {
    const id = Number(req.params.id);
    const a = await db.query(
      `SELECT ca.id, ca.status, ca."liteUserId", ca."liteUserName", ca."resultCode", ca."resolutionNotes",
              ca."odometerKm", ca."workedMinutes", ca."operatorLat", ca."operatorLng",
              ca."operatorAccuracyM", ca."operatorSpeedKmh", ca."operatorLocationAtMs",
              ca.latitude, ca.longitude, w.name AS "workshopName", w."integrationType",
              w.latitude AS "workshopLat", w.longitude AS "workshopLng"
         FROM connect_assistances ca
         LEFT JOIN connect_workshops w ON w.id = ca."workshopId"
        WHERE ca.id = $1`,
      [id],
    );
    if (!a.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");

    const [track, files, signature, device] = await Promise.all([
      db.query(
        `SELECT lat, lng, "accuracyM", "speedKmh", "headingDeg", status, "deviceTsMs"
           FROM connect_assistance_tracks WHERE "assistanceId" = $1 ORDER BY "deviceTsMs" LIMIT 2000`,
        [id],
      ),
      // Fotos de la APK Lite y del técnico de Mobilink Assist, unificadas
      evidenciasDeAsistencia(id),
      firmaDeAsistencia(id),
      db.query(
        `SELECT d."lastSeenAtMs", d.platform, d."appVersion", d."gpsPermission", d."notifPermission",
                d."fcmToken" IS NOT NULL AS "pushEnabled"
           FROM connect_lite_devices d
          WHERE d."userId" = (SELECT "liteUserId" FROM connect_assistances WHERE id = $1)
            AND d."revokedAtMs" IS NULL
          ORDER BY d."lastSeenAtMs" DESC NULLS LAST LIMIT 1`,
        [id],
      ),
    ]);

    const lastAtMs = a.rows[0].operatorLocationAtMs ? Number(a.rows[0].operatorLocationAtMs) : null;
    res.json({
      assistance: a.rows[0],
      tier: WORKSHOP_TIER[a.rows[0].integrationType] ?? null,
      track: track.rows.map((p: any) => ({ ...p, deviceTsMs: Number(p.deviceTsMs) })),
      files,
      signature,
      device: device.rows[0] ?? null,
      kpis: await assistanceKpis(id),
      // "Ubicación desactualizada" es información operativa, no un color
      locationStale: lastAtMs ? Date.now() - lastAtMs > 5 * 60_000 : null,
      lastLocationAtMs: lastAtMs,
    });
  });

  /** KPIs agregados del taller (sirven igual para FULL, LITE y EXTERNAL). */
  router.get("/workshops/:id/kpis", ...requireConnectRole("analyst"), async (req, res) => {
    const workshopId = Number(req.params.id);
    const days = Math.min(Number(req.query.days) || 30, 365);
    const since = Date.now() - days * 24 * 3600_000;

    const rows = await db.query(
      `SELECT ca.id, ca.status, ca."acceptedAtMs", ca."slaDeadlineAtMs", ca."resultCode"
         FROM connect_assistances ca
        WHERE ca."workshopId" = $1 AND ca."createdAtMs" > $2`,
      [workshopId, since],
    );
    const ids = rows.rows.map((r: any) => r.id);
    const history = ids.length
      ? (await db.query(
          `SELECT "assistanceId", "toStatus", "occurredAtMs" FROM connect_status_history
            WHERE "assistanceId" = ANY($1::int[]) ORDER BY id`,
          [ids],
        )).rows
      : [];
    const corrections = ids.length
      ? (await db.query(
          `SELECT "resourceId", COUNT(*)::int AS n FROM connect_audit_logs
            WHERE action = 'assistance.manual_status' AND "resourceId" = ANY($1::text[])
            GROUP BY "resourceId"`,
          [ids.map(String)],
        )).rows
      : [];
    const rejections = await db.query(
      `SELECT COUNT(*)::int AS n FROM connect_rejections WHERE "workshopId" = $1 AND "createdAtMs" > $2`,
      [workshopId, since],
    );
    const offers = await db.query(
      `SELECT COUNT(*)::int AS n FROM connect_assignments WHERE "workshopId" = $1 AND "createdAtMs" > $2`,
      [workshopId, since],
    );

    const byAssistance = new Map<number, { toStatus: string; occurredAtMs: number }[]>();
    for (const h of history) {
      const list = byAssistance.get(h.assistanceId) ?? [];
      list.push({ toStatus: h.toStatus, occurredAtMs: Number(h.occurredAtMs) });
      byAssistance.set(h.assistanceId, list);
    }
    const correctionsById = new Map(corrections.map((c: any) => [Number(c.resourceId), c.n]));

    const per = rows.rows.map((r: any) => {
      const hist = byAssistance.get(r.id) ?? [];
      return {
        id: r.id,
        status: r.status,
        kpis: computeLiteKpis(hist, {
          acceptedAtMs: r.acceptedAtMs ? Number(r.acceptedAtMs) : null,
          slaDeadlineAtMs: r.slaDeadlineAtMs ? Number(r.slaDeadlineAtMs) : null,
        }),
        statusQuality: statusQualityScore(hist, correctionsById.get(r.id) ?? 0),
      };
    });

    const avg = (pick: (x: typeof per[number]) => number | null | undefined) => {
      const values = per.map(pick).filter((v): v is number => typeof v === "number");
      return values.length ? Math.round(values.reduce((s, v) => s + v, 0) / values.length) : null;
    };
    const finished = per.filter((p) => ["finished", "at_workshop"].includes(p.status)).length;
    const slaValues = per.map((p) => p.kpis.slaMet).filter((v): v is boolean => typeof v === "boolean");

    res.json({
      days,
      services: per.length,
      finished,
      unresolved: rows.rows.filter((r: any) => r.resultCode === "not_repaired" || r.resultCode === "customer_absent").length,
      offers: offers.rows[0].n,
      rejections: rejections.rows[0].n,
      rejectionRate: offers.rows[0].n ? Math.round((rejections.rows[0].n / offers.rows[0].n) * 100) : null,
      acceptanceRate: offers.rows[0].n ? Math.round(((offers.rows[0].n - rejections.rows[0].n) / offers.rows[0].n) * 100) : null,
      slaCompliance: slaValues.length ? Math.round((slaValues.filter(Boolean).length / slaValues.length) * 100) : null,
      avgAcceptMin: avg((p) => p.kpis.acceptMin),
      avgTravelMin: avg((p) => p.kpis.travelMin),
      avgAssignToArrivalMin: avg((p) => p.kpis.assignToArrivalMin),
      avgWorkMin: avg((p) => p.kpis.workMin),
      avgTotalMin: avg((p) => p.kpis.totalMin),
      avgReturnMin: avg((p) => p.kpis.returnMin),
      avgStatusQuality: avg((p) => p.statusQuality),
    });
  });

  // Estados manuales para asistencias en talleres externos (sin Mobilink Assist)
  router.post("/assistances/:id/manual-status", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const u = req.connectUser!;
    const id = Number(req.params.id);
    const target = String(req.body?.status || "");
    const allowed = Object.keys(LITE_STATUS_LABELS);
    if (!allowed.includes(target)) return err(res, 422, "validation_failed", `Estado no permitido. Permitidos: ${allowed.join(", ")}`);
    const a = await db.query(
      `SELECT ca."coreAssistanceId", w."integrationType" FROM connect_assistances ca
        LEFT JOIN connect_workshops w ON w.id = ca."workshopId" WHERE ca.id = $1`,
      [id],
    );
    if (!a.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");
    if (a.rows[0].coreAssistanceId != null && a.rows[0].integrationType !== "external") {
      return err(res, 409, "not_manual", "Esta asistencia está integrada con Mobilink Assist: los estados se sincronizan solos");
    }
    try {
      const tier = WORKSHOP_TIER[a.rows[0].integrationType] ?? "EXTERNAL";
      await transition(id, target as any, "user", `Corrección manual desde Central (taller ${tier}) por ${u.name}`);
      await auditConnect({ req, action: "assistance.manual_status", resourceType: "assistance", resourceId: id, detail: { target } });
      const r = await db.query(`SELECT * FROM connect_assistances WHERE id = $1`, [id]);
      res.json(r.rows[0]);
    } catch (e: any) {
      if (e instanceof InvalidTransitionError) return err(res, 409, "invalid_state_transition", e.message);
      throw e;
    }
  });

  /**
   * Extracción por IA para el alta de asistencias: se pega la conversación de
   * WhatsApp (o un correo) y se adjuntan capturas o fotos, y devuelve los
   * campos del formulario. Mismo servicio que usa Mobilink Assist, con las
   * claves de Central Pro.
   */
  router.post("/ai-extract", ...requireConnectRole("operator"), async (req, res) => {
    const text = String(req.body?.text ?? "").trim();
    const images: string[] = Array.isArray(req.body?.images)
      ? req.body.images.filter((u: any) => typeof u === "string" && u.startsWith("data:image")).slice(0, 6)
      : [];
    if (!text && images.length === 0) {
      return err(res, 422, "validation_failed", "Pega el texto o añade al menos una imagen");
    }
    if (!hasAi()) return err(res, 503, "ai_unavailable", "La extracción por IA no está configurada (OPENAI_API_KEY)");

    const tipos = await db.query(`SELECT code, name FROM connect_service_types WHERE active ORDER BY id`);
    const vehiculos = await db.query(`SELECT code, name FROM connect_vehicle_types WHERE active ORDER BY id`);

    const system = `Eres un operador de una central de asistencia en carretera. A partir del texto y de las imágenes (capturas de WhatsApp, fotos de documentos, tarjetas, hojas de ruta) extrae los datos para dar de alta una asistencia.

${AI_IMAGE_RULES}

Responde SOLO con un objeto JSON, sin markdown, y omite las claves que no conozcas (no inventes ni rellenes con cadenas vacías). Normaliza los teléfonos españoles a 9 dígitos y las matrículas sin espacios ni guiones. Claves posibles:
{
  "expedientNumber": string, "externalReference": string, "clientName": string,
  "serviceType": string (uno de: ${tipos.rows.map((t: any) => t.code).join(", ") || "other"}),
  "priority": "normal"|"urgente", "slaMinutes": number,
  "customerName": string, "customerPhone": string,
  "requesterName": string, "requesterPhone": string, "requesterEmail": string,
  "address": string, "latitude": number, "longitude": number,
  "road": string, "km": string, "direction": string, "placeRef": string,
  "vehicleType": string (uno de: ${vehiculos.rows.map((v: any) => v.code).join(", ") || "car"}),
  "make": string, "model": string, "plate": string, "vin": string, "fuel": string,
  "weight": string, "cargo": string, "trailer": boolean, "dangerous": boolean,
  "description": string (qué ha ocurrido y qué servicio se pide),
  "diagnosis": string, "notes": string,
  "datosDetectados": [{ "campo": string, "valor": string }],
  "confidence": "high"|"medium"|"low"
}

"datosDetectados" recoge lo relevante que hayas leído y no encaje arriba (póliza, aseguradora, albarán, DNI, nº de expediente del cliente…); se volcará en las observaciones. Si no hay nada, lista vacía.`;

    const data = await extractJson({ system, text, images, maxTokens: 900 });
    await auditConnect({
      req, action: "assistance.ai_extract", resourceType: "assistance",
      detail: { campos: Object.keys(data).length, imagenes: images.length, conTexto: !!text },
    });
    res.json({ data });
  });

  // ── Back office de la asistencia ─────────────────────────────────────────

  /**
   * Datos de back office. Si la asistencia está en un taller con Mobilink
   * Assist, son LOS MISMOS que ve y edita el back office de Assist.
   */
  router.get("/assistances/:id/backoffice", ...requireConnectRole("analyst"), deMiCentro, async (req, res) => {
    const r = await leerBackoffice(Number(req.params.id));
    if (!r) return err(res, 404, "not_found", "Asistencia no encontrada");
    res.json({ data: r.data, origen: r.origen });
  });

  router.put("/assistances/:id/backoffice", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const id = Number(req.params.id);
    const data = await guardarBackoffice(id, req.body ?? {});
    await auditConnect({
      req, action: "assistance.backoffice_saved", resourceType: "assistance", resourceId: id,
      detail: { campos: Object.keys(req.body ?? {}).length },
    });
    res.json({ data });
  });

  /** Extracción por IA con los campos del back office (texto y/o capturas). */
  router.post("/assistances/:id/backoffice/ai-extract", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const text = String(req.body?.text ?? "").trim();
    const images: string[] = Array.isArray(req.body?.images)
      ? req.body.images.filter((u: any) => typeof u === "string" && u.startsWith("data:image")).slice(0, 6)
      : [];
    if (!text && images.length === 0) {
      return err(res, 422, "validation_failed", "Pega el texto o añade al menos una imagen");
    }
    if (!hasAi()) return err(res, 503, "ai_unavailable", "La extracción por IA no está configurada (OPENAI_API_KEY)");

    const data = await extractJson({ system: AI_BACKOFFICE_PROMPT, text, images, maxTokens: 900 });
    await auditConnect({
      req, action: "assistance.backoffice_ai_extract", resourceType: "assistance",
      resourceId: Number(req.params.id), detail: { campos: Object.keys(data).length },
    });
    res.json({ data });
  });

  // ── Informe de la asistencia ─────────────────────────────────────────────

  /** Informe PDF de la asistencia (se abre en el navegador). */
  router.get("/assistances/:id/report.pdf", ...requireConnectRole("analyst"), deMiCentro, async (req, res) => {
    const id = Number(req.params.id);
    try {
      /*
       * Aquí sí van los importes: la ruta va con rol de la central. El informe
       * que se archiva con URL pública se genera sin ellos, porque ese enlace
       * lo acaba viendo el taller y el precio de venta es el de la central.
       */
      const { buffer, assistance } = await buildConnectReportPdf(id, { incluirImportes: true });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `inline; filename="asistencia_${assistance.expedientNumber ?? id}.pdf"`,
      );
      res.send(buffer);
    } catch (e: any) {
      console.error("[Connect] informe:", e?.message);
      err(res, 500, "report_failed", "No se pudo generar el informe");
    }
  });

  /** Regenera el informe y lo archiva en la ficha. */
  router.post("/assistances/:id/report", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const id = Number(req.params.id);
    const url = await generarYGuardarInforme(id);
    if (!url) return err(res, 500, "report_failed", "No se pudo generar el informe");
    await auditConnect({ req, action: "assistance.report_generated", resourceType: "assistance", resourceId: id });
    res.json({ url });
  });

  // ── Colas operativas (ventanas a pantalla completa) ──────────────────────

  /**
   * Todas las asistencias en juego con la información completa: quién la
   * atiende, con qué furgoneta, tiempos de cada estado y contacto, más la cola
   * que le corresponde. Ordenadas cronológicamente (la más antigua primero: es
   * la que más espera lleva).
   *
   * Una sola consulta sirve las cinco pestañas, resumen incluido: filtrar por
   * cola en el servidor obligaría a repetirla al cambiar de pestaña.
   */
  router.get("/assistances/queues", ...requireConnectRole("operator"), async (req, res) => {
    const now = Date.now();
    const r = await db.query(
      `SELECT ca.id, ca.uuid, ca.status, ca.priority, ca."serviceType", ca.address,
              ca."customerName", ca."customerPhone", ca."expedientNumber", ca."externalReference",
              ca."clientName", ca.description, ca.latitude, ca.longitude, ca.origin,
              ca."slaMinutes", ca."slaDeadlineAtMs", ca."createdAtMs", ca."updatedAtMs",
              ca."assignedTechName", ca."assignedVehicleName", ca."assignedVehiclePlate",
              ca."liteUserName", ca.vehicle, ca."locationDetails", ca."reportUrl",
              ca."operatorLat", ca."operatorLng", ca."operatorLocationAtMs",
              w.name AS "workshopName", w.phone AS "workshopPhone", w."integrationType",
              pc.name AS "providerName", cl.name AS "clientDisplayName", p.name AS "partnerName",
              ra."assignedTechName" AS "coreTech", ra."assignedVehicleName" AS "coreVehicle",
              ra.status AS "coreStatus",
              -- Evidencias de los dos orígenes: APK Lite/WhatsApp y core Assist
              ((SELECT COUNT(*)::int FROM connect_assistance_files f
                 WHERE f."assistanceId" = ca.id AND f."deletedAtMs" IS NULL AND f.category <> 'report')
               + COALESCE((SELECT COUNT(*)::int FROM roadside_assistance_files rf
                            WHERE rf."assistanceId" = ca."coreAssistanceId" AND rf.kind <> 'firma'), 0)) AS "files",
              (SELECT json_agg(json_build_object('toStatus', h."toStatus", 'occurredAtMs', h."occurredAtMs")
                        ORDER BY h.id)
                 FROM connect_status_history h WHERE h."assistanceId" = ca.id) AS timeline,
              asg."acceptDeadlineMs"
         FROM connect_assistances ca
         LEFT JOIN connect_workshops w ON w.id = ca."workshopId"
         LEFT JOIN connect_provider_companies pc ON pc.id = w."providerCompanyId"
         LEFT JOIN connect_clients cl ON cl.id = ca."clientId"
         LEFT JOIN connect_partners p ON p.id = ca."partnerId"
         LEFT JOIN roadside_assistances ra ON ra.id = ca."coreAssistanceId"
         LEFT JOIN LATERAL (
           SELECT "acceptDeadlineMs" FROM connect_assignments
            WHERE "assistanceId" = ca.id AND status = 'sent' ORDER BY id DESC LIMIT 1
         ) asg ON true
        WHERE ca.status <> ALL ($1::text[])
          -- Solo las de la central de quien pregunta; el superadministrador
          -- (centroDe = null) ve todas, como hasta ahora. Igual que /control-center.
          AND ($2::int IS NULL OR ca."controlCenterId" = $2)
        ORDER BY ca."createdAtMs" ASC`,
      [ESTADOS_CERRADOS, centroDe(req)],
    );
    const data = r.rows.map((a: any) => ({ ...a, ...clasificarCola(a, now) }));
    res.json({ data, generatedAtMs: now });
  });

  // ── Captura de WhatsApp (mismo número de entrada que Mobilink Assist) ────

  /**
   * Sesión de captura activa y sus mensajes. La sesión puede ser de Central
   * Pro, de una asistencia del core o de un alta que aún no existe; se
   * devuelve siempre para que el operador vea si el número está ocupado.
   */
  router.get("/whatsapp-capture/active", ...requireConnectRole("operator"), async (_req, res) => {
    const session = await activeCaptureSession();
    if (!session) return res.json({ session: null });
    res.json({ session: { ...session, messages: await captureMessages(session.id) } });
  });

  router.get("/whatsapp-capture/:id", ...requireConnectRole("operator"), async (req, res) => {
    if (await esCapturaAssistV2(req.params.id)) return err(res, 404, "not_found", "Sesión no encontrada"); // C3a: captura de Assist v2, no de Central
    const r = await db.query(`SELECT * FROM whatsapp_capture_sessions WHERE id = $1`, [Number(req.params.id)]);
    if (!r.rows[0]) return err(res, 404, "not_found", "Sesión no encontrada");
    const session = normalizeCapture(r.rows[0]);
    res.json({ session: { ...session, messages: await captureMessages(session.id) } });
  });

  /**
   * Abre la captura. Sin `assistanceId` queda a la espera (alta nueva): los
   * WhatsApp entrantes se guardan y se vinculan al crear la asistencia.
   */
  router.post("/whatsapp-capture/start", ...requireConnectRole("operator"), async (req, res) => {
    const u = req.connectUser!;
    const assistanceId = req.body?.assistanceId != null ? Number(req.body.assistanceId) : null;
    // 'workshop' cambia el prompt del análisis: alta de taller, no incidencia.
    const purpose = req.body?.purpose === "workshop" ? "workshop" : "assistance";

    const activa = await activeCaptureSession();
    if (activa) {
      if (assistanceId != null && activa.connect_assistance_id === assistanceId) {
        return res.json({ session: { ...activa, messages: await captureMessages(activa.id) } });
      }
      return err(res, 409, "capture_busy",
        activa.job_id != null
          ? "Hay una captura activa en Mobilink Assist. Ciérrala antes de empezar otra."
          : "Ya hay una captura de WhatsApp activa. Ciérrala antes de empezar otra.");
    }
    if (assistanceId != null) {
      const a = await db.query(`SELECT id FROM connect_assistances WHERE id = $1`, [assistanceId]);
      if (!a.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");
    }

    const now = Date.now();
    const ins = await db.query(
      `INSERT INTO whatsapp_capture_sessions (job_id, connect_assistance_id, purpose, status, started_at, created_by)
       VALUES (NULL, $1, $4, 'ACTIVE', $2, $3) RETURNING *`,
      [assistanceId, now, u.name, purpose],
    );
    await auditConnect({
      req, action: "whatsapp.capture_started", resourceType: "assistance",
      resourceId: assistanceId ?? undefined, detail: { sessionId: ins.rows[0].id },
    });
    res.status(201).json({ session: { ...normalizeCapture(ins.rows[0]), messages: [] } });
  });

  /**
   * Cierra la captura, archiva las evidencias en la asistencia (si ya existe)
   * y lanza el análisis con IA.
   */
  router.post("/whatsapp-capture/:id/close", ...requireConnectRole("operator"), async (req, res) => {
    if (await esCapturaAssistV2(req.params.id)) return err(res, 404, "not_found", "Sesión no encontrada"); // C3a: captura de Assist v2, no de Central
    const id = Number(req.params.id);
    const r = await db.query(`SELECT * FROM whatsapp_capture_sessions WHERE id = $1`, [id]);
    if (!r.rows[0]) return err(res, 404, "not_found", "Sesión no encontrada");
    if (r.rows[0].status === "CLOSED") return err(res, 409, "already_closed", "La sesión ya está cerrada");

    const now = Date.now();
    await db.query(`UPDATE whatsapp_capture_sessions SET status = 'CLOSED', ended_at = $2 WHERE id = $1`, [id, now]);
    const assistanceId = r.rows[0].connect_assistance_id;
    if (assistanceId) await archivarCaptura(id, Number(assistanceId));

    // El análisis puede tardar unos segundos: no se bloquea la respuesta
    saveCaptureAnalysis(id)
      .then((s) => console.log(`[Connect] captura #${id} analizada (${Object.keys(s).length} campos)`))
      .catch((e) => console.error("[Connect] análisis de captura:", e?.message));

    await auditConnect({ req, action: "whatsapp.capture_closed", resourceType: "assistance", resourceId: assistanceId ?? undefined, detail: { sessionId: id } });
    const upd = await db.query(`SELECT * FROM whatsapp_capture_sessions WHERE id = $1`, [id]);
    res.json({ session: normalizeCapture(upd.rows[0]) });
  });

  /** Vincula una captura a la asistencia recién creada y archiva lo recibido. */
  router.post("/whatsapp-capture/:id/link", ...requireConnectRole("operator"), async (req, res) => {
    if (await esCapturaAssistV2(req.params.id)) return err(res, 404, "not_found", "Sesión no encontrada"); // C3a: captura de Assist v2, no de Central
    const id = Number(req.params.id);
    const assistanceId = Number(req.body?.assistanceId);
    const a = await db.query(`SELECT id FROM connect_assistances WHERE id = $1`, [assistanceId]);
    if (!a.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");

    await db.query(
      `UPDATE whatsapp_capture_sessions SET connect_assistance_id = $2 WHERE id = $1`,
      [id, assistanceId],
    );
    await archivarCaptura(id, assistanceId);
    await auditConnect({ req, action: "whatsapp.capture_linked", resourceType: "assistance", resourceId: assistanceId, detail: { sessionId: id } });
    res.json({ ok: true });
  });

  /** Análisis con IA a demanda (sin cerrar la sesión). */
  router.post("/whatsapp-capture/:id/analyze", ...requireConnectRole("operator"), async (req, res) => {
    if (await esCapturaAssistV2(req.params.id)) return err(res, 404, "not_found", "Sesión no encontrada"); // C3a: captura de Assist v2, no de Central
    const id = Number(req.params.id);
    const suggestions = await saveCaptureAnalysis(id);
    res.json({ suggestions });
  });

  // ── Asistencias (lectura Sprint 1; gestión completa en S2/S3) ──

  router.get("/assistances", ...requireConnectRole("analyst"), async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const status = req.query.status ? String(req.query.status) : null;
    const workshopId = req.query.workshopId ? Number(req.query.workshopId) : null;
    const r = await db.query(
      `SELECT ca.*, p.name AS "partnerName", w.name AS "workshopName"
         FROM connect_assistances ca
         LEFT JOIN connect_partners p ON p.id = ca."partnerId"
         LEFT JOIN connect_workshops w ON w.id = ca."workshopId"
        WHERE ($1::text IS NULL OR ca.status = $1)
          AND ($3::int IS NULL OR ca."workshopId" = $3)
          AND ($4::int IS NULL OR ca."controlCenterId" = $4)
        ORDER BY ca.id DESC LIMIT $2`,
      [status, limit, workshopId, centroDe(req)],
    );
    res.json({ data: r.rows });
  });

  router.get("/assistances/:id", ...requireConnectRole("analyst"), deMiCentro, async (req, res) => {
    const r = await db.query(
      // La trazabilidad de connect_assistances manda; el core solo rellena
      // los huecos de las asistencias antiguas, anteriores a esas columnas.
      `SELECT ca.*, p.name AS "partnerName", w.name AS "workshopName", w.phone AS "workshopPhone",
              w."emergencyPhone" AS "workshopEmergencyPhone",
              COALESCE(w."assistanceEmail", w.email) AS "workshopEmail",
              -- El proveedor explícito manda; el del taller solo rellena las
              -- asistencias antiguas, anteriores a "providerCompanyId".
              COALESCE(pcd.name, pc.name) AS "providerName",
              cli.name AS "clientName", fac.name AS "billingClientName",
              -- De dónde viene, si viene de fuera. La empresa solicitante es
              -- la que resolvió la recepción contra la cartera del centro.
              req.name AS "requesterCompanyName",
              ct.name AS "contactName", ct.surname AS "contactSurname",
              ct.phone AS "contactPhone", ct.mobile AS "contactMobile", ct.email AS "contactEmail",
              u.name AS "createdByName",
              COALESCE(ca."assignedTechName", ca."liteUserName", ra."assignedTechName") AS "assignedTechName",
              COALESCE(ca."assignedVehicleName", ra."assignedVehicleName") AS "assignedVehicleName",
              ra.status AS "coreStatus"
         FROM connect_assistances ca
         LEFT JOIN connect_partners p ON p.id = ca."partnerId"
         LEFT JOIN connect_workshops w ON w.id = ca."workshopId"
         LEFT JOIN connect_provider_companies pc ON pc.id = w."providerCompanyId"
         LEFT JOIN connect_provider_companies pcd ON pcd.id = ca."providerCompanyId"
         LEFT JOIN connect_clients cli ON cli.id = ca."clientId"
         LEFT JOIN connect_clients fac ON fac.id = ca."billingClientId"
         LEFT JOIN connect_provider_companies req ON req.id = ca."requesterCompanyId"
         LEFT JOIN connect_workshop_contacts ct ON ct.id = ca."contactId"
         LEFT JOIN connect_users u ON u.id = ca."createdByUserId"
         LEFT JOIN roadside_assistances ra ON ra.id = ca."coreAssistanceId"
        WHERE ca.id = $1 AND ($2::int IS NULL OR ca."controlCenterId" = $2)`,
      [Number(req.params.id), centroDe(req)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");
    res.json(r.rows[0]);
  });

  router.get("/assistances/:id/timeline", ...requireConnectRole("analyst"), deMiCentro, async (req, res) => {
    const r = await db.query(
      `SELECT * FROM connect_status_history WHERE "assistanceId" = $1 ORDER BY id`,
      [Number(req.params.id)],
    );
    res.json({ data: r.rows });
  });

  // Crear asistencia manual (borrador o directa)
  router.post("/assistances", ...requireConnectRole("operator"), async (req, res) => {
    const u = req.connectUser!;
    const b = req.body ?? {};
    if (!b.draft) {
      const missing: string[] = [];
      if (!b.customer?.name && !b.customer?.phone) missing.push("cliente (nombre o teléfono)");
      if (!b.address && (typeof b.location?.lat !== "number" || typeof b.location?.lng !== "number")) missing.push("ubicación");
      if (missing.length) return err(res, 422, "validation_failed", `Faltan datos: ${missing.join(", ")}. Guarda como borrador si aún no los tienes.`);
    }
    // Cliente de cartera: hereda nombre, SLA y prioridad por defecto
    let clientName = b.clientName || null;
    let slaMinutes = b.slaMinutes ? Number(b.slaMinutes) : null;
    let priority = b.priority;
    if (b.clientId) {
      const c = await db.query(`SELECT * FROM connect_clients WHERE id = $1 AND active`, [Number(b.clientId)]);
      if (!c.rows[0]) return err(res, 404, "not_found", "Cliente no encontrado");
      clientName = clientName ?? c.rows[0].name;
      slaMinutes = slaMinutes ?? c.rows[0].defaultSlaMinutes;
      priority = priority ?? c.rows[0].defaultPriority;
    }
    try {
      const { row } = await createAssistance({
        origin: "manual",
        draft: b.draft === true,
        // El centro es el propio de quien da el alta; el superadministrador no
        // tiene, y para el es el que venga indicado. Sin esto, el alta de un
        // superadministrador nacia sin centro y no casaba con el catalogo ni
        // con la tarifa de ninguno.
        controlCenterId: centroPedido(req) ?? u.controlCenterId,
        createdByUserId: u.id,
        expedientNumber: b.expedientNumber || null,
        clientName,
        externalReference: b.externalReference || null,
        priority,
        serviceType: b.serviceType,
        description: b.description,
        latitude: typeof b.location?.lat === "number" ? b.location.lat : null,
        longitude: typeof b.location?.lng === "number" ? b.location.lng : null,
        address: b.address,
        customerName: b.customer?.name,
        customerPhone: b.customer?.phone,
        requester: b.requester ?? {},
        locationDetails: b.locationDetails ?? {},
        vehicle: b.vehicle ?? {},
        slaMinutes,
      });
      if (b.clientId) {
        await db.query(`UPDATE connect_assistances SET "clientId" = $1 WHERE id = $2`, [Number(b.clientId), row.id]);
      }

      /*
       * Subcontratación: a quién se le encarga y a quién se le factura. El
       * cliente de facturación se guarda aunque coincida con el solicitante,
       * porque "coinciden hoy" no es lo mismo que "son el mismo": si mañana
       * cambia el acuerdo, la asistencia antigua tiene que seguir diciendo a
       * quién se le facturó de verdad.
       */
      if (b.billingClientId || b.providerCompanyId || b.workshopCompanyId || b.contactId) {
        await db.query(
          `UPDATE connect_assistances SET
             "billingClientId" = COALESCE($1, "billingClientId"),
             "providerCompanyId" = COALESCE($2, "providerCompanyId"),
             "workshopId" = COALESCE($3, "workshopId"),
             "contactId" = COALESCE($4, "contactId")
           WHERE id = $5`,
          [b.billingClientId ? Number(b.billingClientId) : null,
           b.providerCompanyId ? Number(b.providerCompanyId) : null,
           b.workshopCompanyId ? Number(b.workshopCompanyId) : null,
           b.contactId ? Number(b.contactId) : null,
           row.id],
        );
        await guardarSnapshotPartes(row.id);
      }

      /*
       * Conceptos pactados de antemano ("vas a montar este neumático"): nacen
       * previstos aquí mismo, que es el momento en que Central lo sabe. La
       * asistencia manda: un concepto que no valida no la tira —el servicio
       * tiene que poder salir—, se devuelve como aviso y se corrige en la
       * pestaña Tarificación.
       */
      const conceptWarnings: string[] = [];
      if (Array.isArray(b.concepts) && b.concepts.length > 0) {
        const { crearConcepto, ErrorConceptos } = await import("./pricing/concepts.ts");
        for (const c of b.concepts.slice(0, 10)) {
          try {
            await crearConcepto(row.id, u.controlCenterId, {
              kind: String(c?.kind ?? "TIRE"),
              size: c?.size ?? null,
              brand: c?.brand ?? null,
              position: c?.position ?? null,
              conceptCode: c?.conceptCode ?? null,
              quantity: c?.quantity != null ? Number(c.quantity) : 1,
              actor: u.name || u.email,
            });
          } catch (e) {
            if (e instanceof ErrorConceptos) conceptWarnings.push(e.message);
            else throw e;
          }
        }
      }

      await auditConnect({ req, action: b.draft ? "assistance.draft_created" : "assistance.created", resourceType: "assistance", resourceId: row.id });
      res.status(201).json(conceptWarnings.length ? { ...row, conceptWarnings } : row);
    } catch (e: any) {
      console.error("[Connect] bo crear asistencia:", e?.message);
      err(res, 500, "internal_error", "Error creando la asistencia");
    }
  });

  // Editar (solo en draft/pending: datos aún no enviados al proveedor)
  /**
   * Kilómetros del servicio calculados del rastro GPS del móvil.
   *
   * Solo calcula y explica: no escribe nada. Lo que se factura sigue siendo
   * `odometerKm`, y para ponerlo hay que confirmarlo abajo. Un número que
   * aparece solo en una factura no lo mira nadie.
   */
  router.get("/assistances/:id/recorrido", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const id = Number(req.params.id);
    const a = await db.query(`SELECT id FROM connect_assistances WHERE id = $1`, [id]);
    if (!a.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");
    const { recorridoDeAsistencia } = await import("./recorrido.ts");
    res.json(await recorridoDeAsistencia(id));
  });

  /**
   * Da por buenos los kilómetros. Los escribe una persona, aunque los haya
   * calculado la máquina: de aquí sale un importe.
   *
   * No se pisa lo que ya hubiera puesto el taller. Corregir a la baja lo que
   * ha declarado quien hizo el servicio no es cosa de un botón; para eso está
   * el ajuste manual, que queda auditado.
   */
  router.post("/assistances/:id/recorrido/aplicar", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const id = Number(req.params.id);
    const km = Number(req.body?.km);
    if (!Number.isFinite(km) || km < 0 || km > 2000) {
      return err(res, 422, "validation_failed", "Kilómetros no válidos (0-2000)");
    }
    const cur = await db.query(
      `SELECT "odometerKm" FROM connect_assistances WHERE id = $1`, [id]);
    if (!cur.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");
    if (cur.rows[0].odometerKm != null && Number(cur.rows[0].odometerKm) > 0) {
      return err(res, 409, "ya_declarados",
        `Ya hay ${cur.rows[0].odometerKm} km declarados por el taller. Cámbialos con un ajuste manual, que queda registrado.`);
    }
    await db.query(
      `UPDATE connect_assistances SET "odometerKm" = $2, "updatedAtMs" = $3 WHERE id = $1`,
      [id, Math.round(km), Date.now()]);
    await auditConnect({
      req, action: "assistance.odometer_from_track", resourceType: "assistance",
      resourceId: id, detail: { km: Math.round(km) },
    });
    res.json({ ok: true, odometerKm: Math.round(km) });
  });

  router.patch("/assistances/:id", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const id = Number(req.params.id);
    const cur = await db.query(`SELECT status FROM connect_assistances WHERE id = $1`, [id]);
    if (!cur.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");
    if (!["draft", "pending", "no_coverage", "assignment_failed"].includes(cur.rows[0].status)) {
      return err(res, 409, "invalid_state", "Solo se pueden editar asistencias en borrador o pendientes de asignación");
    }
    const b = req.body ?? {};
    const r = await db.query(
      `UPDATE connect_assistances SET
         "expedientNumber" = COALESCE($1, "expedientNumber"),
         "clientName" = COALESCE($2, "clientName"),
         "externalReference" = COALESCE($3, "externalReference"),
         priority = COALESCE($4, priority),
         "serviceType" = COALESCE($5, "serviceType"),
         description = COALESCE($6, description),
         latitude = COALESCE($7, latitude),
         longitude = COALESCE($8, longitude),
         address = COALESCE($9, address),
         "customerName" = COALESCE($10, "customerName"),
         "customerPhone" = COALESCE($11, "customerPhone"),
         requester = COALESCE($12, requester),
         "locationDetails" = COALESCE($13, "locationDetails"),
         vehicle = COALESCE($14, vehicle),
         "slaMinutes" = COALESCE($15, "slaMinutes"),
         "updatedAtMs" = $16
       WHERE id = $17 RETURNING *`,
      [
        b.expedientNumber ?? null, b.clientName ?? null, b.externalReference ?? null,
        b.priority ?? null, b.serviceType ?? null, b.description ?? null,
        typeof b.location?.lat === "number" ? b.location.lat : null,
        typeof b.location?.lng === "number" ? b.location.lng : null,
        b.address ?? null,
        b.customer?.name ?? null, b.customer?.phone ?? null,
        b.requester ? JSON.stringify(b.requester) : null,
        b.locationDetails ? JSON.stringify(b.locationDetails) : null,
        b.vehicle ? JSON.stringify(b.vehicle) : null,
        b.slaMinutes != null ? Number(b.slaMinutes) : null,
        Date.now(), id,
      ],
    );
    await auditConnect({ req, action: "assistance.updated", resourceType: "assistance", resourceId: id, detail: Object.keys(b) });
    res.json(r.rows[0]);
  });

  // ── Tarificación ─────────────────────────────────────────────────────────

  /**
   * Estimación para comparar talleres candidatos. No guarda nada: se llama
   * una vez por candidato y guardar diez estimaciones que nadie va a mirar
   * solo ensucia la ficha.
   */
  router.post("/pricing/:id/estimate", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const { estimar } = await import("./pricing/service.ts");
    const r = await estimar(Number(req.params.id), {
      workshopId: req.body?.workshopId != null ? Number(req.body.workshopId) : undefined,
      providerCompanyId: req.body?.providerCompanyId != null ? Number(req.body.providerCompanyId) : undefined,
      distanceKm: req.body?.distanceKm != null ? Number(req.body.distanceKm) : null,
      distanceSource: req.body?.distanceSource ?? "estimated",
      durationMin: req.body?.durationMin != null ? Number(req.body.durationMin) : null,
    });
    if (!r) return err(res, 404, "not_found", "Asistencia no encontrada o sin centro de control");
    res.json(paraApi(r, req.connectUser?.role));
  });

  /** Bloqueo del forfait. Idempotente: repetirlo devuelve el mismo. */
  router.post("/pricing/:id/lock", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const { bloquear } = await import("./pricing/service.ts");
    const r = await bloquear(Number(req.params.id), {
      distanceKm: req.body?.distanceKm != null ? Number(req.body.distanceKm) : null,
      distanceSource: req.body?.distanceSource ?? "routed",
      userId: req.connectUser?.id ?? null,
    });
    if (!r) return err(res, 404, "not_found", "Asistencia no encontrada o sin centro de control");
    await auditConnect({ req, action: "pricing.locked", resourceType: "assistance",
      resourceId: Number(req.params.id), detail: { regla: r.venta?.regla?.code, estado: r.estado } });
    res.json(paraApi(r, req.connectUser?.role));
  });

  /** Cierre: regulariza con lo real manteniendo la regla bloqueada. */
  router.post("/pricing/:id/finalize", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const { finalizar } = await import("./pricing/service.ts");
    const r = await finalizar(Number(req.params.id), {
      distanceKm: req.body?.distanceKm != null ? Number(req.body.distanceKm) : null,
      distanceSource: req.body?.distanceSource ?? "routed",
      durationMin: req.body?.durationMin != null ? Number(req.body.durationMin) : null,
      conceptos: Array.isArray(req.body?.conceptos) ? req.body.conceptos : undefined,
      cancelado: !!req.body?.cancelado,
      userId: req.connectUser?.id ?? null,
    });
    if (!r) return err(res, 404, "not_found", "Asistencia no encontrada o sin centro de control");
    await auditConnect({ req, action: "pricing.finalized", resourceType: "assistance",
      resourceId: Number(req.params.id), detail: { estado: r.estado, lineas: r.lineas.length } });
    res.json(paraApi(r, req.connectUser?.role));
  });

  /**
   * Las tres etapas con sus líneas: es la pestaña de tarificación.
   *
   * La normalización vive en `presenter.ts` y no aquí: las columnas NUMERIC
   * llegan del driver como texto y las JSONB llegan parseadas o sin parsear
   * según el caso, y eso tiene bastante criterio como para poder probarlo sin
   * levantar la base.
   */
  router.get("/pricing/:id", ...requireConnectRole("analyst"), deMiCentro, async (req, res) => {
    const { etapasDe } = await import("./pricing/service.ts");
    const { etapaParaApi } = await import("./pricing/presenter.ts");
    const { recortarSegunRol } = await import("./pricing/permissions.ts");
    const role = req.connectUser?.role;
    const filas = await etapasDe(Number(req.params.id));

    res.json({
      data: filas.map(etapaParaApi).map((e) => ({
        ...recortarSegunRol(e, role, {
          venta: ["saleTotal"], compra: ["purchaseTotal"],
          margen: ["grossMargin", "grossMarginPct"],
        }),
        lines: e.lines.map((l) => recortarSegunRol(l as Record<string, any>, role, {
          venta: ["saleUnitPrice", "saleTotal"],
          compra: ["purchaseUnitPrice", "purchaseTotal"],
        })),
      })),
    });
  });

  /**
   * Por qué costó eso. Se lee del snapshot y no del tarifario actual: si
   * mañana se sube el nocturno, esta asistencia se sigue explicando con lo
   * que se le aplicó entonces.
   */
  router.get("/pricing/:id/explain", ...requireConnectRole("analyst"), deMiCentro, async (req, res) => {
    const { leerEtapa } = await import("./pricing/service.ts");
    for (const etapa of ["final", "locked", "estimate"] as const) {
      const r = await leerEtapa(Number(req.params.id), etapa);
      if (r) return res.json({ etapa, explicacion: r.explicacion, avisos: r.avisos });
    }
    return err(res, 404, "not_found", "Esta asistencia todavía no tiene tarifa calculada");
  });

  /**
   * Precio de un neumático para esta asistencia.
   *
   * Se consulta desde la ficha cuando el taller comunica qué ha montado. Sale
   * la compra, la venta, el margen y de qué tarifa viene cada cifra. Si no hay
   * precio para esa medida y esa marca, el importe viene nulo y el resultado
   * marcado para revisión manual: aquí un cero se facturaría.
   */
  router.post("/pricing/:id/tire", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const { precioNeumatico } = await import("./pricing/service.ts");
    const medida = String(req.body?.medida ?? "").trim();
    if (!medida) return err(res, 400, "medida_requerida", "Hace falta la medida del neumático");

    const r = await precioNeumatico(Number(req.params.id), {
      medida,
      marca: req.body?.marca ?? null,
      posicion: req.body?.posicion ?? null,
      modelo: req.body?.modelo ?? null,
      cantidad: req.body?.cantidad != null ? Number(req.body.cantidad) : 1,
    }, {
      workshopId: req.body?.workshopId != null ? Number(req.body.workshopId) : undefined,
    });
    if (!r) return err(res, 404, "not_found", "Asistencia no encontrada o sin centro de control");

    const t = (d: bigint | null) => (d == null ? null : formatear(d, 2));
    res.json({
      request: r.peticion,
      currency: r.currency,
      purchase: { unitPrice: t(r.compra.importeUnitario), total: t(r.compra.importeTotal),
                  explanation: r.compra.explicacion, tariff: r.compra.tarifario, version: r.compra.version },
      sale: { unitPrice: t(r.venta.importeUnitario), total: t(r.venta.importeTotal),
              explanation: r.venta.explicacion, tariff: r.venta.tarifario, version: r.venta.version },
      grossMargin: t(r.margen), grossMarginPct: t(r.margenPct),
      warnings: r.avisos,
      manualReview: r.revisionManual,
    });
  });

  /* ── Conceptos de la asistencia (qué se montó de verdad) ─────────────────
   *
   * Ciclo previsto → confirmado | no_usado; el diseño completo está en
   * docs/PROMPT_conceptos_asistencia.md. La central asigna lo previsto cuando
   * el cambio se pacta de antemano; confirmar un neumático exige la foto de
   * montaje (de Lite o del técnico Assist, que llega por el puente). Al
   * cierre solo se factura lo confirmado.
   *
   * Corregir esta lista ANTES del cierre es operación normal y queda en la
   * auditoría de acciones, pero NO es un ajuste económico: el override con
   * su límite por rol sigue siendo el camino para tocar importes.
   */

  async function conConceptos(res: Response, fn: () => Promise<unknown>) {
    const { ErrorConceptos } = await import("./pricing/concepts.ts");
    try {
      res.json(await fn());
    } catch (e) {
      if (e instanceof ErrorConceptos) return err(res, e.estado, e.codigo, e.message);
      throw e;
    }
  }

  router.get("/pricing/:id/concepts", ...requireConnectRole("analyst"), async (req, res) => {
    const { listarConceptos } = await import("./pricing/concepts.ts");
    await conConceptos(res, async () => ({
      data: await listarConceptos(Number(req.params.id), centroDe(req)),
    }));
  });

  router.post("/pricing/:id/concepts", ...requireConnectRole("operator"), async (req, res) => {
    const { crearConcepto } = await import("./pricing/concepts.ts");
    const u = req.connectUser!;
    await conConceptos(res, async () => {
      const c = await crearConcepto(Number(req.params.id), centroDe(req), {
        kind: String(req.body?.kind ?? ""),
        size: req.body?.size ?? null,
        brand: req.body?.brand ?? null,
        position: req.body?.position ?? null,
        conceptCode: req.body?.conceptCode ?? null,
        quantity: req.body?.quantity != null ? Number(req.body.quantity) : 1,
        confirmar: req.body?.confirmar === true,
        evidenceRef: req.body?.evidenceRef ?? null,
        via: "panel",
        actor: u.name || u.email,
      });
      await auditConnect({ req, action: "pricing.concept_added", resourceType: "assistance",
        resourceId: Number(req.params.id), detail: { conceptId: c.id, kind: c.kind, status: c.status } });
      return c;
    });
  });

  router.patch("/pricing/:id/concepts/:cid", ...requireConnectRole("operator"), async (req, res) => {
    const { confirmarConcepto, marcarNoUsado, corregirCantidad, ErrorConceptos } = await import("./pricing/concepts.ts");
    const u = req.connectUser!;
    const id = Number(req.params.id);
    const cid = Number(req.params.cid);
    const accion = String(req.body?.accion ?? "");
    await conConceptos(res, async () => {
      let c;
      if (accion === "confirmar") {
        c = await confirmarConcepto(id, cid, centroDe(req), {
          actor: u.name || u.email, via: "panel",
          evidenceRef: req.body?.evidenceRef ?? null,
        });
      } else if (accion === "no_usado") {
        c = await marcarNoUsado(id, cid, centroDe(req), {
          actor: u.name || u.email, motivo: String(req.body?.motivo ?? ""),
        });
      } else if (accion === "cantidad") {
        c = await corregirCantidad(id, cid, centroDe(req), Number(req.body?.quantity));
      } else {
        throw new ErrorConceptos("accion_invalida", "Acción no reconocida: confirmar | no_usado | cantidad");
      }
      await auditConnect({ req, action: `pricing.concept_${accion}`, resourceType: "assistance",
        resourceId: id, detail: { conceptId: cid } });
      return c;
    });
  });

  router.delete("/pricing/:id/concepts/:cid", ...requireConnectRole("operator"), async (req, res) => {
    const { retirarConcepto } = await import("./pricing/concepts.ts");
    await conConceptos(res, async () => {
      const ok = await retirarConcepto(Number(req.params.id), Number(req.params.cid), centroDe(req));
      if (ok) {
        await auditConnect({ req, action: "pricing.concept_removed", resourceType: "assistance",
          resourceId: Number(req.params.id), detail: { conceptId: Number(req.params.cid) } });
      }
      return { ok };
    });
  });

  /**
   * Ajuste manual de un importe.
   *
   * Va con rol de supervisor y no de operador, y aun así el servicio comprueba
   * el límite del rol: un supervisor mueve lo razonable de un turno y por
   * encima de ahí hace falta el administrador de la central. El motivo es
   * obligatorio, y no por burocracia: es lo único que responderá la pregunta
   * dentro de seis meses.
   */
  router.post("/pricing/:id/override", ...requireConnectRole("supervisor"), async (req, res) => {
    const { ajustarImporte, ErrorAjuste } = await import("./pricing/overrides.ts");
    const u = req.connectUser!;
    try {
      const r = await ajustarImporte({
        assistanceId: Number(req.params.id),
        etapa: req.body?.etapa === "locked" ? "locked" : "final",
        lineNumber: req.body?.lineNumber != null ? Number(req.body.lineNumber) : null,
        campo: req.body?.campo,
        valorNuevo: req.body?.valorNuevo,
        motivo: String(req.body?.motivo ?? ""),
      }, {
        id: u.id, nombre: u.name || u.email, role: u.role,
        controlCenterId: centroDe(req),
      });

      await auditConnect({ req, action: "pricing.override", resourceType: "assistance",
        resourceId: Number(req.params.id), detail: {
          campo: req.body?.campo, anterior: r.anterior, nuevo: r.nuevo, motivo: req.body?.motivo } });
      res.json(r);
    } catch (e) {
      if (e instanceof ErrorAjuste) return err(res, e.estado, e.codigo, e.message);
      throw e;
    }
  });

  /** Los ajustes de una asistencia, para enseñarlos junto a las etapas. */
  router.get("/pricing/:id/overrides", ...requireConnectRole("analyst"), deMiCentro, async (req, res) => {
    const { ajustesDe } = await import("./pricing/overrides.ts");
    res.json({ data: await ajustesDe(Number(req.params.id)) });
  });

  /**
   * Auditoría económica: qué se ha movido a mano en el periodo, quién y
   * cuánto. Es de administrador de central: es la pantalla que vigila a los
   * que pueden ajustar.
   */
  router.get("/pricing/audit", ...requireConnectRole("cc_admin"), async (req, res) => {
    const { auditoriaEconomica } = await import("./pricing/overrides.ts");
    const ahora = new Date();
    res.json(await auditoriaEconomica({
      controlCenterId: centroDe(req),
      desdeMs: Number(req.query.from) || new Date(ahora.getFullYear(), ahora.getMonth(), 1).getTime(),
      hastaMs: Number(req.query.to) || Date.now(),
    }));
  });

  /** Lo que este usuario puede ver y tocar del dinero, para que el panel no ofrezca lo que va a rechazar. */
  router.get("/pricing/permissions", ...requireConnectUser(), async (req, res) => {
    const { puede, limiteAjuste, leerAjustes } = await import("./pricing/permissions.ts");
    const { formatear } = await import("./pricing/money.ts");
    const u = req.connectUser!;

    const cc = u.controlCenterId
      ? await db.query(`SELECT settings FROM connect_control_centers WHERE id = $1`, [u.controlCenterId])
      : null;
    const limite = limiteAjuste(u.role, leerAjustes(cc?.rows[0]?.settings ?? null));

    res.json({
      role: u.role,
      verVenta: puede(u.role, "ver_venta"),
      verCompra: puede(u.role, "ver_compra"),
      verMargen: puede(u.role, "ver_margen"),
      ajustarImporte: puede(u.role, "ajustar_importe"),
      publicarTarifa: puede(u.role, "publicar_tarifa"),
      exportarFacturacion: puede(u.role, "exportar_facturacion"),
      limiteAjuste: limite === undefined || limite == null ? null : formatear(limite, 2),
    });
  });

  // ── Puesta en marcha de una central ──────────────────────────────────────

  /*
   * Lo que lleva a una central de "no hay nada" a "ya factura". Configurar
   * esto tiene ocho pasos y siete de ellos no dan error si te los saltas:
   * simplemente no se factura, y nadie se entera hasta fin de mes.
   */
  const puesta = () => import("./onboarding.ts");

  async function conPuesta(res: Response, fn: () => Promise<unknown>) {
    const { ErrorPuestaEnMarcha } = await puesta();
    try {
      res.json(await fn());
    } catch (e) {
      if (e instanceof ErrorPuestaEnMarcha) return err(res, e.estado, e.codigo, e.message);
      throw e;
    }
  }

  /**
   * Las centrales entre las que elegir.
   *
   * Existe para el superadministrador, que no tiene centro propio y por tanto
   * tiene que decir en cuál está antes de configurar nada. Cualquier otro rol
   * recibe la suya y solo la suya: así el selector se puede pintar igual para
   * todos y con un único elemento simplemente no se enseña.
   */
  router.get("/setup/control-centers", ...requireConnectRole("analyst"), async (req, res) => {
    const propio = centroDe(req);
    const r = await db.query(
      `SELECT id, name FROM connect_control_centers
        WHERE "deletedAtMs" IS NULL AND status = 'active'
          AND ($1::int IS NULL OR id = $1)
        ORDER BY name`,
      [propio],
    );
    res.json({ data: r.rows.map((x: any) => ({ id: Number(x.id), name: String(x.name) })) });
  });

  /** Las plantillas disponibles. Son datos: añadir una es añadir un fichero. */
  router.get("/setup/templates", ...requireConnectRole("cc_admin"), async (_req, res) => {
    const { catalogoPlantillas } = await import("./pricing/plantillas/index.ts");
    res.json({ data: catalogoPlantillas() });
  });

  /** Qué le falta a esta central para poder facturar, en orden y con el porqué. */
  router.get("/setup/status", ...requireConnectRole("analyst"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { estadoPuestaEnMarcha } = await puesta();
    res.json(await estadoPuestaEnMarcha(centro));
  });

  /**
   * Crea un tarifario desde una plantilla. Nace como borrador y con los
   * importes a cero: una plantilla con precios inventados es un número que
   * alguien publica con prisa y acaba en una factura.
   */
  router.post("/setup/apply-template", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { aplicarPlantilla } = await puesta();
    await conPuesta(res, async () => {
      const r = await aplicarPlantilla(centro, {
        plantilla: String(req.body?.plantilla ?? ""),
        code: String(req.body?.code ?? ""),
        nombre: String(req.body?.nombre ?? ""),
        anio: req.body?.anio != null ? Number(req.body.anio) : undefined,
        pais: req.body?.pais, zonaHoraria: req.body?.zonaHoraria, moneda: req.body?.moneda,
      });
      await auditConnect({ req, action: "setup.template_applied", resourceType: "tariff_plan",
        resourceId: r.tariffPlanId, detail: { plantilla: r.plantilla, reglas: r.reglas } });
      return r;
    });
  });

  /**
   * Alta de una central nueva. Solo el superadministrador del hub: es quien da
   * de alta y da soporte a las centrales.
   */
  router.post("/setup/control-centers", ...requireConnectRole("superadmin"), async (req, res) => {
    const { crearCentro } = await puesta();
    await conPuesta(res, async () => {
      const r = await crearCentro({
        nombre: String(req.body?.nombre ?? ""),
        emailAdmin: String(req.body?.emailAdmin ?? ""),
        nombreAdmin: req.body?.nombreAdmin ?? null,
        pais: req.body?.pais, zonaHoraria: req.body?.zonaHoraria, moneda: req.body?.moneda,
      });
      await auditConnect({ req, action: "setup.control_center_created", resourceType: "control_center",
        resourceId: r.controlCenterId, detail: { nombre: req.body?.nombre } });
      return r;
    });
  });

  // ── Contratos ────────────────────────────────────────────────────────────

  /*
   * El eslabón que más se olvida: se configura el tarifario, se publica, y no
   * pasa nada porque nadie ha dicho qué cliente usa cuál.
   */
  router.get("/contracts", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { listarContratos } = await puesta();
    res.json({ data: await listarContratos(centro) });
  });

  router.put("/contracts", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { guardarContrato } = await puesta();
    await conPuesta(res, async () => {
      const r = await guardarContrato(centro, req.body ?? {});
      await auditConnect({ req, action: "contract.saved", resourceType: "contract",
        resourceId: r.id, detail: { role: req.body?.role, status: req.body?.status } });
      return r;
    });
  });

  router.delete("/contracts/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { borrarContrato } = await puesta();
    const ok = await borrarContrato(centro, Number(req.params.id));
    if (ok) {
      await auditConnect({ req, action: "contract.ended", resourceType: "contract",
        resourceId: Number(req.params.id), detail: {} });
    }
    res.json({ ok });
  });

  // ── Cierre automático de tarifas ─────────────────────────────────────────

  /*
   * Apagado de fábrica. Mientras lo esté, el cierre lo dispara una persona
   * desde la ficha, que es como funciona hoy.
   */
  router.get("/pricing/auto-close", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { leerAjustesCierre, simularCierre } = await import("./pricing/cierreAutomatico.ts");

    const cc = await db.query(`SELECT settings FROM connect_control_centers WHERE id = $1`, [centro]);
    const ajustes = leerAjustesCierre(cc.rows[0]?.settings ?? null);
    res.json({ ...ajustes, ...(await simularCierre(centro, ajustes.esperaMin)) });
  });

  /**
   * Simula sin cerrar nada: «con esta espera se cerrarían N servicios».
   * Encender el interruptor a ciegas en una central con seiscientos servicios
   * sin cerrar es una sorpresa que conviene ahorrarse.
   */
  router.get("/pricing/auto-close/preview", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { simularCierre, ESPERA_POR_DEFECTO_MIN } = await import("./pricing/cierreAutomatico.ts");
    const espera = Number(req.query.esperaMin);
    res.json(await simularCierre(centro, Number.isFinite(espera) && espera >= 0 ? espera : ESPERA_POR_DEFECTO_MIN));
  });

  router.put("/pricing/auto-close", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { guardarAjustesCierre, simularCierre } = await import("./pricing/cierreAutomatico.ts");

    const ajustes = await guardarAjustesCierre(centro, {
      activo: req.body?.activo === true,
      esperaMin: Number(req.body?.esperaMin),
    });
    await auditConnect({ req, action: "pricing.auto_close_changed", detail: ajustes });
    res.json({ ...ajustes, ...(await simularCierre(centro, ajustes.esperaMin)) });
  });

  // ── Calendario de los talleres ───────────────────────────────────────────

  /*
   * No es el calendario de la central, que trabaja 365 días 24 horas. Es el de
   * cada taller: los festivos de su comunidad y los de su municipio, que son
   * los que hacen que un día no esté disponible o cobre distinto.
   */
  const wcal = () => import("./workshopCalendar.ts");

  router.get("/workshop-holidays", ...requireConnectRole("analyst"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { listarFestivos } = await wcal();
    res.json({ data: await listarFestivos(centro, {
      desde: (req.query.desde as string) ?? null,
      hasta: (req.query.hasta as string) ?? null,
      workshopId: req.query.workshopId != null ? Number(req.query.workshopId) : null,
    }) });
  });

  /** Cobertura por comunidad: dónde faltan festivos por cargar. */
  router.get("/workshop-holidays/coverage", ...requireConnectRole("analyst"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { coberturaPorRegion } = await wcal();
    res.json({ data: await coberturaPorRegion(centro, Number(req.query.anio) || new Date().getFullYear()) });
  });

  /** Alta en lote: los autonómicos llegan doce de golpe y los locales de dos en dos. */
  router.post("/workshop-holidays", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { guardarFestivos } = await wcal();
    const entradas = Array.isArray(req.body?.festivos) ? req.body.festivos : [];
    const r = await guardarFestivos(centro, entradas);
    if (r.errores.length > 0) return err(res, 422, "festivos_invalidos", r.errores.join("; "));
    await auditConnect({ req, action: "workshop_holidays.saved", detail: { escritos: r.escritos } });
    res.json(r);
  });

  router.delete("/workshop-holidays/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { borrarFestivo } = await wcal();
    res.json({ ok: await borrarFestivo(centro, Number(req.params.id)) });
  });

  /** Rellena la comunidad autónoma de los talleres a partir de su provincia. */
  router.post("/workshop-holidays/resolve-regions", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { resolverRegiones } = await wcal();
    const r = await resolverRegiones(centro);
    await auditConnect({ req, action: "workshop_holidays.regions_resolved", detail: {
      actualizados: r.actualizados, sinReconocer: r.sinReconocer.length } });
    res.json(r);
  });

  /** Las comunidades, para los desplegables. */
  router.get("/workshop-holidays/regions", ...requireConnectRole("analyst"), async (_req, res) => {
    const { REGIONES } = await import("./regiones.ts");
    res.json({ data: REGIONES });
  });

  // ── Administración del tarifario ─────────────────────────────────────────

  /*
   * Hasta ahora un tarifario solo se cambiaba editando un fichero de datos y
   * ejecutando un script. Eso valía para cargar el primero; no vale para que
   * una central suba el nocturno en enero sin llamar a nadie.
   *
   * Todo va con rol de administrador de central, y el módulo de debajo se
   * encarga de que una versión publicada no se pueda tocar.
   */
  const admin = () => import("./pricing/tariffAdmin.ts");

  async function conTarifario(res: Response, fn: () => Promise<unknown>) {
    const { ErrorTarifario } = await admin();
    try {
      res.json(await fn());
    } catch (e) {
      if (e instanceof ErrorTarifario) return err(res, e.estado, e.codigo, e.message);
      throw e;
    }
  }

  /** Envuelve una ruta de administración resolviendo el centro una sola vez. */
  function rutaAdmin(fn: (centro: number, req: Request) => Promise<unknown>) {
    return async (req: Request, res: Response) => {
      const centro = centroPedido(req);
      if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
      await conTarifario(res, () => fn(centro, req));
    };
  }

  router.get("/tariffs", ...requireConnectRole("analyst"), rutaAdmin(async (centro) => {
    const { listarPlanes } = await admin();
    return { data: await listarPlanes(centro) };
  }));

  router.post("/tariffs", ...requireConnectRole("cc_admin"), rutaAdmin(async (centro, req) => {
    const { crearPlan } = await admin();
    const p = await crearPlan(centro, req.body ?? {});
    await auditConnect({ req, action: "tariff.plan_saved", resourceType: "tariff_plan",
      resourceId: p.id, detail: { code: p.code } });
    return p;
  }));

  router.get("/tariffs/:planId/versions", ...requireConnectRole("analyst"), rutaAdmin(async (centro, req) => {
    const { listarVersiones } = await admin();
    return { data: await listarVersiones(centro, Number(req.params.planId)) };
  }));

  /** El contenido completo de una versión: reglas, suplementos, franjas, zonas y calendario. */
  router.get("/tariffs/versions/:versionId", ...requireConnectRole("analyst"), rutaAdmin(async (centro, req) => {
    const { detalleVersion } = await admin();
    return detalleVersion(centro, Number(req.params.versionId));
  }));

  /**
   * Duplicar es la vía normal para cambiar un precio: se copia lo publicado,
   * se edita la copia y se publica con su fecha de entrada en vigor.
   */
  router.post("/tariffs/versions/:versionId/duplicate", ...requireConnectRole("cc_admin"), rutaAdmin(async (centro, req) => {
    const { duplicarVersion } = await admin();
    const r = await duplicarVersion(centro, Number(req.params.versionId), {
      version: String(req.body?.version ?? ""),
      validFromMs: Number(req.body?.validFromMs) || Date.now(),
      validToMs: req.body?.validToMs != null ? Number(req.body.validToMs) : null,
      notes: req.body?.notes ?? null,
    });
    await auditConnect({ req, action: "tariff.version_duplicated", resourceType: "tariff_version",
      resourceId: r.id, detail: { origen: Number(req.params.versionId), ...r.copiado } });
    return r;
  }));

  router.patch("/tariffs/versions/:versionId", ...requireConnectRole("cc_admin"), rutaAdmin(async (centro, req) => {
    const { editarVersion } = await admin();
    return editarVersion(centro, Number(req.params.versionId), {
      validFromMs: req.body?.validFromMs != null ? Number(req.body.validFromMs) : null,
      validToMs: req.body?.validToMs != null ? Number(req.body.validToMs) : null,
      notes: req.body?.notes ?? null,
      priority: req.body?.priority != null ? Number(req.body.priority) : null,
    });
  }));

  /** Revisión previa: lo que se puede saber de una versión sin ejecutarla. */
  router.get("/tariffs/versions/:versionId/check", ...requireConnectRole("analyst"), rutaAdmin(async (centro, req) => {
    const { revisarVersion } = await admin();
    return { problemas: await revisarVersion(centro, Number(req.params.versionId)) };
  }));

  router.post("/tariffs/versions/:versionId/publish", ...requireConnectRole("cc_admin"), rutaAdmin(async (centro, req) => {
    const { publicar } = await admin();
    const r = await publicar(centro, Number(req.params.versionId), req.connectUser?.id ?? null);
    await auditConnect({ req, action: "tariff.version_published", resourceType: "tariff_version",
      resourceId: Number(req.params.versionId), detail: { avisos: r.avisos.length } });
    return r;
  }));

  router.post("/tariffs/versions/:versionId/archive", ...requireConnectRole("cc_admin"), rutaAdmin(async (centro, req) => {
    const { archivar } = await admin();
    const ok = await archivar(centro, Number(req.params.versionId));
    if (ok) {
      await auditConnect({ req, action: "tariff.version_archived", resourceType: "tariff_version",
        resourceId: Number(req.params.versionId), detail: {} });
    }
    return { ok };
  }));

  router.put("/tariffs/versions/:versionId/rules", ...requireConnectRole("cc_admin"), rutaAdmin(async (centro, req) => {
    const { guardarRegla } = await admin();
    const r = await guardarRegla(centro, Number(req.params.versionId), req.body ?? {});
    await auditConnect({ req, action: "tariff.rule_saved", resourceType: "tariff_version",
      resourceId: Number(req.params.versionId), detail: { code: r.code, importe: req.body?.amount } });
    return r;
  }));

  router.delete("/tariffs/versions/:versionId/rules/:ruleId", ...requireConnectRole("cc_admin"), rutaAdmin(async (centro, req) => {
    const { borrarRegla } = await admin();
    const ok = await borrarRegla(centro, Number(req.params.versionId), Number(req.params.ruleId));
    if (ok) {
      await auditConnect({ req, action: "tariff.rule_deleted", resourceType: "tariff_version",
        resourceId: Number(req.params.versionId), detail: { ruleId: Number(req.params.ruleId) } });
    }
    return { ok };
  }));

  router.put("/tariffs/versions/:versionId/extras", ...requireConnectRole("cc_admin"), rutaAdmin(async (centro, req) => {
    const { guardarExtra } = await admin();
    const r = await guardarExtra(centro, Number(req.params.versionId), req.body ?? {});
    await auditConnect({ req, action: "tariff.extra_saved", resourceType: "tariff_version",
      resourceId: Number(req.params.versionId), detail: { code: r.code } });
    return r;
  }));

  router.delete("/tariffs/versions/:versionId/extras/:extraId", ...requireConnectRole("cc_admin"), rutaAdmin(async (centro, req) => {
    const { borrarExtra } = await admin();
    return { ok: await borrarExtra(centro, Number(req.params.versionId), Number(req.params.extraId)) };
  }));

  router.put("/tariffs/time-bands", ...requireConnectRole("cc_admin"), rutaAdmin(async (centro, req) => {
    const { guardarFranja } = await admin();
    const r = await guardarFranja(centro, req.body ?? {});
    await auditConnect({ req, action: "tariff.time_band_saved", detail: r });
    return r;
  }));

  router.put("/tariffs/zones", ...requireConnectRole("cc_admin"), rutaAdmin(async (centro, req) => {
    const { guardarZona } = await admin();
    const r = await guardarZona(centro, req.body ?? {});
    await auditConnect({ req, action: "tariff.zone_saved", detail: r });
    return r;
  }));

  router.put("/tariffs/calendars/:calendarId/days", ...requireConnectRole("cc_admin"), rutaAdmin(async (centro, req) => {
    const { guardarDiaCalendario } = await admin();
    return guardarDiaCalendario(centro, Number(req.params.calendarId), req.body ?? {});
  }));

  router.delete("/tariffs/calendars/:calendarId/days/:dayId", ...requireConnectRole("cc_admin"), rutaAdmin(async (centro, req) => {
    const { borrarDiaCalendario } = await admin();
    return { ok: await borrarDiaCalendario(centro, Number(req.params.calendarId), Number(req.params.dayId)) };
  }));

  // ── Catálogo de neumáticos ───────────────────────────────────────────────

  /*
   * Mantenimiento del catálogo: medidas, marcas, grupos, precios de tarifa y
   * baremos de fabricante. Es administración de la configuración de precios,
   * así que va con rol de administrador de central y no de operador.
   *
   * Todo se normaliza al escribir (`medidaCanonica`, `normalizarMarca`) para
   * que "315/80 R 22,5" y "315/80R22.5" no acaben siendo dos entradas del
   * catálogo, y todo se filtra por centro de control, que es donde están los
   * costes de compra.
   */
  const catalogo = () => import("./pricing/catalog.ts");

  /** Traduce los errores del catálogo a respuestas, sin tragárselos. */
  async function conCatalogo(res: Response, fn: () => Promise<unknown>) {
    const { ErrorCatalogo } = await catalogo();
    try {
      res.json(await fn());
    } catch (e) {
      if (e instanceof ErrorCatalogo) {
        return err(res, e.codigo === "version_publicada" ? 409 : 400, e.codigo, e.message);
      }
      throw e;
    }
  }

  router.get("/pricing/catalog/sizes", ...requireConnectRole("analyst"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { listarMedidas } = await catalogo();
    res.json({ data: await listarMedidas(centro, String(req.query?.q ?? "")) });
  });

  router.post("/pricing/catalog/sizes", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { crearMedida } = await catalogo();
    await conCatalogo(res, () => crearMedida(centro, String(req.body?.medida ?? "")));
  });

  router.get("/pricing/catalog/brands", ...requireConnectRole("analyst"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { listarMarcas } = await catalogo();
    res.json({ data: await listarMarcas(centro) });
  });

  router.post("/pricing/catalog/brands", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { crearMarca } = await catalogo();
    await conCatalogo(res, () => crearMarca(centro, String(req.body?.marca ?? ""), req.body?.code ?? null));
  });

  router.get("/pricing/catalog/versions/:versionId/groups", ...requireConnectRole("analyst"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { listarGrupos } = await catalogo();
    res.json({ data: await listarGrupos(centro, Number(req.params.versionId)) });
  });

  router.post("/pricing/catalog/versions/:versionId/groups", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { guardarGrupo } = await catalogo();
    await conCatalogo(res, async () => {
      const g = await guardarGrupo(centro, Number(req.params.versionId), {
        code: String(req.body?.code ?? ""), name: String(req.body?.name ?? req.body?.code ?? ""),
        marcas: Array.isArray(req.body?.marcas) ? req.body.marcas.map(String) : [],
      });
      await auditConnect({ req, action: "pricing.catalog.group_saved", resourceType: "tariff_version",
        resourceId: Number(req.params.versionId), detail: { code: g.code, marcas: g.marcas.length } });
      return g;
    });
  });

  router.get("/pricing/catalog/versions/:versionId/tire-prices", ...requireConnectRole("analyst"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { listarPrecios } = await catalogo();
    res.json({ data: await listarPrecios(centro, Number(req.params.versionId)) });
  });

  router.post("/pricing/catalog/versions/:versionId/tire-prices", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { crearPrecio } = await catalogo();
    await conCatalogo(res, async () => {
      const p = await crearPrecio(centro, Number(req.params.versionId), {
        medida: req.body?.medida ?? null,
        marca: req.body?.marca ?? null,
        grupoMarca: req.body?.grupoMarca ?? null,
        posicion: req.body?.posicion ?? null,
        modeloPrecio: String(req.body?.modeloPrecio ?? ""),
        importeNeto: req.body?.importeNeto ?? null,
        descuentoPorcentaje: req.body?.descuentoPorcentaje ?? null,
        baremoId: req.body?.baremoId != null ? Number(req.body.baremoId) : null,
        prioridad: req.body?.prioridad != null ? Number(req.body.prioridad) : 0,
      });
      await auditConnect({ req, action: "pricing.catalog.tire_price_created", resourceType: "tariff_version",
        resourceId: Number(req.params.versionId), detail: { id: p.id, medida: p.tireSizeCode, marca: p.brandName } });
      return p;
    });
  });

  /**
   * Carga en lote: pegar la tabla del proveedor de una vez.
   *
   * Un catálogo real son ciento y pico filas por lado; de una en una no las
   * mete nadie. Se valida todo antes de escribir nada, y si algo falla se
   * devuelve qué fila y por qué sin haber tocado la base.
   */
  router.post("/pricing/catalog/versions/:versionId/tire-prices/bulk", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { crearPreciosEnLote } = await catalogo();
    const filas = Array.isArray(req.body?.filas) ? req.body.filas : [];

    await conCatalogo(res, async () => {
      const r = await crearPreciosEnLote(centro, Number(req.params.versionId), filas,
        { reemplazar: req.body?.reemplazar === true });
      if (r.escritas > 0 || r.borradas > 0) {
        await auditConnect({ req, action: "pricing.catalog.tire_prices_bulk", resourceType: "tariff_version",
          resourceId: Number(req.params.versionId), detail: r });
      }
      return r;
    });
  });

  router.delete("/pricing/catalog/tire-prices/:priceId", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { desactivarPrecio } = await catalogo();
    await conCatalogo(res, async () => {
      const ok = await desactivarPrecio(centro, Number(req.params.priceId));
      if (ok) {
        await auditConnect({ req, action: "pricing.catalog.tire_price_disabled", resourceType: "tariff_tire_price",
          resourceId: Number(req.params.priceId), detail: {} });
      }
      return { ok };
    });
  });

  router.get("/pricing/catalog/price-lists", ...requireConnectRole("analyst"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { listarBaremos } = await catalogo();
    res.json({ data: await listarBaremos(centro) });
  });

  router.post("/pricing/catalog/price-lists", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { crearBaremo } = await catalogo();
    await conCatalogo(res, () => crearBaremo(centro, {
      marca: String(req.body?.marca ?? ""),
      nombre: String(req.body?.nombre ?? ""),
      vigenteDesdeMs: Number(req.body?.vigenteDesdeMs ?? Date.now()),
      vigenteHastaMs: req.body?.vigenteHastaMs != null ? Number(req.body.vigenteHastaMs) : null,
      fuente: req.body?.fuente ?? null,
    }));
  });

  router.post("/pricing/catalog/price-lists/:listId/lines", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { cargarLineasBaremo } = await catalogo();
    const lineas = Array.isArray(req.body?.lineas) ? req.body.lineas : [];
    await conCatalogo(res, async () => {
      const r = await cargarLineasBaremo(centro, Number(req.params.listId), lineas);
      await auditConnect({ req, action: "pricing.catalog.price_list_loaded", resourceType: "manufacturer_price_list",
        resourceId: Number(req.params.listId), detail: r });
      return r;
    });
  });

  /**
   * Datos del vehículo, editables en cualquier momento.
   *
   * El PATCH general solo admite borrador o pendiente de asignación, y con
   * razón: cambiar la ubicación o el tipo de servicio con el taller ya en
   * camino descuadra la operación. Pero la ficha del vehículo no es
   * operativa, es descriptiva, y en la práctica llega tarde: se abre la
   * asistencia con una llamada, y la matrícula, la marca y el modelo se
   * confirman después. Con la restricción general, esas fichas se quedaban
   * incompletas para siempre.
   *
   * Se mezcla con lo que ya hubiera: mandar solo la matrícula no borra el
   * resto. Y si la asistencia ya está inyectada en el core, la matrícula y la
   * descripción se actualizan también allí, que es de donde beben el taller
   * FULL y el informe. La matrícula del remolque, solo si viene en la petición.
   */
  router.patch("/assistances/:id/vehicle", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const id = Number(req.params.id);
    const cur = await db.query(
      `SELECT status, vehicle, "coreAssistanceId" FROM connect_assistances WHERE id = $1`, [id],
    );
    if (!cur.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");
    if (cur.rows[0].status === "cancelled") {
      return err(res, 409, "invalid_state", "La asistencia está cancelada");
    }

    const vehiculo = normalizarVehiculo(leerJson(cur.rows[0].vehicle), req.body ?? {});

    const r = await db.query(
      `UPDATE connect_assistances SET vehicle = $1, "updatedAtMs" = $2 WHERE id = $3 RETURNING vehicle`,
      [JSON.stringify(vehiculo), Date.now(), id],
    );

    if (cur.rows[0].coreAssistanceId) {
      // El remolque solo se pisa si esta petición lo trae: si no, manda lo que
      // el taller haya escrito en su lado.
      const traeRemolque = req.body != null && typeof req.body === "object" && "trailerPlate" in req.body;
      await db.query(
        `UPDATE roadside_assistances
            SET plate = $1, "vehicleDescription" = COALESCE($2, "vehicleDescription"), "updatedAtMs" = $3,
                "plateRemolque" = CASE WHEN $5::boolean THEN $6::text ELSE "plateRemolque" END
          WHERE id = $4`,
        [
          vehiculo.plate ?? "",
          descripcionVehiculo(vehiculo),
          Date.now(), cur.rows[0].coreAssistanceId,
          traeRemolque, vehiculo.trailerPlate ?? null,
        ],
      ).catch((e: any) => console.error("[Connect] vehículo → core:", e?.message));
    }

    await auditConnect({
      req, action: "assistance.vehicle_updated", resourceType: "assistance", resourceId: id,
      detail: { plate: vehiculo.plate, make: vehiculo.make, model: vehiculo.model },
    });
    publish({ kind: "status", assistanceId: id, status: cur.rows[0].status });
    res.json(leerJson(r.rows[0].vehicle));
  });

  // Enviar borrador
  router.post("/assistances/:id/submit", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const id = Number(req.params.id);
    try {
      await submitDraft(id);
      await auditConnect({ req, action: "assistance.submitted", resourceType: "assistance", resourceId: id });
      const r = await db.query(`SELECT * FROM connect_assistances WHERE id = $1`, [id]);
      res.json(r.rows[0]);
    } catch (e: any) {
      if (e instanceof InvalidTransitionError) return err(res, 409, "invalid_state_transition", e.message);
      return err(res, 422, "validation_failed", e?.message || "No se pudo enviar el borrador");
    }
  });

  // Buscar y asignar proveedor automáticamente (la selección manual llega en S3)
  router.post("/assistances/:id/search-provider", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const id = Number(req.params.id);
    try {
      await assignAssistance(id);
      await auditConnect({ req, action: "assistance.provider_search", resourceType: "assistance", resourceId: id });
      const r = await db.query(`SELECT * FROM connect_assistances WHERE id = $1`, [id]);
      res.json(r.rows[0]);
    } catch (e: any) {
      return err(res, 409, "assignment_error", e?.message || "No se pudo buscar proveedor");
    }
  });

  // Comparador: candidatos ordenados con score y explicación
  router.get("/assistances/:id/candidates", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const id = Number(req.params.id);
    const a = await db.query(`SELECT * FROM connect_assistances WHERE id = $1`, [id]);
    if (!a.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");
    if (a.rows[0].latitude == null || a.rows[0].longitude == null) {
      return err(res, 422, "no_coordinates", "La asistencia no tiene coordenadas; añádelas para buscar candidatos");
    }
    const excluded = await db.query(
      `SELECT DISTINCT "workshopId" FROM connect_assignments WHERE "assistanceId" = $1 AND status IN ('rejected','expired','withdrawn')`,
      [id],
    );
    const candidates = await findCandidates(
      a.rows[0].latitude, a.rows[0].longitude, a.rows[0].serviceType,
      excluded.rows.map((x) => x.workshopId),
    );

    /*
     * Festivo y precio de cada candidato.
     *
     * La central trabaja 365 días 24 horas, pero los talleres no: cada uno
     * tiene los festivos de su comunidad y los de su municipio. El operador
     * necesita verlo ANTES de llamar, porque con esa información puede elegir
     * otro taller cercano que sí esté trabajando, y de paso más barato.
     *
     * El precio se calcula solo para los primeros: cada estimación son varias
     * consultas, y nadie compara treinta talleres. Los de más abajo salen sin
     * precio en vez de hacer esperar a la pantalla.
     */
    const centro = a.rows[0].controlCenterId;
    const conPrecio = req.query.conPrecio !== "0";
    const TOPE = 8;

    let calendarios = new Map<number, any>();
    if (centro != null && candidates.length > 0) {
      const { calendarioDeTalleres } = await import("./workshopCalendar.ts");
      const cuando = a.rows[0].serviceOrderedAtMs ?? Date.now();
      calendarios = await calendarioDeTalleres(
        Number(centro), candidates.map((c) => c.workshopId), new Date(Number(cuando)));
    }

    const { estimar } = await import("./pricing/service.ts");
    const { formatear } = await import("./pricing/money.ts");
    const verMargen = puedeEconomico(req.connectUser?.role as ConnectRole, "ver_margen");

    const data = await Promise.all(candidates.map(async (c, i) => {
      const cal = calendarios.get(c.workshopId);
      let precio: Record<string, unknown> | null = null;

      if (conPrecio && i < TOPE && centro != null) {
        try {
          const r = await estimar(id, { workshopId: c.workshopId, distanceKm: c.distanceKm });
          if (r) {
            precio = {
              saleTotal: r.ventaTotal == null ? null : formatear(r.ventaTotal, 2),
              purchaseTotal: r.compraTotal == null ? null : formatear(r.compraTotal, 2),
              grossMargin: verMargen && r.margen != null ? formatear(r.margen, 2) : null,
              rule: r.venta?.regla?.name ?? r.compra?.regla?.name ?? null,
              currency: r.currency,
            };
          }
        } catch {
          // Un candidato sin tarifa no puede tumbar el comparador: sale sin precio
        }
      }

      return {
        ...c,
        festivo: cal
          ? { esFestivo: cal.esFestivo, festivos: cal.festivos,
              regionName: cal.regionName, regionDesconocida: cal.regionDesconocida }
          : null,
        precio,
      };
    }));

    res.json({ data, precioHasta: conPrecio ? Math.min(TOPE, candidates.length) : 0 });
  });

  // Historial de ofertas/asignaciones de la asistencia
  router.get("/assistances/:id/assignments", ...requireConnectRole("analyst"), deMiCentro, async (req, res) => {
    const r = await db.query(
      `SELECT asg.*, w.name AS "workshopName", pc.name AS "providerName",
              rej."reasonCode", rej.comment AS "rejectionComment"
         FROM connect_assignments asg
         JOIN connect_workshops w ON w.id = asg."workshopId"
         LEFT JOIN connect_provider_companies pc ON pc.id = asg."providerCompanyId"
         LEFT JOIN connect_rejections rej ON rej."assignmentId" = asg.id
        WHERE asg."assistanceId" = $1 ORDER BY asg.id DESC`,
      [Number(req.params.id)],
    );
    res.json({ data: r.rows });
  });

  // Asignación manual a un taller (directa u oferta según autorización o forzado)
  router.post("/assistances/:id/assign", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const u = req.connectUser!;
    const id = Number(req.params.id);
    const workshopId = Number(req.body?.workshopId);
    const mode = req.body?.mode === "offer" ? "offer" : req.body?.mode === "direct" ? "direct" : "auto";
    if (!workshopId) return err(res, 422, "validation_failed", "workshopId es obligatorio");
    try {
      await offerToWorkshop(id, workshopId, { mode, byUserId: u.id, byName: u.name });
      await auditConnect({ req, action: "assistance.assigned_manual", resourceType: "assistance", resourceId: id, detail: { workshopId, mode } });
      const r = await db.query(`SELECT * FROM connect_assistances WHERE id = $1`, [id]);
      res.json(r.rows[0]);
    } catch (e: any) {
      if (e instanceof InvalidTransitionError) return err(res, 409, "invalid_state_transition", e.message);
      return err(res, 409, "assignment_error", e?.message || "No se pudo asignar");
    }
  });

  // Aceptación telefónica / rechazo registrado por el operador
  router.post("/assignments/:id/accept", ...requireConnectRole("operator"), asignacionDeMiCentro, async (req, res) => {
    const u = req.connectUser!;
    try {
      await acceptAssignment(Number(req.params.id), `${u.name} (aceptación telefónica)`);
      await auditConnect({ req, action: "assignment.accepted_by_operator", resourceType: "assignment", resourceId: Number(req.params.id) });
      res.json({ ok: true });
    } catch (e: any) { return err(res, 409, "assignment_error", e?.message); }
  });

  router.post("/assignments/:id/reject", ...requireConnectRole("operator"), asignacionDeMiCentro, async (req, res) => {
    const u = req.connectUser!;
    const { reasonCode, comment } = req.body ?? {};
    if (!reasonCode) return err(res, 422, "validation_failed", "reasonCode es obligatorio");
    try {
      await rejectAssignment(Number(req.params.id), { reasonCode, comment, actorName: `${u.name} (en nombre del proveedor)` });
      await auditConnect({ req, action: "assignment.rejected_by_operator", resourceType: "assignment", resourceId: Number(req.params.id), detail: { reasonCode } });
      res.json({ ok: true });
    } catch (e: any) { return err(res, 409, "assignment_error", e?.message); }
  });

  // Reasignación
  router.post("/assistances/:id/reassign", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const u = req.connectUser!;
    const reason = String(req.body?.reason || "").trim();
    if (!reason) return err(res, 422, "validation_failed", "El motivo de la reasignación es obligatorio");
    try {
      await withdrawAndReassign(Number(req.params.id), reason, u.name);
      await auditConnect({ req, action: "assistance.reassigned", resourceType: "assistance", resourceId: Number(req.params.id), detail: { reason } });
      const r = await db.query(`SELECT * FROM connect_assistances WHERE id = $1`, [Number(req.params.id)]);
      res.json(r.rows[0]);
    } catch (e: any) { return err(res, 409, "assignment_error", e?.message); }
  });

  // ── Portal del proveedor (rol provider_user) ──────────────

  router.get("/provider/offers", ...requireProviderUser(), async (req, res) => {
    const u = req.connectUser!;
    const r = await db.query(
      `SELECT asg.id, asg.status, asg."sentAtMs", asg."acceptDeadlineMs", asg.explanation,
              ca.id AS "assistanceId", ca."serviceType", ca.priority, ca.address,
              ca."customerName", ca.description, w.name AS "workshopName"
         FROM connect_assignments asg
         JOIN connect_assistances ca ON ca.id = asg."assistanceId"
         JOIN connect_workshops w ON w.id = asg."workshopId"
        WHERE ($1::int IS NULL OR asg."providerCompanyId" = $1)
        ORDER BY asg.id DESC LIMIT 100`,
      [u.role === "provider_user" ? u.providerCompanyId : null],
    );
    res.json({ data: r.rows });
  });

  router.post("/provider/offers/:id/accept", ...requireProviderUser(), asignacionDeMiCentro, async (req, res) => {
    const u = req.connectUser!;
    const asg = await db.query(`SELECT "providerCompanyId" FROM connect_assignments WHERE id = $1`, [Number(req.params.id)]);
    if (!asg.rows[0]) return err(res, 404, "not_found", "Oferta no encontrada");
    if (u.role === "provider_user" && asg.rows[0].providerCompanyId !== u.providerCompanyId) {
      return err(res, 403, "forbidden", "La oferta no pertenece a tu empresa");
    }
    try {
      await acceptAssignment(Number(req.params.id), u.name || u.email);
      await auditConnect({ req, action: "assignment.accepted_by_provider", resourceType: "assignment", resourceId: Number(req.params.id) });
      res.json({ ok: true });
    } catch (e: any) { return err(res, 409, "assignment_error", e?.message); }
  });

  router.post("/provider/offers/:id/reject", ...requireProviderUser(), asignacionDeMiCentro, async (req, res) => {
    const u = req.connectUser!;
    const { reasonCode, comment } = req.body ?? {};
    if (!reasonCode) return err(res, 422, "validation_failed", "El motivo de rechazo es obligatorio");
    const asg = await db.query(`SELECT "providerCompanyId" FROM connect_assignments WHERE id = $1`, [Number(req.params.id)]);
    if (!asg.rows[0]) return err(res, 404, "not_found", "Oferta no encontrada");
    if (u.role === "provider_user" && asg.rows[0].providerCompanyId !== u.providerCompanyId) {
      return err(res, 403, "forbidden", "La oferta no pertenece a tu empresa");
    }
    try {
      await rejectAssignment(Number(req.params.id), { reasonCode, comment, actorName: u.name || u.email });
      await auditConnect({ req, action: "assignment.rejected_by_provider", resourceType: "assignment", resourceId: Number(req.params.id), detail: { reasonCode } });
      res.json({ ok: true });
    } catch (e: any) { return err(res, 409, "assignment_error", e?.message); }
  });

  // Cancelar
  router.post("/assistances/:id/cancel", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const id = Number(req.params.id);
    const reason = String(req.body?.reason || "").trim();
    if (!reason) return err(res, 422, "validation_failed", "El motivo de cancelación es obligatorio");
    const cur = await db.query(`SELECT status, "coreAssistanceId" FROM connect_assistances WHERE id = $1`, [id]);
    if (!cur.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");
    try {
      await transition(id, "cancelled", "user", reason);
      await db.query(`UPDATE connect_assistances SET "cancelReason" = $1 WHERE id = $2`, [reason, id]);
      if (cur.rows[0].coreAssistanceId) {
        const now = Date.now();
        await db.query(
          `UPDATE roadside_assistances SET status = 'cancelada', "cancelledAtMs" = $1, "updatedAtMs" = $1 WHERE id = $2 AND status <> 'finalizada'`,
          [now, cur.rows[0].coreAssistanceId],
        );
        await db.query(
          `INSERT INTO roadside_assistance_events ("assistanceId", status, note, "createdBy", "createdAtMs")
           VALUES ($1, 'cancelada', $2, 'connect-pro', $3)`,
          [cur.rows[0].coreAssistanceId, reason, now],
        );
      }
      await auditConnect({ req, action: "assistance.cancelled", resourceType: "assistance", resourceId: id, detail: { reason } });
      const r = await db.query(`SELECT * FROM connect_assistances WHERE id = $1`, [id]);
      res.json(r.rows[0]);
    } catch (e: any) {
      if (e instanceof InvalidTransitionError) return err(res, 409, "invalid_state_transition", e.message);
      throw e;
    }
  });

  // ── Autorizaciones centro ↔ empresa ───────────────────────

  router.get("/authorizations", ...requireConnectRole("analyst"), async (req, res) => {
    const u = req.connectUser!;
    const r = await db.query(
      `SELECT a.*, pc.name AS "providerName", b.name AS "branchName"
         FROM connect_provider_authorizations a
         JOIN connect_provider_companies pc ON pc.id = a."providerCompanyId"
         LEFT JOIN connect_branches b ON b.id = a."branchId"
        WHERE ($1::int IS NULL OR a."controlCenterId" = $1)
        ORDER BY pc.name`,
      [u.role === "superadmin" ? null : u.controlCenterId],
    );
    res.json({ data: r.rows });
  });

  router.post("/authorizations", ...requireConnectRole("cc_admin"), async (req, res) => {
    const u = req.connectUser!;
    const { providerCompanyId, branchId, serviceTypes, preferred, slaAcceptMin, slaArrivalMin, maxConcurrent } = req.body ?? {};
    if (!providerCompanyId) return err(res, 422, "validation_failed", "providerCompanyId es obligatorio");
    const now = Date.now();
    const r = await db.query(
      `INSERT INTO connect_provider_authorizations
         ("controlCenterId", "providerCompanyId", "branchId", "serviceTypes", preferred,
          "slaAcceptMin", "slaArrivalMin", "maxConcurrent", "createdAtMs", "updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
       ON CONFLICT ("controlCenterId", "providerCompanyId", "branchId")
       DO UPDATE SET status = 'active', "serviceTypes" = EXCLUDED."serviceTypes",
                     preferred = EXCLUDED.preferred, "updatedAtMs" = EXCLUDED."updatedAtMs"
       RETURNING *`,
      [
        u.controlCenterId, Number(providerCompanyId), branchId ?? null,
        JSON.stringify(Array.isArray(serviceTypes) ? serviceTypes : []),
        preferred === true, slaAcceptMin ?? null, slaArrivalMin ?? null, maxConcurrent ?? null, now,
      ],
    );
    await auditConnect({ req, action: "authorization.upserted", resourceType: "authorization", resourceId: r.rows[0].id });
    res.status(201).json(r.rows[0]);
  });

  router.patch("/authorizations/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const { status, preferred, excluded, requiresAcceptance, acceptTimeoutMin } = req.body ?? {};
    const r = await db.query(
      `UPDATE connect_provider_authorizations
          SET status = COALESCE($1, status), preferred = COALESCE($2, preferred),
              excluded = COALESCE($3, excluded),
              "requiresAcceptance" = COALESCE($4, "requiresAcceptance"),
              "acceptTimeoutMin" = COALESCE($5, "acceptTimeoutMin"), "updatedAtMs" = $6
        WHERE id = $7
          -- Solo las autorizaciones de la central de quien edita (el superadministrador, todas).
          AND ($8::int IS NULL OR "controlCenterId" = $8)
        RETURNING *`,
      [status ?? null, preferred ?? null, excluded ?? null, requiresAcceptance ?? null,
       acceptTimeoutMin != null ? Number(acceptTimeoutMin) : null, Date.now(), Number(req.params.id), centroDe(req)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Autorización no encontrada");
    await auditConnect({ req, action: "authorization.updated", resourceType: "authorization", resourceId: r.rows[0].id, detail: req.body });
    res.json(r.rows[0]);
  });

  // ── Usuarios ──────────────────────────────────────────────

  router.get("/users", ...requireConnectRole("cc_admin"), async (req, res) => {
    const u = req.connectUser!;
    const r = await db.query(
      `SELECT id, "controlCenterId", email, name, role, "providerCompanyId", active, "createdAtMs"
         FROM connect_users
        WHERE $1::int IS NULL OR "controlCenterId" = $1
        ORDER BY name, email`,
      [u.role === "superadmin" ? null : u.controlCenterId],
    );
    res.json({ data: r.rows });
  });

  /*
   * Roles que un cc_admin puede conceder. `superadmin` NO está, a propósito:
   * atraviesa todas las centrales y solo se da desde dentro de la plataforma.
   */
  const ROLES_ASIGNABLES = ["cc_admin", "supervisor", "operator", "analyst", "provider_user"];

  router.post("/users", ...requireConnectRole("cc_admin"), async (req, res) => {
    const u = req.connectUser!;
    const { email, name, role, providerCompanyId } = req.body ?? {};
    const validRoles = ROLES_ASIGNABLES;
    if (!email?.trim() || !validRoles.includes(role)) {
      return err(res, 422, "validation_failed", `email y role (${validRoles.join(", ")}) son obligatorios`);
    }
    if (role === "provider_user" && !providerCompanyId) {
      return err(res, 422, "validation_failed", "provider_user requiere providerCompanyId");
    }
    const now = Date.now();
    try {
      const r = await db.query(
        `INSERT INTO connect_users ("controlCenterId", email, name, role, "providerCompanyId", "createdAtMs", "updatedAtMs")
         VALUES ($1,$2,$3,$4,$5,$6,$6) RETURNING id, email, name, role, "providerCompanyId", active`,
        [u.controlCenterId, email.trim().toLowerCase(), name ?? "", role, providerCompanyId ?? null, now],
      );
      await auditConnect({ req, action: "user.created", resourceType: "user", resourceId: r.rows[0].id, detail: { email, role } });
      res.status(201).json(r.rows[0]);
    } catch (e: any) {
      if (String(e?.message).includes("unique") || String(e?.code) === "23505") {
        return err(res, 409, "duplicate", "Ya existe un usuario con ese email");
      }
      throw e;
    }
  });

  router.patch("/users/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const u = req.connectUser!;
    const { role, active, name } = req.body ?? {};

    /*
     * Dos agujeros que tenía esta ruta, y los dos vienen de lo mismo: aceptaba
     * el cuerpo y el id tal cual.
     *
     * 1. `role` no se validaba —el POST de al lado sí lo hacía—, así que un
     *    cc_admin se mandaba `{"role":"superadmin"}` con su propio id y salía
     *    siendo superadministrador de Connect: `centroDe()` devuelve null para
     *    él, o sea todas las centrales, todas las tarifas, la facturación y los
     *    usuarios de todo el mundo. La cláusula `role <> 'superadmin'` de abajo
     *    solo protegía a los que YA lo eran.
     * 2. No filtraba por central, así que también podía desactivar o renombrar
     *    usuarios de otras centrales por id.
     *
     * Se añade además que nadie se cambie su propio rol: para eso está otro
     * cc_admin, y así un despiste no deja una central sin administrador.
     */
    if (role != null && !ROLES_ASIGNABLES.includes(role)) {
      return err(
        res,
        422,
        "validation_failed",
        `role debe ser uno de: ${ROLES_ASIGNABLES.join(", ")}`,
      );
    }
    if (role != null && Number(req.params.id) === u.id) {
      return err(res, 403, "forbidden", "No puedes cambiar tu propio rol");
    }

    const r = await db.query(
      `UPDATE connect_users
          SET role = COALESCE($1, role), active = COALESCE($2, active), name = COALESCE($3, name), "updatedAtMs" = $4
        WHERE id = $5
          AND role <> 'superadmin'
          AND ($6::int IS NULL OR "controlCenterId" = $6)
        RETURNING id, email, name, role, active`,
      [
        role ?? null,
        active ?? null,
        name ?? null,
        Date.now(),
        Number(req.params.id),
        u.role === "superadmin" ? null : u.controlCenterId,
      ],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Usuario no encontrado (o es superadmin)");
    await auditConnect({ req, action: "user.updated", resourceType: "user", resourceId: r.rows[0].id, detail: req.body });
    res.json(r.rows[0]);
  });

  // ── Clientes y tarifas (Fase 2 S2) ────────────────────────

  router.get("/clients", ...requireConnectRole("operator"), async (req, res) => {
    const u = req.connectUser!;
    const r = await db.query(
      `SELECT c.*,
              m.system AS "erpSystem", m.external_code AS "erpCode",
              COALESCE(m.sync_status, 'not_synced') AS "erpSyncStatus",
              m.last_sync_at_ms AS "erpLastSyncAtMs", m.last_sync_error AS "erpLastSyncError"
         FROM connect_clients c
         LEFT JOIN LATERAL (
           SELECT * FROM integration_mappings im
            WHERE im.entity_type = 'customer' AND im.mobilink_id = c.id::text
            ORDER BY im.updated_at_ms DESC LIMIT 1
         ) m ON true
        WHERE $1::int IS NULL OR c."controlCenterId" = $1
        ORDER BY c.name`,
      [u.role === "superadmin" ? null : u.controlCenterId],
    );
    res.json({ data: r.rows });
  });

  /**
   * Ficha de un cliente: sus datos y sus contactos. El aislamiento por centro
   * de control es el mismo que en el listado — un cc_admin no puede leer la
   * ficha de un cliente de otro centro.
   */
  router.get("/clients/:id", ...requireConnectRole("operator"), async (req, res) => {
    const u = req.connectUser!;
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return err(res, 422, "validation_failed", "Id no válido");
    const r = await db.query(
      `SELECT * FROM connect_clients
        WHERE id = $1 AND ($2::int IS NULL OR "controlCenterId" = $2)`,
      [id, u.role === "superadmin" ? null : u.controlCenterId],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Cliente no encontrado");
    const contactos = await db.query(
      `SELECT * FROM connect_workshop_contacts
        WHERE "ownerType" = 'client' AND "ownerId" = $1
        ORDER BY "isPrimary" DESC, name`,
      [id],
    );
    res.json({ client: r.rows[0], contacts: contactos.rows });
  });

  router.post("/clients", ...requireConnectRole("cc_admin"), async (req, res) => {
    const u = req.connectUser!;
    const b = req.body ?? {};
    if (!b.name?.trim()) return err(res, 422, "validation_failed", "El nombre es obligatorio");
    const now = Date.now();
    const r = await db.query(
      `INSERT INTO connect_clients ("controlCenterId", name, "taxId", "contactEmail", "contactPhone",
         "defaultSlaMinutes", "defaultPriority", notes, "createdAtMs", "updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING *`,
      [
        u.controlCenterId, b.name.trim(), b.taxId ?? null, b.contactEmail ?? null, b.contactPhone ?? null,
        b.defaultSlaMinutes != null ? Number(b.defaultSlaMinutes) : null,
        b.defaultPriority === "urgente" ? "urgente" : "normal", b.notes ?? null, now,
      ],
    );
    await auditConnect({ req, action: "client.created", resourceType: "client", resourceId: r.rows[0].id });
    res.status(201).json(r.rows[0]);
  });

  router.patch("/clients/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const b = req.body ?? {};
    const r = await db.query(
      `UPDATE connect_clients SET
         name = COALESCE($1, name), "contactEmail" = COALESCE($2, "contactEmail"),
         "contactPhone" = COALESCE($3, "contactPhone"),
         "defaultSlaMinutes" = COALESCE($4, "defaultSlaMinutes"),
         "defaultPriority" = COALESCE($5, "defaultPriority"),
         active = COALESCE($6, active), notes = COALESCE($7, notes), "updatedAtMs" = $8,
         -- Ficha fiscal y de facturación (campos nuevos al final: la lista es
         -- posicional y renumerarla desplazaría los datos en silencio)
         "taxId" = COALESCE($10, "taxId"),
         "legalName" = COALESCE($11, "legalName"),
         "commercialName" = COALESCE($12, "commercialName"),
         address = COALESCE($13, address),
         "postalCode" = COALESCE($14, "postalCode"),
         city = COALESCE($15, city),
         province = COALESCE($16, province),
         country = COALESCE($17, country),
         currency = COALESCE($18, currency),
         "paymentMethod" = COALESCE($19, "paymentMethod"),
         "paymentTerms" = COALESCE($20, "paymentTerms"),
         "billingPeriodicity" = COALESCE($21, "billingPeriodicity"),
         "billingGrouped" = COALESCE($22, "billingGrouped"),
         "referenceRequired" = COALESCE($23, "referenceRequired"),
         "purchaseOrderRequired" = COALESCE($24, "purchaseOrderRequired"),
         "costCenter" = COALESCE($25, "costCenter"),
         project = COALESCE($26, project),
         "billingSeries" = COALESCE($27, "billingSeries"),
         "taxConfig" = COALESCE($28, "taxConfig"),
         "billingNotes" = COALESCE($29, "billingNotes")
       WHERE id = $9
         -- Solo los clientes de la central de quien edita (el superadministrador, todos).
         AND ($30::int IS NULL OR "controlCenterId" = $30)
       RETURNING *`,
      [b.name ?? null, b.contactEmail ?? null, b.contactPhone ?? null,
       b.defaultSlaMinutes != null ? Number(b.defaultSlaMinutes) : null,
       b.defaultPriority ?? null, b.active ?? null, b.notes ?? null, Date.now(), Number(req.params.id),
       b.taxId ?? null, b.legalName ?? null, b.commercialName ?? null, b.address ?? null,
       b.postalCode ?? null, b.city ?? null, b.province ?? null, b.country ?? null,
       b.currency ?? null, b.paymentMethod ?? null, b.paymentTerms ?? null,
       b.billingPeriodicity ?? null, b.billingGrouped ?? null, b.referenceRequired ?? null,
       b.purchaseOrderRequired ?? null, b.costCenter ?? null, b.project ?? null,
       b.billingSeries ?? null, b.taxConfig ?? null, b.billingNotes ?? null, centroDe(req)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Cliente no encontrado");
    await auditConnect({ req, action: "client.updated", resourceType: "client", resourceId: Number(req.params.id), detail: b });
    res.json(r.rows[0]);
  });

  /*
   * El editor de tarifas por autorización (importe base + €/km) se ha
   * retirado: lo sustituye el motor de tarifas, que vive en Tarifas y sabe
   * franjas, festivos, zonas y los dos lados.
   *
   * La TABLA connect_tariff_lines se queda, y `finalizeAcceptedAssignment`
   * la sigue leyendo como respaldo cuando el motor no devuelve importe —una
   * empresa sin contrato de compra todavía—. Borrarla dejaría hoy mismo sin
   * coste a las asistencias de esas empresas, que es peor que arrastrar una
   * tabla. Lo que ya no se puede es escribir en ella: no tiene sentido dar de
   * alta datos nuevos en un sistema que se está retirando.
   */


  // Coste final de la asistencia (cierre administrativo)
  router.patch("/assistances/:id/costs", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const { finalCost } = req.body ?? {};
    if (finalCost == null || Number.isNaN(Number(finalCost))) {
      return err(res, 422, "validation_failed", "finalCost numérico es obligatorio");
    }
    const r = await db.query(
      `UPDATE connect_assistances SET "finalCost" = $1, "updatedAtMs" = $2 WHERE id = $3 RETURNING *`,
      [Number(finalCost), Date.now(), Number(req.params.id)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");
    await auditConnect({ req, action: "assistance.cost_set", resourceType: "assistance", resourceId: Number(req.params.id), detail: { finalCost } });
    res.json(r.rows[0]);
  });

  // ── Unidades móviles (Fase 3) ─────────────────────────────

  /*
   * Solo lo compartido. Una unidad que el taller no comparte no es un dato
   * que Central pueda manejar: su posicion, su matricula y su tecnico son de
   * la empresa propietaria, y el filtro va en el SQL y no en la pantalla
   * porque ocultar en el navegador deja el dato viajando en la respuesta,
   * donde cualquiera lo lee.
   */
  router.get("/mobile-units", ...requireConnectRole("operator"), async (_req, res) => {
    const r = await db.query(
      `SELECT mu.*, pc.name AS "providerName", ca."expedientNumber"
         FROM connect_mobile_units mu
         LEFT JOIN connect_provider_companies pc ON pc.id = mu."providerCompanyId"
         LEFT JOIN connect_assistances ca ON ca.id = mu."activeAssistanceId"
        WHERE mu."sharedWithCentral" = true
        ORDER BY mu.name`,
    );
    res.json({ data: r.rows });
  });

  /*
   * El cuadro de mando de qué se comparte: NOMBRE y poco más.
   *
   * Existe porque, con el filtro de arriba, una unidad que se deja de
   * compartir desaparece de la pantalla y nadie podría volver a activarla:
   * el interruptor se habría quedado del otro lado de la puerta que cierra.
   * Va sin posición, sin matrícula, sin técnico y sin estado — lo que hace
   * falta para decidir a quién se le devuelve el permiso y nada más — y solo
   * para quien administra la central.
   */
  router.get("/mobile-units/sharing", ...requireConnectRole("cc_admin"), async (req, res) => {
    const workshopId = req.query?.workshopId != null ? Number(req.query.workshopId) : null;
    const r = await db.query(
      `SELECT mu.id, mu.name, mu."sharedWithCentral", mu."sharedChangedBy", mu."sharedChangedAtMs"
         FROM connect_mobile_units mu
        WHERE ($1::int IS NULL OR mu."workshopId" = $1)
        ORDER BY mu."sharedWithCentral", mu.name`,
      [Number.isInteger(workshopId) && workshopId! > 0 ? workshopId : null],
    );
    res.json({ data: r.rows });
  });

  router.get("/mobile-units/:id/events", ...requireConnectRole("operator"), async (req, res) => {
    const r = await db.query(
      `SELECT * FROM connect_mobile_unit_events WHERE "unitId" = $1 ORDER BY id DESC LIMIT 100`,
      [Number(req.params.id)],
    );
    res.json({ data: r.rows });
  });

  // El taller decide qué unidades comparte con Central (auditable: quién y cuándo)
  router.patch("/mobile-units/:id/share", ...requireConnectRole("operator"), async (req, res) => {
    const u = req.connectUser!;
    const shared = req.body?.shared;
    if (typeof shared !== "boolean") return err(res, 422, "validation_failed", "shared (boolean) es obligatorio");
    const r = await db.query(
      `UPDATE connect_mobile_units
          SET "sharedWithCentral" = $1, "sharedChangedBy" = $2, "sharedChangedAtMs" = $3, "updatedAtMs" = $3
        WHERE id = $4 RETURNING *`,
      [shared, u.name, Date.now(), Number(req.params.id)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Unidad no encontrada");

    /*
     * Y en el core, si la furgoneta viene de alli. El sincronismo copia
     * `compartidoCentral` en cada pasada, asi que cambiarlo solo aqui duraba
     * hasta el siguiente minuto: el interruptor parecia funcionar y se volvia
     * atras solo. La decision del taller vive en Mobilink Assist; esto la
     * escribe alli.
     */
    if (r.rows[0].coreVehicleId != null) {
      await db.query(
        `UPDATE roadside_vehicles SET "compartidoCentral" = $1 WHERE id = $2`,
        [shared, Number(r.rows[0].coreVehicleId)],
      ).catch((e) => console.error("[Connect] compartir en el core:", e?.message));
    }

    await auditConnect({
      req, action: shared ? "mobile_unit.shared_with_central" : "mobile_unit.removed_from_central",
      resourceType: "mobile_unit", resourceId: Number(req.params.id),
    });
    res.json(r.rows[0]);
  });

  router.patch("/mobile-units/:id/status", ...requireConnectRole("operator"), async (req, res) => {
    const u = req.connectUser!;
    const { status, reason } = req.body ?? {};
    if (status && !reason?.trim()) {
      return err(res, 422, "validation_failed", "El motivo es obligatorio al fijar un estado manual");
    }
    try {
      await setManualStatus(Number(req.params.id), status ?? null, reason ?? null, u.name);
      await auditConnect({ req, action: "mobile_unit.status_set", resourceType: "mobile_unit", resourceId: Number(req.params.id), detail: { status, reason } });
      const r = await db.query(`SELECT * FROM connect_mobile_units WHERE id = $1`, [Number(req.params.id)]);
      res.json(r.rows[0]);
    } catch (e: any) {
      return err(res, 422, "validation_failed", e?.message);
    }
  });

  // ── Informes (por periodo, formato genérico columnas+filas) ──

  router.get("/reports/:kind", ...requireConnectRole("analyst"), async (req, res) => {
    const from = Number(req.query.from) || new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
    const to = Number(req.query.to) || Date.now();
    const kind = String(req.params.kind);
    const fmtMs = (v: unknown) => (v ? new Date(Number(v)).toISOString().replace("T", " ").slice(0, 16) : "");
    const min = (v: unknown) => (v != null ? Math.round(Number(v)) : "");

    if (kind === "actividad") {
      const r = await db.query(
        `SELECT ca.id, ca."expedientNumber", ca."createdAtMs",
                COALESCE(cl.name, ca."clientName", p.name) AS client,
                COALESCE(pc.name, w.name) AS provider,
                ca."serviceType", ca.priority, ca.status, ca.origin,
                acc.min AS accept_min, arr.min AS arrival_min, fin.min AS resolution_min
           FROM connect_assistances ca
           LEFT JOIN connect_clients cl ON cl.id = ca."clientId"
           LEFT JOIN connect_partners p ON p.id = ca."partnerId"
           LEFT JOIN connect_workshops w ON w.id = ca."workshopId"
           LEFT JOIN connect_provider_companies pc ON pc.id = w."providerCompanyId"
           LEFT JOIN LATERAL (SELECT (h2."occurredAtMs" - h1."occurredAtMs")/60000.0 AS min
              FROM connect_status_history h1 JOIN connect_status_history h2
                ON h1."assistanceId" = h2."assistanceId"
             WHERE h1."assistanceId" = ca.id AND h1."toStatus" = 'pending' AND h2."toStatus" = 'assigned' LIMIT 1) acc ON true
           LEFT JOIN LATERAL (SELECT (h2."occurredAtMs" - h1."occurredAtMs")/60000.0 AS min
              FROM connect_status_history h1 JOIN connect_status_history h2
                ON h1."assistanceId" = h2."assistanceId"
             WHERE h1."assistanceId" = ca.id AND h1."toStatus" = 'assigned' AND h2."toStatus" = 'arrived' LIMIT 1) arr ON true
           LEFT JOIN LATERAL (SELECT (h2."occurredAtMs" - h1."occurredAtMs")/60000.0 AS min
              FROM connect_status_history h1 JOIN connect_status_history h2
                ON h1."assistanceId" = h2."assistanceId"
             WHERE h1."assistanceId" = ca.id AND h1."toStatus" = 'arrived' AND h2."toStatus" = 'finished' LIMIT 1) fin ON true
          WHERE ca."createdAtMs" BETWEEN $1 AND $2 AND ca.status <> 'draft'
          ORDER BY ca.id`,
        [from, to],
      );
      return res.json({
        title: "Actividad de asistencias",
        columns: ["ID", "Expediente", "Fecha", "Cliente", "Proveedor", "Servicio", "Prioridad", "Estado", "Origen", "Min. asignación", "Min. llegada", "Min. resolución"],
        rows: r.rows.map((x) => [x.id, x.expedientNumber ?? "", fmtMs(x.createdAtMs), x.client ?? "", x.provider ?? "",
          x.serviceType, x.priority, x.status, x.origin, min(x.accept_min), min(x.arrival_min), min(x.resolution_min)]),
      });
    }

    if (kind === "sla") {
      const r = await db.query(
        `SELECT ca.id, ca."expedientNumber", ca."createdAtMs", ca."slaMinutes", ca."slaDeadlineAtMs",
                COALESCE(cl.name, ca."clientName") AS client, w.name AS workshop, ca.status,
                arr."occurredAtMs" AS arrived_at
           FROM connect_assistances ca
           LEFT JOIN connect_clients cl ON cl.id = ca."clientId"
           LEFT JOIN connect_workshops w ON w.id = ca."workshopId"
           LEFT JOIN LATERAL (SELECT "occurredAtMs" FROM connect_status_history
             WHERE "assistanceId" = ca.id AND "toStatus" = 'arrived' ORDER BY id LIMIT 1) arr ON true
          WHERE ca."createdAtMs" BETWEEN $1 AND $2 AND ca."slaDeadlineAtMs" IS NOT NULL
          ORDER BY ca.id`,
        [from, to],
      );
      return res.json({
        title: "Cumplimiento de SLA",
        columns: ["ID", "Expediente", "Fecha", "Cliente", "Taller", "SLA (min)", "Límite", "Llegada", "Resultado", "Desvío (min)"],
        rows: r.rows.map((x) => {
          const arrived = x.arrived_at ? Number(x.arrived_at) : null;
          const deadline = Number(x.slaDeadlineAtMs);
          const result = arrived == null
            ? (x.status === "cancelled" ? "cancelada" : Date.now() > deadline ? "incumplido (sin llegada)" : "en curso")
            : arrived <= deadline ? "cumplido" : "incumplido";
          const dev = arrived != null ? Math.round((arrived - deadline) / 60000) : "";
          return [x.id, x.expedientNumber ?? "", fmtMs(x.createdAtMs), x.client ?? "", x.workshop ?? "",
            x.slaMinutes ?? "", fmtMs(deadline), fmtMs(arrived), result, dev];
        }),
      });
    }

    if (kind === "rechazos") {
      const r = await db.query(
        `SELECT rj."createdAtMs", rj."reasonCode", rr.label, rj.comment, rj."responseMs",
                rj."rejectedBy", w.name AS workshop, rj."assistanceId"
           FROM connect_rejections rj
           LEFT JOIN connect_rejection_reasons rr ON rr.code = rj."reasonCode"
           LEFT JOIN connect_workshops w ON w.id = rj."workshopId"
          WHERE rj."createdAtMs" BETWEEN $1 AND $2 ORDER BY rj.id`,
        [from, to],
      );
      return res.json({
        title: "Rechazos de ofertas",
        columns: ["Fecha", "Asistencia", "Taller", "Motivo", "Comentario", "Respondió en (min)", "Por"],
        rows: r.rows.map((x) => [fmtMs(x.createdAtMs), x.assistanceId, x.workshop ?? "",
          x.label ?? x.reasonCode, x.comment ?? "", min(Number(x.responseMs) / 60000), x.rejectedBy ?? ""]),
      });
    }

    if (kind === "incidencias") {
      const r = await db.query(
        `SELECT i.*, pc.name AS provider, u.name AS owner
           FROM connect_incidents i
           LEFT JOIN connect_provider_companies pc ON pc.id = i."providerCompanyId"
           LEFT JOIN connect_users u ON u.id = i."ownerUserId"
          WHERE i."createdAtMs" BETWEEN $1 AND $2 ORDER BY i.id`,
        [from, to],
      );
      return res.json({
        title: "Incidencias",
        columns: ["ID", "Fecha", "Tipo", "Gravedad", "Estado", "Asistencia", "Proveedor", "Responsable", "Descripción", "Resolución", "Resuelta"],
        rows: r.rows.map((x) => [x.id, fmtMs(x.createdAtMs), x.type, x.severity, x.status,
          x.assistanceId ?? "", x.provider ?? "", x.owner ?? "", x.description, x.resolution ?? "", fmtMs(x.resolvedAtMs)]),
      });
    }

    if (kind === "proveedores") {
      const r = await db.query(
        `SELECT w.name AS workshop, pc.name AS provider, w."currentScore",
                COUNT(*) FILTER (WHERE asg."sentAtMs" BETWEEN $1 AND $2)::int AS offered,
                COUNT(*) FILTER (WHERE asg."sentAtMs" BETWEEN $1 AND $2 AND asg.status = 'accepted')::int AS accepted,
                COUNT(*) FILTER (WHERE asg."sentAtMs" BETWEEN $1 AND $2 AND asg.status IN ('rejected','expired'))::int AS declined,
                (SELECT COUNT(*)::int FROM connect_assistances ca WHERE ca."workshopId" = w.id
                   AND ca."createdAtMs" BETWEEN $1 AND $2 AND ca.status IN ('finished','at_workshop')) AS finished,
                (SELECT COALESCE(SUM(COALESCE(ca."finalCost", ca."estimatedCost")), 0) FROM connect_assistances ca
                  WHERE ca."workshopId" = w.id AND ca."createdAtMs" BETWEEN $1 AND $2 AND ca.status IN ('finished','at_workshop')) AS revenue
           FROM connect_workshops w
           LEFT JOIN connect_provider_companies pc ON pc.id = w."providerCompanyId"
           LEFT JOIN connect_assignments asg ON asg."workshopId" = w.id
          GROUP BY w.id, pc.name ORDER BY w.name`,
        [from, to],
      );
      return res.json({
        title: "Rendimiento de proveedores",
        columns: ["Taller", "Empresa", "Score", "Ofertadas", "Aceptadas", "Rechazadas/exp.", "Finalizadas", "Importe (€)"],
        rows: r.rows.map((x) => [x.workshop, x.provider ?? "", Math.round(x.currentScore),
          x.offered, x.accepted, x.declined, x.finished, Number(x.revenue).toFixed(2)]),
      });
    }

    return err(res, 404, "not_found", "Informe no disponible. Tipos: actividad, sla, rechazos, incidencias, proveedores");
  });

  // ── Facturación (Fase 2 S3) ───────────────────────────────

  router.get("/billing/summary", ...requireConnectRole("cc_admin"), async (req, res) => {
    const from = Number(req.query.from) || new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
    const to = Number(req.query.to) || Date.now();
    const centro = centroDe(req);
    const [byClient, byProvider, totals] = await Promise.all([
      db.query(
        `SELECT COALESCE(c.name, ca."clientName", p.name, 'Sin cliente') AS name,
                COUNT(*)::int AS services,
                COALESCE(SUM(COALESCE(ca."finalCost", ca."estimatedCost")), 0) AS amount,
                COUNT(*) FILTER (WHERE ca."invoicedAtMs" IS NOT NULL)::int AS invoiced
           FROM connect_assistances ca
           LEFT JOIN connect_clients c ON c.id = ca."clientId"
           LEFT JOIN connect_partners p ON p.id = ca."partnerId"
          WHERE ca.status IN ('finished','at_workshop') AND ca."createdAtMs" BETWEEN $1 AND $2
            AND ($3::int IS NULL OR ca."controlCenterId" = $3)
          GROUP BY 1 ORDER BY amount DESC`,
        [from, to, centro],
      ),
      db.query(
        `SELECT COALESCE(pc.name, w.name, 'Sin proveedor') AS name,
                COUNT(*)::int AS services,
                COALESCE(SUM(COALESCE(ca."finalCost", ca."estimatedCost")), 0) AS amount,
                COUNT(*) FILTER (WHERE ca."invoicedAtMs" IS NOT NULL)::int AS invoiced
           FROM connect_assistances ca
           LEFT JOIN connect_workshops w ON w.id = ca."workshopId"
           LEFT JOIN connect_provider_companies pc ON pc.id = w."providerCompanyId"
          WHERE ca.status IN ('finished','at_workshop') AND ca."createdAtMs" BETWEEN $1 AND $2
            AND ($3::int IS NULL OR ca."controlCenterId" = $3)
          GROUP BY 1 ORDER BY amount DESC`,
        [from, to, centro],
      ),
      db.query(
        `SELECT COUNT(*)::int AS services,
                COALESCE(SUM(COALESCE("finalCost", "estimatedCost")), 0) AS amount,
                COUNT(*) FILTER (WHERE "finalCost" IS NULL)::int AS without_final,
                COUNT(*) FILTER (WHERE "invoicedAtMs" IS NULL)::int AS pending_invoice
           FROM connect_assistances
          WHERE status IN ('finished','at_workshop') AND "createdAtMs" BETWEEN $1 AND $2
            AND ($3::int IS NULL OR "controlCenterId" = $3)`,
        [from, to, centro],
      ),
    ]);
    res.json({ from, to, totals: totals.rows[0], by_client: byClient.rows, by_provider: byProvider.rows });
  });

  router.get("/billing/lines", ...requireConnectRole("cc_admin"), async (req, res) => {
    const from = Number(req.query.from) || new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
    const to = Number(req.query.to) || Date.now();
    const r = await db.query(
      `SELECT ca.id, ca."expedientNumber", ca."externalReference", ca."serviceType", ca."createdAtMs",
              COALESCE(c.name, ca."clientName", p.name) AS "clientName",
              COALESCE(pc.name, w.name) AS "providerName",
              ca."customerName", ca."estimatedCost", ca."finalCost", ca."costCurrency", ca."invoicedAtMs"
         FROM connect_assistances ca
         LEFT JOIN connect_clients c ON c.id = ca."clientId"
         LEFT JOIN connect_partners p ON p.id = ca."partnerId"
         LEFT JOIN connect_workshops w ON w.id = ca."workshopId"
         LEFT JOIN connect_provider_companies pc ON pc.id = w."providerCompanyId"
        WHERE ca.status IN ('finished','at_workshop') AND ca."createdAtMs" BETWEEN $1 AND $2
          AND ($3::int IS NULL OR ca."controlCenterId" = $3)
        ORDER BY ca.id DESC LIMIT 1000`,
      [from, to, centroDe(req)],
    );
    res.json({ data: r.rows, from, to });
  });

  router.post("/billing/mark-invoiced", ...requireConnectRole("cc_admin"), async (req, res) => {
    const ids: number[] = Array.isArray(req.body?.assistanceIds) ? req.body.assistanceIds.map(Number).filter(Boolean) : [];
    if (ids.length === 0) return err(res, 422, "validation_failed", "assistanceIds es obligatorio");
    const r = await db.query(
      `UPDATE connect_assistances SET "invoicedAtMs" = $1
        WHERE id = ANY($2::int[]) AND status = 'finished' AND "invoicedAtMs" IS NULL
          AND ($3::int IS NULL OR "controlCenterId" = $3)
        RETURNING id`,
      [Date.now(), ids, centroDe(req)],
    );
    await auditConnect({ req, action: "billing.marked_invoiced", detail: { count: r.rows.length, ids: r.rows.map((x) => x.id) } });
    res.json({ marked: r.rows.length });
  });

  // ── Facturación desde el motor de tarifas ────────────────────────────────

  /*
   * Lo de arriba factura contra `finalCost`, un número suelto por asistencia
   * sin desglose ni lado. Esto factura contra las LÍNEAS del motor, que traen
   * concepto a concepto lo que se le cobra al cliente y lo que el taller le
   * cobra a la central. Conviven a propósito: hay servicios pactados a mano
   * que no pasan por el motor, y romper la facturación de siempre para
   * estrenar la nueva no le hace falta a nadie.
   */

  /** Mes en curso si no se dice otra cosa. */
  function periodoDe(req: Request) {
    const ahora = new Date();
    return {
      controlCenterId: centroDe(req),
      desdeMs: Number(req.query.from) || new Date(ahora.getFullYear(), ahora.getMonth(), 1).getTime(),
      hastaMs: Number(req.query.to) || Date.now(),
      incluirExportadas: req.query.incluirExportadas === "1",
    };
  }

  function ladoDe(req: Request): "sale" | "purchase" {
    return req.query.side === "purchase" || req.body?.side === "purchase" ? "purchase" : "sale";
  }

  /**
   * Los documentos del periodo por un lado, con sus líneas y lo que impide
   * emitir cada uno. Y aparte, los servicios terminados SIN tarifa de cierre:
   * esa lista es la que impide facturar de menos sin enterarse.
   */
  router.get("/billing/documents", ...requireConnectRole("cc_admin"), async (req, res) => {
    const { agruparEnDocumentos, resumen } = await import("./pricing/billing.ts");
    const { lineasFacturables, pendientesDeCierre } = await import("./pricing/billingRepo.ts");

    const periodo = periodoDe(req);
    const lado = ladoDe(req);
    const [filas, pendientes] = await Promise.all([
      lineasFacturables(periodo, lado),
      pendientesDeCierre(periodo),
    ]);
    const documentos = agruparEnDocumentos(filas, lado);

    res.json({
      from: periodo.desdeMs, to: periodo.hastaMs, side: lado,
      resumen: resumen(documentos),
      documentos,
      pendientesDeCierre: pendientes,
    });
  });

  /**
   * CSV para el ERP.
   *
   * Solo salen los documentos emitibles: uno bloqueado por una línea sin
   * precio no se exporta a medias, porque la factura iría corta por un importe
   * que nadie ha decidido. Se ven en la pantalla con su motivo.
   */
  router.get("/billing/export.csv", ...requireConnectRole("cc_admin"), async (req, res) => {
    const { agruparEnDocumentos, aCsv } = await import("./pricing/billing.ts");
    const { lineasFacturables } = await import("./pricing/billingRepo.ts");

    const periodo = periodoDe(req);
    const lado = ladoDe(req);
    const documentos = agruparEnDocumentos(await lineasFacturables(periodo, lado), lado)
      .filter((d) => !d.bloqueado);

    const nombre = `facturacion-${lado === "sale" ? "venta" : "compra"}-` +
      `${new Date(periodo.desdeMs).toISOString().slice(0, 10)}.csv`;

    await auditConnect({ req, action: "billing.exported", detail: {
      side: lado, from: periodo.desdeMs, to: periodo.hastaMs, documentos: documentos.length } });

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${nombre}"`);
    res.send(aCsv(documentos));
  });

  /**
   * Deja constancia de lo que ya ha salido. A partir de aquí esas asistencias
   * no vuelven a aparecer en el listado ni en la exportación, que es lo que
   * impide mandar dos veces la misma factura.
   */
  router.post("/billing/mark-exported", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");

    const { agruparEnDocumentos } = await import("./pricing/billing.ts");
    const { lineasFacturables, marcarExportadas } = await import("./pricing/billingRepo.ts");

    const lado = ladoDe(req);
    const periodo = {
      controlCenterId: centro,
      desdeMs: Number(req.body?.from) || 0,
      hastaMs: Number(req.body?.to) || Date.now(),
    };
    const documentos = agruparEnDocumentos(await lineasFacturables(periodo, lado), lado)
      .filter((d) => !d.bloqueado);

    // Una marca por asistencia con su importe, para poder cuadrar después
    const porAsistencia = new Map<number, { id: number; importe: number; currency: string }>();
    for (const d of documentos) {
      for (const l of d.lineas) {
        const acc = porAsistencia.get(l.assistanceId)
          ?? { id: l.assistanceId, importe: 0, currency: d.currency };
        acc.importe += Number(l.total ?? 0);
        porAsistencia.set(l.assistanceId, acc);
      }
    }

    const marcadas = await marcarExportadas(centro, lado,
      [...porAsistencia.values()].map((a) => ({
        id: a.id, importe: a.importe.toFixed(4), currency: a.currency,
      })),
      { userId: req.connectUser?.id ?? null, referencia: req.body?.referencia ?? null });

    await auditConnect({ req, action: "billing.marked_exported", detail: {
      side: lado, marcadas, referencia: req.body?.referencia ?? null } });
    res.json({ marcadas });
  });

  /** Deshacer: el ERP la rechazó o se emitió por error. */
  router.delete("/billing/mark-exported/:assistanceId", ...requireConnectRole("cc_admin"), async (req, res) => {
    const centro = centroPedido(req);
    if (centro == null) return err(res, 400, "centro_requerido", "Indica el centro de control");
    const { desmarcarExportada } = await import("./pricing/billingRepo.ts");
    const lado = ladoDe(req);
    const ok = await desmarcarExportada(centro, Number(req.params.assistanceId), lado);
    if (ok) {
      await auditConnect({ req, action: "billing.unmarked_exported", resourceType: "assistance",
        resourceId: Number(req.params.assistanceId), detail: { side: lado } });
    }
    res.json({ ok });
  });

  // ── Incidencias (Sprint 5) ────────────────────────────────

  const INCIDENT_TYPES = [
    "delay", "no_response", "rejection", "wrong_data", "customer_not_found", "tech_not_found",
    "unit_breakdown", "access_problem", "not_feasible", "incomplete_service", "incomplete_docs",
    "insufficient_photos", "complaint", "damages", "tariff_conflict", "duplicate",
    "integration_error", "other",
  ];
  const INCIDENT_STATUSES = ["open", "investigating", "pending_provider", "pending_client", "escalated", "resolved", "closed"];

  router.get("/incidents", ...requireConnectRole("operator"), async (req, res) => {
    const status = req.query.status ? String(req.query.status) : null;
    const severity = req.query.severity ? String(req.query.severity) : null;
    const assistanceId = req.query.assistanceId ? Number(req.query.assistanceId) : null;
    const r = await db.query(
      `SELECT i.*, ca.uuid AS "assistanceUuid", ca."customerName", ca."expedientNumber",
              pc.name AS "providerName", u.name AS "ownerName", cu.name AS "createdByName"
         FROM connect_incidents i
         LEFT JOIN connect_assistances ca ON ca.id = i."assistanceId"
         LEFT JOIN connect_provider_companies pc ON pc.id = i."providerCompanyId"
         LEFT JOIN connect_users u ON u.id = i."ownerUserId"
         LEFT JOIN connect_users cu ON cu.id = i."createdByUserId"
        WHERE ($1::text IS NULL OR i.status = $1)
          AND ($2::text IS NULL OR i.severity = $2)
          AND ($3::int IS NULL OR i."assistanceId" = $3)
        ORDER BY i.status IN ('resolved','closed'), i.severity = 'critical' DESC, i."dueAtMs" NULLS LAST, i.id DESC
        LIMIT 300`,
      [status, severity, assistanceId],
    );
    res.json({ data: r.rows, types: INCIDENT_TYPES, statuses: INCIDENT_STATUSES });
  });

  router.post("/incidents", ...requireConnectRole("operator"), async (req, res) => {
    const u = req.connectUser!;
    const b = req.body ?? {};
    if (!INCIDENT_TYPES.includes(b.type)) return err(res, 422, "validation_failed", "Tipo de incidencia no válido");
    if (!b.description?.trim()) return err(res, 422, "validation_failed", "La descripción es obligatoria");
    const now = Date.now();
    // Si va ligada a una asistencia, hereda proveedor/taller
    let providerCompanyId = b.providerCompanyId ?? null;
    let workshopId = null;
    if (b.assistanceId) {
      const a = await db.query(
        `SELECT ca."workshopId", w."providerCompanyId" FROM connect_assistances ca
          LEFT JOIN connect_workshops w ON w.id = ca."workshopId" WHERE ca.id = $1`,
        [Number(b.assistanceId)],
      );
      if (!a.rows[0]) return err(res, 404, "not_found", "Asistencia no encontrada");
      workshopId = a.rows[0].workshopId;
      providerCompanyId = providerCompanyId ?? a.rows[0].providerCompanyId;
    }
    const r = await db.query(
      `INSERT INTO connect_incidents
         ("controlCenterId", "assistanceId", "providerCompanyId", "workshopId", type, severity,
          "ownerUserId", description, "dueAtMs", "slaImpact", "scoreImpact", "createdByUserId",
          "createdAtMs", "updatedAtMs")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13) RETURNING *`,
      [
        u.controlCenterId, b.assistanceId ?? null, providerCompanyId, workshopId,
        b.type, ["low","medium","high","critical"].includes(b.severity) ? b.severity : "medium",
        b.ownerUserId ?? u.id, b.description.trim(), b.dueAtMs ?? null,
        b.slaImpact === true, b.scoreImpact === true, u.id, now,
      ],
    );
    await db.query(
      `INSERT INTO connect_incident_events ("incidentId", action, "byUserId", "byName", "createdAtMs")
       VALUES ($1, 'created', $2, $3, $4)`,
      [r.rows[0].id, u.id, u.name, now],
    );
    await auditConnect({ req, action: "incident.created", resourceType: "incident", resourceId: r.rows[0].id, detail: { type: b.type } });
    if (r.rows[0].severity === "critical") {
      await createAlert({
        type: "incident_critical", severity: "critical",
        title: `Incidencia crítica #${r.rows[0].id}: ${b.type}`,
        body: b.description?.slice(0, 200),
        assistanceId: b.assistanceId ?? null, workshopId, incidentId: r.rows[0].id,
      });
    }
    res.status(201).json(r.rows[0]);
  });

  router.patch("/incidents/:id", ...requireConnectRole("operator"), async (req, res) => {
    const u = req.connectUser!;
    const id = Number(req.params.id);
    const b = req.body ?? {};
    if (b.status && !INCIDENT_STATUSES.includes(b.status)) return err(res, 422, "validation_failed", "Estado no válido");
    if ((b.status === "resolved" || b.status === "closed") && !b.resolution && !(await db.query(`SELECT resolution FROM connect_incidents WHERE id=$1`, [id])).rows[0]?.resolution) {
      return err(res, 422, "validation_failed", "Indica la resolución antes de resolver/cerrar");
    }
    const now = Date.now();
    const r = await db.query(
      `UPDATE connect_incidents SET
         status = COALESCE($1, status), severity = COALESCE($2, severity),
         "ownerUserId" = COALESCE($3, "ownerUserId"), resolution = COALESCE($4, resolution),
         "dueAtMs" = COALESCE($5, "dueAtMs"),
         "resolvedAtMs" = CASE WHEN $1 IN ('resolved','closed') THEN $6 ELSE "resolvedAtMs" END,
         "updatedAtMs" = $6
       WHERE id = $7 RETURNING *`,
      [b.status ?? null, b.severity ?? null, b.ownerUserId ?? null, b.resolution ?? null,
       b.dueAtMs ?? null, now, id],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Incidencia no encontrada");
    await db.query(
      `INSERT INTO connect_incident_events ("incidentId", action, note, "byUserId", "byName", "createdAtMs")
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, b.status ? `status:${b.status}` : "updated", b.note ?? b.resolution ?? null, u.id, u.name, now],
    );
    await auditConnect({ req, action: "incident.updated", resourceType: "incident", resourceId: id, detail: b });
    res.json(r.rows[0]);
  });

  router.get("/incidents/:id/events", ...requireConnectRole("operator"), async (req, res) => {
    const r = await db.query(
      `SELECT * FROM connect_incident_events WHERE "incidentId" = $1 ORDER BY id`,
      [Number(req.params.id)],
    );
    res.json({ data: r.rows });
  });

  // ── Comunicaciones / notas de la asistencia ───────────────

  router.get("/assistances/:id/communications", ...requireConnectRole("analyst"), deMiCentro, async (req, res) => {
    const r = await db.query(
      `SELECT * FROM connect_communications WHERE "assistanceId" = $1 ORDER BY id DESC LIMIT 200`,
      [Number(req.params.id)],
    );
    // En lo que va al taller, el panel enseña si esta escalado (sin leer y ya
    // sonando cada 15 s) y cuanto lleva. La regla es la misma que usa la app:
    // server/connect/liteMensajes.ts.
    const ahora = Date.now();
    res.json({
      data: r.rows.map((row: any) =>
        row.channel === "workshop"
          ? { ...row, ...conEstado(aMensajeTaller(row), ahora) }
          : row,
      ),
    });
  });

  router.post("/assistances/:id/communications", ...requireConnectRole("operator"), deMiCentro, async (req, res) => {
    const u = req.connectUser!;
    const { channel, direction, toRef, body } = req.body ?? {};
    // Urgente solo significa algo en lo que va al taller: alli hace que el
    // aviso suene cada 15 s en el movil hasta que el operario lo lee. En una
    // nota interna no habria nada que sonara.
    const urgente = channel === "workshop" && req.body?.urgent === true;
    if (!body?.trim()) return err(res, 422, "validation_failed", "El texto es obligatorio");
    const r = await db.query(
      `INSERT INTO connect_communications ("assistanceId", channel, direction, "toRef", body, "byUserId", "byName", "createdAtMs", urgent)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [
        Number(req.params.id),
        // 'workshop' es el mensaje PARA el taller Lite: es el único que le
        // llega a su app y el único que dispara el aviso. Lo demás (notas
        // internas, llamadas, WhatsApp al cliente) se queda en Central.
        ["note","call","whatsapp","email","workshop"].includes(channel) ? channel : "note",
        ["internal","outbound","inbound"].includes(direction) ? direction : "internal",
        toRef ?? null, body.trim(), u.id, u.name, Date.now(), urgente,
      ],
    );

    // Si el taller es Lite, el mensaje de Central le llega como aviso al
    // operario. Antes el chat era de ida: el taller escribia y Central leia,
    // pero la respuesta se quedaba esperando a que alguien abriera la app.
    // El aviso no lleva el texto: solo el identificador, y el operario lo lee
    // ya autenticado (misma regla de privacidad que el resto de push).
    //
    // Solo con channel='workshop'. Antes avisaba con CUALQUIER comunicacion,
    // asi que una nota interna o el registro de una llamada al cliente le
    // sonaba al taller como "Mensaje de la central".
    try {
      const a = await db.query(
        `SELECT ca.id, ca."expedientNumber", ca."liteUserId", w."integrationType"
           FROM connect_assistances ca
           LEFT JOIN connect_workshops w ON w.id = ca."workshopId"
          WHERE ca.id = $1`,
        [Number(req.params.id)],
      );
      const fila = a.rows[0];
      const paraElTaller = r.rows[0]?.channel === "workshop";
      if (paraElTaller && fila?.integrationType === "lite" && fila.liteUserId) {
        await notifyLiteUser(Number(fila.liteUserId), {
          title: urgente ? "⚠ URGENTE de la central" : "Mensaje de la central",
          body: urgente
            ? `${fila.expedientNumber ?? `#${fila.id}`} · Abrelo ahora`
            : `${fila.expedientNumber ?? `#${fila.id}`} · Abre la app para leerlo`,
          data: {
            type: "assistance_message",
            assistanceId: String(fila.id),
            urgent: urgente ? "1" : "0",
          },
        });
      }
    } catch (e: any) {
      // Un fallo de aviso nunca puede tumbar el registro de la comunicacion
      console.error("[Connect] aviso de mensaje a Lite:", e?.message);
    }

    res.status(201).json(r.rows[0]);
  });

  // ── Catálogos ─────────────────────────────────────────────

  router.get("/catalogs", ...requireConnectUser(), async (_req, res) => {
    const [types, reasons, vehicles] = await Promise.all([
      db.query(`SELECT * FROM connect_service_types ORDER BY "sortOrder"`),
      db.query(`SELECT * FROM connect_rejection_reasons ORDER BY "sortOrder"`),
      db.query(`SELECT * FROM connect_vehicle_types ORDER BY "sortOrder"`),
    ]);
    res.json({ service_types: types.rows, rejection_reasons: reasons.rows, vehicle_types: vehicles.rows });
  });

  // Tipos de vehículo (crear / renombrar / activar / eliminar)
  router.post("/catalogs/vehicle-types", ...requireConnectRole("cc_admin"), async (req, res) => {
    const { code, name } = req.body ?? {};
    if (!code?.trim() || !name?.trim()) return err(res, 422, "validation_failed", "code y name son obligatorios");
    const r = await db.query(
      `INSERT INTO connect_vehicle_types (code, name, "sortOrder")
       VALUES ($1, $2, (SELECT COALESCE(MAX("sortOrder"),0)+1 FROM connect_vehicle_types))
       ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, active = true RETURNING *`,
      [code.trim().toLowerCase().replace(/\s+/g, "_"), name.trim()],
    );
    await auditConnect({ req, action: "catalog.vehicle_type_upserted", detail: { code, name } });
    res.status(201).json(r.rows[0]);
  });

  router.patch("/catalogs/vehicle-types/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const r = await db.query(
      `UPDATE connect_vehicle_types SET name = COALESCE($1, name), active = COALESCE($2, active) WHERE id = $3 RETURNING *`,
      [req.body?.name ?? null, req.body?.active ?? null, Number(req.params.id)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Tipo no encontrado");
    await auditConnect({ req, action: "catalog.vehicle_type_updated", detail: req.body });
    res.json(r.rows[0]);
  });

  router.delete("/catalogs/vehicle-types/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const id = Number(req.params.id);
    const t = await db.query(`SELECT code FROM connect_vehicle_types WHERE id = $1`, [id]);
    if (!t.rows[0]) return err(res, 404, "not_found", "Tipo no encontrado");
    const used = await db.query(
      `SELECT COUNT(*)::int AS n FROM connect_assistances WHERE vehicle::json->>'type' = $1`,
      [t.rows[0].code],
    );
    if (used.rows[0].n > 0) {
      return err(res, 409, "in_use",
        `No se puede eliminar: usado en ${used.rows[0].n} asistencia(s). Desactívalo para que no se ofrezca más.`);
    }
    await db.query(`DELETE FROM connect_vehicle_types WHERE id = $1`, [id]);
    await auditConnect({ req, action: "catalog.vehicle_type_deleted", detail: { id, code: t.rows[0].code } });
    res.status(204).end();
  });

  // Edición de catálogos (cc_admin)
  router.post("/catalogs/service-types", ...requireConnectRole("cc_admin"), async (req, res) => {
    const { code, name } = req.body ?? {};
    if (!code?.trim() || !name?.trim()) return err(res, 422, "validation_failed", "code y name son obligatorios");
    const r = await db.query(
      `INSERT INTO connect_service_types (code, name, "sortOrder")
       VALUES ($1, $2, (SELECT COALESCE(MAX("sortOrder"),0)+1 FROM connect_service_types))
       ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, active = true RETURNING *`,
      [code.trim().toLowerCase().replace(/\s+/g, "_"), name.trim()],
    );
    await auditConnect({ req, action: "catalog.service_type_upserted", detail: { code, name } });
    res.status(201).json(r.rows[0]);
  });

  router.patch("/catalogs/service-types/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const r = await db.query(
      `UPDATE connect_service_types SET name = COALESCE($1, name), active = COALESCE($2, active) WHERE id = $3 RETURNING *`,
      [req.body?.name ?? null, req.body?.active ?? null, Number(req.params.id)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Tipo no encontrado");
    await auditConnect({ req, action: "catalog.service_type_updated", detail: req.body });
    res.json(r.rows[0]);
  });

  router.delete("/catalogs/service-types/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const id = Number(req.params.id);
    const t = await db.query(`SELECT code FROM connect_service_types WHERE id = $1`, [id]);
    if (!t.rows[0]) return err(res, 404, "not_found", "Tipo no encontrado");
    const used = await db.query(
      `SELECT (SELECT COUNT(*)::int FROM connect_assistances WHERE "serviceType" = $1) AS assistances,
              (SELECT COUNT(*)::int FROM connect_tariff_lines WHERE "serviceTypeCode" = $1) AS tariffs`,
      [t.rows[0].code],
    );
    const u = used.rows[0];
    if (u.assistances > 0 || u.tariffs > 0) {
      return err(res, 409, "in_use",
        `No se puede eliminar: usado en ${u.assistances} asistencia(s) y ${u.tariffs} tarifa(s). Desactívalo para que no se ofrezca más.`);
    }
    await db.query(`DELETE FROM connect_service_types WHERE id = $1`, [id]);
    await auditConnect({ req, action: "catalog.service_type_deleted", detail: { id, code: t.rows[0].code } });
    res.status(204).end();
  });

  router.post("/catalogs/rejection-reasons", ...requireConnectRole("cc_admin"), async (req, res) => {
    const { code, label, affectsScoreDefault } = req.body ?? {};
    if (!code?.trim() || !label?.trim()) return err(res, 422, "validation_failed", "code y label son obligatorios");
    const r = await db.query(
      `INSERT INTO connect_rejection_reasons (code, label, "affectsScoreDefault", "sortOrder")
       VALUES ($1, $2, $3, (SELECT COALESCE(MAX("sortOrder"),0)+1 FROM connect_rejection_reasons))
       ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, active = true RETURNING *`,
      [code.trim().toLowerCase().replace(/\s+/g, "_"), label.trim(), affectsScoreDefault !== false],
    );
    await auditConnect({ req, action: "catalog.rejection_reason_upserted", detail: { code, label } });
    res.status(201).json(r.rows[0]);
  });

  router.patch("/catalogs/rejection-reasons/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const r = await db.query(
      `UPDATE connect_rejection_reasons
          SET label = COALESCE($1, label), active = COALESCE($2, active),
              "affectsScoreDefault" = COALESCE($3, "affectsScoreDefault")
        WHERE id = $4 RETURNING *`,
      [req.body?.label ?? null, req.body?.active ?? null, req.body?.affectsScoreDefault ?? null, Number(req.params.id)],
    );
    if (!r.rows[0]) return err(res, 404, "not_found", "Motivo no encontrado");
    await auditConnect({ req, action: "catalog.rejection_reason_updated", detail: req.body });
    res.json(r.rows[0]);
  });

  router.delete("/catalogs/rejection-reasons/:id", ...requireConnectRole("cc_admin"), async (req, res) => {
    const id = Number(req.params.id);
    const t = await db.query(`SELECT code FROM connect_rejection_reasons WHERE id = $1`, [id]);
    if (!t.rows[0]) return err(res, 404, "not_found", "Motivo no encontrado");
    const used = await db.query(
      `SELECT COUNT(*)::int AS n FROM connect_rejections WHERE "reasonCode" = $1`,
      [t.rows[0].code],
    );
    if (used.rows[0].n > 0) {
      return err(res, 409, "in_use",
        `No se puede eliminar: usado en ${used.rows[0].n} rechazo(s) históricos. Desactívalo para que no se ofrezca más.`);
    }
    await db.query(`DELETE FROM connect_rejection_reasons WHERE id = $1`, [id]);
    await auditConnect({ req, action: "catalog.rejection_reason_deleted", detail: { id, code: t.rows[0].code } });
    res.status(204).end();
  });

  // ── Auditoría ─────────────────────────────────────────────

  router.get("/audit", ...requireConnectRole("cc_admin"), async (req, res) => {
    const u = req.connectUser!;
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const r = await db.query(
      `SELECT * FROM connect_audit_logs
        WHERE $1::int IS NULL OR "controlCenterId" = $1 OR "controlCenterId" IS NULL
        ORDER BY id DESC LIMIT $2`,
      [u.role === "superadmin" ? null : u.controlCenterId, limit],
    );
    res.json({ data: r.rows });
  });

  return router;
}
