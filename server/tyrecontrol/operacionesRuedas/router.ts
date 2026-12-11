/**
 * Fase 2 · Unidad 1 — Rutas mínimas del panel para las operaciones de ruedas
 * de una asistencia (diseño §5). Sin UI.
 *
 * Solo se montan con `TC_VINCULO_EMPRESA=1` y `TC_RUEDAS_OPERACIONES=1`;
 * apagadas, no existen (404). Mismas guardas que los vínculos
 * (`accesoAsistencia.ts`): supervisor del panel que VE la asistencia (si no,
 * 404) y, de un rol cuyo vínculo es de una empresa de TC fuera del ámbito sin
 * permiso sobre ella, nada: ni sus operaciones ni su número.
 *
 *   GET    /asistencias/:id/ruedas/operaciones
 *   GET    /asistencias/:id/ruedas/operaciones/:opId
 *   POST   /asistencias/:id/ruedas/operaciones                  → 201 (200 si el clientOpId ya existía)
 *   PATCH  /asistencias/:id/ruedas/operaciones/:opId            {version, …} → 409 version_obsoleta
 *   POST   /asistencias/:id/ruedas/operaciones/:opId/recomprobar {version} → vuelve a leer vehículo, rueda y neumático de TC
 *   POST   /asistencias/:id/ruedas/operaciones/:opId/enviar-validar {version}
 *   DELETE /asistencias/:id/ruedas/operaciones/:opId            {version, motivo} → ANULADA
 *   POST   /ruedas/admin/convertir-fase0                        {ejecutar?, asistencias?, limite?} (D7)
 *
 * Quien usa el panel actúa como «oficina» en la máquina de estados.
 *
 * Piloto (`TC_VINCULO_CLIENTES`, #913): con una asistencia fuera del piloto,
 * la lista va vacía con `fueraDePiloto: true`, una operación concreta da 404 y
 * lo que cambia algo, 409 `fuera_de_piloto`; ninguno lleva datos de TC.
 *
 * Con las llaves encendidas, montar el router apunta además el oyente de D4
 * (`revisarPorCambioDeVehiculo`) en los cambios de vehículo de los vínculos.
 *
 * Unidad 6 (`TC_RUEDAS_COLA=1`): historial, resumen de sincronización,
 * encolar, reintentar y rectificaciones (ver `montarRutasCola`).
 */

import { json, Router, type Express, type Request, type RequestHandler, type Response } from "express";

import db from "../../db.ts";
import { accesoAsistencia, rolRestringido, type AsistenciaVisible, type DepsAcceso } from "../accesoAsistencia.ts";
import { alcanceDePanel, contextoDeAsistencia, puedeVerAsistencia } from "../contextoVehiculo.ts";
import { alCambiarVehiculo, ambitoDeClientes, dentroDelPiloto } from "../vinculoEmpresa.ts";
import { puedeAutorizarEscrituras, puedeValidarIntervenciones } from "../permisosVinculo.ts";
import {
  encolarOperacion, historialOperacion, listarRectificaciones, rectificarPorCambioDeVehiculo, reintentarOperacion,
  resolverRectificacion, resumenSincronizacion,
} from "./cola.ts";
import { convertirMarcasFase0, type AccesoConversion } from "./conversionFase0.ts";
import { colaRuedasEncendida, envioTipoActivo } from "./envio.ts";
import { ruedasOperacionesEncendido } from "./esquema.ts";
import { puedeConvertirMarcas } from "./permisoConversion.ts";
import {
  anularOperacion, crearOperacion, editarOperacion, enviarAValidar, ErrorOperacion, leerOperacion, listarOperaciones,
  recomprobarOperacion, revisarPorCambioDeVehiculo, type Autor, type Operacion,
} from "./servicio.ts";

const fallo = (res: Response, e: unknown) => {
  if (e instanceof ErrorOperacion) {
    if (!res.headersSent) res.status(e.status).json({ error: e.codigo, ...e.extra });
    return;
  }
  console.error("[TC ruedas]", (e as Error)?.message);
  if (!res.headersSent) res.status(500).json({ error: "No se ha podido completar la operación" });
};

