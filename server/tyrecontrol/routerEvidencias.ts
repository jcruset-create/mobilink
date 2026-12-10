/**
 * Fase 2 · F2-2 — Rutas de las evidencias de neumáticos (bucket privado, D2).
 *
 * Técnico (APK, `x-roadside-operator-*`), solo de SU asistencia asignada:
 *   POST /api/roadside-operator/assistances/:id/tc-evidencias           subir
 *   GET  /api/roadside-operator/assistances/:id/tc-evidencias           listar
 *   GET  /api/roadside-operator/assistances/:id/tc-evidencias/:eid/url  URL firmada
 *
 * Panel (supervisor que ve la asistencia, el guarda de siempre):
 *   POST /api/tyrecontrol/asistencias/:id/evidencias                    subir
 *   GET  /api/tyrecontrol/asistencias/:id/evidencias                    listar
 *   GET  /api/tyrecontrol/asistencias/:id/evidencias/:eid/url           URL firmada
 *
 * Para FIRMAR (y para ver en la lista), el supervisor necesita además
 * autorización sobre la empresa de TC del vehículo: dentro del ámbito de la
 * asistencia o `puedeConsultarVehiculos`. Sin ella, la evidencia no existe
 * para él: 404, igual que una que no existe, y fuera de la lista y del total.
 *
 * Se monta en `/api` solo con las llaves encendidas. Cada ruta lleva su
 * guarda: aquí no hay `r.use(guarda)`, que alcanzaría a todo `/api`.
 */

import { Router, type Request, type RequestHandler, type Response } from "express";
import multer from "multer";

import db from "../db.ts";
import { alcanceDePanel, contextoDeAsistencia, puedeVerAsistencia, type UsuarioPanel } from "./contextoVehiculo.ts";
import {
  asegurarBucketUnaVez, bucketEvidencias, CADUCIDAD_URL_S, coincideFirma, esUuid, KINDS_EVIDENCIA, presentarEvidencia,
  rutaEvidencia, TAMANO_MAXIMO_BYTES, TIPOS_IMAGEN, type AlmacenEvidencias, type FilaEvidencia, type KindEvidencia,
} from "./evidenciasTc.ts";
import { autorizadoEnEmpresa } from "./permisosRuedas.ts";
import { perfilTc, type PerfilTc } from "./permisosVinculo.ts";
import { ambitoDeClientes, leerVinculos, ROLES, type Rol } from "./vinculoEmpresa.ts";

export type UsuarioEvidencias = (UsuarioPanel & { userId?: string | null; username?: string | null }) | null;

type Deps = {
  guardaSupervisor: RequestHandler;
  usuario: (req: Request) => Promise<UsuarioEvidencias>;
  operador: (req: Request) => Promise<{ techName: string } | null>;
  almacen: () => Promise<AlmacenEvidencias>;
  ahora?: () => number;
};

const NO_ENCONTRADA = { error: "No encontrada" };

const fallo = (res: Response, e: unknown) => {
  console.error("[TC evidencias]", (e as Error)?.message);
  if (!res.headersSent) res.status(500).json({ error: "No se ha podido completar la operación" });
};

const subida = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: TAMANO_MAXIMO_BYTES, files: 1, fields: 10 },
});

/** multer con su error convertido en 413/400, no en 500. */
const unFichero: RequestHandler = (req, res, next) => {
  subida.single("file")(req, res, (err: unknown) => {
    if (!err) return next();
    const code = (err as { code?: string })?.code;
    if (code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "fichero_demasiado_grande" });
    return res.status(400).json({ error: "subida_no_valida" });
  });
};

/** Empresa de TC del vehículo de ese papel, si el vínculo está hecho. */
async function empresaDelRol(assistanceId: number, rol: Rol): Promise<string | null> {
  const v = (await leerVinculos(assistanceId)).find((x) => x.rol === rol);
  if (!v || !String(v.estado).startsWith("VINCULADO_")) return null;
  return v.tc_empresa_id ?? null;
}

