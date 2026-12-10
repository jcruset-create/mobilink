/**
 * Fase 2 · Unidad 4 — Hoja de reparación, sustitución y desmontaje.
 *
 * Llave: `TC_RUEDAS_HOJA=1`, ADEMÁS de las de las unidades 1–3
 * (`TC_VINCULO_EMPRESA`, `TC_RUEDAS`, `TC_RUEDAS_OPERACIONES`) y de la de
 * evidencias (`TC_RUEDAS_EVIDENCIAS`): la hoja pide fotos y sin el bucket
 * privado no habría dónde subirlas. Apagada cualquiera, nada de esto existe:
 * las rutas dan 404, no se exige ninguna foto y el panel deja la barra de
 * acciones deshabilitada, como antes.
 *
 * Lo que añade:
 *
 *  1. Fotos obligatorias al enviar a validar (diseño §6): se engancha al punto
 *     de extensión `registrarComprobacionEnvio` de la unidad 1. Cuentan las
 *     evidencias del bucket privado (unidad 2) subidas con el `clientOpId` de
 *     la operación, del mismo papel y de la misma empresa de TC.
 *
 *  2. Panel: `GET /api/tyrecontrol/asistencias/:id/ruedas/stock?rol=` — el
 *     almacén de LA EMPRESA DEL VEHÍCULO (D4) para elegir el neumático que
 *     entra. La empresa sale del vínculo, nunca del cliente: no hay forma de
 *     pedir el stock de otra. Solo lectura (`tc_stock_almacen_empresa`).
 *
 *  3. Técnico (APK), solo su asistencia asignada y solo BORRADOR (D3):
 *       GET   /api/roadside-operator/assistances/:id/ruedas/operaciones
 *       POST  /api/roadside-operator/assistances/:id/ruedas/operaciones          clientOpId obligatorio
 *       PATCH /api/roadside-operator/assistances/:id/ruedas/operaciones/:opId    {version, …}
 *       POST  /api/roadside-operator/assistances/:id/ruedas/operaciones/:opId/enviar-validar {version}
 *     Misma lógica que el panel (servicio de la unidad 1) con actor «técnico»:
 *     la máquina de estados ya le impide tocar lo que no es BORRADOR. Lo que
 *     devuelve es una lista blanca, sin empresa, vehículo de TC, simulacro ni
 *     correlación.
 *
 * Nada de aquí escribe en TyreControl ni en la cola.
 */

import { json, Router, type Express, type Request, type RequestHandler, type Response } from "express";

import db from "../../db.ts";
import { FOTOS_OBLIGATORIAS, fotosQueFaltan, type KindFoto } from "../../../shared/hojaRuedas.ts";
import { accesoAsistencia, rolRestringido, type DepsAcceso } from "../accesoAsistencia.ts";
import { evidenciasEncendidas } from "../evidenciasTc.ts";
import { ruedasEncendido } from "../ruedas.ts";
import { ambitoDeClientes, dentroDelPiloto, leerVinculos } from "../vinculoEmpresa.ts";
import { esRol } from "./dominio.ts";
import { ruedasOperacionesEncendido } from "./esquema.ts";
import {
  crearOperacion, editarOperacion, enviarAValidar, ErrorOperacion, listarOperaciones, registrarComprobacionEnvio,
  type Autor, type ComprobacionEnvio, type Operacion,
} from "./servicio.ts";

/* ── Llave ───────────────────────────────────────────────────────────────── */

export function hojaEncendida(env: Record<string, string | undefined> = process.env): boolean {
  return String(env.TC_RUEDAS_HOJA ?? "").trim() === "1"
    && ruedasOperacionesEncendido(env) && ruedasEncendido(env) && evidenciasEncendidas(env);
}

/* ── 1 · Fotos obligatorias ──────────────────────────────────────────────── */

/**
 * Las fotos que faltan para enviar a validar. Valen las del `clientOpId` de la
 * operación, de su papel (tractora o remolque) y de su empresa de TC: una foto
 * subida con el vehículo de antes de un cambio de vínculo no cuenta.
 */
export const comprobarFotos: ComprobacionEnvio = async (op, c) => {
  const r = await c.query(
    `SELECT DISTINCT kind FROM asistencia_tc_evidencias
      WHERE assistance_id = $1 AND client_op_id = $2 AND rol = $3
        AND (tc_empresa_id IS NULL OR tc_empresa_id = $4)`,
    [op.assistanceId, op.clientOpId, op.rol, op.tcEmpresaId]);
  return fotosQueFaltan(op.tipo, r.rows.map((x) => String(x.kind)))
    .map((k: KindFoto) => ({ campo: `fotos.${k}`, codigo: "foto_obligatoria" }));
};