export function createOperacionesRuedasRouter(deps: DepsAcceso): Router {
  const r = Router();
  // Guarda y cuerpo POR RUTA: este router cuelga de /api/tyrecontrol y no debe
  // tocar peticiones que no son suyas.
  const g = [json({ limit: "64kb" }), deps.guarda];
  const { quienDe, visible } = accesoAsistencia(deps);

  /** ¿Puede quien mira ver lo de esta empresa en esta asistencia? */
  async function filtroDe(v: AsistenciaVisible) {
    const ambito = await ambitoDeClientes(v.a.solicitanteClienteId, v.a.clienteFacturacionId);
    return (x: { tc_empresa_id?: string | null; tcEmpresaId?: string | null }) =>
      !rolRestringido({ tc_empresa_id: x.tc_empresa_id ?? x.tcEmpresaId ?? null }, ambito, v.perfil);
  }
  const autorDe = (v: AsistenciaVisible): Autor => ({ nombre: v.quien.nombre, userId: v.quien.userId });
  /** Lo que cambia algo, fuera del piloto: 409 sin más. Devuelve true si ha respondido. */
  const rechazarFuera = (v: AsistenciaVisible, res: Response): boolean => {
    if (!v.fueraDePiloto) return false;
    res.status(409).json({ error: "fuera_de_piloto" });
    return true;
  };
  const opIdDe = (req: Request) => Number(req.params.opId);

  r.get("/asistencias/:id/ruedas/operaciones", ...g, async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      if (v.fueraDePiloto) return res.json({ fueraDePiloto: true, operaciones: [] });
      const ve = await filtroDe(v);
      res.json({ operaciones: (await listarOperaciones(v.id)).filter((o) => ve(o)) });
    } catch (e) { fallo(res, e); }
  });

  r.get("/asistencias/:id/ruedas/operaciones/:opId", ...g, async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      if (v.fueraDePiloto) return res.status(404).json({ error: "operacion_no_encontrada" });
      const ve = await filtroDe(v);
      const op = await leerOperacion(v.id, opIdDe(req));
      if (!op || !ve(op)) return res.status(404).json({ error: "operacion_no_encontrada" });
      res.json({ operacion: op });
    } catch (e) { fallo(res, e); }
  });

  r.post("/asistencias/:id/ruedas/operaciones", ...g, async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      if (rechazarFuera(v, res)) return;
      const ve = await filtroDe(v);
      const { operacion, creada } = await crearOperacion({
        assistanceId: v.id, autor: autorDe(v), origen: "panel", cuerpo: req.body ?? {}, rolVisible: (vin) => ve(vin),
      });
      res.status(creada ? 201 : 200).json({ operacion, creada });
    } catch (e) { fallo(res, e); }
  });

  r.patch("/asistencias/:id/ruedas/operaciones/:opId", ...g, async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      if (rechazarFuera(v, res)) return;
      const ve = await filtroDe(v);
      const operacion = await editarOperacion({
        assistanceId: v.id, opId: opIdDe(req), autor: autorDe(v), actor: "oficina", cuerpo: req.body ?? {},
        visible: (o: Operacion) => ve(o),
      });
      res.json({ operacion });
    } catch (e) { fallo(res, e); }
  });

  r.post("/asistencias/:id/ruedas/operaciones/:opId/recomprobar", ...g, async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      if (rechazarFuera(v, res)) return;
      const ve = await filtroDe(v);
      const operacion = await recomprobarOperacion({
        assistanceId: v.id, opId: opIdDe(req), autor: autorDe(v), actor: "oficina", version: req.body?.version,
        visible: (o: Operacion) => ve(o), rolVisible: (vin) => ve(vin),
      });
      res.json({ operacion });
    } catch (e) { fallo(res, e); }
  });

  r.post("/asistencias/:id/ruedas/operaciones/:opId/enviar-validar", ...g, async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      if (rechazarFuera(v, res)) return;
      const ve = await filtroDe(v);
      const operacion = await enviarAValidar({
        assistanceId: v.id, opId: opIdDe(req), autor: autorDe(v), actor: "oficina", version: req.body?.version,
        visible: (o: Operacion) => ve(o),
      });
      res.json({ operacion });
    } catch (e) { fallo(res, e); }
  });

  r.delete("/asistencias/:id/ruedas/operaciones/:opId", ...g, async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      if (rechazarFuera(v, res)) return;
      const ve = await filtroDe(v);
      const operacion = await anularOperacion({
        assistanceId: v.id, opId: opIdDe(req), autor: autorDe(v), actor: "oficina",
        version: req.body?.version, motivo: req.body?.motivo, visible: (o: Operacion) => ve(o),
      });
      res.json({ operacion });
    } catch (e) { fallo(res, e); }
  });

  /**
   * D7 · conversión de la marca de Fase 0 en borradores (D2, D3, D5). Exige un
   * usuario identificado (el token clásico no vale) con el permiso específico
   * (`permisoConversion.ts`), y cada marca se convierte solo si quien la
   * convierte ve su asistencia y, si su vínculo es de una empresa de TC de
   * fuera del ámbito, tiene permiso sobre ella; si no, `sin_acceso` y nada
   * más. Por defecto SIMULA: hace falta `ejecutar: true`. El informe lleva ids
   * de asistencia, operación y cola; nada de empresas.
   */
  r.post("/ruedas/admin/convertir-fase0", ...g, async (req, res) => {
    try {
      const { quien, usuario, perfil } = await quienDe(req);
      if (!quien.userId) return res.status(403).json({ error: "usuario_no_identificado" });
      if (!(await puedeConvertirMarcas(quien.userId))) return res.status(403).json({ error: "sin_permiso" });
      const b = req.body ?? {};
      const asistencias = Array.isArray(b.asistencias)
        ? b.asistencias.map(Number).filter((x: number) => Number.isSafeInteger(x) && x > 0) : undefined;
      const alcance = alcanceDePanel(usuario);
      const acceso: AccesoConversion = async (assistanceId, tcEmpresaId) => {
        const ctx = await contextoDeAsistencia(assistanceId);
        if (!ctx || !puedeVerAsistencia(alcance, ctx)) return false;
        const a = (await db.query(`SELECT "solicitanteClienteId", "clienteFacturacionId" FROM roadside_assistances WHERE id = $1`,
          [assistanceId])).rows[0];
        // Fuera del piloto de #913 no se toca nada de TC: cuenta como sin acceso.
        if (!a || !dentroDelPiloto(a.solicitanteClienteId, a.clienteFacturacionId)) return false;
        if (!tcEmpresaId) return true;
        return !rolRestringido({ tc_empresa_id: tcEmpresaId }, await ambitoDeClientes(a.solicitanteClienteId, a.clienteFacturacionId), perfil);
      };
      res.json(await convertirMarcasFase0({
        ejecutar: b.ejecutar === true, porQuien: quien.nombre, userId: quien.userId, asistencias, limite: b.limite, acceso,
      }));
    } catch (e) { fallo(res, e); }
  });

  if (colaRuedasEncendida()) montarRutasCola(r, g, { visible, filtroDe, autorDe, rechazarFuera, opIdDe });

  return r;
}

