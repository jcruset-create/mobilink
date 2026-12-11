/**
 * GET /api/tyrecontrol/vehiculos/:vehiculoId/asistencias
 *
 * Historial de asistencias en carretera de un vehículo de TyreControl. Ver
 * historialAsistencias.ts para qué se enseña y por qué.
 *
 * Se monta SIEMPRE en /api/tyrecontrol/vehiculos y ANTES de los routers de TC
 * que llevan la guarda del panel de Assist (esta ruta es para usuarios de
 * TyreControl, que no tienen por qué ser supervisores de Assist). Con las
 * llaves apagadas responde 404 antes de las guardas y sin tocar la base: igual
 * que si la ruta no existiera.
 *
 * Todo lo que no sea «puedes ver este vehículo» es 404 con el mismo cuerpo:
 * sin sesión de TC, vehículo que no existe, de otra empresa o de otra
 * delegación. Así la respuesta no dice si un id existe.
 */

import { Router, type Request, type RequestHandler, type Response } from "express";

import { puedeVerAsistencia, type Alcance } from "./contextoVehiculo.ts";
import {
  delegacionDeJefe, historialAsistenciasEncendido, leerHistorial, paginacion, presentarFila, vehiculoTc,
} from "./historialAsistencias.ts";
import { perfilTc, puedeConsultarVehiculos } from "./permisosVinculo.ts";

export type DepsHistorial = {
  /** Sesión y licencia del módulo (authenticate + requireModule("tyrecontrol")). */
  guardas?: RequestHandler[];
  /** Usuario de TyreControl de la sesión (id de Supabase), o null. */
  usuarioTc: (req: Request) => Promise<string | null>;
  /** Alcance en el panel de Assist, o null si quien pregunta no entra en Assist. */
  alcanceAssist: (req: Request) => Promise<Alcance | null>;
  /** Para las pruebas: las llaves. Por defecto, process.env. */
  encendido?: () => boolean;
};

const NO_ENCONTRADO = { error: "Vehículo no encontrado" };

export function createHistorialAsistenciasRouter(deps: DepsHistorial): Router {
  const r = Router();
  const encendido = deps.encendido ?? (() => historialAsistenciasEncendido());

  const apagada: RequestHandler = (_req, res, next) => {
    if (!encendido()) { res.status(404).json({ error: "No encontrado" }); return; }
    next();
  };

  r.get("/:vehiculoId/asistencias", apagada, ...(deps.guardas ?? []), async (req: Request, res: Response) => {
    try {
      const userId = await deps.usuarioTc(req).catch(() => null);
      const vehiculo = userId ? await vehiculoTc(String(req.params.vehiculoId ?? "")) : null;
      if (!userId || !vehiculo?.empresaId) return res.status(404).json(NO_ENCONTRADO);
      const perfil = await perfilTc(userId);
      if (!puedeConsultarVehiculos(perfil, vehiculo.empresaId)) return res.status(404).json(NO_ENCONTRADO);
      if (!perfil?.superadmin) {
        const deleg = await delegacionDeJefe(userId);
        if (deleg != null && (!deleg || deleg !== vehiculo.delegacionId)) return res.status(404).json(NO_ENCONTRADO);
      }

      const { pagina, porPagina } = paginacion(req.query as Record<string, unknown>);
      const { total, filas } = await leerHistorial(vehiculo.id, vehiculo.empresaId, pagina, porPagina);
      const alcance = filas.length ? await deps.alcanceAssist(req).catch(() => null) : null;
      res.setHeader("Cache-Control", "no-store");
      res.json({
        vehiculoId: vehiculo.id,
        total, pagina, porPagina,
        asistencias: filas.map((f) => presentarFila(f, !!alcance && puedeVerAsistencia(alcance, {
          assistanceId: Number(f.assistance_id), plate: null, plateRemolque: null, clienteId: null,
          tallerId: f.taller_id == null ? null : Number(f.taller_id),
        }))),
      });
    } catch (e) {
      console.error("[TC historial asistencias]", (e as Error)?.message);
      if (!res.headersSent) res.status(500).json({ error: "No se ha podido leer el historial" });
    }
  });

  return r;
}