export { FOTOS_OBLIGATORIAS };

/* ── Comunes ─────────────────────────────────────────────────────────────── */

const fallo = (res: Response, e: unknown) => {
  if (e instanceof ErrorOperacion) {
    if (!res.headersSent) res.status(e.status).json({ error: e.codigo, ...e.extra });
    return;
  }
  console.error("[TC hoja ruedas]", (e as Error)?.message);
  if (!res.headersSent) res.status(500).json({ error: "No se ha podido completar la operación" });
};

const VINCULADOS = new Set(["VINCULADO_AUTO", "VINCULADO_OFICINA"]);

/* ── 2 · Panel: almacén de la empresa del vehículo ───────────────────────── */

export type ProductoStock = {
  productoId: string; marca: string | null; modelo: string | null; medida: string | null; nuevo: number; usado: number;
};
export type LeerStock = (tcEmpresaId: string) => Promise<ProductoStock[]>;

const stockReal: LeerStock = async (tcEmpresaId) => (await import("../sustitucionServicio.ts")).stockDeEmpresa(tcEmpresaId);

export function createHojaPanelRouter(deps: DepsAcceso & { stock?: LeerStock }): Router {
  const r = Router();
  const { visible } = accesoAsistencia(deps);
  const leerStock = deps.stock ?? stockReal;

  r.get("/asistencias/:id/ruedas/stock", deps.guarda, async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      if (v.fueraDePiloto) return res.status(409).json({ error: "fuera_de_piloto" });
      const rol = String(req.query.rol ?? "");
      if (!esRol(rol)) return res.status(422).json({ error: "datos_invalidos", errores: [{ campo: "rol", codigo: "valor_no_admitido" }] });
      const vin = (await leerVinculos(v.id)).find((x) => x.rol === rol);
      if (!vin || !VINCULADOS.has(vin.estado) || !vin.tc_empresa_id) return res.status(409).json({ error: "rol_sin_vinculo" });
      const ambito = await ambitoDeClientes(v.a.solicitanteClienteId, v.a.clienteFacturacionId);
      // Empresa fuera del ámbito y sin permiso: ni su almacén ni que exista.
      if (rolRestringido(vin, ambito, v.perfil)) return res.status(404).json({ error: "rol_no_disponible" });
      let productos: ProductoStock[];
      try {
        productos = await leerStock(vin.tc_empresa_id);
      } catch (e) {
        console.error("[TC hoja ruedas] stock:", (e as Error)?.message);
        return res.status(503).json({ error: "tc_no_disponible" });
      }
      // Solo lo que tiene existencias; nada de la empresa más allá de sus productos.
      res.json({
        rol,
        productos: productos.filter((p) => p.nuevo > 0 || p.usado > 0).map((p) => ({
          productoId: p.productoId, marca: p.marca, modelo: p.modelo, medida: p.medida, nuevo: p.nuevo, usado: p.usado,
        })),
      });
    } catch (e) { fallo(res, e); }
  });

  return r;
}

/* ── 3 · Técnico (APK) ───────────────────────────────────────────────────── */

/** Lo que ve el técnico de una operación: lista blanca, campo a campo (D3). */
export function operacionParaTecnico(op: Operacion) {
  return {
    id: op.id, clientOpId: op.clientOpId, rol: op.rol, codigoPosicion: op.codigoPosicion, tipo: op.tipo,
    secuencia: op.secuencia, estado: op.estado, aviso: op.aviso, datos: op.datos, profundidadMm: op.profundidadMm,
    km: op.km ? { valor: op.km.valor, origen: op.km.origen } : null, observaciones: op.observaciones,
    destinoPorConfirmar: op.destinoPorConfirmar, version: op.version,
    fotosObligatorias: FOTOS_OBLIGATORIAS[op.tipo], createdAtMs: op.createdAtMs, updatedAtMs: op.updatedAtMs,
  };
}

type OperadorReq = Request & { roadsideOperator?: { techName?: string } };

/**
 * La guarda va en cada ruta (no `r.use`): el router cuelga de
 * `/api/roadside-operator` y no debe tocar el resto de rutas del operario.
 */
