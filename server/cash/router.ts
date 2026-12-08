/**
 * API de Mobilink Cash: `/api/cash/*`.
 *
 * Todas las rutas pasan por `authenticate` (sesión unificada de Supabase),
 * `requireModule("cash")` (licencia vigente) y `cargarPermisosCaja`. Es el
 * mismo encadenado que usan los demás módulos del SaaS; no hay puerta trasera.
 *
 * El router valida forma (que los números sean números, que las líneas de
 * denominación estén bien construidas) y delega TODO lo demás en el servicio,
 * que es quien decide con la jornada bloqueada. Aquí no hay ni una regla de
 * negocio: si la hubiera, existirían dos sitios donde mirar cuando algo cuadre
 * mal.
 */

import { Router, type Request, type RequestHandler, type Response } from "express";
import multer from "multer";
import pool from "../db.ts";
import { authenticate, requireModule } from "../core/auth.ts";
import { supabase, SUPABASE_STORAGE_BUCKET } from "../supabase.ts";
import { registrarAuditoria } from "../core/auditoria.ts";
import { cargarPermisosCaja, exigirPermiso } from "./permissions.ts";
import * as reauth from "./reauth.ts";
import * as migracion from "./migration.ts";
import * as traslados from "./transfers.ts";
import * as jerarquia from "./hierarchy.ts";
import * as asignaciones from "./asignaciones.ts";
import { estadoCola, procesarEventos, reintentarEventos } from "./events/worker.ts";
import { miniaturaBoton, miniaturaFicha, miniaturaLogo } from "./images.ts";
import { ErrorCaja, cargarDenominaciones, obtenerSesion, sesionAbierta, movimientosDeSesion } from "./repository.ts";
import type { LineaDenominacion } from "./domain/inventory.ts";
import { CAMBIO_MAXIMO_CENTIMOS } from "./domain/change.ts";
import * as servicio from "./service.ts";
import * as config from "./config.ts";
import * as tesoreria from "./treasury.ts";
import * as documentos from "./documents.ts";
import * as ingresos from "./bankdeposits.ts";
import { posicionGlobal } from "./posicion.ts";
import { informeCierre, informeIngreso } from "./report.ts";
import { hojaCambio, hojaDePedido } from "./hojaCambio.ts";
import { anotarConfirmacion, escanearFactura } from "./invoice-scan/service.ts";
import * as liquidaciones from "./expenseclaims/service.ts";
import * as tickets from "./expenseclaims/lines.ts";
import { MAXIMO_TICKETS_POR_SUBIDA } from "./expenseclaims/lines.ts";
import { informeLiquidacion } from "./expenseclaims/report.ts";
import { pagarLiquidacion } from "./expenseclaims/pago.ts";
import { aplicarReglasDeConcepto, lecturaDisponible, reintentarAnalisis } from "./expenseclaims/analisis.ts";
import * as empleados from "./expenseclaims/empleados.ts";
import { conectorPara, configuracionErp, conectoresDisponibles, estadoIntegracion } from "./erp/registry.ts";
import { procesarOutbox, reintentarErrores } from "./erp/worker.ts";

/**
 * Subida de la imagen del botón. Instancia propia y no la de `server/index.ts`
 * porque el tratamiento es distinto: aquí la imagen se reduce a tamaño de botón
 * antes de guardarla.
 */
const subidaImagen = multer({
  storage: multer.memoryStorage(),
  // El límite es de entrada, no de almacenamiento: la imagen se reduce en el
  // servidor a tamaño de botón antes de guardarla, así que aceptar la foto de
  // un móvil no cuesta nada.
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
});

/**
 * Justificantes escaneados. El límite es mucho más alto que el de los iconos:
 * un PDF de varias páginas de un escáner de mostrador ronda los pocos MB, y
 * quedarse corto obligaría a rebajar la calidad del escaneo de una factura.
 */
const subidaDocumento = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
});

/**
 * Los tickets de una liquidación: varios a la vez, cada uno con el mismo tope
 * que un justificante. Veinte cubre una semana de viaje; más de eso en una
 * sola petición son 300 MB en memoria de golpe.
 */
const subidaTickets = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: MAXIMO_TICKETS_POR_SUBIDA },
});

/**
 * Envuelve un middleware de multer para que sus errores hablen claro.
 *
 * Sin esto, un fichero que pasa del límite lanza un MulterError que se salta
 * el manejador del router —multer corre ANTES que `ruta()`— y acaba en el 500
 * genérico de la aplicación: "Error interno del servidor", sin pista ninguna.
 * Pasó de verdad con la imagen de un botón de cobro.
 */
/**
 * Reduce la imagen y la sube a Storage. Devuelve su URL.
 *
 * El tratamiento no es el mismo para todo. Un botón de cobro se ve a 32 px y
 * su fondo forma parte del dibujo, así que se deja tal cual y se guarda ligero.
 * Un billete o una moneda es una ficha suelta que se pinta sobre lo que sea, y
 * la foto que uno encuentra viene en JPG sobre fondo blanco: ahí el fondo se
 * recorta. Un logotipo de banco se IMPRIME en la cabecera del resguardo: ni se
 * le baja la paleta ni se le pierde la transparencia.
 */
async function guardarImagenBoton(
  fichero: { buffer: Buffer },
  ruta_: string,
  tratamiento: "boton" | "ficha" | "logo" = "boton"
): Promise<string> {
  const miniatura =
    tratamiento === "ficha"
      ? await miniaturaFicha(fichero.buffer)
      : tratamiento === "logo"
        ? await miniaturaLogo(fichero.buffer)
        : await miniaturaBoton(fichero.buffer);

  let error: { message?: string } | null = null;
  try {
    ({ error } = await supabase.storage
      .from(SUPABASE_STORAGE_BUCKET)
      .upload(ruta_, miniatura, { contentType: "image/png", upsert: true }));
  } catch (e) {
    error = e as { message?: string };
  }
  if (error) {
    console.error("Mobilink Cash: error subiendo la imagen del botón:", error);
    throw new ErrorCaja("SUBIDA_FALLIDA", "No se ha podido guardar la imagen.", 502);
  }

  return supabase.storage.from(SUPABASE_STORAGE_BUCKET).getPublicUrl(ruta_).data.publicUrl;
}

function subida(mw: RequestHandler, limiteMb: number): RequestHandler {
  return (req, res, next) => {
    mw(req, res, (err?: unknown) => {
      if (!err) return next();
      const codigo = (err as { code?: string })?.code;
      if (codigo === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
          error: `El fichero pasa de ${limiteMb} MB. Redúcelo o escanéalo con menos resolución.`,
          code: "FICHERO_DEMASIADO_GRANDE",
        });
      }
      /*
       * Demasiados ficheros de una vez. multer lo llama de dos maneras según
       * dónde lo corte, y las dos son el mismo problema para quien sube.
       */
      if (codigo === "LIMIT_FILE_COUNT" || codigo === "LIMIT_UNEXPECTED_FILE") {
        return res.status(400).json({
          error: "Son demasiados ficheros de una vez, o no van en el campo esperado. Súbelos en tandas más pequeñas.",
          code: "DEMASIADOS_FICHEROS",
        });
      }
      console.error("[Mobilink Cash] error de subida:", err);
      res.status(400).json({
        error: "No se ha podido leer el fichero adjunto. Vuelve a intentarlo.",
        code: "SUBIDA_NO_VALIDA",
      });
    });
  };
}

// ── Validación de entrada ──────────────────────────────────────────────────

function entero(v: unknown, campo: string): number {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isSafeInteger(n)) {
    throw new ErrorCaja("ENTRADA_NO_VALIDA", `${campo} tiene que ser un número entero.`, 400);
  }
  return n;
}

function enteroPositivo(v: unknown, campo: string): number {
  const n = entero(v, campo);
  if (n <= 0) throw new ErrorCaja("ENTRADA_NO_VALIDA", `${campo} tiene que ser mayor que cero.`, 400);
  return n;
}

/**
 * Líneas de denominación. Se valida la forma con cuidado porque es la entrada
 * que acaba convertida en movimientos de dinero: un `cantidad: "3"` que se
 * cuele haría que `valor * cantidad` fuera una concatenación de texto.
 */
function lineas(v: unknown, campo: string): LineaDenominacion[] {
  if (v == null) return [];
  if (!Array.isArray(v)) {
    throw new ErrorCaja("ENTRADA_NO_VALIDA", `${campo} tiene que ser una lista de denominaciones.`, 400);
  }
  return v.map((l, i) => {
    if (!l || typeof l !== "object") {
      throw new ErrorCaja("ENTRADA_NO_VALIDA", `${campo}[${i}] no es una línea válida.`, 400);
    }
    const valor = enteroPositivo((l as Record<string, unknown>).valor, `${campo}[${i}].valor`);
    const cantidad = entero((l as Record<string, unknown>).cantidad, `${campo}[${i}].cantidad`);
    if (cantidad < 0) {
      throw new ErrorCaja("ENTRADA_NO_VALIDA", `${campo}[${i}].cantidad no puede ser negativa.`, 400);
    }
    return { valor, cantidad };
  }).filter((l) => l.cantidad > 0);
}

/**
 * Líneas que además llevan envases y una explicación: lo que se le pide al
 * banco y lo que el banco acaba dando. `cantidad` son SIEMPRE piezas;
 * `cartuchos` y `bolsas`, cuántos envases precintados son esas piezas. Las
 * bolsas se leen para poder decir que no: el banco no las sirve, y lo dice
 * `tesoreria.exigirSinBolsas`.
 */
function lineasConCartuchos(
  v: unknown,
  campo: string
): {
  valor: number;
  cantidad: number;
  cartuchos: number;
  bolsas: number;
  motivo?: string;
}[] {
  if (v == null) return [];
  if (!Array.isArray(v)) {
    throw new ErrorCaja("ENTRADA_NO_VALIDA", `${campo} tiene que ser una lista de denominaciones.`, 400);
  }
  return v
    .map((l, i) => {
      if (!l || typeof l !== "object") {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", `${campo}[${i}] no es una línea válida.`, 400);
      }
      const o = l as Record<string, unknown>;
      const cantidad = entero(o.cantidad, `${campo}[${i}].cantidad`);
      if (cantidad < 0) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", `${campo}[${i}].cantidad no puede ser negativa.`, 400);
      }
      const cartuchos = o.cartuchos == null ? 0 : entero(o.cartuchos, `${campo}[${i}].cartuchos`);
      if (cartuchos < 0) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", `${campo}[${i}].cartuchos no puede ser negativo.`, 400);
      }
      const bolsas = o.bolsas == null ? 0 : entero(o.bolsas, `${campo}[${i}].bolsas`);
      if (bolsas < 0) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", `${campo}[${i}].bolsas no puede ser negativo.`, 400);
      }
      if (cartuchos > 0 && bolsas > 0) {
        throw new ErrorCaja(
          "ENTRADA_NO_VALIDA",
          `${campo}[${i}] no puede ser cartucho y bolsa a la vez.`,
          400
        );
      }
      return {
        valor: enteroPositivo(o.valor, `${campo}[${i}].valor`),
        cantidad,
        cartuchos,
        bolsas,
        motivo: typeof o.motivo === "string" ? o.motivo : undefined,
      };
    })
    .filter((l) => l.cantidad > 0);
}

function formasPago(v: unknown): { forma: never; importe: number; referencia?: string | null }[] {
  if (!Array.isArray(v) || v.length === 0) {
    throw new ErrorCaja("ENTRADA_NO_VALIDA", "Hay que indicar al menos una forma de pago.", 400);
  }
  return v.map((f, i) => {
    const o = (f ?? {}) as Record<string, unknown>;
    if (typeof o.forma !== "string" || !o.forma) {
      throw new ErrorCaja("ENTRADA_NO_VALIDA", `formasPago[${i}].forma es obligatoria.`, 400);
    }
    return {
      forma: o.forma as never,
      importe: enteroPositivo(o.importe, `formasPago[${i}].importe`),
      referencia: typeof o.referencia === "string" ? o.referencia : null,
    };
  });
}

function contexto(req: Request): servicio.Contexto {
  return {
    empresaId: req.authCtx!.empresaId,
    userId: req.authCtx!.userId,
    ip: req.ip,
    // Ámbito de taller. Lo pone `cargarPermisosCaja` y `null` significa toda la
    // empresa, que es lo que tiene todo el mundo mientras nadie lo limite.
    centroId: req.cashCentroId ?? null,
    // Cajas asignadas: lo pone también `cargarPermisosCaja`. `null` = todas.
    cajas: req.cashCajas ?? null,
  };
}

/**
 * La puerta de todo lo que se pide por número (caja, jornada, ingreso,
 * documento…): de tu empresa y, si estás limitado a un taller, de tu taller.
 * Ver `jerarquia.exigirAcceso`.
 */
function acceso(req: Request, recurso: jerarquia.Recurso): Promise<void> {
  return jerarquia.exigirAcceso(pool, contexto(req), recurso);
}

/** Envuelve un handler async y traduce `ErrorCaja` a su código HTTP. */
function ruta(fn: (req: Request, res: Response) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof ErrorCaja) {
        return res.status(e.estado).json({ error: e.message, code: e.codigo, detalle: e.detalle });
      }
      console.error("[Mobilink Cash] error no controlado:", e);
      res.status(500).json({ error: "Error interno de Mobilink Cash" });
    }
  };
}

// ── Router ─────────────────────────────────────────────────────────────────