export function createEvidenciasRouter(deps: Deps): Router {
  const r = Router();
  const ahora = deps.ahora ?? Date.now;

  /* ── Quién ─────────────────────────────────────────────────────────────── */

  /** Técnico asignado a la asistencia. Si no, 404 (no se confirma que exista). */
  async function tecnico(req: Request, res: Response): Promise<{ id: number; nombre: string } | null> {
    const op = await deps.operador(req).catch(() => null);
    if (!op) { res.status(401).json({ error: "Operario no autorizado" }); return null; }
    const id = Number(req.params.id);
    const ok = Number.isInteger(id) && id > 0 && (await db.query(
      `SELECT 1 FROM roadside_assistances WHERE id = $1 AND "assignedTechName" = $2`, [id, op.techName])).rows.length > 0;
    if (!ok) { res.status(404).json(NO_ENCONTRADA); return null; }
    return { id, nombre: op.techName };
  }

  /** Supervisor que ve la asistencia. Si no, 404. */
  async function supervisor(req: Request, res: Response): Promise<{ id: number; nombre: string; perfil: PerfilTc } | null> {
    const usuario = await deps.usuario(req).catch(() => null);
    const id = Number(req.params.id);
    const ctx = Number.isInteger(id) ? await contextoDeAsistencia(id) : null;
    if (!ctx || !puedeVerAsistencia(alcanceDePanel(usuario), ctx)) { res.status(404).json(NO_ENCONTRADA); return null; }
    return { id, nombre: usuario?.username ?? (usuario ? "usuario del panel" : "token del panel"), perfil: await perfilTc(usuario?.userId ?? null) };
  }

  /**
   * ¿Puede este supervisor ver esta evidencia? Hace falta autorización sobre
   * la empresa con la que se subió Y sobre la que tiene ahora el vínculo: si
   * el vínculo cambió, la foto sigue siendo del vehículo de antes.
   */
  async function filtroSupervisor(id: number, perfil: PerfilTc) {
    const a = (await db.query(`SELECT "solicitanteClienteId", "clienteFacturacionId" FROM roadside_assistances WHERE id = $1`, [id])).rows[0];
    const ambito = await ambitoDeClientes(
      a?.solicitanteClienteId == null ? null : Number(a.solicitanteClienteId),
      a?.clienteFacturacionId == null ? null : Number(a.clienteFacturacionId));
    const actual = new Map<Rol, string | null>();
    for (const rol of ROLES) actual.set(rol, await empresaDelRol(id, rol));
    return (f: FilaEvidencia) => [f.tc_empresa_id, actual.get(f.rol) ?? null]
      .every((e) => autorizadoEnEmpresa(perfil, e, e != null && ambito.has(e)));
  }

  /* ── Subir ─────────────────────────────────────────────────────────────── */

  async function subir(req: Request, res: Response, id: number, quien: string, origen: "apk" | "panel") {
    const b = req.body ?? {};
    const clientOpId = String(b.clientOpId ?? "").trim();
    const kind = String(b.kind ?? "").trim() as KindEvidencia;
    const rol = String(b.rol ?? "").trim() as Rol;
    const clientActionId = b.clientActionId == null || b.clientActionId === "" ? null : String(b.clientActionId).slice(0, 100);
    if (!esUuid(clientOpId)) return res.status(422).json({ error: "client_op_id_invalido" });
    if (!KINDS_EVIDENCIA.includes(kind)) return res.status(422).json({ error: "kind_invalido" });
    if (!ROLES.includes(rol)) return res.status(422).json({ error: "rol_invalido" });
    const f = req.file;
    if (!f) return res.status(400).json({ error: "falta_fichero" });
    if (!TIPOS_IMAGEN[f.mimetype] || !coincideFirma(f.mimetype, f.buffer)) return res.status(415).json({ error: "tipo_no_admitido" });

    // Reenvío de la cola offline: devuelve la que ya hay, sin subir otra vez.
    if (clientActionId) {
      const ya = (await db.query(`SELECT * FROM asistencia_tc_evidencias WHERE client_action_id = $1`, [clientActionId])).rows[0];
      if (ya) {
        if (Number(ya.assistance_id) !== id) return res.status(409).json({ error: "client_action_id_en_uso" });
        return res.status(200).json({ evidencia: presentarEvidencia(ya), deduplicada: true });
      }
    }

    const almacen = await deps.almacen();
    await asegurarBucketUnaVez(almacen);
    const bucket = bucketEvidencias();
    const ts = ahora();
    const ruta = rutaEvidencia(id, clientOpId, kind, ts, f.mimetype);
    const up = await almacen.subir(bucket, ruta, f.buffer, f.mimetype);
    if (up.error) throw new Error(`subida: ${up.error.message}`);

    const capt = Number(b.capturadaAtMs);
    const capturada = Number.isFinite(capt) && capt > 0 && capt <= ts + 5 * 60_000 ? Math.trunc(capt) : null;
    try {
      const fila = (await db.query(
        `INSERT INTO asistencia_tc_evidencias (assistance_id, client_op_id, rol, kind, bucket, ruta, mime_type, tamano_bytes,
                tc_empresa_id, origen, subido_por, client_action_id, capturada_at_ms, created_at_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [id, clientOpId, rol, kind, bucket, ruta, f.mimetype, f.size, await empresaDelRol(id, rol), origen, quien,
          clientActionId, capturada, ts])).rows[0];
      return res.status(201).json({ evidencia: presentarEvidencia(fila) });
    } catch (e) {
      // Dos reenvíos a la vez: gana uno; el otro borra su copia y devuelve la buena.
      await almacen.borrar(bucket, ruta).catch(() => {});
      if ((e as { code?: string })?.code === "23505" && clientActionId) {
        const ya = (await db.query(`SELECT * FROM asistencia_tc_evidencias WHERE client_action_id = $1`, [clientActionId])).rows[0];
        if (ya && Number(ya.assistance_id) === id) return res.status(200).json({ evidencia: presentarEvidencia(ya), deduplicada: true });
      }
      throw e;
    }
  }

  /* ── Firmar ────────────────────────────────────────────────────────────── */

  async function firmar(res: Response, fila: FilaEvidencia) {
    const almacen = await deps.almacen();
    const { url, error } = await almacen.firmar(fila.bucket, fila.ruta, CADUCIDAD_URL_S);
    if (error || !url) throw new Error(`firma: ${error?.message ?? "sin url"}`);
    res.setHeader("Cache-Control", "no-store");
    return res.json({ url, caducaEnS: CADUCIDAD_URL_S, caducaAtMs: ahora() + CADUCIDAD_URL_S * 1000 });
  }

  async function evidencia(id: number, req: Request): Promise<FilaEvidencia | null> {
    const eid = Number(req.params.eid);
    if (!Number.isInteger(eid) || eid <= 0) return null;
    return (await db.query(`SELECT * FROM asistencia_tc_evidencias WHERE id = $1 AND assistance_id = $2`, [eid, id])).rows[0] ?? null;
  }

  const listar = async (id: number, clientOpId: unknown) => {
    const op = clientOpId == null || clientOpId === "" ? null : String(clientOpId);
    if (op != null && !esUuid(op)) return null;
    return (await db.query(
      `SELECT * FROM asistencia_tc_evidencias WHERE assistance_id = $1 AND ($2::uuid IS NULL OR client_op_id = $2::uuid)
        ORDER BY created_at_ms, id`, [id, op])).rows as FilaEvidencia[];
  };

  /* ── Técnico ───────────────────────────────────────────────────────────── */

  // Primero quién es y si la asistencia es suya; después se lee el fichero.
  const antesTecnico: RequestHandler = (req, res, next) => {
    tecnico(req, res).then((t) => { if (t) { res.locals.tecnico = t; next(); } }).catch((e) => fallo(res, e));
  };
  const antesSupervisor: RequestHandler = (req, res, next) => {
    supervisor(req, res).then((s) => { if (s) { res.locals.supervisor = s; next(); } }).catch((e) => fallo(res, e));
  };

  r.post("/roadside-operator/assistances/:id/tc-evidencias", antesTecnico, unFichero, async (req, res) => {
    try {
      const t = res.locals.tecnico as { id: number; nombre: string };
      await subir(req, res, t.id, t.nombre, "apk");
    } catch (e) { fallo(res, e); }
  });

  r.get("/roadside-operator/assistances/:id/tc-evidencias", async (req, res) => {
    try {
      const t = await tecnico(req, res); if (!t) return;
      const filas = await listar(t.id, req.query.clientOpId);
      if (!filas) return res.status(422).json({ error: "client_op_id_invalido" });
      res.json({ evidencias: filas.map(presentarEvidencia) });
    } catch (e) { fallo(res, e); }
  });

  r.get("/roadside-operator/assistances/:id/tc-evidencias/:eid/url", async (req, res) => {
    try {
      const t = await tecnico(req, res); if (!t) return;
      const fila = await evidencia(t.id, req);
      if (!fila) return res.status(404).json(NO_ENCONTRADA);
      await firmar(res, fila);
    } catch (e) { fallo(res, e); }
  });

  /* ── Panel ─────────────────────────────────────────────────────────────── */

  r.post("/tyrecontrol/asistencias/:id/evidencias", deps.guardaSupervisor, antesSupervisor, unFichero, async (req, res) => {
    try {
      const s = res.locals.supervisor as { id: number; nombre: string };
      await subir(req, res, s.id, s.nombre, "panel");
    } catch (e) { fallo(res, e); }
  });

  r.get("/tyrecontrol/asistencias/:id/evidencias", deps.guardaSupervisor, async (req, res) => {
    try {
      const s = await supervisor(req, res); if (!s) return;
      const filas = await listar(s.id, req.query.clientOpId);
      if (!filas) return res.status(422).json({ error: "client_op_id_invalido" });
      const ve = await filtroSupervisor(s.id, s.perfil);
      res.json({ evidencias: filas.filter(ve).map(presentarEvidencia) });
    } catch (e) { fallo(res, e); }
  });

  r.get("/tyrecontrol/asistencias/:id/evidencias/:eid/url", deps.guardaSupervisor, async (req, res) => {
    try {
      const s = await supervisor(req, res); if (!s) return;
      const fila = await evidencia(s.id, req);
      if (!fila || !(await filtroSupervisor(s.id, s.perfil))(fila)) return res.status(404).json(NO_ENCONTRADA);
      await firmar(res, fila);
    } catch (e) { fallo(res, e); }
  });

  return r;
}
