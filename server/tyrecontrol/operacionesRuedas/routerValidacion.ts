/**
 * Fase 2 · Unidad 5 — Rutas de la validación de oficina (diseño §5, §7.5).
 *
 * Se montan bajo /api/tyrecontrol SOLO con las llaves `TC_VINCULO_EMPRESA=1`,
 * `TC_RUEDAS_OPERACIONES=1`, `TC_RUEDAS_EVIDENCIAS=1` (las fotos obligatorias
 * se miran allí) y `TC_RUEDAS_VALIDACION=1`. Apagadas, no existen (404).
 *
 *   GET  /ruedas/validacion/yo                                     ¿la llave está? ¿soy validador? ¿puedo asignar el permiso?
 *   GET  /ruedas/bandeja?estado=&pagina=&porPagina=                operaciones que quien mira puede validar
 *   GET  /asistencias/:id/ruedas/operaciones/:opId/validacion      detalle: bloqueos, fotos, evidencias, historial, facturación
 *   POST /asistencias/:id/ruedas/operaciones/:opId/validar         {version}
 *   POST /asistencias/:id/ruedas/operaciones/:opId/rechazar        {version, motivo}
 *   POST /asistencias/:id/ruedas/operaciones/:opId/revalidar       {version}  (solo desde CONFLICTO)
 *   GET  /asistencias/:id/ruedas/facturacion                       estado de facturación derivado (D10)
 *
 * Permisos (D6, `puedeValidarEnAsistencia`): ver la asistencia, el permiso
 * «validador de neumáticos» (por usuario o por perfil) y autorización sobre la
 * empresa de TC (ámbito de la asistencia o permiso en TC). El token clásico
 * nunca; el administrador de Assist sin el permiso tampoco (403). Una
 * operación de una empresa fuera del ámbito sin permiso en TC no existe para
 * quien mira (404), ni en la bandeja ni en su total.
 *
 * Fuera del piloto de #913 nada cambia: 409 `fuera_de_piloto`, y en la
 * bandeja esas operaciones no aparecen.
 */

import { json, Router, type Express, type Request, type Response } from "express";

import db from "../../db.ts";
import { accesoAsistencia, rolRestringido, type AsistenciaVisible, type DepsAcceso } from "../accesoAsistencia.ts";
import { alcanceDePanel, puedeVerAsistencia } from "../contextoVehiculo.ts";
import { evidenciasEncendidas, presentarEvidencia, type FilaEvidencia } from "../evidenciasTc.ts";
import { autorizadoEnEmpresa, esValidadorNeumaticos, puedeValidarEnAsistencia } from "../permisosRuedas.ts";
import { ambitoDeClientes, dentroDelPiloto, type Ambito } from "../vinculoEmpresa.ts";
import { ruedasOperacionesEncendido } from "./esquema.ts";
import { facturacionTcDeAsistencia } from "./facturacionTc.ts";
import { ErrorOperacion, leerOperacion, type Autor, type Operacion } from "./servicio.ts";
import {
  bloqueosDeValidacion, candidatasBandeja, clasesDeFoto, esFiltroBandeja, filtroDeOperacion, FOTOS_OBLIGATORIAS,
  fotosPorOperacion, fotosQueFaltan, historialOperacion, rechazarOperacion, validarOperacion, type FiltroBandeja,
} from "./validacion.ts";

export function validacionEncendida(env: Record<string, string | undefined> = process.env): boolean {
  return ruedasOperacionesEncendido(env) && evidenciasEncendidas(env) && String(env.TC_RUEDAS_VALIDACION ?? "").trim() === "1";
}

export type DepsValidacion = DepsAcceso & {
  /** ¿Puede quien pregunta conceder el permiso de validador? (lo mismo que exige el PATCH de usuarios del panel). */
  esAdminPanel?: (req: Request) => Promise<boolean>;
};

const fallo = (res: Response, e: unknown) => {
  if (e instanceof ErrorOperacion) {
    if (!res.headersSent) res.status(e.status).json({ error: e.codigo, ...e.extra });
    return;
  }
  console.error("[TC validación]", (e as Error)?.message);
  if (!res.headersSent) res.status(500).json({ error: "No se ha podido completar la operación" });
};

const entero = (v: unknown, def: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : def;
};