export function createCashRouter(): Router {
  const r = Router();

  r.use(authenticate, requireModule("cash"), cargarPermisosCaja);

  /*
   * La puerta del ámbito para todo lo que lleva un número en la URL.
   *
   * `/sessions/1234/…` es de una caja, y antes de llegar a la ruta se comprueba
   * que esa caja sea de tu empresa y, si estás limitado a un taller, del tuyo.
   * Va aquí, delante de todas las rutas, y no repetido en cada una: así una
   * ruta nueva queda protegida sin acordarse de nada. Había lecturas de
   * jornada que no comprobaban ni la empresa, y con cambiar el número de la
   * URL se leía la caja de otro.
   *
   * Lo que no es un número (`/bank-deposits/swap`) pasa sin mirar: no es un
   * recurso con dueño, y su ruta comprueba lo suyo.
   */
  const PUERTAS: [string, jerarquia.TipoRecurso][] = [
    ["/registers/:id", "caja"],
    ["/sessions/:id", "jornada"],
    ["/bank-deposits/:id", "ingreso"],
    ["/operations/:id", "operacion"],
    ["/documents/:id", "documento"],
    ["/change-orders/:id", "pedido"],
    ["/advances/:id", "entrega"],
    ["/bank-deposits/swap/:id", "canje"],
    ["/autoscan/inbox/:id", "bandeja"],
    ["/autoscan/devices/:id", "escaner"],
  ];
  for (const [camino, tipo] of PUERTAS) {
    r.use(camino, async (req, res, next) => {
      const id = String(req.params.id ?? "");
      if (!/^\d{1,9}$/.test(id)) return next();
      try {
        await acceso(req, { [tipo]: Number(id) } as jerarquia.Recurso);
        next();
      } catch (e) {
        if (e instanceof ErrorCaja) {
          return res.status(e.estado).json({ error: e.message, code: e.codigo, detalle: e.detalle });
        }
        console.error("[Mobilink Cash] error comprobando el ámbito:", e);
        res.status(500).json({ error: "Error interno de Mobilink Cash" });
      }
    });
  }

  /**
   * Posición global: el efectivo de cada caja que ve el usuario, pieza a
   * pieza, en el cajón y en la bolsa pendiente de ingresar. Solo lectura.
   */
  r.get(
    "/posicion",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json(
        await posicionGlobal(req.authCtx!.empresaId, req.cashCentroId ?? null, null, req.cashCajas ?? null)
      );
    })
  );

  /**
   * La posición global en PDF, para descargarla y mandarla. `?caja=ID` para
   * una caja; sin ella, todas las que ve el usuario.
   */
  r.get(
    "/posicion/report.pdf",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const { informePosicion } = await import("./posicionReport.ts");
      const caja =
        typeof req.query.caja === "string" && req.query.caja !== "" && req.query.caja !== "todas"
          ? enteroPositivo(req.query.caja, "caja")
          : null;
      const { pdf, nombre } = await informePosicion(
        req.authCtx!.empresaId,
        req.cashCentroId ?? null,
        caja,
        req.cashCajas ?? null
      );
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="${nombre}"`);
      res.send(pdf);
    })
  );

  /** La posición global en Excel. Mismos datos y mismos filtros que el PDF. */
  r.get(
    "/posicion/report.xlsx",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const { excelPosicion } = await import("./posicionReport.ts");
      const caja =
        typeof req.query.caja === "string" && req.query.caja !== "" && req.query.caja !== "todas"
          ? enteroPositivo(req.query.caja, "caja")
          : null;
      const { xlsx, nombre } = await excelPosicion(
        req.authCtx!.empresaId,
        req.cashCentroId ?? null,
        caja,
        req.cashCajas ?? null
      );
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${nombre}"`);
      res.send(xlsx);
    })
  );

  // ── Contexto de arranque de la interfaz ─────────────────────────────────
  r.get(
    "/bootstrap",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const empresaId = req.authCtx!.empresaId;
      const [denominaciones, formasPago, cajas, erp, ajustes, secciones] = await Promise.all([
        cargarDenominaciones(pool, true),
        config.listarFormasPago(empresaId),
        pool.query(
          `SELECT id, centro, centro_id AS "centroId", nombre, codigo, fondo_objetivo_centimos,
                  COALESCE((SELECT array_agg(rs.section_id ORDER BY rs.section_id)
                              FROM cash_register_sections rs WHERE rs.register_id = cash_registers.id), '{}')
                    AS secciones
             FROM cash_registers
            WHERE empresa_id = $1 AND activa = true
              AND ($2::uuid IS NULL OR centro_id = $2)
              AND ($3::int[] IS NULL OR id = ANY($3::int[]))
            ORDER BY centro, nombre`,
          [empresaId, req.cashCentroId ?? null, req.cashCajas ?? null]
        ),
        estadoIntegracion(empresaId),
        config.ajustes(empresaId),
        config.listarSecciones(empresaId),
      ]);

      res.json({
        denominaciones,
        formasPago,
        secciones,
        ajustes,
        cajas: cajas.rows.map((c: { fondo_objetivo_centimos: number }) => ({
          ...c,
          fondoObjetivoCentimos: Number(c.fondo_objetivo_centimos ?? 0),
        })),
        permisos: req.cashPermisos,
        rol: req.cashRol,
        erp: { estado: erp.estado, connectorKey: erp.connectorKey, displayName: erp.displayName },
        cambioMaximoCentimos: CAMBIO_MAXIMO_CENTIMOS,
      });
    })
  );

  // ── Quién toca qué caja ──────────────────────────────────────────────────

  /**
   * Los usuarios con su taller y sus cajas, y si la empresa exige asignación.
   * Con los talleres y las cajas, que es lo que hace falta para el formulario.
   */
  r.get(
    "/access",
    exigirPermiso("cash.access.manage"),
    ruta(async (req, res) => {
      const empresaId = req.authCtx!.empresaId;
      const ambito = req.cashCentroId ?? null;
      const [accesos, centros, cajas] = await Promise.all([
        asignaciones.listarAccesos(empresaId, ambito),
        jerarquia.listarCentros(empresaId),
        config.listarCajas(empresaId, ambito),
      ]);
      res.json({
        ...accesos,
        talleres: centros.filter((c) => !ambito || c.id === ambito),
        cajas: cajas.map((c) => ({ id: c.id, nombre: c.nombre, centroId: c.centroId, activa: c.activa })),
        ambitoCentroId: ambito,
      });
    })
  );

  r.put(
    "/access/users/:userId",
    exigirPermiso("cash.access.manage"),
    ruta(async (req, res) => {
      const userId = String(req.params.userId);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
        throw new ErrorCaja("USUARIO_NO_ENCONTRADO", "Ese usuario no existe.", 404);
      }
      const b = req.body ?? {};
      if (!Array.isArray(b.cajas)) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "cajas tiene que ser una lista.", 400);
      }
      res.json({
        usuario: await asignaciones.fijarAcceso(contexto(req), userId, {
          centroId: typeof b.centroId === "string" && b.centroId ? b.centroId : null,
          cajas: b.cajas.map((v: unknown, i: number) => enteroPositivo(v, `cajas[${i}]`)),
        }),
      });
    })
  );

  /** Da o quita Configuración a un responsable. */
  r.put(
    "/access/users/:userId/configuration",
    exigirPermiso("cash.access.manage"),
    ruta(async (req, res) => {
      const userId = String(req.params.userId);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
        throw new ErrorCaja("USUARIO_NO_ENCONTRADO", "Ese usuario no existe.", 404);
      }
      const b = req.body ?? {};
      if (typeof b.puede !== "boolean") {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "puede tiene que ser sí o no.", 400);
      }
      res.json({ usuario: await asignaciones.fijarConfiguracion(contexto(req), userId, b.puede) });
    })
  );

  /** Enciende o apaga «cajeros y consulta, solo sus cajas». */
  r.put(
    "/access/enforce",
    exigirPermiso("cash.access.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      if (typeof b.exigir !== "boolean") {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "exigir tiene que ser sí o no.", 400);
      }
      res.json(await asignaciones.fijarExigirAsignacion(contexto(req), b.exigir, b.forzar === true));
    })
  );

  // ── Cajas ────────────────────────────────────────────────────────────────

  r.get(
    "/registers",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      res.json({
        cajas: await config.listarCajas(req.authCtx!.empresaId, req.cashCentroId ?? null, req.cashCajas ?? null),
      });
    })
  );

  r.post(
    "/registers",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const caja = await config.crearCaja(contexto(req), {
        nombre: typeof b.nombre === "string" ? b.nombre : "",
        centro: typeof b.centro === "string" ? b.centro : "",
        centroId: typeof b.centroId === "string" ? b.centroId : null,
        codigo: typeof b.codigo === "string" ? b.codigo : undefined,
      });
      res.status(201).json({ caja });
    })
  );

  /** Las secciones de una caja. Lista vacía o todas las activas = todas. */
  r.put(
    "/registers/:id/sections",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      if (!Array.isArray(b.secciones)) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "secciones tiene que ser una lista.", 400);
      }
      res.json({
        secciones: await config.fijarSeccionesDeCaja(
          contexto(req),
          enteroPositivo(req.params.id, "id"),
          b.secciones.map((v: unknown, i: number) => enteroPositivo(v, `secciones[${i}]`))
        ),
      });
    })
  );

  r.patch(
    "/registers/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const caja = await config.actualizarCaja(contexto(req), enteroPositivo(req.params.id, "id"), {
        nombre: typeof b.nombre === "string" ? b.nombre : undefined,
        centro: typeof b.centro === "string" ? b.centro : undefined,
        // `null` explícito = desasignar el taller; ausente = no tocarlo.
        centroId:
          b.centroId === null ? null : typeof b.centroId === "string" ? b.centroId : undefined,
        codigo: typeof b.codigo === "string" ? b.codigo : undefined,
        activa: typeof b.activa === "boolean" ? b.activa : undefined,
        fondoObjetivoCentimos:
          b.fondoObjetivoCentimos === undefined
            ? undefined
            : entero(b.fondoObjetivoCentimos, "fondoObjetivoCentimos"),
      });
      res.json({ caja });
    })
  );

  // ── Cola de eventos hacia MC Central ─────────────────────────────────────

  /*
   * La cola muerta, para que se pueda mirar.
   *
   * Va con permiso de ERP y no con uno nuevo: quien puede ver y reintentar la
   * integración con la ERP es exactamente quien tiene que poder hacerlo con
   * ésta. Un permiso más por cada cola sería un mecanismo paralelo que
   * mantener.
   */
  r.get(
    "/events",
    exigirPermiso("cash.erp.view"),
    ruta(async (req, res) => {
      res.json(await estadoCola(req.authCtx!.empresaId));
    })
  );

  /** Devuelve a la cola los eventos muertos, y da un empujón al worker. */
  r.post(
    "/events/retry",
    exigirPermiso("cash.erp.sync"),
    ruta(async (req, res) => {
      const reencolados = await reintentarEventos(req.authCtx!.empresaId);
      const tratados = await procesarEventos();
      res.json({ reencolados, tratados });
    })
  );

  /**
   * Volver a identificarse.
   *
   * No lleva `exigirPermiso` porque no es una acción sobre la caja: es el
   * usuario diciendo «sigo siendo yo». Quien no tenga permiso para lo que venga
   * después se topará con él allí.
   */
  r.post(
    "/reauth",
    ruta(async (req, res) => {
      const clave = String((req.body ?? {}).clave ?? "");
      if (!clave) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "Hace falta la clave.", 400);
      }
      await reauth.reautenticar(req.authCtx!.userId, clave);
      res.json({ ok: true, validoHastaMs: Date.now() + reauth.VALIDEZ_MS });
    })
  );

  /**
   * Autoriza cobrar una factura que ya consta cobrada.
   *
   * NO lleva `exigirPermiso`: quien tiene que tener el permiso es el que
   * AUTORIZA —cuyas credenciales van en el cuerpo—, no el cajero que tiene la
   * sesión abierta. Eso se comprueba dentro, junto con que sea de esta empresa
   * y con la separación de funciones.
   *
   * La respuesta no dice nunca quién puede autorizar ni por qué falló una
   * clave: un mostrador es un sitio público.
   */
  r.post(
    "/collections/duplicate-override",
    exigirPermiso("cash.collection.create"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const { autorizarDuplicado } = await import("./duplicates.ts");
      const r_ = await autorizarDuplicado({
        empresaId: req.authCtx!.empresaId,
        solicitanteId: req.authCtx!.userId,
        autorizador: String(b.autorizador ?? ""),
        clave: String(b.clave ?? ""),
        referencia: String(b.referencia ?? ""),
        importeCentimos: enteroPositivo(b.importeCentimos, "importeCentimos"),
        motivo: typeof b.motivo === "string" ? b.motivo : null,
      });
      res.json(r_);
    })
  );

  // ── Traslados entre cajas ────────────────────────────────────────────────

  r.get(
    "/transfers",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const registerId = req.query.registerId
        ? enteroPositivo(req.query.registerId, "registerId")
        : undefined;
      if (registerId) await acceso(req, { caja: registerId });
      res.json({
        traslados: await traslados.listar(
          req.authCtx!.empresaId,
          registerId,
          req.cashCentroId ?? null,
          req.cashCajas ?? null
        ),
      });
    })
  );

  /**
   * Manda dinero a otra caja. Permiso de tesorería, no de cajero: sacar
   * efectivo del cajón para llevarlo a otro sitio no es una operación de
   * mostrador.
   */
  r.post(
    "/transfers",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.status(201).json({
        traslado: await traslados.enviar(contexto(req), {
          sessionId: enteroPositivo(b.sessionId, "sessionId"),
          destinoRegisterId: enteroPositivo(b.destinoRegisterId, "destinoRegisterId"),
          piezas: Array.isArray(b.piezas) ? b.piezas : [],
          portador: String(b.portador ?? ""),
          notas: typeof b.notas === "string" ? b.notas : undefined,
        }),
      });
    })
  );

  r.post(
    "/transfers/:id/receive",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.json({
        traslado: await traslados.recibir(contexto(req), enteroPositivo(req.params.id, "id"), {
          sessionId: enteroPositivo(b.sessionId, "sessionId"),
          recibido: Array.isArray(b.recibido) ? b.recibido : undefined,
          diferenciaMotivo: typeof b.motivo === "string" ? b.motivo : undefined,
        }),
      });
    })
  );

  r.post(
    "/transfers/:id/cancel",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.json({
        traslado: await traslados.cancelar(
          contexto(req),
          enteroPositivo(req.params.id, "id"),
          enteroPositivo(b.sessionId, "sessionId"),
          String(b.motivo ?? "")
        ),
      });
    })
  );

  // ── Migración: los días que se llevaron en papel ─────────────────────────

  /**
   * Importa una tanda de días de papel.
   *
   * Permiso de configuración y no de cajero: esto crea jornadas cerradas con
   * dinero dentro, y no es una operación de mostrador.
   */
  r.post(
    "/migration/days",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const dias = Array.isArray(b.dias) ? b.dias : [];
      if (dias.length === 0) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "No ha llegado ningún día que importar.", 400);
      }
      res.json(await migracion.importarDias(contexto(req), String(b.lote ?? ""), dias));
    })
  );

  /** Saldo inicial de una caja que arranca. Solo si no tiene ninguna jornada. */
  r.post(
    "/registers/:id/initial-balance",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.status(201).json(
        await migracion.declararSaldoInicial(
          contexto(req),
          enteroPositivo(req.params.id, "id"),
          Array.isArray(b.contado) ? b.contado : [],
          String(b.motivo ?? "")
        )
      );
    })
  );

  // ── Jerarquía: zonas y talleres ──────────────────────────────────────────

  /**
   * Zonas y talleres de la empresa, en una llamada.
   *
   * Van juntos porque la pantalla los usa juntos —el taller se elige y la zona
   * lo agrupa— y separarlos solo produciría dos peticiones seguidas.
   */
  r.get(
    "/hierarchy",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const empresaId = req.authCtx!.empresaId;
      const [zonas, centros] = await Promise.all([
        jerarquia.listarZonas(empresaId),
        jerarquia.listarCentros(empresaId),
      ]);
      res.json({ zonas, centros, ambitoCentroId: req.cashCentroId ?? null });
    })
  );

  r.post(
    "/zones",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const zona = await jerarquia.crearZona(
        contexto(req),
        typeof b.nombre === "string" ? b.nombre : ""
      );
      res.status(201).json({ zona });
    })
  );

  r.patch(
    "/zones/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const zona = await jerarquia.actualizarZona(contexto(req), String(req.params.id), {
        nombre: typeof b.nombre === "string" ? b.nombre : undefined,
        activa: typeof b.activa === "boolean" ? b.activa : undefined,
      });
      res.json({ zona });
    })
  );

  /** Cuelga un taller de una zona, o lo deja sin zona con `zonaId: null`. */
  r.patch(
    "/centers/:id/zone",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      await jerarquia.asignarZonaACentro(
        contexto(req),
        String(req.params.id),
        typeof b.zonaId === "string" ? b.zonaId : null
      );
      res.json({ ok: true });
    })
  );

  // ── Maestro de bancos ────────────────────────────────────────────────────

  r.get(
    "/banks",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json({ bancos: await config.listarBancos(req.authCtx!.empresaId) });
    })
  );

  r.patch(
    "/banks/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.json({
        banco: await config.actualizarBanco(contexto(req), enteroPositivo(req.params.id, "id"), {
          nombre: typeof b.nombre === "string" ? b.nombre : undefined,
          activo: typeof b.activo === "boolean" ? b.activo : undefined,
        }),
      });
    })
  );

  /** Logotipo del banco: se sube una vez y lo usan todas sus cuentas. */
  r.post(
    "/banks/:id/logo",
    exigirPermiso("cash.configure"),
    subida(subidaImagen.single("imagen"), 8),
    ruta(async (req, res) => {
      const id = enteroPositivo(req.params.id, "id");
      if (!req.file) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "No ha llegado ninguna imagen.", 400);
      }
      if (!/^image\//.test(req.file.mimetype)) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "El fichero tiene que ser una imagen.", 400);
      }
      const url = await guardarImagenBoton(req.file, `cash/bancos/${id}_${Date.now()}.png`, "logo");
      res.json({ banco: await config.actualizarBanco(contexto(req), id, { logoUrl: url }) });
    })
  );

  /**
   * Quita el logotipo subido. No deja al banco sin nada: debajo está el que
   * trae la aplicación, que vuelve a salir solo. Es la salida para un fichero
   * mal recortado o que resultó no ser el logotipo que uno creía.
   */
  r.delete(
    "/banks/:id/logo",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const id = enteroPositivo(req.params.id, "id");
      res.json({ banco: await config.actualizarBanco(contexto(req), id, { logoUrl: null }) });
    })
  );

  // ── Cuentas bancarias ────────────────────────────────────────────────────

  r.get(
    "/bank-accounts",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json({ cuentas: await config.listarCuentas(req.authCtx!.empresaId) });
    })
  );

  r.post(
    "/bank-accounts",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const cuenta = await config.crearCuenta(contexto(req), {
        banco: typeof b.banco === "string" ? b.banco : "",
        iban: typeof b.iban === "string" ? b.iban : "",
        alias: typeof b.alias === "string" ? b.alias : undefined,
        porDefecto: typeof b.porDefecto === "boolean" ? b.porDefecto : undefined,
        orden: b.orden === undefined ? undefined : entero(b.orden, "orden"),
      });
      res.status(201).json({ cuenta });
    })
  );

  r.patch(
    "/bank-accounts/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const cuenta = await config.actualizarCuenta(contexto(req), enteroPositivo(req.params.id, "id"), {
        banco: typeof b.banco === "string" ? b.banco : undefined,
        iban: typeof b.iban === "string" ? b.iban : undefined,
        alias: typeof b.alias === "string" ? b.alias : undefined,
        activa: typeof b.activa === "boolean" ? b.activa : undefined,
        porDefecto: typeof b.porDefecto === "boolean" ? b.porDefecto : undefined,
        orden: b.orden === undefined ? undefined : entero(b.orden, "orden"),
      });
      res.json({ cuenta });
    })
  );

  /**
   * Logotipo de esta cuenta en concreto, que manda sobre el del banco. Solo
   * hace falta cuando una cuenta luce distinto del resto de su entidad.
   */
  r.post(
    "/bank-accounts/:id/logo",
    exigirPermiso("cash.configure"),
    subida(subidaImagen.single("imagen"), 8),
    ruta(async (req, res) => {
      const id = enteroPositivo(req.params.id, "id");
      if (!req.file) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "No ha llegado ninguna imagen.", 400);
      }
      if (!/^image\//.test(req.file.mimetype)) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "El fichero tiene que ser una imagen.", 400);
      }
      const url = await guardarImagenBoton(req.file, `cash/cuentas/${id}_${Date.now()}.png`, "logo");
      const cuenta = await config.actualizarCuenta(contexto(req), id, { logoUrl: url });
      res.json({ cuenta });
    })
  );

  // ── Catálogo de denominaciones ───────────────────────────────────────────

  /** Todas, activas o no: la pantalla de configuración necesita las desactivadas. */
  r.get(
    "/denominations",
    exigirPermiso("cash.view"),
    ruta(async (_req, res) => {
      res.json({ denominaciones: await cargarDenominaciones(pool, false) });
    })
  );

  r.patch(
    "/denominations/:id",
    exigirPermiso("cash.denominations.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      // `null` es un valor con significado (sin cartucho), así que se distingue
      // de "no se ha mandado el campo".
      const piezas =
        b.piezasPorCartucho === undefined
          ? undefined
          : b.piezasPorCartucho === null || b.piezasPorCartucho === ""
            ? null
            : entero(b.piezasPorCartucho, "piezasPorCartucho");
      const porBolsa =
        b.piezasPorBolsa === undefined
          ? undefined
          : b.piezasPorBolsa === null || b.piezasPorBolsa === ""
            ? null
            : entero(b.piezasPorBolsa, "piezasPorBolsa");

      const denominacion = await config.actualizarDenominacion(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        {
          activa: typeof b.activa === "boolean" ? b.activa : undefined,
          piezasPorCartucho: piezas,
          piezasPorBolsa: porBolsa,
        }
      );
      res.json({ denominacion });
    })
  );

  /**
   * Foto del billete o de la moneda.
   *
   * Va en el catálogo, que es de toda la instalación: un billete de 20 € se ve
   * igual en todas las empresas, así que la imagen se sube una vez. La URL no
   * se puede mandar por el PATCH a mano —solo se pone subiendo un fichero— para
   * que la pantalla no acabe cargando imágenes de cualquier sitio de internet.
   */
  r.post(
    "/denominations/:id/image",
    exigirPermiso("cash.denominations.configure"),
    subida(subidaImagen.single("imagen"), 8),
    ruta(async (req, res) => {
      const id = enteroPositivo(req.params.id, "id");
      const fichero = req.file;
      if (!fichero) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "No ha llegado ninguna imagen.", 400);
      }
      if (!/^image\//.test(fichero.mimetype)) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "El fichero tiene que ser una imagen.", 400);
      }

      /*
       * El recorte es solo para las monedas. Un billete es un rectángulo que
       * llena su recuadro y no le sobra fondo por ningún lado; pasarlo por el
       * recorte solo abre la puerta a que se le coma un borde claro. La moneda
       * es redonda: ahí las esquinas SÍ sobran.
       */
      const catalogo = await cargarDenominaciones(pool, false);
      const denominacion0 = catalogo.find((d) => d.id === id);
      if (!denominacion0) {
        throw new ErrorCaja("DENOMINACION_NO_ENCONTRADA", "La denominación no existe.", 404);
      }

      const url = await guardarImagenBoton(
        fichero,
        `cash/denominations/${id}_${Date.now()}.png`,
        denominacion0.tipo === "MONEDA" ? "ficha" : "boton"
      );
      const denominacion = await config.actualizarDenominacion(contexto(req), id, {
        imagenUrl: url,
      });
      res.json({ denominacion });
    })
  );

  /**
   * Recorta el fondo de las fotos que ya estaban subidas.
   *
   * Las primeras se guardaron tal cual venían, con su fondo blanco de JPG
   * dentro. Volver a subir las fotos a mano para arreglarlo es trabajo tonto:
   * el recorte funciona igual sobre lo que ya está guardado, así que se hace
   * desde aquí.
   *
   * Solo las monedas, por lo mismo que en la subida: un billete llena su
   * recuadro y no tiene fondo que sobre.
   *
   * La foto nueva se sube a otra ruta y la fila apunta a ella. Machacar la
   * anterior dejaría la pantalla enseñando la vieja durante horas, porque las
   * imágenes públicas de Storage se quedan en la caché del navegador.
   */
  r.post(
    "/denominations/images/rebuild",
    exigirPermiso("cash.denominations.configure"),
    ruta(async (req, res) => {
      const denominaciones = await cargarDenominaciones(pool, false);
      let recortadas = 0;
      const fallos: string[] = [];

      for (const d of denominaciones) {
        if (!d.imagenUrl || d.tipo !== "MONEDA") continue;
        try {
          const respuesta = await fetch(d.imagenUrl);
          if (!respuesta.ok) throw new Error(`HTTP ${respuesta.status}`);
          const buffer = Buffer.from(await respuesta.arrayBuffer());
          const url = await guardarImagenBoton(
            { buffer },
            `cash/denominations/${d.id}_${Date.now()}.png`,
            "ficha"
          );
          await config.actualizarDenominacion(contexto(req), d.id, { imagenUrl: url });
          recortadas++;
        } catch (e) {
          // Una foto que falle no puede llevarse por delante las demás.
          console.error(`Mobilink Cash: no se ha podido recortar ${d.etiqueta}:`, e);
          fallos.push(d.etiqueta);
        }
      }

      res.json({
        recortadas,
        fallos,
        denominaciones: await cargarDenominaciones(pool, false),
      });
    })
  );

  r.delete(
    "/denominations/:id/image",
    exigirPermiso("cash.denominations.configure"),
    ruta(async (req, res) => {
      const denominacion = await config.actualizarDenominacion(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        { imagenUrl: null }
      );
      res.json({ denominacion });
    })
  );

  // ── Catálogo de formas de pago ───────────────────────────────────────────

  /** Todas, activas o no: Configuración necesita ver también las de baja. */
  r.get(
    "/payment-methods",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json({ formasPago: await config.listarFormasPago(req.authCtx!.empresaId) });
    })
  );

  r.post(
    "/payment-methods",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const forma = await config.crearFormaPago(contexto(req), {
        nombre: typeof b.nombre === "string" ? b.nombre : "",
        codigo: typeof b.codigo === "string" ? b.codigo : undefined,
        pideReferencia: typeof b.pideReferencia === "boolean" ? b.pideReferencia : undefined,
        enCobros: typeof b.enCobros === "boolean" ? b.enCobros : undefined,
        enPagos: typeof b.enPagos === "boolean" ? b.enPagos : undefined,
        orden: b.orden === undefined ? undefined : entero(b.orden, "orden"),
      });
      res.status(201).json({ forma });
    })
  );

  r.patch(
    "/payment-methods/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      // `null` borra la imagen y `undefined` la deja como está: son cosas
      // distintas y el cliente necesita poder decir las dos.
      const imagenUrl =
        b.imagenUrl === undefined
          ? undefined
          : b.imagenUrl === null || b.imagenUrl === ""
            ? null
            : String(b.imagenUrl);

      const forma = await config.actualizarFormaPago(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        {
          nombre: typeof b.nombre === "string" ? b.nombre : undefined,
          activa: typeof b.activa === "boolean" ? b.activa : undefined,
          pideReferencia: typeof b.pideReferencia === "boolean" ? b.pideReferencia : undefined,
          enCobros: typeof b.enCobros === "boolean" ? b.enCobros : undefined,
          enPagos: typeof b.enPagos === "boolean" ? b.enPagos : undefined,
          orden: b.orden === undefined ? undefined : entero(b.orden, "orden"),
          imagenUrl,
        }
      );
      res.json({ forma });
    })
  );

  /**
   * Imagen del botón.
   *
   * Mismo camino que el avatar de técnicos: multer en memoria y el fichero a
   * Supabase Storage, del que se guarda la URL pública. En disco local no,
   * porque el contenedor de Render es efímero y la imagen se perdería en el
   * siguiente despliegue.
   */
  r.post(
    "/payment-methods/:id/image",
    exigirPermiso("cash.configure"),
    subida(subidaImagen.single("imagen"), 8),
    ruta(async (req, res) => {
      const id = enteroPositivo(req.params.id, "id");
      const fichero = req.file;
      if (!fichero) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "No ha llegado ninguna imagen.", 400);
      }
      if (!/^image\//.test(fichero.mimetype)) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "El fichero tiene que ser una imagen.", 400);
      }

      const url = await guardarImagenBoton(
        fichero,
        `cash/payment-methods/${req.authCtx!.empresaId}/${id}_${Date.now()}.png`
      );
      const forma = await config.actualizarFormaPago(contexto(req), id, { imagenUrl: url });
      res.json({ forma });
    })
  );

  // ── Ajustes del módulo ───────────────────────────────────────────────────

  /**
   * Imagen del botón «Mixto».
   *
   * Va por ajustes y no por el catálogo de formas de pago porque Mixto no es
   * una forma de pago: es un reparto entre varias. Darle fila en el catálogo
   * permitiría registrar un cobro «en Mixto», que no dice por dónde entró el
   * dinero.
   */
  /**
   * Fija un ajuste del módulo. La clave se valida contra la lista blanca en
   * `fijarAjuste`, así que esto no puede convertirse en un cajón de sastre.
   */
  r.patch(
    "/settings",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      if (typeof b.clave !== "string") {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "Falta la clave del ajuste.", 400);
      }
      const valor = b.valor === null || b.valor === "" ? null : String(b.valor);
      res.json({
        ajustes: await config.fijarAjuste(contexto(req), b.clave as config.ClaveAjuste, valor),
      });
    })
  );

  r.post(
    "/settings/mixed-image",
    exigirPermiso("cash.configure"),
    subida(subidaImagen.single("imagen"), 8),
    ruta(async (req, res) => {
      const fichero = req.file;
      if (!fichero) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "No ha llegado ninguna imagen.", 400);
      }
      if (!/^image\//.test(fichero.mimetype)) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "El fichero tiene que ser una imagen.", 400);
      }

      const url = await guardarImagenBoton(
        fichero,
        `cash/settings/${req.authCtx!.empresaId}/mixto_${Date.now()}.png`
      );
      res.json({ ajustes: await config.fijarAjuste(contexto(req), config.AJUSTES.MIXTO_IMAGEN, url) });
    })
  );

  r.delete(
    "/settings/mixed-image",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      res.json({ ajustes: await config.fijarAjuste(contexto(req), config.AJUSTES.MIXTO_IMAGEN, null) });
    })
  );

  // ── Justificantes escaneados ─────────────────────────────────────────────

  r.get(
    "/operations/:id/documents",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json({
        documentos: await documentos.documentosDeOperacion(
          req.authCtx!.empresaId,
          enteroPositivo(req.params.id, "id")
        ),
      });
    })
  );

  /**
   * Adjunta el PDF del escáner a una operación ya registrada.
   *
   * Va en su propia petición, después de crear el cobro, y no dentro de la
   * transacción: si el almacenamiento falla, el dinero ya está contado y solo
   * queda volver a adjuntar. Al revés, un fallo de red dejaría sin registrar un
   * cobro que ya ha ocurrido.
   */
  r.post(
    "/operations/:id/documents",
    exigirPermiso("cash.document.attach"),
    subida(subidaDocumento.single("documento"), 15),
    ruta(async (req, res) => {
      if (!req.file) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "No ha llegado ningún documento.", 400);
      }
      const b = req.body ?? {};
      // Los duplicados se AVISAN, no se bloquean: a veces el mismo resguardo
      // respalda de verdad dos cosas. Lo que evita es que el mismo taco de
      // facturas acabe adjuntado cinco veces porque nadie se acordaba.
      const yaEstaba = await documentos.duplicadosDe(req.authCtx!.empresaId, req.file.buffer);

      const documento = await documentos.adjuntarDocumento(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        req.file,
        b.reemplazaA ? enteroPositivo(b.reemplazaA, "reemplazaA") : undefined
      );
      res.status(201).json({ documento, duplicados: yaEstaba });
    })
  );

  /**
   * ¿Sigue siendo el mismo fichero que se adjuntó?
   *
   * Con permiso de lectura y no de escritura: comprobar la integridad de una
   * evidencia es justo lo que tiene que poder hacer quien la audita, que suele
   * ser quien no puede tocarla.
   */
  r.get(
    "/documents/:id/verify",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json(
        await documentos.verificarDocumento(contexto(req), enteroPositivo(req.params.id, "id"))
      );
    })
  );

  r.get(
    "/sessions/:id/documents/verify",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json({
        verificaciones: await documentos.verificarJornada(
          contexto(req),
          enteroPositivo(req.params.id, "id")
        ),
      });
    })
  );

  /**
   * Justificantes de la JORNADA entera: el taco de facturas escaneado de una
   * vez, el resguardo del banco. No cuelgan de ninguna operación porque no son
   * de ninguna, y se admiten varios: en el mostrador no sale todo en un PDF.
   */
  r.get(
    "/sessions/:id/documents",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json({
        documentos: await documentos.documentosSueltosDeJornada(
          req.authCtx!.empresaId,
          enteroPositivo(req.params.id, "id")
        ),
      });
    })
  );

  r.post(
    "/sessions/:id/documents",
    exigirPermiso("cash.document.attach"),
    subida(subidaDocumento.single("documento"), 15),
    ruta(async (req, res) => {
      if (!req.file) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "No ha llegado ningún documento.", 400);
      }
      const documento = await documentos.adjuntarDocumentoDeJornada(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        req.file
      );
      res.status(201).json({ documento });
    })
  );

  /**
   * El cierre de caja de Genes del día, en PDF. Uno por jornada: subir otro lo
   * sustituye. Se admite con la jornada cerrada —Genes cierra después—
   * porque solo cuelga un papel y no toca el dinero.
   */
  r.get(
    "/sessions/:id/erp-close",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json({
        documento: await documentos.cierreErpDeJornada(
          req.authCtx!.empresaId,
          enteroPositivo(req.params.id, "id")
        ),
      });
    })
  );

  r.post(
    "/sessions/:id/erp-close",
    exigirPermiso("cash.document.attach"),
    subida(subidaDocumento.single("documento"), 15),
    ruta(async (req, res) => {
      if (!req.file) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "No ha llegado ningún documento.", 400);
      }
      const documento = await documentos.adjuntarCierreErp(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        req.file
      );
      res.status(201).json({ documento });
    })
  );

  r.post(
    "/documents/:id/void",
    exigirPermiso("cash.document.void"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const documento = await documentos.anularDocumento(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        typeof b.motivo === "string" ? b.motivo : ""
      );
      res.json({ documento });
    })
  );

  /** Informe de cierre: el papeleo del día en un solo PDF. */
  r.get(
    "/sessions/:id/report.pdf",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const sessionId = enteroPositivo(req.params.id, "id");
      // `?justificantes=0`: solo la hoja del cierre, la que se imprime sola al cerrar.
      const pdf = await informeCierre(req.authCtx!.empresaId, sessionId, {
        conJustificantes: req.query.justificantes !== "0",
      });
      const sesion = await obtenerSesion(sessionId);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `inline; filename="cierre-caja-${sesion?.fecha ?? sessionId}.pdf"`
      );
      res.send(pdf);
    })
  );

  // ── Ingresos bancarios ───────────────────────────────────────────────────

  /**
   * Resguardo del ingreso: la hoja que va con el dinero.
   *
   * Se le da a quien lo lleva al banco, así que la ve cualquiera que pueda ver
   * la caja: pedir permiso de configuración para imprimir un papel que va
   * dentro de la bolsa dejaría el trámite parado esperando a un jefe.
   */
  r.get(
    "/bank-deposits/:id/report.pdf",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const depositId = enteroPositivo(req.params.id, "id");
      const pdf = await informeIngreso(req.authCtx!.empresaId, depositId);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="ingreso-${depositId}.pdf"`);
      res.send(pdf);
    })
  );


  /** Pendientes, remanente e historial de la caja: la pantalla en una llamada. */
  r.get(
    "/registers/:id/bank-deposits",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const registerId = enteroPositivo(req.params.id, "id");
      await jerarquia.exigirAmbitoCaja(pool, contexto(req), registerId);
      res.json(await ingresos.panelIngresos(req.authCtx!.empresaId, registerId));
    })
  );

  /**
   * Qué se puede ingresar hoy y qué canje lo mejoraría.
   *
   * Es una consulta: no reserva ni mueve nada, y por eso la confirmación
   * vuelve a calcularlo con el stock del momento.
   */
  r.get(
    "/registers/:id/bank-deposits/swap",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const sessionIds =
        typeof req.query.cierres === "string" && req.query.cierres !== ""
          ? req.query.cierres.split(",").map((v) => enteroPositivo(v, "cierres"))
          : [];
      res.json(
        await ingresos.proponerCanje(
          req.authCtx!.empresaId,
          enteroPositivo(req.params.id, "id"),
          sessionIds
        )
      );
    })
  );

  r.post(
    "/bank-deposits/swap",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      await acceso(req, { caja: enteroPositivo(b.registerId, "registerId") });
      res.status(201).json(
        await ingresos.registrarCanje(contexto(req), {
          registerId: enteroPositivo(b.registerId, "registerId"),
          sessionIds: Array.isArray(b.sessionIds)
            ? b.sessionIds.map((v: unknown) => enteroPositivo(v, "sessionIds"))
            : [],
          monedasEntregadas: lineas(b.monedasEntregadas, "monedasEntregadas"),
          billetesEntregados: lineas(b.billetesEntregados, "billetesEntregados"),
          billetesRecibidos: lineas(b.billetesRecibidos, "billetesRecibidos"),
        })
      );
    })
  );

  /**
   * Cambio a un cliente con piezas de lo pendiente de ingresar: el cliente da
   * un billete y se le devuelve el cambio de la bolsa del banco. El cajón no
   * se mueve, así que no hace falta jornada abierta.
   */
  r.post(
    "/bank-deposits/customer-change",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      await acceso(req, { caja: enteroPositivo(b.registerId, "registerId") });
      res.status(201).json(
        await ingresos.registrarCambioCliente(contexto(req), {
          registerId: enteroPositivo(b.registerId, "registerId"),
          sessionIds: Array.isArray(b.sessionIds)
            ? b.sessionIds.map((v: unknown) => enteroPositivo(v, "sessionIds"))
            : [],
          recibido: lineas(b.recibido, "recibido"),
          entregado: lineas(b.entregado, "entregado"),
        })
      );
    })
  );

  /**
   * Apunta en qué piezas está lo que quedó sin ingresar, cuando el ingreso no
   * lo guardó. Se cuenta una vez y ya sale desglosado.
   */
  r.post(
    "/registers/:id/bank-deposits/remanente",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const registerId = enteroPositivo(req.params.id, "id");
      await jerarquia.exigirAmbitoCaja(pool, contexto(req), registerId);
      res.json(
        await ingresos.desglosarRemanente(contexto(req), registerId, lineas(req.body?.piezas, "piezas"))
      );
    })
  );

  /** Deshace un canje ya hecho que todavía no se ha ingresado. */
  r.post(
    "/bank-deposits/swap/:id/undo",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      res.json(
        await ingresos.deshacerCanje(contexto(req), enteroPositivo(req.params.id, "id"))
      );
    })
  );

  /**
   * Cuánto le falta a la caja para su fondo, y con qué piezas del montón
   * pendiente se puede reponer. Consulta: no mueve nada.
   */
  r.get(
    "/registers/:id/bank-deposits/float-topup",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const sessionIds =
        typeof req.query.cierres === "string" && req.query.cierres !== ""
          ? req.query.cierres.split(",").map((v) => enteroPositivo(v, "cierres"))
          : [];
      res.json(
        await ingresos.proponerReposicion(
          req.authCtx!.empresaId,
          enteroPositivo(req.params.id, "id"),
          sessionIds
        )
      );
    })
  );

  /** Devuelve al cajón las piezas indicadas del montón pendiente. */
  r.post(
    "/bank-deposits/float-topup",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      await acceso(req, { caja: enteroPositivo(b.registerId, "registerId") });
      res.status(201).json(
        await ingresos.registrarReposicion(contexto(req), {
          registerId: enteroPositivo(b.registerId, "registerId"),
          sessionIds: Array.isArray(b.sessionIds)
            ? b.sessionIds.map((v: unknown) => enteroPositivo(v, "sessionIds"))
            : [],
          sacar: lineas(b.sacar, "sacar"),
          devolver: b.devolver == null ? [] : lineas(b.devolver, "devolver"),
        })
      );
    })
  );

  r.post(
    "/bank-deposits",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      await acceso(req, { caja: enteroPositivo(b.registerId, "registerId") });
      if (!Array.isArray(b.sessionIds)) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "sessionIds tiene que ser una lista.", 400);
      }
      const ingreso = await ingresos.crearIngreso(contexto(req), {
        registerId: enteroPositivo(b.registerId, "registerId"),
        sessionIds: b.sessionIds.map((v: unknown, i: number) =>
          enteroPositivo(v, `sessionIds[${i}]`)
        ),
        importeCentimos: enteroPositivo(b.importeCentimos, "importeCentimos"),
        fechaIngreso:
          typeof b.fechaIngreso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.fechaIngreso)
            ? b.fechaIngreso
            : undefined,
        referencia: typeof b.referencia === "string" ? b.referencia : undefined,
        observaciones: typeof b.observaciones === "string" ? b.observaciones : undefined,
        bankAccountId: b.bankAccountId ? enteroPositivo(b.bankAccountId, "bankAccountId") : undefined,
      });
      res.status(201).json({ ingreso });
    })
  );

  /**
   * Completar un ingreso con los datos reales del banco: fecha, referencia y
   * observaciones. Los importes no se editan nunca por aquí — se anula.
   */
  r.patch(
    "/bank-deposits/:id",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.json({
        ingreso: await ingresos.completarIngreso(contexto(req), {
          depositId: enteroPositivo(req.params.id, "id"),
          fechaIngreso: typeof b.fechaIngreso === "string" ? b.fechaIngreso : b.fechaIngreso === null ? null : undefined,
          referencia: typeof b.referencia === "string" ? b.referencia : b.referencia === null ? null : undefined,
          observaciones: typeof b.observaciones === "string" ? b.observaciones : b.observaciones === null ? null : undefined,
          bankAccountId:
            b.bankAccountId === null ? null : b.bankAccountId ? enteroPositivo(b.bankAccountId, "bankAccountId") : undefined,
        }),
      });
    })
  );

  /**
   * Manda el resguardo a la central, con el comprobante escaneado adjunto.
   *
   * Mismo permiso que registrar el ingreso: quien lo hace es quien lo comunica.
   */
  r.post(
    "/bank-deposits/:id/email",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const { enviarResguardoALaCentral } = await import("./deposit-mail.ts");
      res.json(await enviarResguardoALaCentral(contexto(req), enteroPositivo(req.params.id, "id")));
    })
  );

  /** El comprobante que dio el banco, colgado del ingreso. */
  r.get(
    "/bank-deposits/:id/documents",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json({
        documentos: await documentos.documentosDeIngreso(
          req.authCtx!.empresaId,
          enteroPositivo(req.params.id, "id")
        ),
      });
    })
  );

  r.post(
    "/bank-deposits/:id/documents",
    exigirPermiso("cash.document.attach"),
    subida(subidaDocumento.single("documento"), 15),
    ruta(async (req, res) => {
      if (!req.file) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "No ha llegado ningún documento.", 400);
      }
      const documento = await documentos.adjuntarDocumentoDeIngreso(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        req.file
      );
      res.status(201).json({ documento });
    })
  );

  r.post(
    "/bank-deposits/:id/void",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const ingreso = await ingresos.anularIngreso(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        typeof b.motivo === "string" ? b.motivo : ""
      );
      res.json({ ingreso });
    })
  );

  // ── Tesorería: cambio al banco y entregas de dinero ──────────────────────

  r.get(
    "/registers/:id/treasury",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const registerId = enteroPositivo(req.params.id, "id");
      await jerarquia.exigirAmbitoCaja(pool, contexto(req), registerId);
      const empresaId = req.authCtx!.empresaId;
      const [pedidos, entregas] = await Promise.all([
        tesoreria.listarPedidos(empresaId, registerId),
        tesoreria.listarEntregas(empresaId, registerId),
      ]);
      res.json({ pedidos, entregas });
    })
  );

  /** Lo que está fuera de la caja ahora: para los avisos de jornada y cierre. */
  r.get(
    "/registers/:id/treasury/pending",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json(
        await tesoreria.pendientes(req.authCtx!.empresaId, enteroPositivo(req.params.id, "id"))
      );
    })
  );

  /** Qué conviene pedirle al banco. Es una consulta: no mueve nada. */
  r.get(
    "/sessions/:id/change-order/proposal",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const sessionId = enteroPositivo(req.params.id, "id");
      const sesion = await obtenerSesion(sessionId);
      if (!sesion || sesion.empresaId !== req.authCtx!.empresaId) {
        throw new ErrorCaja("JORNADA_NO_ENCONTRADA", "La jornada no existe.", 404);
      }
      const importe = enteroPositivo(req.query.importe, "importe");
      res.json(await tesoreria.proponerPedido(sessionId, sesion.registerId, importe));
    })
  );

  /*
   * La hoja para el banco de un cambio que todavía no se ha confirmado.
   *
   * Es un POST porque lo pedido vive solo en la pantalla: se imprime ANTES de
   * sacar el dinero, para que el banco dé exactamente eso. No guarda nada.
   */
  r.post(
    "/sessions/:id/change-sheet.pdf",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const sessionId = enteroPositivo(req.params.id, "id");
      const sesion = await obtenerSesion(sessionId);
      if (!sesion || sesion.empresaId !== req.authCtx!.empresaId) {
        throw new ErrorCaja("JORNADA_NO_ENCONTRADA", "La jornada no existe.", 404);
      }
      const b = req.body ?? {};
      const solicitado = lineasConCartuchos(b.solicitado, "solicitado");
      tesoreria.exigirSinBolsas(solicitado);
      const pdf = await hojaCambio(req.authCtx!.empresaId, {
        numero: null,
        registerId: sesion.registerId,
        fechaMs: Date.now(),
        pedidoPor: req.authCtx!.userId,
        entregado: lineas(b.salida, "salida"),
        solicitado,
        importeCentimos: enteroPositivo(b.importeCentimos, "importeCentimos"),
      });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="cambio-banco.pdf"`);
      res.send(pdf);
    })
  );

  /** La hoja para el banco de un pedido ya confirmado. */
  r.get(
    "/change-orders/:id/sheet.pdf",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const pedidoId = enteroPositivo(req.params.id, "id");
      const pdf = await hojaDePedido(req.authCtx!.empresaId, pedidoId);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="cambio-banco-${pedidoId}.pdf"`);
      res.send(pdf);
    })
  );

  r.post(
    "/change-orders",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const pedido = await tesoreria.crearPedido(contexto(req), {
        sessionId: enteroPositivo(b.sessionId, "sessionId"),
        importeCentimos: enteroPositivo(b.importeCentimos, "importeCentimos"),
        solicitado: lineasConCartuchos(b.solicitado, "solicitado"),
        salida: lineas(b.salida, "salida"),
        notas: typeof b.notas === "string" ? b.notas : undefined,
      });
      res.status(201).json({ pedido });
    })
  );

  r.post(
    "/change-orders/:id/receive",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const pedido = await tesoreria.recibirPedido(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        {
          sessionId: enteroPositivo(b.sessionId, "sessionId"),
          recibido: lineasConCartuchos(b.recibido, "recibido"),
          diferenciaMotivo: typeof b.diferenciaMotivo === "string" ? b.diferenciaMotivo : undefined,
        }
      );
      res.json({ pedido });
    })
  );

  r.post(
    "/change-orders/:id/cancel",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const pedido = await tesoreria.cancelarPedido(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        enteroPositivo(b.sessionId, "sessionId"),
        typeof b.motivo === "string" ? b.motivo : ""
      );
      res.json({ pedido });
    })
  );

  r.post(
    "/advances",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const entrega = await tesoreria.entregarDinero(contexto(req), {
        sessionId: enteroPositivo(b.sessionId, "sessionId"),
        persona: typeof b.persona === "string" ? b.persona : "",
        motivo: typeof b.motivo === "string" ? b.motivo : "",
        importeCentimos: enteroPositivo(b.importeCentimos, "importeCentimos"),
        entregado: lineas(b.entregado, "entregado"),
        notas: typeof b.notas === "string" ? b.notas : undefined,
      });
      res.status(201).json({ entrega });
    })
  );

  r.post(
    "/advances/:id/settle",
    exigirPermiso("cash.treasury.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const entrega = await tesoreria.liquidarEntrega(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        {
          sessionId: enteroPositivo(b.sessionId, "sessionId"),
          // Cero es válido: es el caso de "no compró nada y lo devuelve todo".
          gastoCentimos: entero(b.gastoCentimos ?? 0, "gastoCentimos"),
          devuelto: lineas(b.devuelto, "devuelto"),
          proveedor: typeof b.proveedor === "string" ? b.proveedor : undefined,
          facturaReferencia:
            typeof b.facturaReferencia === "string" ? b.facturaReferencia : undefined,
          concepto: typeof b.concepto === "string" ? b.concepto : undefined,
          diferenciaMotivo: typeof b.diferenciaMotivo === "string" ? b.diferenciaMotivo : undefined,
        }
      );
      res.json({ entrega });
    })
  );

  // ── Jornadas ─────────────────────────────────────────────────────────────
  r.get(
    "/registers/:id/session",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const sesion = await sesionAbierta(enteroPositivo(req.params.id, "id"));
      if (!sesion) return res.json({ sesion: null });
      res.json(await servicio.resumenJornada(sesion.id));
    })
  );

  r.post(
    "/sessions",
    exigirPermiso("cash.open_session"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const salida = await servicio.abrirJornada(contexto(req), {
        registerId: enteroPositivo(b.registerId, "registerId"),
        fondoManual: lineas(b.fondoManual, "fondoManual"),
        fondoCartuchos: lineas(b.fondoCartuchos, "fondoCartuchos"),
        fondoBolsas: lineas(b.fondoBolsas, "fondoBolsas"),
        motivoFondoManual: typeof b.motivoFondoManual === "string" ? b.motivoFondoManual : undefined,
        fecha: typeof b.fecha === "string" && b.fecha !== "" ? b.fecha : undefined,
        permitirFechaRepetida: b.permitirFechaRepetida === true,
        notas: typeof b.notas === "string" ? b.notas : undefined,
      });
      res.status(201).json(salida);
    })
  );

  r.get(
    "/sessions/:id",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json(await servicio.detalleJornada(enteroPositivo(req.params.id, "id")));
    })
  );

  r.get(
    "/sessions/:id/stock",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json(await servicio.stockDeJornada(enteroPositivo(req.params.id, "id")));
    })
  );

  r.get(
    "/sessions/:id/movements",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json({ movimientos: await movimientosDeSesion(enteroPositivo(req.params.id, "id")) });
    })
  );

  /** Propuesta de cambio. Es una consulta: no reserva nada. */
  r.get(
    "/sessions/:id/change",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const importe = entero(req.query.importe, "importe");
      // `excluir`: denominaciones que no se pueden proponer, en CSV de
      // céntimos. Lo usa el cambio a cliente para no devolver lo que entra.
      const excluir =
        typeof req.query.excluir === "string" && req.query.excluir !== ""
          ? req.query.excluir.split(",").map((v) => enteroPositivo(v, "excluir"))
          : undefined;
      res.json(
        await servicio.proponerCambio(enteroPositivo(req.params.id, "id"), importe, excluir)
      );
    })
  );

  r.post(
    "/sessions/:id/reopen",
    exigirPermiso("cash.session.reopen"),
    ruta(async (req, res) => {
      const motivo = String((req.body ?? {}).motivo ?? "");
      // Reabrir permite recerrar con otras cifras. Si la reautenticación está
      // encendida, aquí es donde toca demostrar quién está delante.
      await reauth.exigirReautenticacion(req.authCtx!.empresaId, req.authCtx!.userId);
      res.json({
        sesion: await servicio.reabrirJornada(contexto(req), enteroPositivo(req.params.id, "id"), motivo),
      });
    })
  );

  /**
   * Anular una jornada abierta por error. Solo si está vacía; el servicio es
   * quien lo comprueba. Mismo permiso que anular operaciones: es quien hoy
   * puede deshacer cosas.
   */
  r.post(
    "/sessions/:id/void",
    exigirPermiso("cash.operation.reverse"),
    ruta(async (req, res) => {
      const motivo = String((req.body ?? {}).motivo ?? "");
      res.json({
        sesion: await servicio.anularJornada(contexto(req), enteroPositivo(req.params.id, "id"), motivo),
      });
    })
  );

  /**
   * Qué cierre traería el fondo, sin tocar nada: la pantalla lo enseña antes
   * de que nadie confirme.
   */
  r.get(
    "/sessions/:id/inheritable-float",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const sessionId = enteroPositivo(req.params.id, "id");
      const sesion = await obtenerSesion(sessionId);
      if (!sesion || sesion.empresaId !== req.authCtx!.empresaId) {
        throw new ErrorCaja("JORNADA_NO_ENCONTRADA", "La jornada no existe.", 404);
      }
      res.json({
        candidato: await servicio.ultimoCierreConCambio(sesion.registerId, sesion.fecha, sessionId),
      });
    })
  );

  /**
   * Traer a la jornada abierta el cambio del último cierre que lo dejó. Para
   * la jornada que amaneció a 0,00 € porque la cadena de herencia se rompió
   * con un cierre en falso.
   */
  r.post(
    "/sessions/:id/inherit-float",
    exigirPermiso("cash.open_session"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.json({
        sesion: await servicio.traerFondoDeCierre(contexto(req), {
          sessionId: enteroPositivo(req.params.id, "id"),
          sesionOrigenId:
            b.sesionOrigenId === undefined ? undefined : enteroPositivo(b.sesionOrigenId, "sesionOrigenId"),
          motivo: String(b.motivo ?? ""),
        }),
      });
    })
  );

  // ── Reglas del escáner: qué TPV es de quién ──────────────────────────────

  r.get(
    "/payment-rules",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      res.json({ reglas: await config.listarReglasPago(req.authCtx!.empresaId) });
    })
  );

  // ── Reglas de sección: qué papel es del taller y cuál de la gasolinera ────
  //
  // Leer es permiso de vista porque la pantalla de Cobros enseña el motivo de
  // la propuesta. Escribir es de configuración: de esta tabla depende a qué
  // negocio se imputa el dinero.

  r.get(
    "/section-rules",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json({ reglas: await config.listarReglasSeccion(req.authCtx!.empresaId) });
    })
  );

  r.put(
    "/section-rules",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.json({
        regla: await config.guardarReglaSeccion(contexto(req), {
          campo: b.campo,
          patron: typeof b.patron === "string" ? b.patron : "",
          sectionId: entero(b.sectionId, "sectionId"),
          confianza: b.confianza,
          autoSeleccionar: typeof b.autoSeleccionar === "boolean" ? b.autoSeleccionar : undefined,
          prioridad: b.prioridad != null ? entero(b.prioridad, "prioridad") : undefined,
          activa: typeof b.activa === "boolean" ? b.activa : undefined,
          notas: typeof b.notas === "string" ? b.notas : undefined,
        }),
      });
    })
  );

  r.delete(
    "/section-rules/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      await config.borrarReglaSeccion(contexto(req), enteroPositivo(req.params.id, "id"));
      res.status(204).end();
    })
  );

  r.post(
    "/payment-rules",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.status(201).json({
        regla: await config.crearReglaPago(contexto(req), {
          campo: b.campo,
          patron: b.patron,
          formaPago: b.formaPago,
          confianza: b.confianza,
          autoSeleccionar: typeof b.autoSeleccionar === "boolean" ? b.autoSeleccionar : undefined,
          prioridad: b.prioridad != null ? entero(b.prioridad, "prioridad") : undefined,
          notas: typeof b.notas === "string" ? b.notas : undefined,
        }),
      });
    })
  );

  r.patch(
    "/payment-rules/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.json({
        regla: await config.actualizarReglaPago(contexto(req), enteroPositivo(req.params.id, "id"), {
          formaPago: b.formaPago,
          confianza: b.confianza,
          autoSeleccionar: typeof b.autoSeleccionar === "boolean" ? b.autoSeleccionar : undefined,
          prioridad: b.prioridad != null ? entero(b.prioridad, "prioridad") : undefined,
          activa: typeof b.activa === "boolean" ? b.activa : undefined,
          notas: typeof b.notas === "string" ? b.notas : undefined,
        }),
      });
    })
  );

  r.delete(
    "/payment-rules/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      await config.borrarReglaPago(contexto(req), enteroPositivo(req.params.id, "id"));
      res.json({ ok: true });
    })
  );

  // ── AutoScan ─────────────────────────────────────────────────────────────

  // ── AutoScan: lo que ven y hacen las personas ────────────────────────────

  r.get(
    "/autoscan/devices",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const { listarDispositivos } = await import("./autoscan/devices.ts");
      res.json({
        dispositivos: await listarDispositivos(
          req.authCtx!.empresaId,
          // Un usuario limitado a un taller solo ve los suyos.
          req.cashCentroId ?? (typeof req.query.centro === "string" ? req.query.centro : null)
        ),
      });
    })
  );

  r.post(
    "/autoscan/devices",
    exigirPermiso("cash.autoscan.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const { crearCodigoActivacion } = await import("./autoscan/devices.ts");
      /*
       * El centro sale del usuario cuando está limitado a uno. Si no lo está,
       * tiene que decirlo: no hay un centro «por defecto» que adivinar.
       */
      const centroId = req.cashCentroId ?? String(b.centroId ?? "");
      const creado = await crearCodigoActivacion({
        empresaId: req.authCtx!.empresaId,
        centroId,
        nombre: String(b.nombre ?? ""),
        creadoPor: req.authCtx!.userId,
      });
      await registrarAuditoria({
        empresaId: req.authCtx!.empresaId,
        userId: req.authCtx!.userId,
        accion: "cash.autoscan.device_code_created",
        entidad: "cash_autoscan_activation_codes",
        entidadId: centroId,
        // El código NO se audita: es una credencial mientras vive.
        detalle: { centroId, nombre: String(b.nombre ?? "") },
      });
      res.status(201).json(creado);
    })
  );

  r.post(
    "/autoscan/devices/:id/revoke",
    exigirPermiso("cash.autoscan.manage"),
    ruta(async (req, res) => {
      const { revocarDispositivo } = await import("./autoscan/devices.ts");
      const dispositivo = await revocarDispositivo(
        req.authCtx!.empresaId,
        enteroPositivo(req.params.id, "id"),
        req.authCtx!.userId
      );
      await registrarAuditoria({
        empresaId: req.authCtx!.empresaId,
        userId: req.authCtx!.userId,
        accion: "cash.autoscan.device_revoked",
        entidad: "cash_autoscan_devices",
        entidadId: String(dispositivo.id),
        detalle: { nombre: dispositivo.nombre, centroId: dispositivo.centroId },
      });
      res.json({ dispositivo });
    })
  );

  /** La bandeja del centro, y el contador. Una sola regla, aquí. */
  r.get(
    "/autoscan/inbox",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const inbox = await import("./autoscan/inbox.ts");
      const centro =
        req.cashCentroId ?? (typeof req.query.centro === "string" ? req.query.centro : null);
      const [documentos, resumen] = await Promise.all([
        inbox.listar(req.authCtx!.empresaId, centro),
        inbox.resumen(req.authCtx!.empresaId, centro),
      ]);
      res.json({ documentos, resumen });
    })
  );

  r.get(
    "/autoscan/inbox/summary",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const { resumen } = await import("./autoscan/inbox.ts");
      res.json(
        await resumen(
          req.authCtx!.empresaId,
          req.cashCentroId ?? (typeof req.query.centro === "string" ? req.query.centro : null)
        )
      );
    })
  );

  /** El análisis que ya se hizo. Abrir un documento NO vuelve a llamar a la IA. */
  r.get(
    "/autoscan/inbox/:id",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const inbox = await import("./autoscan/inbox.ts");
      const doc = await inbox.documento(
        req.authCtx!.empresaId,
        enteroPositivo(req.params.id, "id")
      );
      if (!doc) {
        throw new ErrorCaja("DOCUMENTO_NO_ENCONTRADO", "Ese documento no existe.", 404);
      }
      const { propuestaDeEscaneo } = await import("./invoice-scan/service.ts");
      /*
       * El MISMO documento se abre desde Cobros y desde Pagos: la bandeja es
       * una sola por centro y el papel no sabe si es una venta o una compra.
       * Lo que cambia con el sentido no es la extracción —ya está hecha— sino
       * contra qué se mira el duplicado.
       */
      const sentido = req.query.sentido === "PAGO" ? "PAGO" : "COBRO";
      res.json({
        documento: doc,
        propuesta:
          doc.scanId == null
            ? null
            : await propuestaDeEscaneo(req.authCtx!.empresaId, doc.scanId, sentido),
      });
    })
  );

  r.get(
    "/autoscan/inbox/:id/file",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const { enlace } = await import("./autoscan/inbox.ts");
      res.json({
        url: await enlace(req.authCtx!.empresaId, enteroPositivo(req.params.id, "id")),
      });
    })
  );

  r.post(
    "/autoscan/inbox/:id/discard",
    exigirPermiso("cash.autoscan.manage"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const { descartar } = await import("./autoscan/inbox.ts");
      const doc = await descartar(
        req.authCtx!.empresaId,
        enteroPositivo(req.params.id, "id"),
        req.authCtx!.userId,
        typeof b.motivo === "string" ? b.motivo : null
      );
      await registrarAuditoria({
        empresaId: req.authCtx!.empresaId,
        userId: req.authCtx!.userId,
        accion: "cash.autoscan.document_discarded",
        entidad: "cash_autoscan_inbox",
        entidadId: String(doc.id),
        detalle: { motivo: typeof b.motivo === "string" ? b.motivo : null, sha256: doc.sha256 },
      });
      res.json({ documento: doc });
    })
  );

  r.post(
    "/autoscan/inbox/:id/retry",
    exigirPermiso("cash.autoscan.manage"),
    ruta(async (req, res) => {
      const { reintentar } = await import("./autoscan/inbox.ts");
      res.json({
        documento: await reintentar(req.authCtx!.empresaId, enteroPositivo(req.params.id, "id")),
      });
    })
  );

  /** Cuelga un documento de la bandeja de un cobro ya registrado. */
  r.post(
    "/autoscan/inbox/:id/promote",
    exigirPermiso("cash.document.attach"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      await acceso(req, { operacion: enteroPositivo(b.operationId, "operationId") });
      const { promover } = await import("./autoscan/promote.ts");
      res.status(201).json(
        await promover(contexto(req), {
          inboxId: enteroPositivo(req.params.id, "id"),
          operationId: enteroPositivo(b.operationId, "operationId"),
        })
      );
    })
  );

  // ── Escaneo de facturas ──────────────────────────────────────────────────

  /**
   * Lee una factura y PROPONE los datos del cobro. No cobra.
   *
   * La ruta es de escritura solo sobre su propio rastro: no existe camino desde
   * aquí a `cash_operations`. El cobro lo sigue confirmando una persona en
   * `POST /collections`, con lo que tenga en la pantalla después de revisarlo.
   *
   * Pide el permiso de cobro manual porque eso es lo que prepara: quien no
   * puede inventarse un cobro tampoco puede pedirle a la aplicación que se lo
   * deje preparado.
   */
  r.post(
    "/invoice-scan",
    /*
     * El permiso depende del SENTIDO, y por eso se mira aquí dentro en vez de
     * con `exigirPermiso`. Antes esta ruta pedía siempre el permiso de cobro
     * manual, así que quien solo puede pagar no podía ni escanear el ticket de
     * su compra — la funcionalidad existía y le estaba cerrada.
     *
     * El sentido llega en el cuerpo, y como es multipart tiene que ir ANTES
     * del fichero para que multer lo deje en `req.body`. Por eso no se confía
     * en que venga: sin él, se asume COBRO, que es el comportamiento de
     * siempre.
     */
    subida(subidaDocumento.single("documento"), 15),
    ruta(async (req, res) => {
      if (!req.file) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "No ha llegado ningún documento.", 400);
      }
      const b = req.body ?? {};
      const sentido = b.sentido === "PAGO" ? "PAGO" : "COBRO";
      const permiso =
        sentido === "PAGO" ? "cash.payment.create_manual" : "cash.collection.create_manual";
      if (!req.cashPermisos?.includes(permiso)) {
        return res.status(403).json({
          error:
            sentido === "PAGO"
              ? "No tienes permiso para registrar pagos manuales."
              : "No tienes permiso para registrar cobros manuales.",
          code: "PERMISO_DENEGADO",
          permiso,
        });
      }

      if (b.sessionId) await acceso(req, { jornada: enteroPositivo(b.sessionId, "sessionId") });
      const propuesta = await escanearFactura({
        empresaId: req.authCtx!.empresaId,
        userId: req.authCtx!.userId ?? null,
        sessionId: b.sessionId ? enteroPositivo(b.sessionId, "sessionId") : null,
        fichero: req.file,
        sentido,
      });
      res.json({ propuesta });
    })
  );

  /**
   * Qué hizo la persona con lo que se le propuso.
   *
   * Se llama después de confirmar el cobro y solo sirve para medir: sin esto
   * se sabría qué propuso la máquina pero nunca si acertó.
   */
  r.post(
    "/invoice-scan/:id/resultado",
    exigirPermiso("cash.collection.create_manual"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      await acceso(req, { operacion: enteroPositivo(b.operationId, "operationId") });
      await anotarConfirmacion(enteroPositivo(req.params.id, "id"), req.authCtx!.empresaId, {
        operationId: enteroPositivo(b.operationId, "operationId"),
        formaPagoFinal: typeof b.formaPagoFinal === "string" ? b.formaPagoFinal : "",
        camposCorregidos: Array.isArray(b.camposCorregidos)
          ? b.camposCorregidos.filter((c: unknown) => typeof c === "string").slice(0, 20)
          : [],
      });
      res.json({ ok: true });
    })
  );

  // ── Cobros ───────────────────────────────────────────────────────────────
  r.post(
    "/collections",
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const esManual = !b.externalDocumentId;

      // El encargo pedía justamente esto: se puede tener permiso para cobrar
      // facturas de la ERP y no tenerlo para inventarse un cobro manual.
      const permiso = esManual ? "cash.collection.create_manual" : "cash.collection.create";
      if (!req.cashPermisos?.includes(permiso)) {
        return res.status(403).json({ error: "No tienes permiso para este tipo de cobro.", code: "PERMISO_DENEGADO", permiso });
      }

      const salida = await servicio.registrarCobro(contexto(req), {
        sessionId: enteroPositivo(b.sessionId, "sessionId"),
        origen: esManual ? "MANUAL" : "ERP",
        importeCentimos: enteroPositivo(b.importeCentimos, "importeCentimos"),
        formasPago: formasPago(b.formasPago),
        efectivoRecibido: lineas(b.efectivoRecibido, "efectivoRecibido"),
        cambioManual: b.cambioManual ? lineas(b.cambioManual, "cambioManual") : undefined,
        partyNombre: typeof b.partyNombre === "string" ? b.partyNombre : "",
        concepto: typeof b.concepto === "string" ? b.concepto : "",
        referencia: typeof b.referencia === "string" ? b.referencia : null,
        // La autorización para cobrar una factura ya cobrada. Se manda siempre
        // que la pantalla la tenga; el servidor decide si hacía falta.
        autorizacionDuplicado:
          typeof b.autorizacionDuplicado === "string" ? b.autorizacionDuplicado : null,
        documentoId: b.documentoId ? enteroPositivo(b.documentoId, "documentoId") : null,
        externalSystem: typeof b.externalSystem === "string" ? b.externalSystem : null,
        externalDocumentId: typeof b.externalDocumentId === "string" ? b.externalDocumentId : null,
        externalDocumentReference:
          typeof b.externalDocumentReference === "string" ? b.externalDocumentReference : null,
        sectionId: b.sectionId ? enteroPositivo(b.sectionId, "sectionId") : null,
      });
      res.status(201).json(salida);
    })
  );

  // ── Abonos: un cobro devuelto ────────────────────────────────────────────
  //
  // Sale dinero como en un pago, pero es la vuelta atrás de una venta: lleva
  // sección, se registra con una forma de COBRO y resta de los cobros del día.
  // El permiso es el de cobrar a mano —quien puede cobrar puede devolver un
  // cobro— y no el de pagar proveedores, que es otro trabajo.
  r.post(
    "/refunds",
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const esManual = !b.externalDocumentId;
      const permiso = esManual ? "cash.collection.create_manual" : "cash.collection.create";
      if (!req.cashPermisos?.includes(permiso)) {
        return res.status(403).json({ error: "No tienes permiso para registrar abonos.", code: "PERMISO_DENEGADO", permiso });
      }

      const salida = await servicio.registrarOperacion(contexto(req), {
        sessionId: enteroPositivo(b.sessionId, "sessionId"),
        tipo: "REFUND",
        origen: esManual ? "MANUAL" : "ERP",
        // Siempre en positivo: el signo lo pone el tipo, no la cifra.
        importeCentimos: enteroPositivo(b.importeCentimos, "importeCentimos"),
        formasPago: formasPago(b.formasPago),
        efectivoEntregado: lineas(b.efectivoEntregado, "efectivoEntregado"),
        // La vuelta del cliente al redondear: se le devuelven 60 € y pone 0,10.
        efectivoRecibido: lineas(b.efectivoRecibido, "efectivoRecibido"),
        partyNombre: typeof b.partyNombre === "string" ? b.partyNombre : "",
        concepto: typeof b.concepto === "string" ? b.concepto : "",
        referencia: typeof b.referencia === "string" ? b.referencia : null,
        autorizacionDuplicado:
          typeof b.autorizacionDuplicado === "string" ? b.autorizacionDuplicado : null,
        documentoId: b.documentoId ? enteroPositivo(b.documentoId, "documentoId") : null,
        externalSystem: typeof b.externalSystem === "string" ? b.externalSystem : null,
        externalDocumentId: typeof b.externalDocumentId === "string" ? b.externalDocumentId : null,
        externalDocumentReference:
          typeof b.externalDocumentReference === "string" ? b.externalDocumentReference : null,
        sectionId: b.sectionId ? enteroPositivo(b.sectionId, "sectionId") : null,
      });
      res.status(201).json(salida);
    })
  );

  // ── Pagos ────────────────────────────────────────────────────────────────
  r.post(
    "/payments",
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const esManual = !b.externalDocumentId;
      const permiso = esManual ? "cash.payment.create_manual" : "cash.payment.create";
      if (!req.cashPermisos?.includes(permiso)) {
        return res.status(403).json({ error: "No tienes permiso para este tipo de pago.", code: "PERMISO_DENEGADO", permiso });
      }

      const salida = await servicio.registrarOperacion(contexto(req), {
        sessionId: enteroPositivo(b.sessionId, "sessionId"),
        tipo: "PAYMENT",
        origen: esManual ? "MANUAL" : "ERP",
        importeCentimos: enteroPositivo(b.importeCentimos, "importeCentimos"),
        formasPago: formasPago(b.formasPago),
        efectivoEntregado: lineas(b.efectivoEntregado, "efectivoEntregado"),
        // Vuelta del proveedor: se paga con un billete de 20 € un importe de
        // 19,50 € y devuelve 0,50 €. Salen 20 € y entran 0,50 €, y el motor
        // comprueba que la diferencia es exactamente el pago.
        efectivoRecibido: lineas(b.efectivoRecibido, "efectivoRecibido"),
        partyNombre: typeof b.partyNombre === "string" ? b.partyNombre : "",
        concepto: typeof b.concepto === "string" ? b.concepto : "",
        referencia: typeof b.referencia === "string" ? b.referencia : null,
        documentoId: b.documentoId ? enteroPositivo(b.documentoId, "documentoId") : null,
        externalSystem: typeof b.externalSystem === "string" ? b.externalSystem : null,
        externalDocumentId: typeof b.externalDocumentId === "string" ? b.externalDocumentId : null,
        externalDocumentReference:
          typeof b.externalDocumentReference === "string" ? b.externalDocumentReference : null,
        /*
         * En qué se ha gastado y a quién se imputa. Los dos opcionales: quien
         * no los mande registra el pago igual, como hasta ahora. La coherencia
         * entre los dos —que el destino sea del tipo que pide el concepto— la
         * comprueba el servicio dentro de la transacción, no aquí.
         */
        expenseConceptId: b.expenseConceptId
          ? enteroPositivo(b.expenseConceptId, "expenseConceptId")
          : null,
        expenseTargetId: b.expenseTargetId
          ? enteroPositivo(b.expenseTargetId, "expenseTargetId")
          : null,
        /*
         * Los pagos no preguntan la sección: van todos al negocio principal.
         * El campo se guarda igual, relleno con la sección por defecto, para
         * que el día que se quiera imputar el gasto a cada negocio no haya que
         * migrar datos reales. Si el cliente la manda, se respeta.
         */
        sectionId: b.sectionId
          ? enteroPositivo(b.sectionId, "sectionId")
          : await config.seccionPorDefecto(req.authCtx!.empresaId),
      });
      res.status(201).json(salida);
    })
  );

  /**
   * Reclasificar una operación: cambiarle la sección.
   *
   * `cash.configure` y no un permiso de cobro: no mueve dinero, pero cambia
   * un número que alguien mira para decidir, así que es cosa de responsable.
   */
  r.patch(
    "/operations/:id/section",
    exigirPermiso("cash.operation.reclassify"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const salida = await servicio.cambiarSeccion(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        b.sectionId == null ? null : enteroPositivo(b.sectionId, "sectionId")
      );
      res.json(salida);
    })
  );

  /**
   * Regularizar la caja contra el último arqueo.
   *
   * `cash.adjustment.create` —permiso de responsable— porque esto SÍ mueve el
   * libro de piezas: deja el teórico igual a lo contado y escribe la
   * diferencia. No es lo mismo que contar, que puede hacer un cajero.
   */
  r.post(
    "/sessions/:id/regularize",
    exigirPermiso("cash.adjustment.create"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const salida = await servicio.regularizarArqueo(contexto(req), {
        sessionId: enteroPositivo(req.params.id, "id"),
        motivo: typeof b.motivo === "string" ? b.motivo : undefined,
      });
      res.status(201).json(salida);
    })
  );

  // ── Secciones de negocio ─────────────────────────────────────────────────

  /**
   * En qué se va el dinero. Solo lectura.
   *
   * `centro` vacío = consolidado de toda la empresa. Pero si el usuario está
   * limitado a un taller, manda su ámbito: pedir el consolidado no puede ser la
   * forma de ver el gasto de los centros que no te tocan.
   */
  r.get(
    "/expense-stats",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const q = req.query;
      const g = q.granularidad;
      const { informeDeGasto } = await import("./expensestats.ts");
      res.json(
        await informeDeGasto(
          {
            empresaId: req.authCtx!.empresaId,
            desde: String(q.desde ?? ""),
            hasta: String(q.hasta ?? ""),
            granularidad: g === "dia" || g === "mes" || g === "anio" ? g : "mes",
            centroId:
              req.cashCentroId ?? (typeof q.centro === "string" && q.centro ? q.centro : null),
            conceptoId: q.conceptoId ? enteroPositivo(q.conceptoId, "conceptoId") : null,
          },
          q.comparar === "1" || q.comparar === "true"
        )
      );
    })
  );

  /*
   * El mismo gasto, por proveedor. Mismo filtro y mismo ámbito de taller que
   * el de arriba; `clave` vacía en el detalle = los pagos sin proveedor.
   */
  const filtroDeProveedores = (req: Request) => {
    const q = req.query;
    return {
      empresaId: req.authCtx!.empresaId,
      desde: String(q.desde ?? ""),
      hasta: String(q.hasta ?? ""),
      centroId: req.cashCentroId ?? (typeof q.centro === "string" && q.centro ? q.centro : null),
      conceptoId: q.conceptoId ? enteroPositivo(q.conceptoId, "conceptoId") : null,
    };
  };

  r.get(
    "/expense-stats/suppliers",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const { gastoPorProveedor } = await import("./expensestats.ts");
      res.json(await gastoPorProveedor(filtroDeProveedores(req)));
    })
  );

  r.get(
    "/expense-stats/suppliers/payments",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const { pagosDeProveedor } = await import("./expensestats.ts");
      const clave = typeof req.query.clave === "string" && req.query.clave ? req.query.clave : null;
      res.json({ pagos: await pagosDeProveedor(filtroDeProveedores(req), clave) });
    })
  );

  /*
   * Clasificar después de pagar. Mismo permiso que cambiar la sección de un
   * cobro: no mueve dinero, pero cambia un número que alguien mira para
   * decidir. Ver `clasificarGasto.ts`.
   *
   * El de un gasto va por la operación (`/operations/:id/…`), así que la
   * puerta del ámbito de arriba ya lo cubre; `lineaId` es el ticket cuando el
   * pago es de una liquidación.
   */
  r.patch(
    "/operations/:id/expense-concept",
    exigirPermiso("cash.operation.reclassify"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const { clasificarGasto } = await import("./clasificarGasto.ts");
      res.json(
        await clasificarGasto(contexto(req), {
          operacionId: enteroPositivo(req.params.id, "id"),
          lineaId: b.lineaId == null ? null : enteroPositivo(b.lineaId, "lineaId"),
          conceptoId: enteroPositivo(b.conceptoId, "conceptoId"),
        })
      );
    })
  );

  /*
   * «Clasificar como…» de un proveedor: sus gastos SIN clasificar del periodo.
   * No lleva número en la URL, así que el ámbito se comprueba aquí, operación
   * a operación, sobre la misma lista que luego se clasifica.
   */
  r.post(
    "/expense-stats/suppliers/classify",
    exigirPermiso("cash.operation.reclassify"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const clave = typeof b.clave === "string" && b.clave ? b.clave : null;
      if (!clave) {
        return res.status(400).json({ error: "Falta el proveedor.", code: "ENTRADA_NO_VALIDA" });
      }
      const conceptoId = enteroPositivo(b.conceptoId, "conceptoId");
      const { pendientesDeProveedor } = await import("./expensestats.ts");
      const { clasificarProveedor } = await import("./clasificarGasto.ts");
      const pendientes = await pendientesDeProveedor(filtroDeProveedores(req), clave);
      for (const id of new Set(pendientes.gastos.map((g) => g.operacionId))) {
        await acceso(req, { operacion: id });
      }
      res.json(await clasificarProveedor(contexto(req), pendientes, conceptoId, b.recordar === true));
    })
  );

  // ── Conceptos de gasto y sus destinos ────────────────────────────────────

  /*
   * Los lee cualquiera que pueda ver caja: son los desplegables de Pagos. Solo
   * quien configura puede tocarlos, igual que las secciones y las formas.
   */
  r.get(
    "/expense-concepts",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const tipo = req.query.tipo;
      res.json({
        conceptos: await config.listarConceptos(req.authCtx!.empresaId),
        destinos: await config.listarDestinos(
          req.authCtx!.empresaId,
          tipo === "PERSONA" || tipo === "CENTRO_COSTE" ? tipo : undefined
        ),
      });
    })
  );

  r.post(
    "/expense-concepts",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.status(201).json({
        concepto: await config.crearConcepto(contexto(req), {
          nombre: typeof b.nombre === "string" ? b.nombre : "",
          tipoDestino:
            b.tipoDestino === "PERSONA" || b.tipoDestino === "CENTRO_COSTE"
              ? b.tipoDestino
              : "NINGUNO",
          orden: b.orden != null ? entero(b.orden, "orden") : undefined,
        }),
      });
    })
  );

  r.patch(
    "/expense-concepts/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.json({
        concepto: await config.actualizarConcepto(contexto(req), enteroPositivo(req.params.id, "id"), {
          nombre: typeof b.nombre === "string" ? b.nombre : undefined,
          tipoDestino:
            b.tipoDestino === "PERSONA" || b.tipoDestino === "CENTRO_COSTE" || b.tipoDestino === "NINGUNO"
              ? b.tipoDestino
              : undefined,
          activo: typeof b.activo === "boolean" ? b.activo : undefined,
          orden: b.orden != null ? entero(b.orden, "orden") : undefined,
        }),
      });
    })
  );

  // ── Liquidaciones de gastos de trabajadores ─────────────────────────────
  //
  // La liquidación NO es un movimiento de caja: nada de esto toca el cajón.
  // El diseño está en docs/PROMPT_gastos_trabajadores.md.

  /** Texto opcional del cuerpo o de la query, recortado. */
  const textoOpcional = (v: unknown, max = 500): string | null =>
    typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

  const FECHA_ISO = /^\d{4}-\d{2}-\d{2}$/;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  r.get(
    "/expense-claims",
    exigirPermiso("cash.expense_claim.view"),
    ruta(async (req, res) => {
      const q = req.query;
      const estado = textoOpcional(q.estado, 20);
      const fecha = (v: unknown) => {
        const t = textoOpcional(v, 10);
        return t && FECHA_ISO.test(t) ? t : null;
      };
      const employeeId = textoOpcional(q.employeeId, 36);
      res.json({
        liquidaciones: await liquidaciones.listarLiquidaciones(contexto(req), {
          estado,
          expenseTargetId: q.expenseTargetId ? enteroPositivo(q.expenseTargetId, "expenseTargetId") : null,
          employeeId: employeeId && UUID.test(employeeId) ? employeeId : null,
          desde: fecha(q.desde),
          hasta: fecha(q.hasta),
        }),
      });
    })
  );

  r.post(
    "/expense-claims",
    exigirPermiso("cash.expense_claim.create"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const employeeId = textoOpcional(b.employeeId, 36);
      if (employeeId && !UUID.test(employeeId)) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "employeeId no es un identificador válido.", 400);
      }
      res.status(201).json({
        liquidacion: await liquidaciones.crearLiquidacion(contexto(req), {
          employeeId,
          expenseTargetId: b.expenseTargetId ? enteroPositivo(b.expenseTargetId, "expenseTargetId") : null,
          notas: textoOpcional(b.notas, 1000),
        }),
      });
    })
  );

  r.get(
    "/expense-claims/:id",
    exigirPermiso("cash.expense_claim.view"),
    ruta(async (req, res) => {
      res.json(await liquidaciones.detalleLiquidacion(contexto(req), enteroPositivo(req.params.id, "id")));
    })
  );

  /** En cualquier estado: antes del pago es el papel que se firma. */
  r.get(
    "/expense-claims/:id/report.pdf",
    exigirPermiso("cash.expense_claim.view"),
    ruta(async (req, res) => {
      const id = enteroPositivo(req.params.id, "id");
      const pdf = await informeLiquidacion(contexto(req), id);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="liquidacion-${id}.pdf"`);
      res.send(pdf);
    })
  );

  r.post(
    "/expense-claims/:id/lines",
    exigirPermiso("cash.expense_claim.create"),
    subida(subidaTickets.array("documentos", MAXIMO_TICKETS_POR_SUBIDA), 15),
    ruta(async (req, res) => {
      const ficheros = (req.files as Express.Multer.File[] | undefined) ?? [];
      res.status(201).json({
        lineas: await tickets.subirTickets(contexto(req), enteroPositivo(req.params.id, "id"), ficheros),
      });
    })
  );

  /**
   * Corregir un ticket. Solo lo que llega cambia; un `null` explícito vacía.
   * Los tipos se comprueban aquí y las reglas de negocio en el servicio.
   */
  r.patch(
    "/expense-claims/:id/lines/:lineId",
    exigirPermiso("cash.expense_claim.create"),
    ruta(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const cambios: tickets.CambiosLinea = {};
      const centimos = (v: unknown, campo: string) => (v == null ? null : entero(v, campo));
      if ("fecha" in b) cambios.fecha = textoOpcional(b.fecha, 10);
      if ("emisorNombre" in b) cambios.emisorNombre = typeof b.emisorNombre === "string" ? b.emisorNombre : "";
      if ("emisorNif" in b) cambios.emisorNif = textoOpcional(b.emisorNif, 30);
      if ("numeroDocumento" in b) cambios.numeroDocumento = textoOpcional(b.numeroDocumento, 60);
      if ("concepto" in b) cambios.concepto = typeof b.concepto === "string" ? b.concepto : "";
      if ("baseCentimos" in b) cambios.baseCentimos = centimos(b.baseCentimos, "baseCentimos");
      if ("ivaCentimos" in b) cambios.ivaCentimos = centimos(b.ivaCentimos, "ivaCentimos");
      if ("importeCentimos" in b) cambios.importeCentimos = entero(b.importeCentimos ?? 0, "importeCentimos");
      if ("moneda" in b) cambios.moneda = typeof b.moneda === "string" ? b.moneda : "";
      if ("expenseConceptId" in b) {
        cambios.expenseConceptId = b.expenseConceptId == null ? null : enteroPositivo(b.expenseConceptId, "expenseConceptId");
      }
      if ("expenseTargetId" in b) {
        cambios.expenseTargetId = b.expenseTargetId == null ? null : enteroPositivo(b.expenseTargetId, "expenseTargetId");
      }
      if ("revisada" in b) cambios.revisada = b.revisada === true;
      res.json({
        linea: await tickets.editarLinea(
          contexto(req),
          enteroPositivo(req.params.id, "id"),
          enteroPositivo(req.params.lineId, "lineId"),
          cambios
        ),
      });
    })
  );

  r.post(
    "/expense-claims/:id/lines/:lineId/exclude",
    exigirPermiso("cash.expense_claim.create"),
    ruta(async (req, res) => {
      res.json({
        linea: await tickets.excluirLinea(
          contexto(req),
          enteroPositivo(req.params.id, "id"),
          enteroPositivo(req.params.lineId, "lineId"),
          typeof req.body?.motivo === "string" ? req.body.motivo : ""
        ),
      });
    })
  );

  /** Volver a leer un ticket cuya lectura falló, o que no se llegó a leer. */
  r.post(
    "/expense-claims/:id/lines/:lineId/retry",
    exigirPermiso("cash.expense_claim.create"),
    ruta(async (req, res) => {
      await reintentarAnalisis(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        enteroPositivo(req.params.lineId, "lineId")
      );
      res.json({ ok: true });
    })
  );

  /**
   * Volver a pasar las reglas de concepto por los tickets ya leídos, sin leer
   * otra vez: lo que sigue a «Recordar» en la pantalla.
   */
  r.post(
    "/expense-claims/:id/apply-rules",
    exigirPermiso("cash.expense_claim.create"),
    ruta(async (req, res) => {
      res.json(await aplicarReglasDeConcepto(contexto(req), enteroPositivo(req.params.id, "id")));
    })
  );

  // ── Empleados y personas de Cash ─────────────────────────────────────────

  /** Las fichas de empleado activas, para elegir de quién es una liquidación. */
  r.get(
    "/employees",
    exigirPermiso("cash.expense_claim.view"),
    ruta(async (req, res) => {
      res.json(await empleados.listarEmpleados(req.authCtx!.empresaId));
    })
  );

  /** Qué persona de Cash sin vincular se parece a qué empleado. Solo propone. */
  r.get(
    "/expense-targets/employee-links",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      res.json(await empleados.proponerVinculosDePersonas(req.authCtx!.empresaId));
    })
  );

  /** Ata (o desata, con `null`) una persona de Cash a su ficha de empleado. */
  r.put(
    "/expense-targets/:id/employee",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const employeeId = b.employeeId == null || b.employeeId === "" ? null : String(b.employeeId);
      if (employeeId && !UUID.test(employeeId)) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "employeeId no es un identificador válido.", 400);
      }
      res.json(await empleados.vincularPersona(contexto(req), enteroPositivo(req.params.id, "id"), employeeId));
    })
  );

  // ── Reglas de concepto de gasto ──────────────────────────────────────────
  //
  // Qué concepto le toca a cada clase de ticket. Es configuración: responsable.

  r.get(
    "/expense-rules",
    exigirPermiso("cash.expense_claim.view"),
    ruta(async (req, res) => {
      res.json({
        reglas: await config.listarReglasGasto(req.authCtx!.empresaId),
        // Para que la pantalla diga si la lectura automática está disponible.
        lecturaDisponible: lecturaDisponible(),
      });
    })
  );

  r.put(
    "/expense-rules",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.json({
        regla: await config.guardarReglaGasto(contexto(req), {
          campo: b.campo,
          patron: typeof b.patron === "string" ? b.patron : "",
          conceptoId: enteroPositivo(b.conceptoId, "conceptoId"),
          confianza: b.confianza,
          autoSeleccionar: typeof b.autoSeleccionar === "boolean" ? b.autoSeleccionar : undefined,
          prioridad: b.prioridad != null ? entero(b.prioridad, "prioridad") : undefined,
          activa: typeof b.activa === "boolean" ? b.activa : undefined,
        }),
      });
    })
  );

  r.delete(
    "/expense-rules/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      await config.borrarReglaGasto(contexto(req), enteroPositivo(req.params.id, "id"));
      res.json({ ok: true });
    })
  );

  r.post(
    "/expense-claims/:id/lines/:lineId/include",
    exigirPermiso("cash.expense_claim.create"),
    ruta(async (req, res) => {
      res.json({
        linea: await tickets.incluirLinea(
          contexto(req),
          enteroPositivo(req.params.id, "id"),
          enteroPositivo(req.params.lineId, "lineId")
        ),
      });
    })
  );

  /**
   * Decidir sobre un posible duplicado.
   *
   * «Es duplicado» (EXCLUIDA) lo puede decir quien prepara la liquidación.
   * «No lo es, se paga» (ACEPTADA) exige permiso de aprobar: es la misma
   * frontera que cobrar dos veces una factura, que autoriza un responsable y
   * no el cajero con la prisa delante.
   */
  r.post(
    "/expense-claims/:id/duplicates/:dupId/resolve",
    exigirPermiso("cash.expense_claim.create"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const resolucion = b.resolucion === "ACEPTADA" ? "ACEPTADA" : b.resolucion === "EXCLUIDA" ? "EXCLUIDA" : null;
      if (!resolucion) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "La decisión tiene que ser ACEPTADA o EXCLUIDA.", 400);
      }
      if (resolucion === "ACEPTADA" && !req.cashPermisos?.includes("cash.expense_claim.approve")) {
        return res.status(403).json({
          error: "Dar por bueno un posible duplicado lo tiene que decidir un responsable.",
          code: "PERMISO_DENEGADO",
          permiso: "cash.expense_claim.approve",
        });
      }
      res.json({
        linea: await tickets.resolverDuplicado(
          contexto(req),
          enteroPositivo(req.params.id, "id"),
          enteroPositivo(req.params.dupId, "dupId"),
          { resolucion, motivo: typeof b.motivo === "string" ? b.motivo : "" }
        ),
      });
    })
  );

  r.post(
    "/expense-claims/:id/present",
    exigirPermiso("cash.expense_claim.create"),
    ruta(async (req, res) => {
      res.json({ liquidacion: await liquidaciones.presentarLiquidacion(contexto(req), enteroPositivo(req.params.id, "id")) });
    })
  );

  r.post(
    "/expense-claims/:id/approve",
    exigirPermiso("cash.expense_claim.approve"),
    ruta(async (req, res) => {
      res.json({ liquidacion: await liquidaciones.aprobarLiquidacion(contexto(req), enteroPositivo(req.params.id, "id")) });
    })
  );

  r.post(
    "/expense-claims/:id/reject",
    exigirPermiso("cash.expense_claim.approve"),
    ruta(async (req, res) => {
      res.json({
        liquidacion: await liquidaciones.rechazarLiquidacion(
          contexto(req),
          enteroPositivo(req.params.id, "id"),
          typeof req.body?.motivo === "string" ? req.body.motivo : ""
        ),
      });
    })
  );

  r.post(
    "/expense-claims/:id/reopen",
    exigirPermiso("cash.expense_claim.create"),
    ruta(async (req, res) => {
      res.json({ liquidacion: await liquidaciones.reabrirLiquidacion(contexto(req), enteroPositivo(req.params.id, "id")) });
    })
  );

  /**
   * Pagar una liquidación aprobada: aquí, y solo aquí, sale dinero.
   *
   * La clave de idempotencia es OBLIGATORIA. La manda el navegador en la
   * cabecera `Idempotency-Key` —o en el cuerpo, como el resto del módulo—, la
   * genera al abrir el pago y la repite si reintenta. Sin ella, una respuesta
   * perdida por el camino se convertiría en un segundo intento que el usuario
   * no sabría si pagó.
   */
  r.post(
    "/expense-claims/:id/pay",
    exigirPermiso("cash.expense_claim.pay"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const r_ = await pagarLiquidacion(contexto(req), enteroPositivo(req.params.id, "id"), {
        sessionId: enteroPositivo(b.sessionId, "sessionId"),
        importeCentimos: enteroPositivo(b.importeCentimos, "importeCentimos"),
        formasPago: formasPago(b.formasPago),
        efectivoEntregado: lineas(b.efectivoEntregado, "efectivoEntregado"),
        efectivoRecibido: lineas(b.efectivoRecibido, "efectivoRecibido"),
        idempotencyKey: String(req.headers["idempotency-key"] ?? b.idempotencyKey ?? ""),
      });
      // 200 y no 201 cuando era un reintento: no se ha creado nada nuevo.
      res.status(r_.repetido ? 200 : 201).json(r_);
    })
  );

  r.post(
    "/expense-claims/:id/void",
    exigirPermiso("cash.expense_claim.approve"),
    ruta(async (req, res) => {
      res.json({
        liquidacion: await liquidaciones.anularLiquidacion(
          contexto(req),
          enteroPositivo(req.params.id, "id"),
          typeof req.body?.motivo === "string" ? req.body.motivo : ""
        ),
      });
    })
  );

  /**
   * Cotejar una captura del ERP contra la jornada.
   *
   * Solo LEE: ni crea cobros ni toca nada. Por eso basta permiso de vista —el
   * mismo con el que ya se ven todas esas operaciones en Movimientos— y no el
   * de configurar.
   *
   * La captura viaja en el cuerpo como data-URI y NO se guarda: se manda al
   * modelo, se lee y se tira. Lleva nombres de clientes y números de factura, y
   * guardarla sería crear un depósito de datos personales que nadie ha pedido.
   */
  r.post(
    "/sessions/:id/erp-reconcile",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const sessionId = enteroPositivo(req.params.id, "id");
      const { cotejarCapturaErp } = await import("./cotejoErp.ts");
      const { registrarCotejo } = await import("./cotejoRegistro.ts");

      const resultado = await cotejarCapturaErp(req.authCtx!.empresaId, {
        sessionId,
        imagen: typeof b.imagen === "string" ? b.imagen : "",
      });

      /*
       * Queda apuntado que se ha cotejado, con sus cifras y sin la captura. Es
       * lo que luego mira el cierre para saber si esta jornada la ha revisado
       * alguien. Se apunta también la lectura bloqueante —como NO cuadrada—
       * porque pegar una captura ilegible no es haber cotejado, pero enterarse
       * de que se intentó vale para entender un cierre forzado.
       */
      await registrarCotejo(
        req.authCtx!.empresaId,
        sessionId,
        req.authCtx!.userId ?? null,
        resultado.informe
      );

      res.json(resultado);
    })
  );

  /* Lo que la pantalla de Cierre necesita para avisar ANTES de que pulsen. */
  r.get(
    "/sessions/:id/erp-reconcile/estado",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const { estadoDelCotejo } = await import("./cotejoRegistro.ts");
      res.json(
        await estadoDelCotejo(req.authCtx!.empresaId, enteroPositivo(req.params.id, "id"))
      );
    })
  );

  // ── Equivalencias de formas de pago con el ERP ───────────────────────────
  //
  // Leer es permiso de vista porque la pantalla de cotejo las necesita para
  // explicar por qué una línea no empareja. Escribir es de configuración: es la
  // tabla de la que depende que un cobro por tarjeta no se cuente como caja.

  r.get(
    "/erp-payment-map",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json({ equivalencias: await config.listarEquivalenciasErp(req.authCtx!.empresaId) });
    })
  );

  r.put(
    "/erp-payment-map",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.json({
        equivalencia: await config.guardarEquivalenciaErp(contexto(req), {
          etiquetaErp: typeof b.etiquetaErp === "string" ? b.etiquetaErp : "",
          formaPago: typeof b.formaPago === "string" ? b.formaPago : "",
        }),
      });
    })
  );

  r.delete(
    "/erp-payment-map/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      await config.borrarEquivalenciaErp(contexto(req), enteroPositivo(req.params.id, "id"));
      res.json({ ok: true });
    })
  );

  r.post(
    "/expense-targets",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.status(201).json({
        destino: await config.crearDestino(contexto(req), {
          nombre: typeof b.nombre === "string" ? b.nombre : "",
          tipo: b.tipo === "CENTRO_COSTE" ? "CENTRO_COSTE" : "PERSONA",
          orden: b.orden != null ? entero(b.orden, "orden") : undefined,
        }),
      });
    })
  );

  r.patch(
    "/expense-targets/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.json({
        destino: await config.actualizarDestino(contexto(req), enteroPositivo(req.params.id, "id"), {
          nombre: typeof b.nombre === "string" ? b.nombre : undefined,
          activo: typeof b.activo === "boolean" ? b.activo : undefined,
          orden: b.orden != null ? entero(b.orden, "orden") : undefined,
        }),
      });
    })
  );

  /** Solo los que no se han usado nunca: los demás se desactivan. */
  r.delete(
    "/expense-targets/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      await config.borrarDestino(contexto(req), enteroPositivo(req.params.id, "id"));
      res.json({ ok: true });
    })
  );

  r.get(
    "/sections",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      res.json({ secciones: await config.listarSecciones(req.authCtx!.empresaId) });
    })
  );

  r.post(
    "/sections",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const seccion = await config.crearSeccion(contexto(req), {
        nombre: typeof b.nombre === "string" ? b.nombre : "",
        codigo: typeof b.codigo === "string" ? b.codigo : undefined,
        orden: b.orden != null ? entero(b.orden, "orden") : undefined,
      });
      res.status(201).json({ seccion });
    })
  );

  r.patch(
    "/sections/:id",
    exigirPermiso("cash.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const seccion = await config.actualizarSeccion(
        contexto(req),
        enteroPositivo(req.params.id, "id"),
        {
          nombre: typeof b.nombre === "string" ? b.nombre : undefined,
          activa: typeof b.activa === "boolean" ? b.activa : undefined,
          porDefecto: typeof b.porDefecto === "boolean" ? b.porDefecto : undefined,
          arqueaAparte: typeof b.arqueaAparte === "boolean" ? b.arqueaAparte : undefined,
          orden: b.orden != null ? entero(b.orden, "orden") : undefined,
        }
      );
      res.json({ seccion });
    })
  );


  /**
   * Cambio de moneda a un cliente: entra dinero y sale el mismo importe en
   * otras piezas. Neto cero — no es un cobro ni un pago, y por eso no va por
   * `/movements`: allí cada tipo o entra o sale, y aquí pasan las dos cosas.
   */
  r.post(
    "/exchange",
    exigirPermiso("cash.movement.create"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const importe = enteroPositivo(b.importeCentimos, "importeCentimos");
      const salida = await servicio.registrarOperacion(contexto(req), {
        sessionId: enteroPositivo(b.sessionId, "sessionId"),
        tipo: "EXCHANGE",
        origen: "MANUAL",
        importeCentimos: importe,
        formasPago: [{ forma: "CASH" as never, importe }],
        efectivoRecibido: lineas(b.recibido, "recibido"),
        efectivoEntregado: lineas(b.entregado, "entregado"),
        concepto:
          typeof b.concepto === "string" && b.concepto.trim()
            ? b.concepto.trim()
            : "Cambio de moneda en mostrador",
      });
      res.status(201).json(salida);
    })
  );

  /**
   * Abrir a mano un cartucho o una bolsa: el precinto sale y sus monedas
   * entran sueltas. Neto cero. Va bajo `/sessions/:id` para que la puerta del
   * ámbito compruebe que la jornada es de tu caja.
   */
  r.post(
    "/sessions/:id/open-container",
    exigirPermiso("cash.movement.create"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const formato = b.formato === "bolsa" ? "bolsa" : b.formato === "cartucho" ? "cartucho" : null;
      if (!formato) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "formato tiene que ser «cartucho» o «bolsa».", 400);
      }
      const r2 = await servicio.abrirEnvaseAMano(contexto(req), {
        sessionId: enteroPositivo(req.params.id, "id"),
        valor: enteroPositivo(b.valor, "valor"),
        formato,
        cantidad: b.cantidad == null ? 1 : enteroPositivo(b.cantidad, "cantidad"),
      });
      res.status(201).json(r2);
    })
  );

  // ── Otros movimientos de efectivo ────────────────────────────────────────
  const TIPOS_MOVIMIENTO = new Set(["MANUAL_IN", "MANUAL_OUT", "CASH_DELIVERY", "BANK_DEPOSIT", "ADJUSTMENT"]);

  r.post(
    "/movements",
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const tipo = String(b.tipo ?? "");
      if (!TIPOS_MOVIMIENTO.has(tipo)) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", `Tipo de movimiento no válido: ${tipo}.`, 400);
      }

      const permiso = tipo === "ADJUSTMENT" ? "cash.adjustment.create" : "cash.movement.create";
      if (!req.cashPermisos?.includes(permiso)) {
        return res.status(403).json({ error: "No tienes permiso para este movimiento.", code: "PERMISO_DENEGADO", permiso });
      }

      // Un ajuste sin motivo es un descuadre sin explicar: no se acepta.
      const concepto = typeof b.concepto === "string" ? b.concepto.trim() : "";
      if (tipo === "ADJUSTMENT" && !concepto) {
        throw new ErrorCaja("FALTA_MOTIVO", "Un ajuste exige indicar el motivo.", 400);
      }

      const importe = enteroPositivo(b.importeCentimos, "importeCentimos");
      const entra = tipo === "MANUAL_IN";

      const salida = await servicio.registrarOperacion(contexto(req), {
        sessionId: enteroPositivo(b.sessionId, "sessionId"),
        tipo: tipo as never,
        origen: "MANUAL",
        importeCentimos: importe,
        formasPago: [{ forma: "CASH" as never, importe }],
        efectivoRecibido: entra ? lineas(b.efectivo, "efectivo") : undefined,
        efectivoEntregado: entra ? undefined : lineas(b.efectivo, "efectivo"),
        // Tubos precintados: entran o salen sin abrirse. `cantidad` son tubos.
        cartuchosRecibidos: entra ? lineas(b.cartuchos, "cartuchos") : undefined,
        cartuchosEntregados: entra ? undefined : lineas(b.cartuchos, "cartuchos"),
        bolsasRecibidas: entra ? lineas(b.bolsas, "bolsas") : undefined,
        bolsasEntregadas: entra ? undefined : lineas(b.bolsas, "bolsas"),
        partyNombre: typeof b.partyNombre === "string" ? b.partyNombre : "",
        concepto,
        referencia: typeof b.referencia === "string" ? b.referencia : null,
      });
      res.status(201).json(salida);
    })
  );

  // ── Anulación por reversión ──────────────────────────────────────────────
  r.post(
    "/operations/:id/reverse",
    exigirPermiso("cash.operation.reverse"),
    ruta(async (req, res) => {
      const motivo = String((req.body ?? {}).motivo ?? "");
      await reauth.exigirReautenticacion(req.authCtx!.empresaId, req.authCtx!.userId);
      res.json(
        await servicio.anularOperacion(contexto(req), enteroPositivo(req.params.id, "id"), motivo)
      );
    })
  );

  // ── Arqueo ───────────────────────────────────────────────────────────────
  r.post(
    "/sessions/:id/count",
    exigirPermiso("cash.count.create"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.status(201).json(
        await servicio.guardarArqueo(contexto(req), {
          sessionId: enteroPositivo(req.params.id, "id"),
          contado: lineas(b.contado, "contado"),
          cartuchos: lineas(b.cartuchos, "cartuchos"),
          bolsas: lineas(b.bolsas, "bolsas"),
          tipo: b.tipo === "INTERMEDIATE" ? "INTERMEDIATE" : "CLOSING",
          notas: typeof b.notas === "string" ? b.notas : undefined,
        })
      );
    })
  );

  // ── Cierre ───────────────────────────────────────────────────────────────
  r.get(
    "/sessions/:id/closing-proposal",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const objetivo = entero(req.query.objetivo ?? 0, "objetivo");
      res.json(await servicio.proponerCierre(enteroPositivo(req.params.id, "id"), objetivo));
    })
  );

  r.post(
    "/sessions/:id/close",
    exigirPermiso("cash.close_session"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      res.json(
        await servicio.cerrarJornada(contexto(req), {
          sessionId: enteroPositivo(req.params.id, "id"),
          cambioFinal: lineas(b.cambioFinal, "cambioFinal"),
          cambioFinalCartuchos: lineas(b.cambioFinalCartuchos, "cambioFinalCartuchos"),
          cambioFinalBolsas: lineas(b.cambioFinalBolsas, "cambioFinalBolsas"),
          arqueoId: b.arqueoId ? enteroPositivo(b.arqueoId, "arqueoId") : undefined,
          notas: typeof b.notas === "string" ? b.notas : undefined,
          permitirCajaVacia: b.permitirCajaVacia === true,
          motivoSinCotejo: typeof b.motivoSinCotejo === "string" ? b.motivoSinCotejo : undefined,
        })
      );
    })
  );

  // ── Histórico ────────────────────────────────────────────────────────────
  r.get(
    "/sessions",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const { desde, hasta, registerId, estado } = req.query;
      const filtros: string[] = ["s.empresa_id = $1"];
      const params: unknown[] = [req.authCtx!.empresaId];

      // El histórico también se recorta al ámbito: si no puedes operar la caja
      // de otro taller, tampoco tienes por qué leer sus jornadas.
      if (req.cashCentroId) {
        params.push(req.cashCentroId);
        filtros.push(`c.centro_id = $${params.length}`);
      }
      // Y a sus cajas, si es cajero o consulta con asignación obligatoria.
      if (req.cashCajas) {
        params.push(req.cashCajas);
        filtros.push(`s.register_id = ANY($${params.length}::int[])`);
      }

      if (typeof desde === "string" && desde) {
        params.push(desde);
        filtros.push(`s.fecha >= $${params.length}`);
      }
      if (typeof hasta === "string" && hasta) {
        params.push(hasta);
        filtros.push(`s.fecha <= $${params.length}`);
      }
      if (registerId) {
        params.push(enteroPositivo(registerId, "registerId"));
        filtros.push(`s.register_id = $${params.length}`);
      }
      if (typeof estado === "string" && estado) {
        params.push(estado);
        filtros.push(`s.estado = $${params.length}`);
      }

      const { rows } = await pool.query(
        /* El fondo fijo va en la fila para que el histórico pueda decir
           cuánto le faltó a la caja ese día sin adivinar de qué caja era. */
        `SELECT s.*, c.nombre AS caja_nombre, c.centro AS caja_centro,
                c.fondo_objetivo_centimos AS caja_fondo_objetivo_centimos,
                /* El cierre de Genes del día, si ya está adjunto: es la
                   columna «Cierre Genes» del histórico. */
                (SELECT d.id FROM cash_operation_documents d
                  WHERE d.session_id = s.id AND d.clase = 'CIERRE_ERP' AND NOT d.anulado
                  ORDER BY d.id DESC LIMIT 1) AS cierre_erp_documento_id
           FROM cash_sessions s
           JOIN cash_registers c ON c.id = s.register_id
          WHERE ${filtros.join(" AND ")}
          ORDER BY s.fecha DESC, s.id DESC
          LIMIT 200`,
        params
      );
      res.json({ sesiones: rows });
    })
  );

  // ── Documentos de la ERP ─────────────────────────────────────────────────
  r.get(
    "/documents",
    exigirPermiso("cash.view"),
    ruta(async (req, res) => {
      const tipo = req.query.tipo === "PAYABLE" ? "SUPPLIER_INVOICE" : "CUSTOMER_INVOICE";
      const busca = typeof req.query.q === "string" ? req.query.q.trim() : "";

      const params: unknown[] = [req.authCtx!.empresaId, tipo];
      let filtroBusqueda = "";
      if (busca) {
        params.push(`%${busca}%`);
        filtroBusqueda = ` AND (numero ILIKE $3 OR party_nombre ILIKE $3 OR external_reference ILIKE $3)`;
      }

      const { rows } = await pool.query(
        `SELECT * FROM cash_external_documents
          WHERE empresa_id = $1 AND tipo = $2 AND estado IN ('OPEN','PARTIALLY_PAID')
          ${filtroBusqueda}
          ORDER BY fecha DESC NULLS LAST, id DESC
          LIMIT 100`,
        params
      );
      res.json({ documentos: rows });
    })
  );

  // ── Panel de integración ERP ─────────────────────────────────────────────
  r.get(
    "/erp/status",
    exigirPermiso("cash.erp.view"),
    ruta(async (req, res) => {
      const empresaId = req.authCtx!.empresaId;
      const estado = await estadoIntegracion(empresaId);

      const { rows: contadores } = await pool.query(
        `SELECT estado, COUNT(*) AS n FROM cash_erp_outbox WHERE empresa_id = $1 GROUP BY estado`,
        [empresaId]
      );
      const { rows: documentos } = await pool.query(
        `SELECT COUNT(*) AS n FROM cash_external_documents WHERE empresa_id = $1`,
        [empresaId]
      );
      const { rows: errores } = await pool.query(
        `SELECT evento, mobilink_id, last_error, intentos, created_at_ms
           FROM cash_erp_logs
          WHERE empresa_id = $1 AND estado = 'ERROR'
          ORDER BY id DESC LIMIT 20`,
        [empresaId]
      );

      res.json({
        ...estado,
        conectoresDisponibles: conectoresDisponibles(),
        documentosRecibidos: Number(documentos[0].n),
        outbox: Object.fromEntries(
          contadores.map((c: { estado: string; n: string }) => [c.estado, Number(c.n)])
        ),
        errores,
      });
    })
  );

  r.post(
    "/erp/test",
    exigirPermiso("cash.erp.view"),
    ruta(async (req, res) => {
      const { conector } = await conectorPara(req.authCtx!.empresaId);
      if (!conector) {
        return res.json({ ok: false, mensaje: "No hay ninguna ERP configurada. Mobilink Cash funciona en modo autónomo." });
      }
      res.json(await conector.probarConexion());
    })
  );

  /**
   * Importa los documentos pendientes de la ERP a la caché local.
   *
   * El upsert por (empresa, sistema, id) es lo que evita duplicar una factura
   * que ya se había importado: se actualiza en vez de insertarse otra vez.
   */
  r.post(
    "/erp/sync",
    exigirPermiso("cash.erp.sync"),
    ruta(async (req, res) => {
      const empresaId = req.authCtx!.empresaId;
      const { conector, config } = await conectorPara(empresaId);
      if (!conector) throw new ErrorCaja("ERP_NO_CONFIGURADA", "No hay ninguna ERP configurada.", 409);

      const ahora = Date.now();
      const aCobrar = conector.documentosACobrar ? await conector.documentosACobrar() : [];
      const aPagar = conector.documentosAPagar ? await conector.documentosAPagar() : [];
      let importados = 0;

      for (const d of [...aCobrar, ...aPagar]) {
        await pool.query(
          `INSERT INTO cash_external_documents
             (empresa_id, external_system, external_id, external_reference, tipo, party_tipo,
              party_external_id, party_nombre, numero, fecha, vencimiento, total_centimos,
              pendiente_centimos, moneda, estado_erp, metadata, last_sync_at_ms,
              created_at_ms, updated_at_ms)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17,$17)
           ON CONFLICT (empresa_id, external_system, external_id) DO UPDATE SET
             external_reference = EXCLUDED.external_reference,
             party_nombre = EXCLUDED.party_nombre,
             numero = EXCLUDED.numero,
             fecha = EXCLUDED.fecha,
             vencimiento = EXCLUDED.vencimiento,
             total_centimos = EXCLUDED.total_centimos,
             -- El pendiente NO se pisa si aquí ya se ha cobrado algo que la ERP
             -- todavía no conoce: se queda el menor de los dos, que es el que
             -- no permite cobrar de más.
             pendiente_centimos = LEAST(cash_external_documents.pendiente_centimos, EXCLUDED.pendiente_centimos),
             estado_erp = EXCLUDED.estado_erp,
             metadata = EXCLUDED.metadata,
             last_sync_at_ms = EXCLUDED.last_sync_at_ms,
             updated_at_ms = EXCLUDED.updated_at_ms`,
          [
            empresaId,
            d.externalSystem,
            d.externalId,
            d.externalReference ?? null,
            d.tipo,
            d.parteTipo,
            d.parteExternalId ?? null,
            d.parteNombre,
            d.numero,
            d.fecha ?? null,
            d.vencimiento ?? null,
            d.totalCentimos,
            d.pendienteCentimos,
            d.moneda,
            d.estadoErp ?? null,
            d.metadata ? JSON.stringify(d.metadata) : null,
            ahora,
          ]
        );
        importados++;
      }

      if (config) {
        await pool.query(
          `UPDATE cash_erp_configs SET last_sync_at_ms = $2, last_status = 'ok', last_error = NULL, updated_at_ms = $2
            WHERE id = $1`,
          [config.id, ahora]
        );
      }

      await registrarAuditoria({
        empresaId,
        userId: req.authCtx!.userId,
        accion: "cash.erp.sync",
        entidad: "cash_external_documents",
        detalle: { importados },
        ip: req.ip,
      });

      res.json({ importados });
    })
  );

  r.post(
    "/erp/retry",
    exigirPermiso("cash.erp.sync"),
    ruta(async (req, res) => {
      const reencolados = await reintentarErrores(req.authCtx!.empresaId);
      const tratados = await procesarOutbox(50);
      res.json({ reencolados, tratados });
    })
  );

  r.get(
    "/erp/config",
    exigirPermiso("cash.erp.configure"),
    ruta(async (req, res) => {
      // Nunca se devuelven credenciales: `ajustes` guarda solo lo no secreto.
      res.json({ config: await configuracionErp(req.authCtx!.empresaId) });
    })
  );

  r.put(
    "/erp/config",
    exigirPermiso("cash.erp.configure"),
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const connectorKey = String(b.connectorKey ?? "");
      if (!conectoresDisponibles().includes(connectorKey)) {
        throw new ErrorCaja("CONECTOR_DESCONOCIDO", `No existe el conector "${connectorKey}".`, 400);
      }
      const ahora = Date.now();
      const { rows } = await pool.query(
        `INSERT INTO cash_erp_configs
           (empresa_id, centro, connector_key, activo, ajustes, permite_cobro_parcial, created_at_ms, updated_at_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7)
         ON CONFLICT (empresa_id, centro) DO UPDATE SET
           connector_key = EXCLUDED.connector_key,
           activo = EXCLUDED.activo,
           ajustes = EXCLUDED.ajustes,
           permite_cobro_parcial = EXCLUDED.permite_cobro_parcial,
           updated_at_ms = EXCLUDED.updated_at_ms
         RETURNING *`,
        [
          req.authCtx!.empresaId,
          typeof b.centro === "string" ? b.centro : "",
          connectorKey,
          Boolean(b.activo),
          JSON.stringify(b.ajustes ?? {}),
          b.permiteCobroParcial !== false,
          ahora,
        ]
      );

      await registrarAuditoria({
        empresaId: req.authCtx!.empresaId,
        userId: req.authCtx!.userId,
        accion: "cash.erp.configure",
        entidad: "cash_erp_configs",
        entidadId: String(rows[0].id),
        detalle: { connectorKey, activo: Boolean(b.activo) },
        ip: req.ip,
      });

      res.json({ config: rows[0] });
    })
  );

  return r;
}

