/**
 * Fase 1 · F1-1 — Rutas de los vínculos asistencia ↔ empresa del vehículo en
 * TyreControl, y de las flotas que gestiona un cliente.
 *
 * Solo se montan con `TC_VINCULO_EMPRESA=1`. Todas detrás de la guarda de
 * supervisor del panel; las de una asistencia, además, solo si quien pregunta
 * la ve (mismo `contextoDeAsistencia`/`puedeVerAsistencia` de #897): si no, 404.
 *
 * Nunca se devuelve nada de una empresa de TC fuera del ámbito de la asistencia
 * a quien no tiene permiso sobre ella en TyreControl: ni en la lista, ni en un
 * contador, ni en un error. Un id que no es candidato da el mismo 409 que uno
 * que no existe.
 *
 * Piloto (`TC_VINCULO_CLIENTES`, ver vinculoEmpresa.ts): una asistencia cuyos
 * clientes no están en él responde `{ fueraDePiloto: true }` con listas vacías
 * en las lecturas (el panel no pinta el bloque) y 409 `fuera_de_piloto` en lo
 * que cambia algo. Ni una cosa ni otra lleva dato alguno de TC.
 */

import { json, Router, type Request, type RequestHandler, type Response } from "express";
import type { PoolClient } from "pg";

import db from "../db.ts";
import { alcanceDePanel, contextoDeAsistencia, puedeVerAsistencia, type UsuarioPanel } from "./contextoVehiculo.ts";
import { guardarRelacionFlota, listarRelacionesFlota, revocarRelacionFlota } from "./flotas.ts";
import {
  perfilTc, puedeConsultarVehiculos, puedeCrearRelacionFlota, puedeVincularFueraDeAmbito, type PerfilTc, type Quien,
} from "./permisosVinculo.ts";
import { normalizarMatricula } from "./matricula.ts";
import {
  ambitoDeClientes, auditar, coincidencias, dentroDelPiloto, estadoCola, estadoPiloto, leerVinculos, recalcular, ROLES,
  type FilaVinculo, type Rol,
} from "./vinculoEmpresa.ts";

export type UsuarioDelPanel = (UsuarioPanel & { userId?: string | null; username?: string | null }) | null;

type Deps = { guarda: RequestHandler; usuario: (req: Request) => Promise<UsuarioDelPanel> };
type ClientesAsistencia = { solicitanteClienteId: number | null; clienteFacturacionId: number | null };

const fallo = (res: Response, e: unknown) => {
  console.error("[TC vínculos]", (e as Error)?.message);
  if (!res.headersSent) res.status(500).json({ error: "No se ha podido completar la operación" });
};

/** Datos presentables de vehículos y empresas. Solo se llama con ids ya permitidos. */
async function detalles(vehiculos: string[], empresas: string[]) {
  const v = vehiculos.length ? (await db.query(
    `SELECT v.id, v.matricula, v.marca, v.modelo, t.nombre AS tipo
       FROM tc_vehiculos v LEFT JOIN tc_tipos_vehiculo t ON t.id = v.tipo_vehiculo_id WHERE v.id = ANY($1::uuid[])`,
    [vehiculos]).catch(async () => db.query(`SELECT id, matricula, marca, modelo, NULL AS tipo FROM tc_vehiculos WHERE id = ANY($1::uuid[])`, [vehiculos]))).rows : [];
  const e = empresas.length ? (await db.query(`SELECT id, nombre FROM tc_empresas WHERE id = ANY($1::uuid[])`, [empresas])).rows : [];
  return {
    vehiculo: new Map(v.map((x) => [String(x.id), { matricula: x.matricula, marca: x.marca ?? null, modelo: x.modelo ?? null, tipo: x.tipo ?? null }])),
    empresa: new Map(e.map((x) => [String(x.id), String(x.nombre)])),
  };
}

/**
 * Con la asistencia bloqueada (FOR UPDATE, el mismo turno que usa el worker):
 * ¿su matrícula de ese papel sigue siendo `vista`, y el vínculo guardado es de
 * esa misma matrícula? Si el worker aún no ha recalculado tras una corrección,
 * el vínculo es de la vieja y tampoco vale.
 */
