/**
 * Fase 2 · F2-1 — Plano real de ruedas de los vehículos vinculados de una
 * asistencia. SOLO LECTURA: aquí no se escribe nada, ni en Assist ni en TC.
 *
 * Solo se montan con `TC_VINCULO_EMPRESA=1` y `TC_RUEDAS=1`; apagadas, las
 * rutas no existen (404) y el panel no pinta el bloque.
 *
 *   GET /api/tyrecontrol/asistencias/:id/ruedas            (panel, supervisor)
 *   GET /api/roadside-operator/assistances/:id/ruedas      (técnico asignado)
 *
 * Mismos guardas que `routerVinculos.ts`: 404 si quien pregunta no ve la
 * asistencia, sin confirmar que exista. Solo se pintan los roles VINCULADO_*.
 * Un vínculo con una empresa de TC fuera del ámbito de la asistencia que quien
 * mira no puede consultar (`restringido`) aparece sin plano y sin nada de TC
 * (diseño §5.1). Al técnico, además, solo la lista blanca de D3.
 *
 * Con el piloto de `TC_VINCULO_CLIENTES` (#913), una asistencia fuera de él no
 * enseña nada de TC: lista de vehículos vacía (y `fueraDePiloto` en el panel).
 */

import { Router, type Express, type Request, type RequestHandler, type Response } from "express";

import db from "../db.ts";
import { alcanceDePanel, contextoDeAsistencia, puedeVerAsistencia, type UsuarioPanel } from "./contextoVehiculo.ts";
import { perfilTc, puedeConsultarVehiculos } from "./permisosVinculo.ts";
import { leerPlanoVehiculo } from "./planoVehiculo.ts";
import { hojaEncendida } from "./operacionesRuedas/hoja.ts";
import { planoParaTecnico, ruedasEncendido } from "./ruedas.ts";
import { ambitoDeClientes, dentroDelPiloto, leerVinculos, vinculoEmpresaEncendido, type FilaVinculo } from "./vinculoEmpresa.ts";

type UsuarioDelPanel = (UsuarioPanel & { userId?: string | null }) | null;

const VINCULADOS = new Set(["VINCULADO_AUTO", "VINCULADO_OFICINA"]);

const fallo = (res: Response, e: unknown) => {
  console.error("[TC ruedas]", (e as Error)?.message);
  if (!res.headersSent) res.status(500).json({ error: "No se ha podido completar la operación" });
};

/** ¿Está la asistencia en el piloto de `TC_VINCULO_CLIENTES` (#913)? Sin piloto, todas. */
async function enPiloto(id: number): Promise<boolean> {
  const a = (await db.query(`SELECT "solicitanteClienteId", "clienteFacturacionId" FROM roadside_assistances WHERE id = $1`, [id])).rows[0];
  return !!a && dentroDelPiloto(a.solicitanteClienteId, a.clienteFacturacionId);
}

/** Vínculos con vehículo y si su empresa está dentro del ámbito de la asistencia. */
async function vinculadosDe(id: number) {
  const a = (await db.query(`SELECT "solicitanteClienteId", "clienteFacturacionId" FROM roadside_assistances WHERE id = $1`, [id])).rows[0];
  if (!a) return [];
  const ambito = await ambitoDeClientes(a.solicitanteClienteId, a.clienteFacturacionId);
  return (await leerVinculos(id))
    .filter((v): v is FilaVinculo & { tc_vehiculo_id: string; tc_empresa_id: string } =>
      VINCULADOS.has(v.estado) && !!v.tc_vehiculo_id && !!v.tc_empresa_id)
    .map((v) => ({ v, dentro: ambito.has(v.tc_empresa_id) }));
}

/* ── Panel ───────────────────────────────────────────────────────────────── */