export function createHojaOperadorRouter(deps: { guarda: RequestHandler }): Router {
  const r = Router();
  const g = [json({ limit: "64kb" }), deps.guarda];

  /** Su asistencia (asignada a él) y si está en el piloto. Si no es suya, 404 sin confirmar que exista. */
  async function suya(req: Request, res: Response): Promise<{ id: number; autor: Autor; enPiloto: boolean } | null> {
    const tecnico = (req as OperadorReq).roadsideOperator?.techName;
    const id = Number(req.params.id);
    const a = Number.isInteger(id) && id > 0 && tecnico ? (await db.query(
      `SELECT "solicitanteClienteId", "clienteFacturacionId" FROM roadside_assistances WHERE id = $1 AND "assignedTechName" = $2`,
      [id, tecnico])).rows[0] : null;
    if (!a) { res.status(404).json({ error: "Asistencia no encontrada" }); return null; }
    return { id, autor: { nombre: tecnico!, userId: null }, enPiloto: dentroDelPiloto(a.solicitanteClienteId, a.clienteFacturacionId) };
  }
  const opId = (req: Request) => Number(req.params.opId);
  /** Lo que cambia algo, fuera del piloto: 409. */
  const fuera = (t: { enPiloto: boolean }, res: Response) => {
    if (t.enPiloto) return false;
    res.status(409).json({ error: "fuera_de_piloto" });
    return true;
  };

  r.get("/assistances/:id/ruedas/operaciones", ...g, async (req, res) => {
    try {
      const t = await suya(req, res); if (!t) return;
      if (!t.enPiloto) return res.json({ operaciones: [] });
      res.json({ operaciones: (await listarOperaciones(t.id)).map(operacionParaTecnico) });
    } catch (e) { fallo(res, e); }
  });

  r.post("/assistances/:id/ruedas/operaciones", ...g, async (req, res) => {
    try {
      const t = await suya(req, res); if (!t) return;
      if (fuera(t, res)) return;
      // §5.1: con el vínculo restringido el técnico registra igual (la oficina con permiso valida).
      const { operacion, creada } = await crearOperacion({
        assistanceId: t.id, autor: t.autor, origen: "apk", cuerpo: req.body ?? {}, rolVisible: () => true,
      });
      res.status(creada ? 201 : 200).json({ operacion: operacionParaTecnico(operacion), creada });
    } catch (e) { fallo(res, e); }
  });

  r.patch("/assistances/:id/ruedas/operaciones/:opId", ...g, async (req, res) => {
    try {
      const t = await suya(req, res); if (!t) return;
      if (fuera(t, res)) return;
      const operacion = await editarOperacion({ assistanceId: t.id, opId: opId(req), autor: t.autor, actor: "tecnico", cuerpo: req.body ?? {} });
      res.json({ operacion: operacionParaTecnico(operacion) });
    } catch (e) { fallo(res, e); }
  });

  r.post("/assistances/:id/ruedas/operaciones/:opId/enviar-validar", ...g, async (req, res) => {
    try {
      const t = await suya(req, res); if (!t) return;
      if (fuera(t, res)) return;
      const operacion = await enviarAValidar({ assistanceId: t.id, opId: opId(req), autor: t.autor, actor: "tecnico", version: req.body?.version });
      res.json({ operacion: operacionParaTecnico(operacion) });
    } catch (e) { fallo(res, e); }
  });

  return r;
}

/* ── Montaje ─────────────────────────────────────────────────────────────── */

let desengancharFotos: (() => void) | null = null;

/**
 * Con la llave: registra la comprobación de fotos y monta las rutas del panel
 * y del técnico. Va antes del router general de TyreControl. Devuelve si se montó.
 */
export function montarHojaRuedas(
  app: Pick<Express, "use">,
  deps: DepsAcceso & { guardaOperador: RequestHandler; stock?: LeerStock },
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!hojaEncendida(env)) return false;
  if (!desengancharFotos) desengancharFotos = registrarComprobacionEnvio(comprobarFotos);
  app.use("/api/tyrecontrol", createHojaPanelRouter(deps));
  app.use("/api/roadside-operator", createHojaOperadorRouter({ guarda: deps.guardaOperador }));
  return true;
}

/** Solo para pruebas: quita la comprobación de fotos. */
export function _desmontarHoja(): void {
  desengancharFotos?.();
  desengancharFotos = null;
}