export { obtenerSesion };

// ── Router de MÁQUINA de AutoScan ──────────────────────────────────────────

/**
 * Las tres rutas que habla un escáner, y ninguna más.
 *
 * Va en un router aparte porque `createCashRouter` monta
 * `authenticate` para TODO lo suyo, y `authenticate` corta con 401 en cuanto no
 * hay un Bearer de Supabase. Un escáner no tiene sesión —ése es el punto
 * entero del diseño—, así que mientras estas rutas vivieron dentro de aquel
 * router respondían «Falta el token de sesión» y el agente no podía ni
 * activarse. Los comentarios decían «sin autenticar» y el montaje decía otra
 * cosa; ganaba el montaje.
 *
 * Se monta ANTES que el de personas y sobre el mismo prefijo: Express prueba
 * los routers en orden y lo que no case aquí —que es todo lo demás— sigue su
 * camino hasta el de siempre, con su autenticación intacta.
 *
 * Lo que este router NO tiene es tan importante como lo que tiene: ni
 * `cargarPermisosCaja`, ni `exigirPermiso`, ni acceso a cajas, jornadas,
 * cobros o configuración. Una credencial de dispositivo no es un usuario
 * recortado: es otra cosa, y solo puede dejar documentos de su empresa y su
 * centro.
 */