async function matriculaSigue(cli: Pick<PoolClient, "query">, id: number, rol: Rol, vista: string): Promise<"si" | "cambiada" | "fuera_de_piloto"> {
  const a = (await cli.query(
    `SELECT plate, "plateRemolque", "solicitanteClienteId", "clienteFacturacionId" FROM roadside_assistances WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!a) return "cambiada";
  // Con la fila bloqueada: si le han cambiado el cliente y ha salido del piloto, tampoco.
  if (!dentroDelPiloto(a.solicitanteClienteId, a.clienteFacturacionId)) return "fuera_de_piloto";
  const actual = normalizarMatricula(rol === "tractora" ? a.plate : a.plateRemolque);
  if (actual !== vista) return "cambiada";
  const vin = (await cli.query(`SELECT matricula FROM asistencia_tc_vinculos WHERE assistance_id = $1 AND rol = $2`, [id, rol])).rows[0];
  return !!vin && vin.matricula === vista ? "si" : "cambiada";
}

export function createVinculosRouter(deps: Deps): Router {
  const r = Router();
  r.use(json({ limit: "32kb" }));
  r.use(deps.guarda);

  const quienDe = async (req: Request): Promise<{ quien: Quien; usuario: UsuarioDelPanel; perfil: PerfilTc }> => {
    const usuario = await deps.usuario(req).catch(() => null);
    const quien: Quien = {
      userId: usuario?.userId ?? null,
      nombre: usuario?.username ?? (usuario ? "usuario del panel" : "token del panel"),
      esAdminAssist: usuario ? usuario.esAdmin === true : true, // el token clásico es administrador del panel
    };
    return { quien, usuario, perfil: await perfilTc(quien.userId) };
  };

  /** La asistencia, si se ve. Si no, 404 sin confirmar que exista. */
  async function visible(req: Request, res: Response) {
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

  /** Lo que cambia algo, fuera del piloto: 409 sin más. Devuelve true si ha respondido. */
  const rechazarFuera = (v: { fueraDePiloto: boolean }, res: Response): boolean => {
    if (!v.fueraDePiloto) return false;
    res.status(409).json({ error: "fuera_de_piloto" });
    return true;
  };

  const rolDe = (req: Request, res: Response): Rol | null => {
    const rol = String(req.params.rol) as Rol;
    if (!ROLES.includes(rol)) { res.status(422).json({ error: "rol_invalido" }); return null; }
    return rol;
  };

  /**
   * Lo que se enseña de un vínculo A QUIEN MIRA. Nada permite deducir que la
   * matrícula existe en una empresa de TC fuera del ámbito si quien mira no
   * tiene permiso sobre ella:
   *   · «pendiente sin permiso» y «no registrado» se enseñan igual
   *     (SIN_COINCIDENCIA) salvo a quien ve algún candidato de fuera o es
   *     superadministrador de TC;
   *   · un vínculo hecho por oficina con una empresa de fuera del ámbito enseña
   *     empresa y vehículo solo a quien puede consultar esa empresa; al resto,
   *     «vinculado» sin más (`restringido`). Revocarle el permiso a alguien en
   *     TC le quita también esto.
   */
  async function presentar(id: number, a: ClientesAsistencia, vs: FilaVinculo[], perfil: PerfilTc) {
    const ambito = await ambitoDeClientes(a.solicitanteClienteId, a.clienteFacturacionId);
    const filas = await Promise.all(vs.map(async (v) => {
      let estado: string = v.estado;
      let motivo = v.motivo;
      if (v.estado === "PENDIENTE_OFICINA" && v.motivo === "sin_permiso") {
        const { lista } = await candidatosVisibles(id, a, v.rol, perfil);
        if (!lista.length) { estado = "SIN_COINCIDENCIA"; motivo = null; }
      } else if (v.estado === "NO_REGISTRADO" && !perfil?.superadmin) {
        estado = "SIN_COINCIDENCIA";
      }
      const fuera = v.tc_empresa_id != null && !ambito.has(v.tc_empresa_id);
      const restringido = fuera && !puedeConsultarVehiculos(perfil, v.tc_empresa_id!);
      return { v, estado, motivo, restringido };
    }));
    const ver = filas.filter((f) => !f.restringido);
    const d = await detalles(
      ver.filter((f) => f.v.tc_vehiculo_id).map((f) => f.v.tc_vehiculo_id!),
      ver.filter((f) => f.v.tc_empresa_id).map((f) => f.v.tc_empresa_id!));
    return filas.map(({ v, estado, motivo, restringido }) => ({
      rol: v.rol, matricula: v.matricula, estado, motivo,
      permiso: restringido ? null : v.permiso_origen, validadoPor: v.validado_por, validadoAtMs: v.validado_at_ms,
      vehiculo: !restringido && v.tc_vehiculo_id ? d.vehiculo.get(v.tc_vehiculo_id) ?? null : null,
      empresa: !restringido && v.tc_empresa_id ? d.empresa.get(v.tc_empresa_id) ?? null : null,
      restringido,
    }));
  }

  r.get("/asistencias/:id/vinculos", async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      if (v.fueraDePiloto) return res.json({ fueraDePiloto: true, vinculos: [], clientes: [] });
      // Los clientes de la asistencia, con nombre, para «recordar para este cliente».
      const ids = [v.a.solicitanteClienteId, v.a.clienteFacturacionId].filter((x) => x != null).map(Number);
      const nombres = ids.length ? (await db.query(`SELECT id, name FROM connect_clients WHERE id = ANY($1::int[])`, [ids])).rows : [];
      const nombre = new Map(nombres.map((x) => [Number(x.id), String(x.name)]));
      const clientes = [
        v.a.solicitanteClienteId != null ? { id: Number(v.a.solicitanteClienteId), papel: "solicitante", nombre: nombre.get(Number(v.a.solicitanteClienteId)) ?? null } : null,
        v.a.clienteFacturacionId != null && Number(v.a.clienteFacturacionId) !== Number(v.a.solicitanteClienteId)
          ? { id: Number(v.a.clienteFacturacionId), papel: "facturacion", nombre: nombre.get(Number(v.a.clienteFacturacionId)) ?? null } : null,
      ].filter(Boolean);
      res.json({ vinculos: await presentar(v.id, v.a, await leerVinculos(v.id), v.perfil), clientes });
    } catch (e) { fallo(res, e); }
  });

  r.post("/asistencias/:id/vinculos/recalcular", async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      if (rechazarFuera(v, res)) return;
      res.json({ vinculos: await presentar(v.id, v.a, await recalcular(v.id, v.quien.nombre), v.perfil) });
    } catch (e) { fallo(res, e); }
  });

  /** Candidatos que QUIEN PREGUNTA puede ver: los del ámbito y, fuera, solo los de empresas sobre las que tiene permiso en TC. */
  async function candidatosVisibles(id: number, a: ClientesAsistencia, rol: Rol, perfil: PerfilTc) {
    const vin = (await leerVinculos(id)).find((x) => x.rol === rol);
    if (!vin) return { vin: null, lista: [] as { vehiculoId: string; empresaId: string; dentro: boolean }[] };
    const ambito = await ambitoDeClientes(a.solicitanteClienteId, a.clienteFacturacionId);
    const todas = await coincidencias(vin.matricula);
    const lista = todas
      .map((c) => ({ ...c, dentro: ambito.has(c.empresaId) }))
      .filter((c) => c.dentro || puedeConsultarVehiculos(perfil, c.empresaId));
    return { vin, lista, ambito };
  }

  r.get("/asistencias/:id/vinculos/:rol/candidatos", async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      const rol = rolDe(req, res); if (!rol) return;
      if (v.fueraDePiloto) return res.json({ fueraDePiloto: true, matricula: null, candidatos: [] });
      const { vin, lista } = await candidatosVisibles(v.id, v.a, rol, v.perfil);
      const d = await detalles(lista.map((c) => c.vehiculoId), lista.map((c) => c.empresaId));
      // Para la confirmación de «recordar»: cuántos vehículos abre la flota
      // completa. Solo de empresas sobre las que quien pregunta puede recordar.
      const recordables = [...new Set(lista.filter((c) => !c.dentro && puedeCrearRelacionFlota(v.quien, v.perfil, c.empresaId)).map((c) => c.empresaId))];
      const tam = recordables.length ? new Map((await db.query(
        `SELECT empresa_id, count(*)::int AS n FROM tc_vehiculos WHERE activo IS NOT FALSE AND empresa_id = ANY($1::uuid[]) GROUP BY 1`,
        [recordables])).rows.map((x) => [String(x.empresa_id), Number(x.n)])) : new Map<string, number>();
      res.json({
        matricula: vin?.matricula ?? null,
        candidatos: lista.map((c) => {
          const puedeRecordar = recordables.includes(c.empresaId);
          return {
            tcVehiculoId: c.vehiculoId, dentroDelAmbito: c.dentro,
            vehiculo: d.vehiculo.get(c.vehiculoId) ?? null, empresa: d.empresa.get(c.empresaId) ?? null,
            puedeRecordar, vehiculosDeLaFlota: puedeRecordar ? tam.get(c.empresaId) ?? 0 : null,
          };
        }),
      });
    } catch (e) { fallo(res, e); }
  });

  r.put("/asistencias/:id/vinculos/:rol", async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      if (rechazarFuera(v, res)) return;
      const rol = rolDe(req, res); if (!rol) return;
      const tcVehiculoId = String(req.body?.tcVehiculoId ?? "");
      const { vin, lista } = await candidatosVisibles(v.id, v.a, rol, v.perfil);
      const elegido = lista.find((c) => c.vehiculoId === tcVehiculoId);
      // Mismo error si no existe, no es de esta matrícula o es de una empresa sin permiso.
      if (!vin || !elegido) return res.status(409).json({ error: "no_es_candidato" });
      if (!elegido.dentro && !puedeVincularFueraDeAmbito(v.perfil, elegido.empresaId)) return res.status(409).json({ error: "no_es_candidato" });

      // La matrícula que vio quien valida. Obligatoria: sin ella no se sabe si
      // la elección es de la matrícula de ahora.
      const vista = normalizarMatricula(String(req.body?.matricula ?? ""));
      if (!vista) return res.status(400).json({ error: "falta_matricula" });
      if (vista !== vin.matricula) return res.status(409).json({ error: "matricula_cambiada" });

      const recordar = req.body?.recordar;
      if (recordar) {
        const clienteId = Number(recordar.clienteId);
        // Dos cosas expresas: que confirma, y que sabe que autoriza la FLOTA
        // COMPLETA de esa empresa para ese cliente, no un vehículo.
        if (recordar.confirmar !== true || recordar.alcance !== "flota_completa") return res.status(400).json({ error: "falta_confirmacion" });
        if (![v.a.solicitanteClienteId, v.a.clienteFacturacionId].map(Number).includes(clienteId)) {
          return res.status(422).json({ error: "cliente_no_es_de_la_asistencia" });
        }
        if (!puedeCrearRelacionFlota(v.quien, v.perfil, elegido.empresaId)) return res.status(403).json({ error: "sin_permiso_flota" });
      }

      const cli = await db.connect();
      try {
        await cli.query("BEGIN");
        const ahora = Date.now();
        // Mismo turno que el worker: con la fila bloqueada, la matrícula de la
        // asistencia tiene que seguir siendo la que se vio, y el vínculo
        // también. Si no, una elección vieja pisaría una matrícula nueva.
        const sigue = await matriculaSigue(cli, v.id, rol, vista);
        if (sigue !== "si") {
          await cli.query("ROLLBACK");
          return res.status(409).json({ error: sigue === "fuera_de_piloto" ? "fuera_de_piloto" : "matricula_cambiada" });
        }
        await cli.query(
          `UPDATE asistencia_tc_vinculos SET estado = 'VINCULADO_OFICINA', motivo = NULL, tc_vehiculo_id = $3, tc_empresa_id = $4,
                  permiso_origen = $5, validado_por = $6, validado_at_ms = $7, updated_at_ms = $7
            WHERE assistance_id = $1 AND rol = $2 AND matricula = $8`,
          [v.id, rol, elegido.vehiculoId, elegido.empresaId, elegido.dentro ? "oficina" : "oficina_con_permiso_tc", v.quien.nombre, ahora, vista]);
        await auditar(cli, v.id, rol, "tc.vinculo.validado", v.quien.nombre,
          { tcVehiculoId: elegido.vehiculoId, tcEmpresaId: elegido.empresaId, dentroDelAmbito: elegido.dentro, estadoAnterior: vin.estado },
          v.quien.userId);
        if (recordar) {
          const rel = await guardarRelacionFlota(cli, Number(recordar.clienteId), elegido.empresaId, v.quien.nombre);
          await auditar(cli, v.id, rol, "tc.flota.creada", v.quien.nombre,
            { relacionId: rel.id, clienteId: rel.clienteId, tcEmpresaId: rel.empresaId, confirmado: true, alcance: "flota_completa" }, v.quien.userId);
        }
        await cli.query("COMMIT");
      } catch (e) { await cli.query("ROLLBACK").catch(() => {}); throw e; } finally { cli.release(); }
      res.json({ vinculos: await presentar(v.id, v.a, await leerVinculos(v.id), v.perfil) });
    } catch (e) { fallo(res, e); }
  });

  r.delete("/asistencias/:id/vinculos/:rol", async (req, res) => {
    try {
      const v = await visible(req, res); if (!v) return;
      if (rechazarFuera(v, res)) return;
      const rol = rolDe(req, res); if (!rol) return;
      const motivo = String(req.body?.motivo ?? "").trim().slice(0, 300);
      if (!motivo) return res.status(400).json({ error: "falta_motivo" });
      const vista = normalizarMatricula(String(req.body?.matricula ?? ""));
      if (!vista) return res.status(400).json({ error: "falta_matricula" });
      const cli = await db.connect();
      try {
        await cli.query("BEGIN");
        const sigue = await matriculaSigue(cli, v.id, rol, vista);
        if (sigue !== "si") {
          await cli.query("ROLLBACK");
          return res.status(409).json({ error: sigue === "fuera_de_piloto" ? "fuera_de_piloto" : "matricula_cambiada" });
        }
        const u = await cli.query(
          `UPDATE asistencia_tc_vinculos SET estado = 'DESCARTADO', motivo = NULL, tc_vehiculo_id = NULL, tc_empresa_id = NULL,
                  permiso_origen = NULL, validado_por = $3, validado_at_ms = $4, updated_at_ms = $4
            WHERE assistance_id = $1 AND rol = $2 AND matricula = $5 RETURNING id`, [v.id, rol, v.quien.nombre, Date.now(), vista]);
        if (!u.rows.length) { await cli.query("ROLLBACK"); return res.status(404).json({ error: "sin_vinculo" }); }
        await auditar(cli, v.id, rol, "tc.vinculo.descartado", v.quien.nombre, { motivo, matricula: vista }, v.quien.userId);
        await cli.query("COMMIT");
      } catch (e) { await cli.query("ROLLBACK").catch(() => {}); throw e; } finally { cli.release(); }
      res.json({ vinculos: await presentar(v.id, v.a, await leerVinculos(v.id), v.perfil) });
    } catch (e) { fallo(res, e); }
  });

  /** Estado de la cola, para vigilarla. Sin ids ni datos de asistencias. */
  r.get("/vinculos/cola", async (req, res) => {
    try {
      const { quien } = await quienDe(req);
      if (!quien.esAdminAssist) return res.status(403).json({ error: "sin_permiso" });
      res.json({ ...(await estadoCola()), piloto: estadoPiloto() });
    } catch (e) { fallo(res, e); }
  });

  /* ── Flotas que gestiona un cliente (pantalla de administración) ─────── */

  r.get("/flotas", async (req, res) => {
    try {
      const { quien, perfil } = await quienDe(req);
      if (!quien.esAdminAssist || !perfil || !(perfil.superadmin || perfil.administrador)) return res.status(403).json({ error: "sin_permiso" });
      // Solo las relaciones con empresas que este usuario puede consultar en TC.
      const todas = (await listarRelacionesFlota()).filter((x) => puedeConsultarVehiculos(perfil, x.empresaId));
      const emp = (await db.query(`SELECT id, nombre FROM tc_empresas WHERE id = ANY($1::uuid[])`, [todas.map((x) => x.empresaId)])).rows;
      const cli = (await db.query(`SELECT id, name FROM connect_clients WHERE id = ANY($1::int[])`, [todas.map((x) => x.clienteId)])).rows;
      const en = new Map(emp.map((x) => [String(x.id), x.nombre])), cn = new Map(cli.map((x) => [Number(x.id), x.name]));
      res.json({ relaciones: todas.map((x) => ({ ...x, empresa: en.get(x.empresaId) ?? null, cliente: cn.get(x.clienteId) ?? null,
        puedeRevocar: puedeCrearRelacionFlota(quien, perfil, x.empresaId) })) });
    } catch (e) { fallo(res, e); }
  });

  r.delete("/flotas/:relId", async (req, res) => {
    try {
      const { quien, perfil } = await quienDe(req);
      const motivo = String(req.body?.motivo ?? "").trim().slice(0, 300);
      if (!motivo) return res.status(400).json({ error: "falta_motivo" });
      const actual = (await listarRelacionesFlota()).find((x) => x.id === Number(req.params.relId));
      if (!actual || !puedeConsultarVehiculos(perfil, actual.empresaId)) return res.status(404).json({ error: "no_encontrada" });
      if (!puedeCrearRelacionFlota(quien, perfil, actual.empresaId)) return res.status(403).json({ error: "sin_permiso_flota" });
      const cli = await db.connect();
      try {
        await cli.query("BEGIN");
        const rel = await revocarRelacionFlota(cli, actual.id);
        await auditar(cli, 0, null, "tc.flota.revocada", quien.nombre,
          { relacionId: actual.id, clienteId: actual.clienteId, tcEmpresaId: actual.empresaId, motivo }, quien.userId);
        await cli.query("COMMIT");
        res.json({ relacion: rel });
      } catch (e) { await cli.query("ROLLBACK").catch(() => {}); throw e; } finally { cli.release(); }
    } catch (e) { fallo(res, e); }
  });

  return r;
}
