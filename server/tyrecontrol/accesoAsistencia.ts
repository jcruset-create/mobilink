/**
 * Guardas de acceso compartidos por las rutas de TyreControl que cuelgan de una
 * asistencia (vínculos F1-1 y operaciones de ruedas F2). Sacados tal cual de
 * `routerVinculos.ts`: el comportamiento no cambia.
 *
 *   · `quienDe`: quién pregunta (usuario del panel o token clásico) y su perfil en TC.
 *   · `visible`: la asistencia, solo si quien pregunta la ve; si no, 404 sin
 *     confirmar que exista (mismo `contextoDeAsistencia`/`puedeVerAsistencia` de #897).
 *   · `rolRestringido`: el vínculo es de una empresa de TC fuera del ámbito de la
 *     asistencia y quien mira no tiene permiso sobre ella: no se enseña nada suyo.
 *   · `fueraDePiloto` (#913, `TC_VINCULO_CLIENTES`): ninguno de los clientes de
 *     la asistencia está en el piloto. Cada router decide qué hace con ello.
 */

import type { Request, RequestHandler, Response } from "express";

import db from "../db.ts";
import { alcanceDePanel, contextoDeAsistencia, puedeVerAsistencia, type UsuarioPanel } from "./contextoVehiculo.ts";
import { perfilTc, puedeConsultarVehiculos, type PerfilTc, type Quien } from "./permisosVinculo.ts";
import { dentroDelPiloto, type Ambito, type FilaVinculo } from "./vinculoEmpresa.ts";

export type UsuarioDelPanel = (UsuarioPanel & { userId?: string | null; username?: string | null }) | null;

export type DepsAcceso = { guarda: RequestHandler; usuario: (req: Request) => Promise<UsuarioDelPanel> };

export type QuienPregunta = { quien: Quien; usuario: UsuarioDelPanel; perfil: PerfilTc };

export type AsistenciaVisible = {
  id: number;
  a: { id: number; solicitanteClienteId: number | null; clienteFacturacionId: number | null };
  quien: Quien;
  perfil: PerfilTc;
  /** Ninguno de sus clientes está en el piloto de `TC_VINCULO_CLIENTES` (sin piloto, siempre false). */
  fueraDePiloto: boolean;
};

export function accesoAsistencia(deps: DepsAcceso) {
  const quienDe = async (req: Request): Promise<QuienPregunta> => {
    const usuario = await deps.usuario(req).catch(() => null);
    const quien: Quien = {
      userId: usuario?.userId ?? null,
      nombre: usuario?.username ?? (usuario ? "usuario del panel" : "token del panel"),
      esAdminAssist: usuario ? usuario.esAdmin === true : true, // el token clásico es administrador del panel
    };
    return { quien, usuario, perfil: await perfilTc(quien.userId) };
  };

  /** La asistencia, si se ve. Si no, 404 sin confirmar que exista. */
  async function visible(req: Request, res: Response): Promise<AsistenciaVisible | null> {
    const id = Number(req.params.id);
    const { quien, usuario, perfil } = await quienDe(req);
    const ctx = Number.isInteger(id) ? await contextoDeAsistencia(id) : null;
    if (!ctx || !puedeVerAsistencia(alcanceDePanel(usuario), ctx)) {
      res.status(404).json({ error: "Asistencia no encontrada" });
      return null;
    }
    const a = (await db.query(`SELECT id, "solicitanteClienteId", "clienteFacturacionId" FROM roadside_assistances WHERE id = $1`, [id])).rows[0];
    return { id, a, quien, perfil, fueraDePiloto: !dentroDelPiloto(a?.solicitanteClienteId, a?.clienteFacturacionId) };
  }

  return { quienDe, visible };
}

/** Vínculo de una empresa de fuera del ámbito y sin permiso de quien mira sobre ella. */
export function rolRestringido(v: Pick<FilaVinculo, "tc_empresa_id">, ambito: Ambito, perfil: PerfilTc): boolean {
  const fuera = v.tc_empresa_id != null && !ambito.has(v.tc_empresa_id);
  return fuera && !puedeConsultarVehiculos(perfil, v.tc_empresa_id!);
}