export function createAutoScanMachineRouter(): Router {
  const m = Router();

  /*
   * Autenticación de MÁQUINA, aparte de la de personas.
   *
   * Estas tres rutas NO pasan por `authenticate` ni por `cargarPermisosCaja`:
   * un escáner no es un usuario, no tiene permisos de interfaz y no puede
   * mirar cajas, jornadas ni cobros. Lo único que puede hacer es dejar un
   * documento de SU empresa y SU centro, y esos dos salen de la credencial —
   * nunca del cuerpo de la petición, que ni se lee para eso.
   */
  const conDispositivo: RequestHandler = async (req, res, next) => {
    const cabecera = String(req.headers["x-autoscan-key"] ?? "");
    const { identificarDispositivo } = await import("./autoscan/devices.ts");
    const identidad = cabecera ? await identificarDispositivo(cabecera) : null;
    if (!identidad) {
      // Sin decir si la credencial no existe o el dispositivo está revocado.
      return res.status(401).json({ error: "Credencial de AutoScan no válida.", code: "AUTOSCAN_NO_AUTORIZADO" });
    }

    /*
     * La licencia, aquí y no en `requireModule`.
     *
     * Estas rutas ya no pasan por el middleware de personas, que era quien la
     * comprobaba. Sin esta línea, una empresa con la licencia caducada seguiría
     * ingiriendo facturas por la puerta de atrás mientras la interfaz le dice
     * que no puede entrar: exactamente el agujero que se abre al sacar una ruta
     * de debajo de su middleware.
     */
    try {
      const { exigirLicencia } = await import("./autoscan/devices.ts");
      await exigirLicencia(identidad.empresaId);
    } catch (e) {
      if (e instanceof ErrorCaja) {
        return res.status(e.estado).json({ error: e.message, code: e.codigo });
      }
      throw e;
    }

    req.autoscan = identidad;
    next();
  };

  /** Canjea el código de activación por la credencial. Sin autenticar. */
  m.post(
    "/autoscan/activate",
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const { activarDispositivo } = await import("./autoscan/devices.ts");
      const activado = await activarDispositivo({
        codigo: String(b.codigo ?? ""),
        version: typeof b.version === "string" ? b.version : null,
      });
      await registrarAuditoria({
        empresaId: activado.empresaId,
        userId: null,
        accion: "cash.autoscan.device_activated",
        entidad: "cash_autoscan_devices",
        entidadId: String(activado.deviceId),
        // El secreto NO: es lo único que no puede aparecer en ningún sitio.
        detalle: { centroId: activado.centroId, nombre: activado.nombre },
      });
      res.status(201).json(activado);
    })
  );

  /** El agente deja un documento. La empresa y el centro salen de él. */
  m.post(
    "/autoscan/documents",
    conDispositivo,
    subida(subidaDocumento.single("documento"), 15),
    ruta(async (req, res) => {
      if (!req.file) {
        throw new ErrorCaja("ENTRADA_NO_VALIDA", "No ha llegado ningún documento.", 400);
      }
      const b = req.body ?? {};
      const { recibirDocumento } = await import("./autoscan/inbox.ts");
      const { documento, duplicado } = await recibirDocumento(req.autoscan!, {
        fichero: req.file,
        idempotencyKey: String(
          b.idempotencyKey ?? req.headers["idempotency-key"] ?? ""
        ),
        escaneadoAtMs: b.escaneadoAtMs ? Number(b.escaneadoAtMs) : null,
      });

      await registrarAuditoria({
        empresaId: req.autoscan!.empresaId,
        userId: null,
        accion: duplicado ? "cash.autoscan.document_duplicate" : "cash.autoscan.document_received",
        entidad: "cash_autoscan_inbox",
        entidadId: String(documento.id),
        detalle: {
          deviceId: req.autoscan!.deviceId,
          centroId: req.autoscan!.centroId,
          sha256: documento.sha256,
          nombre: documento.nombreOriginal,
        },
      });

      /*
       * 202 y no 200: el documento está guardado pero todavía sin analizar. Y
       * la respuesta es corta a propósito —el agente solo necesita saber que
       * ya no tiene que reintentar—.
       */
      res.status(duplicado ? 200 : 202).json({
        ok: true,
        duplicado,
        documentoId: documento.id,
        estado: documento.estado,
      });
    })
  );

  /**
   * Latido: sigo vivo, y ésta es mi versión.
   *
   * De vuelta va la versión del agente que hay publicada. El servidor NO decide
   * si toca actualizar —no le corresponde: el agente es quien sabe qué lleva y
   * quien manda en su propia máquina—; se limita a decir qué hay. La comparación
   * y la decisión están en el agente, y ahí es donde vive la regla de que nunca
   * se retrocede de versión.
   *
   * Va montado en el latido y no en una ruta propia porque el latido ya existe,
   * ya viaja autenticado y ya lleva la versión en la ida. Una ruta más sería un
   * sitio más que asegurar a cambio de nada.
   */
  m.post(
    "/autoscan/heartbeat",
    conDispositivo,
    ruta(async (req, res) => {
      const b = req.body ?? {};
      const { latido } = await import("./autoscan/devices.ts");
      await latido(req.autoscan!.deviceId, typeof b.version === "string" ? b.version : null);

      const { agentePublicado } = await import("./autoscan/version.ts");
      res.json({ ok: true, agente: agentePublicado() });
    })
  );


  return m;
}