/**
 * Unidad 6 · cola, sincronización y trazabilidad. Solo con `TC_RUEDAS_COLA=1`
 * (apagada, no existen). Mismas guardas de asistencia y empresa que el resto.
 *
 *   GET  /asistencias/:id/ruedas/operaciones/:opId/historial   eventos de la sincronización + auditoría humana
 *   GET  /asistencias/:id/ruedas/sincronizacion                resumen por asistencia y rectificaciones
 *   POST /asistencias/:id/ruedas/operaciones/:opId/encolar     superadmin de TC; con las llaves de escritura
 *   POST /asistencias/:id/ruedas/operaciones/:opId/reintentar  superadmin de TC; solo en ERROR
 *   POST /asistencias/:id/ruedas/rectificaciones/:rid/resolver {decision: RESUELTA|DESCARTADA, nota}: solo anota
 */
function montarRutasCola(r: Router, g: RequestHandler[], h: {
  visible: (req: Request, res: Response) => Promise<AsistenciaVisible | null>;
  filtroDe: (v: AsistenciaVisible) => Promise<(x: { tc_empresa_id?: string | null; tcEmpresaId?: string | null }) => boolean>;
  autorDe: (v: AsistenciaVisible) => Autor;
  rechazarFuera: (v: AsistenciaVisible, res: Response) => boolean;
  opIdDe: (req: Request) => number;
}) {
  /** La asistencia y la operación, si quien pregunta ve las dos. Si no, responde 404 y devuelve null. */
  async function opVisible(req: Request, res: Response) {
    const v = await h.visible(req, res); if (!v) return null;
    if (v.fueraDePiloto) { res.status(404).json({ error: "operacion_no_encontrada" }); return null; }
    const ve = await h.filtroDe(v);
    const op = await leerOperacion(v.id, h.opIdDe(req));
    if (!op || !ve(op)) { res.status(404).json({ error: "operacion_no_encontrada" }); return null; }
    return { v, op };
  }

  r.get("/asistencias/:id/ruedas/operaciones/:opId/historial", ...g, async (req, res) => {
    try {
      const x = await opVisible(req, res); if (!x) return;
      res.json({ operacionId: x.op.id, historial: await historialOperacion(x.op.id) });
    } catch (e) { fallo(res, e); }
  });

  r.get("/asistencias/:id/ruedas/sincronizacion", ...g, async (req, res) => {
    try {
      const v = await h.visible(req, res); if (!v) return;
      if (v.fueraDePiloto) return res.json({ fueraDePiloto: true, porEstadoSync: {}, operaciones: [], rectificacionesPendientes: 0, rectificaciones: [] });
      const ve = await h.filtroDe(v);
      const resumen = await resumenSincronizacion(v.id, (o) => ve(o));
      const ids = new Set(resumen.operaciones.map((o) => o.id));
      res.json({
        ...resumen,
        rectificaciones: (await listarRectificaciones(v.id)).filter((x) => ids.has(x.operacionId)),
        // F2-8: lo que puede hacer quien mira (el servidor vuelve a comprobarlo en cada ruta).
        permisos: {
          encolar: puedeAutorizarEscrituras(v.perfil), reintentar: puedeAutorizarEscrituras(v.perfil),
          resolverRectificacion: puedeValidarIntervenciones(v.quien), recomprobar: true,
        },
        // F2-8: con qué tipos se escribe de verdad en TC ahora mismo. Todo apagado = simulacro.
        escrituras: Object.fromEntries((["REPARACION", "SUSTITUCION", "DESMONTAJE"] as const).map((t) => [t, envioTipoActivo(t)])),
      });
    } catch (e) { fallo(res, e); }
  });

  r.post("/asistencias/:id/ruedas/operaciones/:opId/encolar", ...g, async (req, res) => {
    try {
      const x = await opVisible(req, res); if (!x) return;
      if (!puedeAutorizarEscrituras(x.v.perfil)) return res.status(403).json({ error: "sin_permiso" });
      const resultado = await encolarOperacion({ opId: x.op.id, autor: h.autorDe(x.v) });
      res.status(resultado.encolada ? 201 : 409).json(resultado);
    } catch (e) { fallo(res, e); }
  });

  r.post("/asistencias/:id/ruedas/operaciones/:opId/reintentar", ...g, async (req, res) => {
    try {
      const x = await opVisible(req, res); if (!x) return;
      if (!puedeAutorizarEscrituras(x.v.perfil)) return res.status(403).json({ error: "sin_permiso" });
      const r2 = await reintentarOperacion({ opId: x.op.id, assistanceId: x.v.id, autor: h.autorDe(x.v) });
      res.status(r2.ok ? 200 : 409).json(r2);
    } catch (e) { fallo(res, e); }
  });

  r.post("/asistencias/:id/ruedas/rectificaciones/:rid/resolver", ...g, async (req, res) => {
    try {
      const v = await h.visible(req, res); if (!v) return;
      if (h.rechazarFuera(v, res)) return;
      if (!puedeValidarIntervenciones(v.quien)) return res.status(403).json({ error: "sin_permiso" });
      const ve = await h.filtroDe(v);
      const rid = Number(req.params.rid);
      const rect = (await listarRectificaciones(v.id)).find((x) => x.id === rid);
      const op = rect ? await leerOperacion(v.id, rect.operacionId) : null;
      if (!rect || !op || !ve(op)) return res.status(404).json({ error: "rectificacion_no_encontrada" });
      const hecha = await resolverRectificacion({ assistanceId: v.id, id: rid, decision: req.body?.decision, nota: req.body?.nota, autor: h.autorDe(v) });
      if (!hecha) return res.status(422).json({ error: "decision_o_nota_invalida_o_ya_resuelta" });
      res.json({ rectificacion: hecha });
    } catch (e) { fallo(res, e); }
  });
}

/**
 * Monta las rutas bajo /api/tyrecontrol SOLO con las dos llaves. Apagadas, no
 * se monta nada y las rutas dan 404. Devuelve si se montaron.
 */
export function montarOperacionesRuedas(app: Pick<Express, "use">, deps: DepsAcceso, env: Record<string, string | undefined> = process.env): boolean {
  if (!ruedasOperacionesEncendido(env)) return false;
  app.use("/api/tyrecontrol", createOperacionesRuedasRouter(deps));
  // D4: los cambios de vehículo de un vínculo devuelven a revisión sus operaciones abiertas.
  alCambiarVehiculo(revisarPorCambioDeVehiculo);
  // Unidad 6: DESPUÉS del anterior (que marca requiere_rectificacion), su rectificación pendiente.
  if (colaRuedasEncendida(env)) alCambiarVehiculo(rectificarPorCambioDeVehiculo);
  return true;
}
