/**
 * Captura WhatsApp v2 · rutas, bajo /api/assist/captura-v2.
 *
 * Todas exigen, EN EL SERVIDOR:
 *   1. el rol de oficina de siempre (`proteger`);
 *   2. SESIÓN PERSONAL (no la contraseña compartida): sin ella, 403;
 *   3. que lo que se pide sea del propio operador: lo ajeno contesta 404,
 *      igual que lo que no existe, para no confirmar que existe.
 *
 * El supervisor (administrador del panel) tiene además las rutas
 * `/supervision/*`: SOLO LECTURA y SOLO su ámbito, con cada consulta
 * registrada. No hay ninguna ruta para que modifique o se quede lo de otro.
 *
 * Apagado el interruptor (ASSIST_CAPTURA_V2), todo contesta 404 salvo
 * `/estado`, que dice que está apagado.
 */

import { Router, type Request, type RequestHandler, type Response } from "express";

import { capturaV2Activa, inactividadMs, margenMs } from "./config.ts";
import { analisisDeBorrador, pedirAnalisis } from "./analisis.ts";
import {
  borradorDelAmbito, borradoresDelAmbito, borradorPropio, cambiarCampos, crearBorrador, descartarBorrador, ErrorBorrador,
  listarBorradores, prepararEnvio, publicoBorrador, recuperarBorrador, volverAEditar,
} from "./borradores.ts";
import { ErrorCampo, faltan, pendientesDeRevision } from "./campos.ts";
import {
  asignarSinAsignar, capturaDelAmbito, capturaPropia, capturasDeBorrador, cerrarCaptura, descartarSinAsignar, iniciarCaptura,
  moverMensaje, pausarCaptura, reanudarCaptura, resumenCaptura, sinAsignarDe,
} from "./capturas.ts";
import { capturaV2Lista } from "./entrada.ts";
import { operadorDe, type Operador, type UsuarioDelPanel } from "./identidad.ts";
import { simuladorPermitido } from "../simulador/index.ts";
import { apuntarLectura } from "./registro.ts";
import { altaTelefono, ErrorTelefono, listarTelefonos, revocarTelefono, textoVerificacion } from "./telefonos.ts";
import { ErrorVinculo, reintentarArchivado } from "./vinculo.ts";
import db from "../../db.ts";
import { motivo, type FilaBorrador } from "./filas.ts";

const LIMITE_POR_MINUTO = 240;

/** El número de WhatsApp de Mobilink, solo cifras (para un enlace wa.me). */
export function numeroDeMobilink(env: NodeJS.ProcessEnv = process.env): string | null {
  const d = String(env.TWILIO_WHATSAPP_FROM ?? "").replace(/^whatsapp:/i, "").replace(/\D/g, "");
  return d.length >= 8 ? d : null;
}