export function createRuedasRouter(deps: { guarda: RequestHandler; usuario: (req: Request) => Promise<UsuarioDelPanel> }): Router {
  const r = Router();

  r.get("/asistencias/:id/ruedas", deps.guarda, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const usuario = await deps.usuario(req).catch(() => null);
      const ctx = Number.isInteger(id) ? await contextoDeAsistencia(id) : null;
      if (!ctx || !puedeVerAsistencia(alcanceDePanel(usuario), ctx)) return res.status(404).json({ error: "Asistencia no encontrada" });
      // Fuera del piloto (#913) no se enseña nada de TC, igual que los vínculos.
      if (!(await enPiloto(id))) return res.json({ fueraDePiloto: true, vehiculos: [], operaciones: [] });
      const perfil = await perfilTc(usuario?.userId ?? null);

      const vehiculos = await Promise.all((await vinculadosDe(id)).map(async ({ v, dentro }) => {
        const restringido = !dentro && !puedeConsultarVehiculos(perfil, v.tc_empresa_id);
        const base = { rol: v.rol, matricula: v.matricula, vinculo: { estado: v.estado, restringido } };
        // Restringido: «vinculado» y nada más. Ni se lee TC.
        if (restringido) return { ...base, vehiculo: null, plano: null };
        try {
          const { veh, plano } = await leerPlanoVehiculo(v.tc_vehiculo_id, true);
          return {
            ...base,
            // F2-4 (D8): el km que tiene TC, para que la hoja avise si el que se teclea es menor. Nunca se rellena con él.
            vehiculo: veh ? {
              matricula: veh.matricula, marca: veh.marca, modelo: veh.modelo, tipo: veh.tipoVehiculo,
              kmTc: veh.kmActual, kmTcActualizadoAt: veh.updatedAt,
            } : null,
            plano,
          };
        } catch (e) {
          console.error("[TC ruedas] plano", v.rol, (e as Error)?.message);
          return { ...base, vehiculo: null, plano: null, error: "tc_no_disponible" };
        }
      }));
      // Las operaciones se leen de su propia ruta (unidad 1). `hoja`: la unidad 4
      // está encendida (TC_RUEDAS_HOJA) y el panel puede activar las acciones.
      res.json({ vehiculos, operaciones: [], hoja: hojaEncendida() });
    } catch (e) { fallo(res, e); }
  });

  return r;
}

/* ── Técnico (APK) ───────────────────────────────────────────────────────── */

/**
 * La guarda va EN LA RUTA y no con `r.use`: este router se monta sobre
 * `/api/roadside-operator`, y con `r.use` la guarda se aplicaría a todas las
 * rutas del operario que pasan por aquí.
 */
export function createRuedasOperadorRouter(deps: { guarda: RequestHandler }): Router {
  const r = Router();

  r.get("/assistances/:id/ruedas", deps.guarda, async (req, res) => {
    try {
      const operador = (req as Request & { roadsideOperator?: { techName?: string } }).roadsideOperator;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || !operador?.techName) return res.status(404).json({ error: "Asistencia no encontrada" });
      const suya = (await db.query(
        `SELECT 1 FROM roadside_assistances WHERE id = $1 AND "assignedTechName" = $2 LIMIT 1`, [id, operador.techName])).rows.length > 0;
      if (!suya) return res.status(404).json({ error: "Asistencia no encontrada" });
      if (!(await enPiloto(id))) return res.json({ vehiculos: [] });

      const vehiculos = await Promise.all((await vinculadosDe(id)).map(async ({ v, dentro }) => {
        // Fuera del ámbito: solo la geometría (diseño §5.1), sin leer la goma.
        try {
          const { plano } = await leerPlanoVehiculo(v.tc_vehiculo_id, dentro);
          return { rol: v.rol, matricula: v.matricula, plano: planoParaTecnico(plano, dentro) };
        } catch (e) {
          console.error("[TC ruedas] plano técnico", v.rol, (e as Error)?.message);
          return { rol: v.rol, matricula: v.matricula, plano: null, error: "tc_no_disponible" };
        }
      }));
      // `hoja`: la APK puede abrir la hoja (unidad 4, TC_RUEDAS_HOJA). Apagada, solo el plano.
      res.json({ vehiculos, hoja: hojaEncendida() });
    } catch (e) { fallo(res, e); }
  });

  return r;
}

/**
 * Monta las dos rutas solo con las dos llaves (`TC_VINCULO_EMPRESA=1` y
 * `TC_RUEDAS=1`). Apagadas, no existen: 404, y el panel no pinta el bloque.
 * Va ANTES del router general de TyreControl, como el de vínculos.
 */
export function montarPlanoRuedas(
  app: Pick<Express, "use">,
  deps: { guardaPanel: RequestHandler; usuario: (req: Request) => Promise<UsuarioDelPanel>; guardaOperador: RequestHandler },
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!vinculoEmpresaEncendido(env) || !ruedasEncendido(env)) return false;
  app.use("/api/tyrecontrol", createRuedasRouter({ guarda: deps.guardaPanel, usuario: deps.usuario }));
  app.use("/api/roadside-operator", createRuedasOperadorRouter({ guarda: deps.guardaOperador }));
  return true;
}
