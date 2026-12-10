/**
 * API de lectura de TyreControl para Assist.
 *
 * Solo lectura, y en esta fase a propósito: no hay ni una escritura hacia TC en
 * todo el módulo.
 *
 * ── Los códigos de estado ───────────────────────────────────────────────────
 *
 * «No está en TyreControl» y «esa matrícula está en dos empresas» son
 * respuestas NORMALES, no errores: se contestan con 200 y un `estado` dentro.
 * Devolver 404 o 500 obligaría a cada pantalla a distinguir un fallo de red de
 * un vehículo que sencillamente no está en TC, y acabarían enseñando «error»
 * cuando no lo hay.
 *
 * El 502 se reserva para lo que sí es un fallo: no poder hablar con TC.
 */

import { Router, json, type Request, type Response } from "express";

import db from "../db.ts";
import { registrarAuditoria } from "../core/auth.ts";

import { ErrorTyreControl } from "./vehiculos.ts";
import { estadoDeVehiculo } from "./estadoVehiculo.ts";
import {
  alcanceDePanel, clienteDeOtf, contextoDeAsistencia, puedeVerAsistencia, resolverEnContexto,
  resolverVehiculoDeAsistencia, type Alcance, type ResolucionContexto, type UsuarioPanel,
} from "./contextoVehiculo.ts";

function fallo(res: Response, e: unknown) {
  if (e instanceof ErrorTyreControl) {
    return res.status(e.estado).json({ estado: "ERROR", code: e.codigo, error: e.message });
  }
  // Al panel no le llega el detalle de Supabase ni la consulta; al log, sí.
  console.error("[TyreControl] error:", (e as any)?.message);
  return res.status(500).json({ estado: "ERROR", code: "server_error", error: "Error consultando TyreControl" });
}

/**
 * `quienConsulta` devuelve el usuario del panel (taller fijo o admin). Todas
 * las rutas van detrás de `guarda` (supervisor o admin): sin `quienConsulta`,
 * o si devuelve null, el alcance es el interno de siempre.
 */