export function createValidacionRouter(deps: DepsValidacion): Router {
  const r = Router();
  const g = [json({ limit: "16kb" }), deps.guarda];
  const { quienDe, visible } = accesoAsistencia(deps);
  const autorDe = (v: AsistenciaVisible): Autor => ({ nombre: v.quien.nombre, userId: v.quien.userId });

  /** Ámbito de la asistencia y filtro de lo que quien mira puede ver de TC. */
  async function contexto(v: AsistenciaVisible) {
    const ambito = await ambitoDeClientes(v.a.solicitanteClienteId, v.a.clienteFacturacionId);
    const ve = (empresa: string | null) => !rolRestringido({ tc_empresa_id: empresa }, ambito, v.perfil);
    return { ambito, ve };
  }

  /**
   * La operación, si quien mira la ve y PUEDE validarla. 404 si no la ve; 403
   * si la ve pero no es validador o no tiene autorización sobre su empresa.
   */
  async function operacionValidable(req: Request, res: Response, cambia: boolean) {
    const v = await visible(req, res); if (!v) return null;
    if (v.fueraDePiloto) {
      res.status(cambia ? 409 : 404).json({ error: cambia ? "fuera_de_piloto" : "operacion_no_encontrada" });
      return null;
    }
    const { ambito, ve } = await contexto(v);
    const op = await leerOperacion(v.id, Number(req.params.opId));
    if (!op || !ve(op.tcEmpresaId)) { res.status(404).json({ error: "operacion_no_encontrada" }); return null; }
    const usuario = await deps.usuario(req).catch(() => null);
    if (!(await puedeValidarEnAsistencia(usuario, v.id, op.tcEmpresaId))) {
      res.status(403).json({ error: "sin_permiso_validar" });
      return null;
    }
    return { v, op, ambito };
  }

  r.get("/ruedas/validacion/yo", ...g, async (req, res) => {
    try {
      const { quien } = await quienDe(req);
      const puedeAsignarValidador = deps.esAdminPanel ? await deps.esAdminPanel(req).catch(() => false) : quien.esAdminAssist;
      res.json({ validacion: true, esValidador: await esValidadorNeumaticos(quien.userId), puedeAsignarValidador });
    } catch (e) { fallo(res, e); }
  });

  r.get("/ruedas/bandeja", ...g, async (req, res) => {
    try {
      const { quien, usuario, perfil } = await quienDe(req);
      if (!quien.userId) return res.status(403).json({ error: "usuario_no_identificado" });
      if (!(await esValidadorNeumaticos(quien.userId))) return res.status(403).json({ error: "sin_permiso_validar" });
      const estado: FiltroBandeja = esFiltroBandeja(req.query.estado) ? req.query.estado : "PENDIENTE_VALIDAR";
      const pagina = entero(req.query.pagina, 1, 1, 10_000);
      const porPagina = entero(req.query.porPagina, 25, 1, 100);
      const alcance = alcanceDePanel(usuario);
      const ambitos = new Map<number, Ambito | null>();
      const visibles = [];
      for (const op of await candidatasBandeja(estado)) {
        const a = op.asistencia;
        if (!ambitos.has(a.id)) {
          const ve = puedeVerAsistencia(alcance, {
            assistanceId: a.id, plate: a.plate, plateRemolque: a.plateRemolque, clienteId: a.clienteFacturacionId, tallerId: a.tallerId,
          }) && dentroDelPiloto(a.solicitanteClienteId, a.clienteFacturacionId);
          ambitos.set(a.id, ve ? await ambitoDeClientes(a.solicitanteClienteId, a.clienteFacturacionId) : null);
        }
        const ambito = ambitos.get(a.id);
        if (ambito && autorizadoEnEmpresa(perfil, op.tcEmpresaId, ambito.has(op.tcEmpresaId))) visibles.push(op);
      }
      const contadores = { PENDIENTE_VALIDAR: 0, CONFLICTO: 0 };
      for (const op of visibles) {
        const f = filtroDeOperacion(op);
        if (f === "PENDIENTE_VALIDAR" || f === "CONFLICTO") contadores[f]++;
      }
      const lista = visibles.filter((op) => filtroDeOperacion(op) === estado);
      const pag = lista.slice((pagina - 1) * porPagina, pagina * porPagina);
      const fotos = await fotosPorOperacion(pag);
      res.json({
        estado, pagina, porPagina, total: lista.length, contadores,
        data: pag.map(({ asistencia, ...op }) => {
          const presentes = fotos.get(op.clientOpId) ?? [];
          return {
            operacion: op,
            asistencia: { id: asistencia.id, cliente: asistencia.cliente, matricula: asistencia.matricula, tecnico: asistencia.tecnico },
            fotos: { obligatorias: FOTOS_OBLIGATORIAS[op.tipo], presentes, faltan: fotosQueFaltan(op.tipo, presentes) },
          };
        }),
      });
    } catch (e) { fallo(res, e); }
  });

  r.get("/asistencias/:id/ruedas/operaciones/:opId/validacion", ...g, async (req, res) => {
    try {
      const x = await operacionValidable(req, res, false); if (!x) return;
      const { v, op, ambito } = x;
      const presentes = await clasesDeFoto(op);
      const evid = (await db.query(
        `SELECT * FROM asistencia_tc_evidencias WHERE assistance_id = $1 AND client_op_id = $2 ORDER BY created_at_ms, id`,
        [v.id, op.clientOpId]).catch(() => ({ rows: [] }))).rows as FilaEvidencia[];
      const a = (await db.query(`SELECT "customerName", plate, "plateRemolque", "assignedTechName" FROM roadside_assistances WHERE id = $1`,
        [v.id])).rows[0] ?? {};
      const { ve } = await contexto(v);
      res.json({
        operacion: op,
        asistencia: { id: v.id, cliente: a.customerName ?? null, matricula: (op.rol === "remolque" ? a.plateRemolque : a.plate) ?? null,
          tecnico: a.assignedTechName ?? null },
        bloqueos: bloqueosDeValidacion(op, presentes),
        fotos: { obligatorias: FOTOS_OBLIGATORIAS[op.tipo], presentes, faltan: fotosQueFaltan(op.tipo, presentes) },
        evidencias: evid
          .filter((f) => autorizadoEnEmpresa(v.perfil, f.tc_empresa_id, f.tc_empresa_id != null && ambito.has(f.tc_empresa_id)))
          .map(presentarEvidencia),
        historial: await historialOperacion(op.id),
        facturacion: await facturacionTcDeAsistencia(v.id, (o) => ve(o.tcEmpresaId)),
      });
    } catch (e) { fallo(res, e); }
  });

  const accion = (nombre: "validar" | "revalidar" | "rechazar") => async (req: Request, res: Response) => {
    try {
      const x = await operacionValidable(req, res, true); if (!x) return;
      const base = { assistanceId: x.v.id, opId: x.op.id, version: req.body?.version, autor: autorDe(x.v), empresaComprobada: x.op.tcEmpresaId };
      const operacion: Operacion = nombre === "rechazar"
        ? await rechazarOperacion({ ...base, motivo: req.body?.motivo })
        : await validarOperacion({ ...base, accion: nombre });
      res.json({ operacion });
    } catch (e) { fallo(res, e); }
  };
  r.post("/asistencias/:id/ruedas/operaciones/:opId/validar", ...g, accion("validar"));
  r.post("/asistencias/:id/ruedas/operaciones/:opId/revalidar", ...g, accion("revalidar"));
  r.post("/asistencias/:id/ruedas/operaciones/:opId/rechazar", ...g, accion("rechazar"));

  r.get("/asistencias/:id/ruedas/facturacion", ...g, async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      if (v.fueraDePiloto) return res.json({ fueraDePiloto: true, facturacion: null });
      const { ve } = await contexto(v);
      res.json({ facturacion: await facturacionTcDeAsistencia(v.id, (o) => ve(o.tcEmpresaId)) });
    } catch (e) { fallo(res, e); }
  });

  return r;
}

/** Monta las rutas SOLO con las llaves. Devuelve si se montaron. */
export function montarValidacionRuedas(app: Pick<Express, "use">, deps: DepsValidacion, env: Record<string, string | undefined> = process.env): boolean {
  if (!validacionEncendida(env)) return false;
  app.use("/api/tyrecontrol", createValidacionRouter(deps));
  return true;
}