export function createCapturaV2Router(opts: {
  proteger: RequestHandler;
  usuarioDelPanel: (req: Request) => Promise<UsuarioDelPanel | null>;
  /** Peticiones por minuto y usuario (240 por defecto: la pantalla pregunta cada pocos segundos). */
  limitePorMinuto?: number;
}): Router {
  const limite = opts.limitePorMinuto ?? LIMITE_POR_MINUTO;
  const r = Router();
  const cuenta = new Map<string, { desde: number; n: number }>();

  r.get("/estado", opts.proteger, async (req, res) => {
    const activa = capturaV2Activa() && capturaV2Lista();
    if (!activa) return res.json({ activa: false });
    const op = operadorDe(await opts.usuarioDelPanel(req).catch(() => null));
    res.json({
      activa: true,
      sesionPersonal: !!op,
      supervisor: op?.esSupervisor === true,
      margenMs: margenMs(),
      inactividadMs: inactividadMs(),
      // Para «Abrir WhatsApp» (wa.me sin texto): el operador escribe o reenvía; nada se manda solo.
      numeroWhatsapp: numeroDeMobilink(),
      // Solo staging: en lugar de WhatsApp, la pantalla ofrece abrir el simulador de mensajes entrantes.
      simulador: simuladorPermitido() ? "/pruebas/simulador-whatsapp" : null,
    });
  });

  /** Interruptor, sesión personal y límite. Devuelve el operador o ya ha contestado. */
  async function operador(req: Request, res: Response): Promise<Operador | null> {
    if (!capturaV2Activa() || !capturaV2Lista()) {
      res.status(404).json({ error: "No disponible", codigo: "CAPTURA_V2_APAGADA" });
      return null;
    }
    const op = operadorDe(await opts.usuarioDelPanel(req).catch(() => null));
    if (!op) {
      res.status(403).json({ error: "La captura por WhatsApp necesita que entres con tu usuario personal.", codigo: "SESION_PERSONAL" });
      return null;
    }
    const ahora = Date.now();
    const c = cuenta.get(op.usuario);
    if (!c || ahora - c.desde > 60_000) cuenta.set(op.usuario, { desde: ahora, n: 1 });
    else if (++c.n > limite) {
      res.status(429).json({ error: "Demasiadas peticiones. Espera un momento." });
      return null;
    }
    if (cuenta.size > 5_000) cuenta.clear();
    return op;
  }

  /** Envuelve una ruta: operador, errores conocidos a su código HTTP y el resto a 500 sin detalles. */
  function ruta(nombre: string, fn: (op: Operador, req: Request, res: Response) => Promise<unknown>) {
    return async (req: Request, res: Response) => {
      try {
        const op = await operador(req, res);
        if (!op) return;
        await fn(op, req, res);
      } catch (e) {
        if (e instanceof ErrorBorrador || e instanceof ErrorTelefono) {
          return res.status(e.http).json({ error: e.message, codigo: e.codigo, ...(e instanceof ErrorBorrador ? (e.extra ?? {}) : {}) });
        }
        if (e instanceof ErrorCampo) return res.status(400).json({ error: e.message, codigo: e.codigo });
        if (e instanceof ErrorVinculo) return res.status(409).json({ error: e.message, codigo: e.codigo, ...(e.extra ?? {}) });
        console.error(`[Captura v2] ${nombre}:`, motivo(e));
        res.status(500).json({ error: "No se ha podido completar. Vuelve a intentarlo." });
      }
    };
  }

  /* ── Teléfonos de reenvío ─────────────────────────────────────────────── */

  r.get("/telefonos", opts.proteger, ruta("telefonos", async (op, _req, res) => {
    res.json({ telefonos: await listarTelefonos(op) });
  }));

  // Alta o código nuevo. El código se devuelve UNA vez: el operador lo manda
  // por WhatsApp DESDE ese teléfono al número de Mobilink. El sistema no envía nada.
  r.post("/telefonos", opts.proteger, ruta("alta telefono", async (op, req, res) => {
    const { telefono, codigo } = await altaTelefono(op, req.body?.telefono, req.body?.etiqueta);
    // «codigoVerificacion» y no «codigo»: «codigo» es el de error en todas las respuestas.
    res.status(201).json({ telefono, codigoVerificacion: codigo, mensajeVerificacion: textoVerificacion(codigo) });
  }));

  r.post("/telefonos/:id/revocar", opts.proteger, ruta("revocar telefono", async (op, req, res) => {
    const ok = await revocarTelefono(op, Number(req.params.id));
    if (!ok) return res.status(404).json({ error: "Teléfono no encontrado" });
    res.json({ ok: true });
  }));

  /* ── Borradores ───────────────────────────────────────────────────────── */

  async function detalleBorrador(f: FilaBorrador) {
    const capturas = await capturasDeBorrador(f.id);
    return {
      borrador: publicoBorrador(f),
      faltan: faltan(f.datos ?? {}),
      revisar: pendientesDeRevision(f.datos ?? {}),
      capturas: capturas
        .filter((c) => c.purgadaAtMs == null)
        .map((c) => ({ sesionId: Number(c.sesionId), estado: c.estado, archivado: c.archivado, asistenciaId: c.asistenciaId != null ? Number(c.asistenciaId) : null })),
    };
  }

  r.post("/borradores", opts.proteger, ruta("crear borrador", async (op, _req, res) => {
    res.status(201).json({ borrador: await crearBorrador(op) });
  }));

  r.get("/borradores", opts.proteger, ruta("listar borradores", async (op, _req, res) => {
    res.json({ borradores: await listarBorradores(op) });
  }));

  r.get("/borradores/:id", opts.proteger, ruta("leer borrador", async (op, req, res) => {
    const f = await borradorPropio(db, op, req.params.id);
    res.json({ ...(await detalleBorrador(f)), analisis: await analisisDeBorrador(f.id) });
  }));

  // Cambios de campos con la revisión que vio el operador: si otra pestaña o
  // el análisis lo cambiaron entretanto, 409 con el borrador actual.
  r.patch("/borradores/:id", opts.proteger, ruta("cambiar borrador", async (op, req, res) => {
    const b = await cambiarCampos(op, String(req.params.id), req.body?.revision, req.body?.cambios);
    res.json({ borrador: b });
  }));

  r.post("/borradores/:id/enviar", opts.proteger, ruta("preparar envio", async (op, req, res) => {
    res.json(await prepararEnvio(op, String(req.params.id)));
  }));

  r.post("/borradores/:id/editar", opts.proteger, ruta("volver a editar", async (op, req, res) => {
    res.json({ borrador: await volverAEditar(op, String(req.params.id)) });
  }));

  r.post("/borradores/:id/descartar", opts.proteger, ruta("descartar borrador", async (op, req, res) => {
    res.json({ borrador: await descartarBorrador(op, String(req.params.id)) });
  }));

  r.post("/borradores/:id/recuperar", opts.proteger, ruta("recuperar borrador", async (op, req, res) => {
    res.json({ borrador: await recuperarBorrador(op, String(req.params.id)) });
  }));

  r.post("/borradores/:id/analizar", opts.proteger, ruta("analizar", async (op, req, res) => {
    const a = await pedirAnalisis(op, String(req.params.id));
    res.status(a.repetido ? 200 : 202).json({ analisis: a });
  }));

  /* ── Capturas ─────────────────────────────────────────────────────────── */

  r.post("/borradores/:id/capturas", opts.proteger, ruta("iniciar captura", async (op, req, res) => {
    const x = await iniciarCaptura(op, String(req.params.id), { pausarOtra: req.body?.pausarOtra === true });
    res.status(x.nueva ? 201 : 200).json(x);
  }));

  // Lo que la pantalla pide cada pocos segundos: estado y mensajes nuevos desde `desde`.
  r.get("/capturas/:id", opts.proteger, ruta("leer captura", async (op, req, res) => {
    const cap = await capturaPropia(db, op, req.params.id);
    const desde = Number(req.query.desde ?? 0);
    res.json({ captura: await resumenCaptura(cap, Number.isFinite(desde) && desde > 0 ? desde : 0) });
  }));

  r.post("/capturas/:id/pausar", opts.proteger, ruta("pausar captura", async (op, req, res) => {
    await pausarCaptura(op, req.params.id);
    res.json({ ok: true });
  }));

  r.post("/capturas/:id/reanudar", opts.proteger, ruta("reanudar captura", async (op, req, res) => {
    await reanudarCaptura(op, req.params.id, { pausarOtra: req.body?.pausarOtra === true });
    res.json({ ok: true });
  }));

  r.post("/capturas/:id/cerrar", opts.proteger, ruta("cerrar captura", async (op, req, res) => {
    await cerrarCaptura(op, req.params.id);
    res.json({ ok: true });
  }));

  // Reintento manual del paso al expediente de una captura «con_errores».
  r.post("/capturas/:id/archivar", opts.proteger, ruta("reintentar archivado", async (op, req, res) => {
    const cap = await capturaPropia(db, op, req.params.id);
    if (cap.asistenciaId == null) return res.status(409).json({ error: "Esta captura aún no está en ninguna asistencia.", codigo: "SIN_ASISTENCIA" });
    await reintentarArchivado(db, Number(cap.sesionId));
    res.json({ ok: true });
  }));

  r.post("/capturas/:id/mensajes/:mensajeId/mover", opts.proteger, ruta("mover mensaje", async (op, req, res) => {
    await moverMensaje(op, req.params.id, req.params.mensajeId, req.body?.aCaptura);
    res.json({ ok: true });
  }));

  /* ── Mensajes sin asignar (ambiguos o tras el cierre) ─────────────────── */

  r.get("/sin-asignar", opts.proteger, ruta("sin asignar", async (op, _req, res) => {
    res.json({ mensajes: await sinAsignarDe(op) });
  }));

  r.post("/sin-asignar/:sid/asignar", opts.proteger, ruta("asignar", async (op, req, res) => {
    const mensajeId = await asignarSinAsignar(op, String(req.params.sid), req.body?.captura);
    res.json({ ok: true, mensajeId });
  }));

  r.post("/sin-asignar/:sid/descartar", opts.proteger, ruta("descartar sin asignar", async (op, req, res) => {
    await descartarSinAsignar(op, String(req.params.sid));
    res.json({ ok: true });
  }));

  /* ── Supervisión: solo lectura, solo el propio ámbito, registrada ─────── */

  async function supervisor(op: Operador, res: Response): Promise<boolean> {
    if (op.esSupervisor) return true;
    res.status(403).json({ error: "Solo para supervisores.", codigo: "NO_SUPERVISOR" });
    return false;
  }

  r.get("/supervision/borradores", opts.proteger, ruta("supervision listado", async (op, _req, res) => {
    if (!(await supervisor(op, res))) return;
    await apuntarLectura({ usuario: op.usuario, ambito: op.ambito, accion: "supervision_listado", recurso: "ambito", recursoId: op.ambito });
    res.json({ borradores: await borradoresDelAmbito(op.ambito) });
  }));

  r.get("/supervision/borradores/:id", opts.proteger, ruta("supervision borrador", async (op, req, res) => {
    if (!(await supervisor(op, res))) return;
    const f = await borradorDelAmbito(op.ambito, String(req.params.id));
    if (!f) return res.status(404).json({ error: "No encontrado" });
    await apuntarLectura({ usuario: op.usuario, ambito: op.ambito, accion: "supervision_borrador", recurso: "borrador", recursoId: f.id, detalle: { de: f.usuario } });
    res.json({ ...(await detalleBorrador(f)), usuario: f.usuario, soloLectura: true });
  }));

  r.get("/supervision/capturas/:id", opts.proteger, ruta("supervision captura", async (op, req, res) => {
    if (!(await supervisor(op, res))) return;
    const cap = await capturaDelAmbito(op.ambito, req.params.id);
    if (!cap) return res.status(404).json({ error: "No encontrada" });
    await apuntarLectura({ usuario: op.usuario, ambito: op.ambito, accion: "supervision_captura", recurso: "captura", recursoId: cap.sesionId, detalle: { de: cap.usuario } });
    res.json({ captura: await resumenCaptura(cap, 0), usuario: cap.usuario, soloLectura: true });
  }));

  return r;
}