export function createTyreControlRouter(
  guarda: any,
  quienConsulta?: (req: Request) => Promise<UsuarioPanel>,
): Router {
  const router = Router();
  router.use(json({ limit: "256kb" }));
  router.use(guarda);

  /*
   * ── Contexto y alcance ──────────────────────────────────────────────────
   *
   * Ninguna consulta de vehículo va suelta: siempre cuelga de una asistencia
   * (?asistenciaId=) o de una OTF (?otfId=), de la que sale el cliente y, por
   * el mapeo, su empresa de TyreControl. Las reglas están en
   * `contextoVehiculo.ts`. Ya no se acepta ni una matrícula sin contexto, ni
   * un `tcVehicleId` ni un `empresaId` elegidos por quien llama.
   */
  const alcanceDe = async (req: Request): Promise<Alcance> =>
    alcanceDePanel(quienConsulta ? await quienConsulta(req).catch(() => null) : null);

  /**
   * La asistencia del contexto, si quien pregunta puede verla. Si no puede, se
   * contesta 404 y no 403: no se confirma que exista.
   */
  async function asistenciaVisible(req: Request, res: Response, idTexto: unknown) {
    const ctx = await contextoDeAsistencia(Number(idTexto));
    const alcance = await alcanceDe(req);
    if (!ctx || !puedeVerAsistencia(alcance, ctx)) {
      res.status(404).json({ estado: "ERROR", code: "not_found", error: "Asistencia no encontrada" });
      return null;
    }
    return { ctx, alcance };
  }

  /** Resolución con contexto: asistencia u OTF. `null` si ya se ha contestado. */
  async function resolverDeConsulta(req: Request, res: Response): Promise<ResolucionContexto | null> {
    const plate = String(req.query.plate ?? "").trim();
    const asistenciaId = String(req.query.asistenciaId ?? "").trim();
    const otfId = String(req.query.otfId ?? "").trim();

    if (asistenciaId) {
      const v = await asistenciaVisible(req, res, asistenciaId);
      if (!v) return null;
      if (!plate && !v.ctx.plate) return { estado: "NOT_FOUND" };
      return resolverVehiculoDeAsistencia(v.ctx, v.alcance, plate || undefined);
    }
    if (otfId) {
      const alcance = await alcanceDe(req);
      const otf = await clienteDeOtf(Number(otfId));
      if (!otf.existe || alcance.tipo === "ninguno") {
        res.status(404).json({ estado: "ERROR", code: "not_found", error: "OTF no encontrada" });
        return null;
      }
      if (!plate) {
        res.status(422).json({ estado: "ERROR", code: "missing_query", error: "Indica la matrícula" });
        return null;
      }
      return resolverEnContexto({ plate, clienteId: otf.clienteId, alcance });
    }
    res.status(422).json({
      estado: "ERROR", code: "contexto_requerido",
      error: "La consulta tiene que ir ligada a una asistencia (asistenciaId) o a una OTF (otfId)",
    });
    return null;
  }

  /**
   * Estado técnico del vehículo de una asistencia o de una OTF.
   *
   * `estado`: FOUND | NOT_FOUND | AMBIGUOUS | MAPPING_ERROR | SIN_MAPEO | ERROR.
   */
  router.get("/vehicle-state", async (req: Request, res: Response) => {
    const t0 = Date.now();
    try {
      const r = await resolverDeConsulta(req, res);
      if (!r) return;

      if (r.estado === "NOT_FOUND") return res.json({ estado: "NOT_FOUND" });
      if (r.estado === "AMBIGUOUS") return res.json({ estado: "AMBIGUOUS", candidatos: r.candidatos });
      if (r.estado === "SIN_MAPEO") return res.json({ estado: "SIN_MAPEO", motivo: r.motivo });
      if (r.estado === "MAPPING_ERROR") {
        return res.json({ estado: "MAPPING_ERROR", motivo: r.motivo, tcEmpresaId: r.tcEmpresaId });
      }

      const estado = await estadoDeVehiculo(r.vehiculo);
      if (!estado) return res.json({ estado: "NOT_FOUND" });
      const ms = Date.now() - t0;
      if (ms > 1500) console.warn(`[TyreControl] estado de vehículo tardó ${ms} ms`);
      return res.json({ estado: "FOUND", origenEmpresa: r.origenEmpresa, ...estado, msConsulta: ms });
    } catch (e) {
      fallo(res, e);
    }
  });

  /** Solo la resolución, sin el estado técnico. Mismo contexto obligatorio. */
  router.get("/resolve", async (req: Request, res: Response) => {
    try {
      const r = await resolverDeConsulta(req, res);
      if (r) res.json(r);
    } catch (e) {
      fallo(res, e);
    }
  });

  /*
   * Todo lo que cuelga de UNA asistencia exige poder verla. Un usuario con
   * taller fijo no puede leer ni marcar asistencias de otro taller.
   */
  for (const ruta of ["/asistencias/:id", "/simulacro/asistencia/:id", "/sync/asistencia/:id", "/simulacro/sustitucion/:id"]) {
    router.use(ruta, (req, res, next) => {
      void asistenciaVisible(req, res, req.params.id).then((v) => { if (v) next(); }).catch((e) => fallo(res, e));
    });
  }

  /* ── Mapeo cliente Assist ↔ empresa TyreControl ────────────────────────── */
  /*
   * Es configuración de oficina. No aparece en la pantalla del técnico y no le
   * añade ningún paso: quien mapea es quien administra, una vez por cliente.
   */

  router.get("/empresas", async (_req, res) => {
    try {
      const { empresasDeTyreControl } = await import("./empresas.ts");
      res.json({ data: await empresasDeTyreControl() });
    } catch (e) { fallo(res, e); }
  });

  router.get("/mapeos", async (req: any, res) => {
    try {
      const { listarMapeos } = await import("./empresas.ts");
      res.json({ data: await listarMapeos(req.assistPanelUser?.tallerId ?? null) });
    } catch (e) { fallo(res, e); }
  });

  router.put("/mapeos", async (req: any, res) => {
    try {
      const { ErrorMapeo, guardarMapeo } = await import("./empresas.ts");
      try {
        const m = await guardarMapeo({
          clienteId: Number(req.body?.clienteId),
          tcEmpresaId: String(req.body?.tcEmpresaId ?? ""),
          activo: req.body?.activo !== false,
          tenantId: req.assistPanelUser?.tallerId ?? null,
          porQuien: req.authCtx?.nombre ?? null,
        });
        // La auditoría que ya existe en Assist; no se estrena otra.
        await registrarAuditoria({
          empresaId: req.authCtx?.empresaId ?? "assist",
          userId: req.authCtx?.userId,
          accion: "tyrecontrol.mapeo.guardar", entidad: "connect_clients",
          entidadId: String(m.clienteId), detalle: { tcEmpresaId: m.tcEmpresaId },
          ip: req.ip,
        }).catch(() => {});
        res.json(m);
      } catch (e: any) {
        if (e instanceof ErrorMapeo) {
          return res.status(e.estado).json({ error: e.message, code: e.codigo });
        }
        throw e;
      }
    } catch (e) { fallo(res, e); }
  });

  router.delete("/mapeos/:clienteId", async (req: any, res) => {
    try {
      const { ErrorMapeo, borrarMapeo } = await import("./empresas.ts");
      try {
        await borrarMapeo(Number(req.params.clienteId), req.assistPanelUser?.tallerId ?? null);
        await registrarAuditoria({
          empresaId: req.authCtx?.empresaId ?? "assist",
          userId: req.authCtx?.userId,
          accion: "tyrecontrol.mapeo.borrar", entidad: "connect_clients",
          entidadId: String(req.params.clienteId), ip: req.ip,
        }).catch(() => {});
        res.json({ ok: true });
      } catch (e: any) {
        if (e instanceof ErrorMapeo) {
          return res.status(e.estado).json({ error: e.message, code: e.codigo });
        }
        throw e;
      }
    } catch (e) { fallo(res, e); }
  });

  /* ── Estado del canal ──────────────────────────────────────────────────── */

  /** Sin token ni contraseña: solo si hay sesión y a nombre de quién. */
  router.get("/canal", async (_req, res) => {
    try {
      const { estadoSesionTc } = await import("./sesion.ts");
      const { escrituraHabilitada, probarCanal } = await import("./conector.ts");
      const sesion = estadoSesionTc();
      if (!sesion.hayCredenciales) {
        return res.json({
          ok: false, sesion, escrituraHabilitada: escrituraHabilitada(),
          mensaje: "Falta configurar el usuario de integración de TyreControl.",
        });
      }
      res.json({ ...(await probarCanal()), sesion });
    } catch (e) { fallo(res, e); }
  });

  /**
   * Lo que se le mandaría a TyreControl al cerrar una asistencia. NO envía nada.
   */
  router.get("/simulacro/asistencia/:id", async (req, res) => {
    try {
      const { simulacroCierre } = await import("./cierreAsistencia.ts");
      const sobre = await simulacroCierre(Number(req.params.id));
      if (!sobre) return res.status(404).json({ error: "Asistencia no encontrada" });
      res.json(sobre);
    } catch (e) { fallo(res, e); }
  });

  /**
   * Marca qué operación de neumático fue esta asistencia y sobre qué rueda.
   *
   * Endpoint propio y no un campo más del PUT de asistencias: es una lista
   * blanca de cinco campos con valores acotados, y meterlo en un PUT de ciento
   * cuarenta líneas lo escondería.
   */
  router.patch("/asistencias/:id/marca", async (req, res) => {
    try {
      const { OPERACIONES_ASSIST, esResultadoReparacion, esTipoReparacion } =
        await import("./reparacion.ts");
      const b = req.body ?? {};

      const operacion = b.tcOperacion == null || b.tcOperacion === ""
        ? null : String(b.tcOperacion);
      if (operacion && !(OPERACIONES_ASSIST as readonly string[]).includes(operacion)) {
        return res.status(422).json({ error: "Operación desconocida", code: "operacion_invalida" });
      }
      const tipo = b.tcTipoReparacion == null || b.tcTipoReparacion === ""
        ? null : String(b.tcTipoReparacion);
      if (tipo && !esTipoReparacion(tipo)) {
        return res.status(422).json({ error: "Tipo de reparación desconocido", code: "tipo_invalido" });
      }
      const resultado = b.tcResultadoReparacion == null || b.tcResultadoReparacion === ""
        ? null : String(b.tcResultadoReparacion);
      if (resultado && !esResultadoReparacion(resultado)) {
        return res.status(422).json({ error: "Resultado desconocido", code: "resultado_invalido" });
      }

      const r = await db.query(
        `UPDATE roadside_assistances
            SET "tcOperacion" = $2, "tcTipoReparacion" = $3, "tcResultadoReparacion" = $4,
                "tcPosicionCodigo" = $5, "tcNeumaticoId" = $6, "updatedAtMs" = $7
          WHERE id = $1
        RETURNING id, "tcOperacion", "tcTipoReparacion", "tcResultadoReparacion",
                  "tcPosicionCodigo", "tcNeumaticoId"`,
        [Number(req.params.id), operacion, tipo, resultado,
         b.tcPosicionCodigo == null || b.tcPosicionCodigo === "" ? null : String(b.tcPosicionCodigo),
         b.tcNeumaticoId == null || b.tcNeumaticoId === "" ? null : String(b.tcNeumaticoId),
         Date.now()],
      );
      if (!r.rows.length) return res.status(404).json({ error: "Asistencia no encontrada" });
      res.json(r.rows[0]);
    } catch (e) { fallo(res, e); }
  });

  /* ── Sincronización de reparaciones ────────────────────────────────────── */

  /** Cómo va la sincronización de una asistencia, para la oficina. */
  router.get("/sync/asistencia/:id", async (req, res) => {
    try {
      const { operacionExistente, correlacionReparacion } = await import("./outbox.ts");
      const r = await db.query(
        `SELECT "tcSyncEstado", "tcSyncMotivo", "tcSyncAtMs", "tcOperacionTcId",
                "tcIncidenciaId", "tcPosicionCodigo", "tcNeumaticoId"
           FROM roadside_assistances WHERE id = $1`,
        [Number(req.params.id)],
      );
      const a = r.rows[0];
      if (!a) return res.status(404).json({ error: "Asistencia no encontrada" });

      const ref = String(a.tcPosicionCodigo ?? a.tcNeumaticoId ?? "").trim();
      const correlationId = ref ? correlacionReparacion(Number(req.params.id), ref) : null;
      const op = correlationId ? await operacionExistente(correlationId) : null;

      res.json({
        estado: a.tcSyncEstado ?? null,
        motivo: a.tcSyncMotivo ?? null,
        cuandoMs: a.tcSyncAtMs == null ? null : Number(a.tcSyncAtMs),
        operacionTcId: a.tcOperacionTcId ?? null,
        incidenciaId: a.tcIncidenciaId ?? null,
        correlationId,
        // Del outbox solo lo que sirve para diagnosticar: nunca el payload, que
        // lleva identificadores del cliente.
        outbox: op ? {
          status: op.status, intentos: Number(op.retry_count ?? 0),
          error: op.error_message ?? null, codigo: op.error_code ?? null,
        } : null,
      });
    } catch (e) { fallo(res, e); }
  });

  /**
   * Reintento a mano de lo que quedó en error o en revisión.
   *
   * Vuelve a pasar por el mismo camino, o sea que repite la lectura previa: no
   * reenvía el RPC a ciegas, porque entre el fallo y ahora la rueda puede haber
   * cambiado otra vez.
   */
  router.post("/sync/reintentar", async (req, res) => {
    try {
      const correlationId = String(req.body?.correlationId ?? "");
      if (!correlationId) {
        return res.status(422).json({ error: "Indica la referencia de la sincronización" });
      }
      // La referencia es `assist:<id>:…`: se exige poder ver esa asistencia.
      const deAsistencia = /^assist:(\d+):/.exec(correlationId)?.[1];
      if (!deAsistencia || !(await asistenciaVisible(req, res, deAsistencia))) {
        if (!res.headersSent) res.status(404).json({ error: "Sincronización no encontrada" });
        return;
      }
      const { reintentarAMano } = await import("./outbox.ts");
      res.json({ estado: await reintentarAMano(correlationId) });
    } catch (e) { fallo(res, e); }
  });

  /**
   * Sonda de autenticación. NO escribe nada en TyreControl.
   *
   * Está detrás del mismo guarda que el resto y cuenta qué es Assist para TC,
   * nunca con qué credencial: ni tokens, ni contraseñas, ni la clave de
   * servicio salen por aquí.
   */
  router.get("/auth-probe", async (_req: Request, res: Response) => {
    try {
      const { sondaCompleta } = await import("./auth.ts");
      res.json(await sondaCompleta());
    } catch (e) {
      fallo(res, e);
    }
  });

  /* ── Sustitución de neumático (preparada, sin escribir) ────────────────── */

  /**
   * Las listas cerradas que necesita la pantalla.
   *
   * Se sirven desde el servidor y no se copian en el front porque son los
   * valores de un CHECK de TyreControl: si allí cambian, un desplegable con la
   * lista escrita a mano ofrecería opciones que el RPC rechaza.
   */
  router.get("/sustitucion/opciones", async (_req, res) => {
    try {
      const s = await import("./sustitucion.ts");
      res.json({
        destinos: s.DESTINOS_RETIRADO.map((v) => ({ valor: v, etiqueta: s.ETIQUETA_DESTINO[v] })),
        motivos: s.MOTIVOS_DESMONTAJE.map((v) => ({ valor: v, etiqueta: s.ETIQUETA_MOTIVO[v] })),
        condiciones: s.CONDICIONES,
      });
    } catch (e) { fallo(res, e); }
  });

  /**
   * El almacén de la empresa, para elegir qué se montó.
   *
   * Devuelve PRODUCTOS con sus cantidades, no fichas de neumático: es lo que
   * `tc_sustituir_neumatico` acepta. Un selector de fichas sería más cómodo y
   * no se podría enviar.
   */
  router.get("/stock", async (req, res) => {
    try {
      const tcEmpresaId = String(req.query.tcEmpresaId ?? "").trim();
      if (!tcEmpresaId) {
        return res.status(422).json({ estado: "ERROR", code: "missing_query", error: "Indica la empresa" });
      }
      const { stockDeEmpresa } = await import("./sustitucionServicio.ts");
      res.json({ data: await stockDeEmpresa(tcEmpresaId) });
    } catch (e) { fallo(res, e); }
  });

  /**
   * Marca los datos de la sustitución sobre la asistencia.
   *
   * Separado del PATCH de reparación porque los campos no se solapan y mezclar
   * los dos dejaría una asistencia marcada a la vez como reparación y como
   * sustitución, que no significa nada.
   */
  router.patch("/asistencias/:id/marca-sustitucion", async (req, res) => {
    try {
      const { esCondicion, esDestinoRetirado, esMotivoDesmontaje } = await import("./sustitucion.ts");
      const b = req.body ?? {};
      const texto = (v: unknown) => (v == null || v === "" ? null : String(v).trim() || null);

      const posicion = texto(b.tcPosicionCodigo);
      if (!posicion) {
        return res.status(422).json({ error: "Indica la rueda", code: "sin_posicion" });
      }
      const producto = texto(b.tcProductoAlmacenId);
      if (!producto) {
        return res.status(422).json({ error: "Indica el neumático que se montó", code: "sin_producto" });
      }
      const condicion = texto(b.tcCondicion) ?? "nuevo";
      if (!esCondicion(condicion)) {
        return res.status(422).json({ error: "Condición desconocida", code: "condicion_invalida" });
      }
      const destino = texto(b.tcDestinoRetirado) ?? "almacen";
      if (!esDestinoRetirado(destino)) {
        return res.status(422).json({ error: "Destino desconocido", code: "destino_invalido" });
      }
      const motivo = texto(b.tcMotivoDesmontaje) ?? "desgaste";
      if (!esMotivoDesmontaje(motivo)) {
        return res.status(422).json({ error: "Motivo desconocido", code: "motivo_invalido" });
      }

      const r = await db.query(
        `UPDATE roadside_assistances
            SET "tcOperacion" = 'sustitucion_neumatico',
                "tcPosicionCodigo" = $2, "tcNeumaticoId" = $3,
                "tcProductoAlmacenId" = $4, "tcCondicion" = $5,
                "tcDestinoRetirado" = $6, "tcMotivoDesmontaje" = $7,
                "tcRfidEntrante" = $8, "tcSerieEntrante" = $9, "tcDotEntrante" = $10,
                "updatedAtMs" = $11
          WHERE id = $1
        RETURNING id, "tcOperacion", "tcPosicionCodigo", "tcNeumaticoId",
                  "tcProductoAlmacenId", "tcCondicion", "tcDestinoRetirado",
                  "tcMotivoDesmontaje", "tcRfidEntrante", "tcSerieEntrante", "tcDotEntrante"`,
        [Number(req.params.id), posicion, texto(b.tcNeumaticoId), producto, condicion,
         destino, motivo, texto(b.tcRfidEntrante), texto(b.tcSerieEntrante), texto(b.tcDotEntrante),
         Date.now()],
      );
      if (!r.rows.length) return res.status(404).json({ error: "Asistencia no encontrada" });
      res.json(r.rows[0]);
    } catch (e) { fallo(res, e); }
  });

  /**
   * Lo que se le mandaría a TyreControl. NO envía nada y NO encola nada.
   *
   * Es un GET a propósito: no tiene efectos, ni siquiera en la cola. Que se
   * pueda abrir y cerrar sin consecuencias es justamente lo que hace que sirva
   * para revisar antes de encender la llave.
   */
  router.get("/simulacro/sustitucion/:id", async (req, res) => {
    try {
      const { simulacroSustitucion } = await import("./sustitucionSimulacro.ts");
      const s = await simulacroSustitucion(Number(req.params.id));
      if (!s) return res.status(404).json({ error: "Asistencia no encontrada" });
      res.json(s);
    } catch (e) { fallo(res, e); }
  });

  return router;
}
