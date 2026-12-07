/**
 * Cliente de la API de Mobilink Cash.
 *
 * Un único sitio donde se hace `fetch`, con las cabeceras de la sesión
 * unificada (`sessionHeaders`, el mismo mecanismo que usa el resto del panel) y
 * con los errores del backend traducidos a una excepción que lleva el código.
 * Las pantallas nunca leen `response.ok` ni parsean mensajes a mano.
 */

import { sessionHeaders } from "../../sessionHeaders";
import type {
  Accesos,
  AccesoUsuario,
  Ajustes,
  AperturaCartucho,
  Bootstrap,
  Caja,
  Denominacion,
  DocumentoExterno,
  DocumentoOperacion,
  EntregaDinero,
  FormaPagoConfig,
  BancoConfig,
  CuentaBancariaConfig,
  IngresoBancario,
  PropuestaCanjeIngreso,
  PanelIngresos,
  PosicionCaja,
  PedidoCambio,
  Pendientes,
  PropuestaPedido,
  EstadoIntegracion,
  LineaDenominacion,
  Movimiento,
  Operacion,
  ResultadoArqueo,
  ResultadoCambio,
  ResumenJornada,
  SeccionConfig,
  Sesion,
  Zona,
  Centro,
  PropuestaEscaneo,
  ReglaPagoConfig,
  CampoRegla,
  PropuestaReposicion,
  DocumentoAutoScan,
  ResumenAutoScan,
  DispositivoAutoScan,
  ConceptoGasto,
  DestinoGasto,
  GranularidadGasto,
  InformeGasto,
  InformeProveedores,
  PagoDeProveedor,
  ResultadoClasificarProveedor,
  EquivalenciaErp,
  ResultadoCotejo,
  Liquidacion,
  LineaLiquidacion,
  DetalleLiquidacion,
  ReglaGastoConfig,
  Empleado,
  PropuestaVinculo,
} from "../types";

const BASE = "/api/cash";

/**
 * Error de la API con el código estable que devuelve el backend.
 *
 * Los campos se declaran y asignan a mano en vez de con propiedades de
 * parámetro porque el proyecto compila con `erasableSyntaxOnly`: solo se admite
 * sintaxis de TypeScript que se pueda borrar sin generar código.
 */
export class ErrorApiCaja extends Error {
  readonly codigo: string;
  readonly estado: number;
  readonly detalle?: unknown;

  constructor(codigo: string, message: string, estado: number, detalle?: unknown) {
    super(message);
    this.name = "ErrorApiCaja";
    this.codigo = codigo;
    this.estado = estado;
    this.detalle = detalle;
  }
}

async function pedir<T>(ruta: string, init?: RequestInit): Promise<T> {
  // Con FormData la cabecera la pone el navegador, que es quien conoce el
  // `boundary` del multipart. Ponerla a mano rompe la subida.
  const esFormulario = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const cabeceras = await sessionHeaders(
    init?.body && !esFormulario ? { "Content-Type": "application/json" } : undefined
  );

  let res: Response;
  try {
    res = await fetch(`${BASE}${ruta}`, { ...init, headers: cabeceras });
  } catch {
    // Sin red no se puede operar la caja: es mejor decirlo tal cual que dejar
    // al usuario delante de una pantalla que no reacciona.
    throw new ErrorApiCaja("SIN_CONEXION", "No hay conexión con el servidor.", 0);
  }

  const texto = await res.text();
  const datos = texto ? JSON.parse(texto) : null;

  if (!res.ok) {
    throw new ErrorApiCaja(
      datos?.code ?? "ERROR",
      datos?.error ?? `Error ${res.status}`,
      res.status,
      datos?.detalle
    );
  }
  return datos as T;
}

const json = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

// ── Arranque ───────────────────────────────────────────────────────────────

export const bootstrap = () => pedir<Bootstrap>("/bootstrap");

// ── Cola de eventos hacia MC Central ───────────────────────────────────────

export type ColaEventos = {
  resumen: { estado: string; total: number }[];
  muertos: {
    id: string;
    eventId: string;
    tipo: string;
    ocurridoEnMs: number;
    intentos: number;
    lastError: string | null;
  }[];
};

export const colaEventos = () => pedir<ColaEventos>("/events");

export const reintentarEventos = () =>
  pedir<{ reencolados: number; tratados: number }>("/events/retry", json({}));

// ── Jerarquía: zonas y talleres ────────────────────────────────────────────

/**
 * Zonas y talleres de la empresa, y hasta dónde llega el usuario.
 *
 * `ambitoCentroId` no es decorativo: con valor, esta sesión solo ve y opera las
 * cajas de ese taller, y la pantalla debe decirlo en vez de dar a entender que
 * la empresa tiene una sola caja.
 */
export const jerarquia = () =>
  pedir<{ zonas: Zona[]; centros: Centro[]; ambitoCentroId: string | null }>("/hierarchy");

export const crearZona = (nombre: string) => pedir<{ zona: Zona }>("/zones", json({ nombre }));

export const actualizarZona = (id: string, datos: { nombre?: string; activa?: boolean }) =>
  pedir<{ zona: Zona }>(`/zones/${id}`, { method: "PATCH", body: JSON.stringify(datos) });

export const asignarZonaACentro = (centroId: string, zonaId: string | null) =>
  pedir<{ ok: true }>(`/centers/${centroId}/zone`, {
    method: "PATCH",
    body: JSON.stringify({ zonaId }),
  });

// ── Configuración ──────────────────────────────────────────────────────────

/** Cajas de la empresa, incluidas las dadas de baja. */
/** Quién toca qué caja: usuarios, su taller y sus cajas. Solo admin. */
export const accesos = () => pedir<Accesos>("/access");

export const fijarAcceso = (userId: string, centroId: string | null, cajas: number[]) =>
  pedir<{ usuario: AccesoUsuario }>(`/access/users/${userId}`, {
    ...json({ centroId, cajas }),
    method: "PUT",
  });

/** Da o quita Configuración a un responsable. */
export const fijarConfiguracionUsuario = (userId: string, puede: boolean) =>
  pedir<{ usuario: AccesoUsuario }>(`/access/users/${userId}/configuration`, {
    ...json({ puede }),
    method: "PUT",
  });

export const fijarExigirAsignacion = (exigir: boolean, forzar = false) =>
  pedir<Omit<Accesos, "talleres" | "cajas" | "ambitoCentroId">>("/access/enforce", {
    ...json({ exigir, forzar }),
    method: "PUT",
  });

/** Las secciones de una caja. Lista vacía o todas = todas las de la empresa. */
export const fijarSeccionesDeCaja = (registerId: number, secciones: number[]) =>
  pedir<{ secciones: number[] }>(`/registers/${registerId}/sections`, {
    ...json({ secciones }),
    method: "PUT",
  });

export const listarCajas = () =>
  pedir<{
    cajas: (Caja & { activa: boolean; jornadas: string; jornadaAbierta: number | null })[];
  }>("/registers");

export const crearCaja = (nombre: string, centro: string, centroId?: string | null) =>
  pedir<{ caja: Caja & { activa: boolean } }>(
    "/registers",
    json({ nombre, centro, centroId: centroId ?? null })
  );


export const actualizarCaja = (
  id: number,
  datos: {
    nombre?: string;
    centro?: string;
    /** Taller al que se asigna. `null` explícito lo desasigna. */
    centroId?: string | null;
    /** Iniciales que abren el número de sus documentos: `TAR1-IB-26-001`. */
    codigo?: string;
    activa?: boolean;
    /** Fondo fijo del cajón, en céntimos. 0 = sin fondo fijo. */
    fondoObjetivoCentimos?: number;
    /** Esta caja no se cierra sin haberla cotejado con el ERP. */
    exigirCotejoErp?: boolean;
  }
) =>
  pedir<{ caja: Caja & { activa: boolean } }>(`/registers/${id}`, {
    method: "PATCH",
    body: JSON.stringify(datos),
  });

/** Catálogo completo, incluidas las denominaciones desactivadas. */
export const listarDenominaciones = () =>
  pedir<{ denominaciones: Denominacion[] }>("/denominations");

export const actualizarDenominacion = (
  id: number,
  datos: {
    activa?: boolean;
    piezasPorCartucho?: number | null;
    piezasPorBolsa?: number | null;
  }
) =>
  pedir<{ denominacion: Denominacion }>(`/denominations/${id}`, {
    method: "PATCH",
    body: JSON.stringify(datos),
  });

/** Sube la foto del billete o de la moneda y devuelve la fila ya con su URL. */
export const subirImagenDenominacion = (id: number, fichero: File) => {
  const cuerpo = new FormData();
  cuerpo.append("imagen", fichero);
  return pedir<{ denominacion: Denominacion }>(`/denominations/${id}/image`, {
    method: "POST",
    body: cuerpo,
  });
};

/** Recorta el fondo de las fotos ya subidas, sin tener que volver a subirlas. */
export const recortarImagenesDenominaciones = () =>
  pedir<{ recortadas: number; fallos: string[]; denominaciones: Denominacion[] }>(
    "/denominations/images/rebuild",
    { method: "POST" }
  );

export const quitarImagenDenominacion = (id: number) =>
  pedir<{ denominacion: Denominacion }>(`/denominations/${id}/image`, { method: "DELETE" });

/** Catálogo de formas de pago, incluidas las dadas de baja. */
export const listarFormasPago = () =>
  pedir<{ formasPago: FormaPagoConfig[] }>("/payment-methods");

export const crearFormaPago = (datos: {
  nombre: string;
  codigo?: string;
  pideReferencia?: boolean;
  enCobros?: boolean;
  enPagos?: boolean;
  orden?: number;
}) => pedir<{ forma: FormaPagoConfig }>("/payment-methods", json(datos));

export const actualizarFormaPago = (
  id: number,
  datos: {
    nombre?: string;
    activa?: boolean;
    pideReferencia?: boolean;
    enCobros?: boolean;
    enPagos?: boolean;
    orden?: number;
    /** `null` quita la imagen; omitirlo la deja como está. */
    imagenUrl?: string | null;
  }
) =>
  pedir<{ forma: FormaPagoConfig }>(`/payment-methods/${id}`, {
    method: "PATCH",
    body: JSON.stringify(datos),
  });

/** Sube la imagen del botón y devuelve la forma ya con su URL. */
export const subirImagenFormaPago = (id: number, fichero: File) => {
  const cuerpo = new FormData();
  cuerpo.append("imagen", fichero);
  return pedir<{ forma: FormaPagoConfig }>(`/payment-methods/${id}/image`, {
    method: "POST",
    body: cuerpo,
  });
};

// ── Justificantes escaneados ───────────────────────────────────────────────

export const documentosDeOperacion = (operationId: number) =>
  pedir<{ documentos: DocumentoOperacion[] }>(`/operations/${operationId}/documents`);

/**
 * Sube el PDF del escáner a una operación YA registrada.
 *
 * Va en su propia petición a propósito: si falla, el cobro sigue registrado y
 * solo queda volver a adjuntar desde el histórico.
 */
export const adjuntarDocumento = (operationId: number, fichero: File) => {
  const cuerpo = new FormData();
  cuerpo.append("documento", fichero);
  return pedir<{ documento: DocumentoOperacion }>(`/operations/${operationId}/documents`, {
    method: "POST",
    body: cuerpo,
  });
};

export const completarIngreso = (
  depositId: number,
  datos: {
    fechaIngreso?: string | null;
    referencia?: string | null;
    observaciones?: string | null;
    bankAccountId?: number | null;
  }
) =>
  // El method va DESPUÉS del spread: json() trae POST y lo pisaría.
  pedir<{ ingreso: IngresoBancario }>(`/bank-deposits/${depositId}`, {
    ...json(datos),
    method: "PATCH",
  });

export const bancosMaestro = () => pedir<{ bancos: BancoConfig[] }>(`/banks`);

export const actualizarBanco = (id: number, cambios: { nombre?: string; activo?: boolean }) =>
  // El method va DESPUÉS del spread: json() trae POST y lo pisaría.
  pedir<{ banco: BancoConfig }>(`/banks/${id}`, { ...json(cambios), method: "PATCH" });

export const subirLogoBanco = (id: number, fichero: File) => {
  const cuerpo = new FormData();
  cuerpo.append("imagen", fichero);
  return pedir<{ banco: BancoConfig }>(`/banks/${id}/logo`, { method: "POST", body: cuerpo });
};

/** Quita el logotipo subido: vuelve a salir el que trae la aplicación. */
export const quitarLogoBanco = (id: number) =>
  pedir<{ banco: BancoConfig }>(`/banks/${id}/logo`, { method: "DELETE" });

export const cuentasBancarias = () =>
  pedir<{ cuentas: CuentaBancariaConfig[] }>(`/bank-accounts`);

export const crearCuentaBancaria = (datos: {
  /** Si se omite, sale del maestro por el código de entidad del IBAN. */
  banco?: string;
  iban: string;
  alias?: string;
  porDefecto?: boolean;
}) => pedir<{ cuenta: CuentaBancariaConfig }>(`/bank-accounts`, json(datos));

export const actualizarCuentaBancaria = (
  id: number,
  cambios: {
    banco?: string;
    iban?: string;
    alias?: string;
    activa?: boolean;
    porDefecto?: boolean;
  }
) =>
  // El method va DESPUÉS del spread: json() trae POST y lo pisaría.
  pedir<{ cuenta: CuentaBancariaConfig }>(`/bank-accounts/${id}`, {
    ...json(cambios),
    method: "PATCH",
  });

export const enviarResguardoALaCentral = (depositId: number) =>
  pedir<{ destinatarios: string[]; adjuntos: string[] }>(
    `/bank-deposits/${depositId}/email`,
    { method: "POST" }
  );

export const documentosDeIngreso = (depositId: number) =>
  pedir<{ documentos: DocumentoOperacion[] }>(`/bank-deposits/${depositId}/documents`);

export const adjuntarDocumentoAIngreso = (depositId: number, fichero: File) => {
  const cuerpo = new FormData();
  cuerpo.append("documento", fichero);
  return pedir<{ documento: DocumentoOperacion }>(`/bank-deposits/${depositId}/documents`, {
    method: "POST",
    body: cuerpo,
  });
};

/** El cierre de caja de Genes de una jornada, si está adjunto. */
export const cierreErpDeJornada = (sessionId: number) =>
  pedir<{ documento: (DocumentoOperacion & { subidoPorNombre: string | null }) | null }>(
    `/sessions/${sessionId}/erp-close`
  );

/** Adjunta (o sustituye) el PDF del cierre de Genes de una jornada. */
export const adjuntarCierreErp = (sessionId: number, fichero: File) => {
  const cuerpo = new FormData();
  cuerpo.append("documento", fichero);
  return pedir<{ documento: DocumentoOperacion }>(`/sessions/${sessionId}/erp-close`, {
    method: "POST",
    body: cuerpo,
  });
};

export const anularDocumento = (id: number, motivo: string) =>
  pedir<{ documento: DocumentoOperacion }>(`/documents/${id}/void`, json({ motivo }));

/**
 * Descarga un PDF del servidor con la sesión puesta.
 *
 * No puede ser un `<a href>`: el token viaja en la cabecera `Authorization` y
 * un enlace no puede llevarla, así que el enlace directo devolvía «Falta el
 * token de sesión». Sirve para cualquier informe: el de cierre y el resguardo
 * del ingreso comparten este camino.
 */
export async function descargarPdf(ruta: string, cuerpo?: unknown): Promise<Blob> {
  const cabeceras = await sessionHeaders();

  let res: Response;
  try {
    /*
     * Con cuerpo va por POST: es un papel de algo que todavía no está guardado
     * —la hoja del cambio antes de confirmarlo— y lo que hay que pintar viaja
     * con la petición.
     */
    res = await fetch(
      `${BASE}${ruta}`,
      cuerpo === undefined
        ? { headers: cabeceras }
        : {
            method: "POST",
            headers: { ...cabeceras, "Content-Type": "application/json" },
            body: JSON.stringify(cuerpo),
          }
    );
  } catch {
    throw new ErrorApiCaja("SIN_CONEXION", "No hay conexión con el servidor.", 0);
  }

  if (!res.ok) {
    // El error sí viene en JSON, aunque la ruta prometa un PDF.
    const texto = await res.text();
    let mensaje = "No se ha podido generar el informe.";
    let codigo = "ERROR";
    try {
      const datos = JSON.parse(texto);
      mensaje = datos?.error ?? mensaje;
      codigo = datos?.code ?? codigo;
    } catch {
      /* El cuerpo no era JSON: se queda el mensaje genérico. */
    }
    throw new ErrorApiCaja(codigo, mensaje, res.status);
  }

  return res.blob();
}

// ── Ingresos bancarios ─────────────────────────────────────────────────────

export const panelIngresos = (registerId: number) =>
  pedir<PanelIngresos>(`/registers/${registerId}/bank-deposits`);

/** Apunta en qué piezas está lo que quedó sin ingresar, cuando no se sabía. */
export const desglosarRemanente = (registerId: number, piezas: LineaDenominacion[]) =>
  pedir<{ depositId: number; piezas: LineaDenominacion[] }>(
    `/registers/${registerId}/bank-deposits/remanente`,
    json({ piezas })
  );

/** Todo el efectivo de cada caja visible: el cajón y lo pendiente de ingresar. */
export const posicionGlobal = () =>
  pedir<{ cajas: PosicionCaja[]; actualizadoMs: number }>(`/posicion`);

/**
 * Qué se puede ingresar de verdad y qué canje lo mejoraría.
 *
 * El desglose sale del libro mayor, no de redondear el total: lo que va al
 * banco son los billetes que hay en el montón, y las monedas hay que cambiarlas
 * antes por billetes del cajón.
 */
export const proponerCanjeIngreso = (registerId: number, sessionIds: readonly number[]) =>
  pedir<PropuestaCanjeIngreso>(
    `/registers/${registerId}/bank-deposits/swap` +
      (sessionIds.length > 0 ? `?cierres=${sessionIds.join(",")}` : "")
  );

export const registrarCanjeIngreso = (datos: {
  registerId: number;
  sessionIds: number[];
  monedasEntregadas: LineaDenominacion[];
  billetesEntregados: LineaDenominacion[];
  billetesRecibidos: LineaDenominacion[];
}) => pedir<{ operacionId: number; numero: string }>("/bank-deposits/swap", json(datos));

/**
 * Pide autorización para cobrar una factura que ya consta cobrada.
 *
 * Las credenciales son de QUIEN AUTORIZA, no de quien tiene la sesión abierta,
 * y van solo en esta llamada: no se guardan en el estado de la pantalla ni
 * vuelven en la respuesta. Lo que vuelve es un permiso de un solo uso.
 */
export const autorizarCobroDuplicado = (datos: {
  autorizador: string;
  clave: string;
  referencia: string;
  importeCentimos: number;
  motivo?: string | null;
}) =>
  pedir<{ token: string; expiraAtMs: number; autorizadoPorNombre: string | null }>(
    "/collections/duplicate-override",
    json(datos)
  );

export const crearIngresoBancario = (datos: {
  registerId: number;
  sessionIds: number[];
  importeCentimos: number;
  fechaIngreso?: string;
  referencia?: string;
  observaciones?: string;
}) => pedir<{ ingreso: IngresoBancario }>("/bank-deposits", json(datos));

export const anularIngresoBancario = (id: number, motivo: string) =>
  pedir<{ ingreso: IngresoBancario }>(`/bank-deposits/${id}/void`, json({ motivo }));

// ── Tesorería: cambio al banco y entregas de dinero ────────────────────────

export const tesoreria = (registerId: number) =>
  pedir<{ pedidos: PedidoCambio[]; entregas: EntregaDinero[] }>(`/registers/${registerId}/treasury`);

/** Lo que está fuera de la caja: para los avisos de jornada y de cierre. */
export const pendientesTesoreria = (registerId: number) =>
  pedir<Pendientes>(`/registers/${registerId}/treasury/pending`);

export const proponerPedidoCambio = (sessionId: number, importeCentimos: number) =>
  pedir<PropuestaPedido>(`/sessions/${sessionId}/change-order/proposal?importe=${importeCentimos}`);

export const crearPedidoCambio = (datos: {
  sessionId: number;
  importeCentimos: number;
  solicitado: {
    valor: number;
    cantidad: number;
    cartuchos?: number;
    bolsas?: number;
    motivo?: string;
  }[];
  salida?: LineaDenominacion[];
  notas?: string;
}) => pedir<{ pedido: PedidoCambio }>("/change-orders", json(datos));

export const recibirPedidoCambio = (
  id: number,
  datos: {
    sessionId: number;
    recibido: { valor: number; cantidad: number; cartuchos?: number; bolsas?: number }[];
    diferenciaMotivo?: string;
  }
) => pedir<{ pedido: PedidoCambio }>(`/change-orders/${id}/receive`, json(datos));

export const cancelarPedidoCambio = (id: number, sessionId: number, motivo: string) =>
  pedir<{ pedido: PedidoCambio }>(`/change-orders/${id}/cancel`, json({ sessionId, motivo }));

export const entregarDinero = (datos: {
  sessionId: number;
  persona: string;
  motivo: string;
  importeCentimos: number;
  entregado: LineaDenominacion[];
  notas?: string;
}) => pedir<{ entrega: EntregaDinero }>("/advances", json(datos));

export const liquidarEntrega = (
  id: number,
  datos: {
    sessionId: number;
    gastoCentimos: number;
    devuelto?: LineaDenominacion[];
    proveedor?: string;
    facturaReferencia?: string;
    concepto?: string;
    diferenciaMotivo?: string;
  }
) => pedir<{ entrega: EntregaDinero }>(`/advances/${id}/settle`, json(datos));

// ── Jornada ────────────────────────────────────────────────────────────────

export const jornadaAbierta = (registerId: number) =>
  pedir<ResumenJornada | { sesion: null }>(`/registers/${registerId}/session`);

export const abrirJornada = (datos: {
  registerId: number;
  fondoManual?: LineaDenominacion[];
  /** Tubos precintados del fondo: `cantidad` son tubos, no monedas. */
  fondoCartuchos?: LineaDenominacion[];
  /** Bolsas precintadas del fondo: `cantidad` son bolsas, no monedas. */
  fondoBolsas?: LineaDenominacion[];
  motivoFondoManual?: string;
  /** Fecha contable `YYYY-MM-DD`. Omitida, hoy. Sirve para meter días pasados. */
  fecha?: string;
  /** Confirmación explícita si esa caja ya tiene una jornada ese día. */
  permitirFechaRepetida?: boolean;
  notas?: string;
}) => pedir<{ sesion: Sesion; stock: LineaDenominacion[] }>("/sessions", json(datos));

export const detalleJornada = (sessionId: number) =>
  pedir<ResumenJornada & { operaciones: Operacion[]; arqueos: unknown[] }>(`/sessions/${sessionId}`);

export const stockJornada = (sessionId: number) =>
  pedir<{
    lineas: LineaDenominacion[];
    sueltas: LineaDenominacion[];
    cartuchos: LineaDenominacion[];
    bolsas: LineaDenominacion[];
    totalCentimos: number;
    piezas: number;
  }>(`/sessions/${sessionId}/stock`);

export const movimientosJornada = (sessionId: number) =>
  pedir<{ movimientos: Movimiento[] }>(`/sessions/${sessionId}/movements`);

export const reabrirJornada = (sessionId: number, motivo: string) =>
  pedir<{ sesion: Sesion }>(`/sessions/${sessionId}/reopen`, json({ motivo }));

export const anularJornada = (sessionId: number, motivo: string) =>
  pedir<{ sesion: Sesion }>(`/sessions/${sessionId}/void`, json({ motivo }));

export const fondoHeredable = (sessionId: number) =>
  pedir<{
    candidato: {
      sesionId: number;
      fecha: string;
      totalCentimos: number;
      composicion: LineaDenominacion[];
    } | null;
  }>(`/sessions/${sessionId}/inheritable-float`);

export const traerFondoDeCierre = (sessionId: number, motivo: string) =>
  pedir<{ sesion: Sesion }>(`/sessions/${sessionId}/inherit-float`, json({ motivo }));

/**
 * Propuesta de cambio. Es una consulta: no reserva nada, y por eso la
 * confirmación vuelve a validar en el servidor con la jornada bloqueada.
 */
export const proponerCambio = (
  sessionId: number,
  importeCentimos: number,
  /** Denominaciones que no se pueden proponer: las que acaban de entrar. */
  excluirValores?: readonly number[]
) =>
  pedir<ResultadoCambio>(
    `/sessions/${sessionId}/change?importe=${importeCentimos}` +
      (excluirValores && excluirValores.length > 0 ? `&excluir=${excluirValores.join(",")}` : "")
  );

/**
 * Cambio de moneda en mostrador: entra dinero y sale el mismo importe en otras
 * piezas. En los dos sentidos — un billete por monedas, o monedas por billete.
 */
export const darCambio = (datos: {
  sessionId: number;
  importeCentimos: number;
  recibido: LineaDenominacion[];
  entregado: LineaDenominacion[];
  concepto?: string;
}) => pedir<RespuestaOperacion>("/exchange", json(datos));

/** Abre a mano cartuchos o bolsas: sus monedas pasan a sueltas. Neto cero. */
export const abrirEnvase = (
  sessionId: number,
  datos: { valor: number; formato: "cartucho" | "bolsa"; cantidad: number }
) =>
  pedir<{ operacionId: number; numero: string; valor: number; envases: number; piezas: number }>(
    `/sessions/${sessionId}/open-container`,
    json(datos)
  );

// ── Operaciones ────────────────────────────────────────────────────────────

export type RespuestaOperacion = {
  operacionId: number;
  numero: string;
  efectivoNetoCentimos: number;
  stock: LineaDenominacion[];
  totalStockCentimos: number;
  erpSyncStatus: string;
  /** Cartuchos que ha habido que abrir para poder entregar. */
  aperturas: AperturaCartucho[];
};

export const registrarCobro = (datos: {
  sessionId: number;
  importeCentimos: number;
  formasPago: { forma: string; importe: number; referencia?: string | null }[];
  efectivoRecibido?: LineaDenominacion[];
  cambioManual?: LineaDenominacion[];
  partyNombre?: string;
  concepto?: string;
  referencia?: string | null;
  documentoId?: number | null;
  externalSystem?: string | null;
  externalDocumentId?: string | null;
  externalDocumentReference?: string | null;
  /** Sección de negocio del cobro (taller, gasolinera…). */
  sectionId?: number | null;
  /** Permiso de un solo uso para cobrar una factura que ya consta cobrada. */
  autorizacionDuplicado?: string | null;
}) => pedir<RespuestaOperacion>("/collections", json(datos));

/**
 * Un abono: un cobro devuelto al cliente.
 *
 * Misma forma que un pago en lo que toca al dinero —sale, con sus piezas si
 * es en efectivo— y que un cobro en todo lo demás: sección, forma de COBRO y
 * cliente. El importe va SIEMPRE en positivo; el signo lo pone el tipo.
 */
export const registrarAbono = (datos: {
  sessionId: number;
  importeCentimos: number;
  formasPago: { forma: string; importe: number; referencia?: string | null }[];
  efectivoEntregado?: LineaDenominacion[];
  /** Vuelta del cliente al redondear: se le devuelven 60 € y pone 0,10 €. */
  efectivoRecibido?: LineaDenominacion[];
  partyNombre?: string;
  concepto?: string;
  referencia?: string | null;
  documentoId?: number | null;
  externalSystem?: string | null;
  externalDocumentId?: string | null;
  externalDocumentReference?: string | null;
  sectionId?: number | null;
  autorizacionDuplicado?: string | null;
}) => pedir<RespuestaOperacion>("/refunds", json(datos));

export const registrarPago = (datos: {
  sessionId: number;
  importeCentimos: number;
  formasPago: { forma: string; importe: number; referencia?: string | null }[];
  efectivoEntregado?: LineaDenominacion[];
  /** Vuelta que devuelve el proveedor cuando se paga con un billete de más. */
  efectivoRecibido?: LineaDenominacion[];
  partyNombre?: string;
  concepto?: string;
  referencia?: string | null;
  documentoId?: number | null;
  externalSystem?: string | null;
  externalDocumentId?: string | null;
  /*
   * En qué se ha gastado y a quién se imputa. Los dos opcionales: quien no los
   * mande registra el pago igual. Que el destino sea del tipo que pide el
   * concepto lo comprueba el servidor, no la pantalla.
   */
  expenseConceptId?: number | null;
  expenseTargetId?: number | null;
}) => pedir<RespuestaOperacion>("/payments", json(datos));

export const registrarMovimiento = (datos: {
  sessionId: number;
  tipo: "MANUAL_IN" | "MANUAL_OUT" | "CASH_DELIVERY" | "BANK_DEPOSIT" | "ADJUSTMENT";
  importeCentimos: number;
  efectivo: LineaDenominacion[];
  /** Tubos precintados que entran o salen sin abrirse. */
  cartuchos?: LineaDenominacion[];
  /** Bolsas precintadas que entran o salen sin abrirse. */
  bolsas?: LineaDenominacion[];
  concepto?: string;
  partyNombre?: string;
  referencia?: string | null;
}) => pedir<RespuestaOperacion>("/movements", json(datos));

export const anularOperacion = (operationId: number, motivo: string) =>
  pedir<{ operacionId: number; numero: string }>(`/operations/${operationId}/reverse`, json({ motivo }));

// ── Arqueo y cierre ────────────────────────────────────────────────────────

export const guardarArqueo = (
  sessionId: number,
  datos: {
    contado: LineaDenominacion[];
    cartuchos?: LineaDenominacion[];
    bolsas?: LineaDenominacion[];
    tipo?: "INTERMEDIATE" | "CLOSING";
    notas?: string;
  }
) => pedir<ResultadoArqueo>(`/sessions/${sessionId}/count`, json(datos));

export const proponerCierre = (sessionId: number, objetivoCentimos: number) =>
  pedir<{
    cambioFinal: LineaDenominacion[];
    cambioFinalCartuchos: LineaDenominacion[];
    cambioFinalBolsas: LineaDenominacion[];
    ingresoBancario: LineaDenominacion[];
    ingresoBancarioCartuchos: LineaDenominacion[];
    ingresoBancarioBolsas: LineaDenominacion[];
  }>(
    `/sessions/${sessionId}/closing-proposal?objetivo=${objetivoCentimos}`
  );

export const cerrarJornada = (
  sessionId: number,
  datos: {
    cambioFinal: LineaDenominacion[];
    cambioFinalCartuchos?: LineaDenominacion[];
    cambioFinalBolsas?: LineaDenominacion[];
    arqueoId?: number;
    notas?: string;
    /** Confirmación explícita para dejar la caja a cero teniendo fondo fijo. */
    permitirCajaVacia?: boolean;
    /**
     * La llave para cerrar sin el OK del cotejo con el ERP: el MOTIVO escrito.
     * Un booleano se manda sin pensar; una frase queda en la jornada.
     */
    motivoSinCotejo?: string;
  }
) =>
  pedir<{
    sesion: Sesion;
    cambioFinal: LineaDenominacion[];
    ingresoBancario: LineaDenominacion[];
    totalCambioCentimos: number;
    totalIngresoCentimos: number;
    diferenciaCentimos: number;
    denominacionesCuadran: boolean;
    cierreForzado: boolean;
  }>(`/sessions/${sessionId}/close`, json(datos));

/** Si esta jornada se ha cotejado con el ERP, y si ese cotejo sigue valiendo. */
export const estadoCotejoErp = (sessionId: number) =>
  pedir<{
    /** Esta caja exige el cotejo para cerrar. Lo decide el servidor. */
    exigido: boolean;
    falta: boolean;
    caducado: boolean;
    cuadra: boolean;
    cotejadoEnMs: number | null;
  }>(`/sessions/${sessionId}/erp-reconcile/estado`);

// ── Histórico y documentos ─────────────────────────────────────────────────

export const historico = (filtros: {
  desde?: string;
  hasta?: string;
  registerId?: number;
  estado?: string;
}) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(filtros)) if (v) q.set(k, String(v));
  return pedir<{ sesiones: Record<string, unknown>[] }>(`/sessions?${q}`);
};

/**
 * Justificantes de la jornada entera: el taco de facturas escaneado de una vez,
 * el resguardo del banco. No cuelgan de ninguna operación porque no son de
 * ninguna, y se admiten varios.
 */
export const documentosDeJornada = (sessionId: number) =>
  pedir<{ documentos: DocumentoOperacion[] }>(`/sessions/${sessionId}/documents`);

export const adjuntarDocumentoAJornada = (sessionId: number, fichero: File) => {
  const cuerpo = new FormData();
  cuerpo.append("documento", fichero);
  return pedir<{ documento: DocumentoOperacion }>(`/sessions/${sessionId}/documents`, {
    method: "POST",
    body: cuerpo,
  });
};

export const documentos = (tipo: "RECEIVABLE" | "PAYABLE", q = "") =>
  pedir<{ documentos: DocumentoExterno[] }>(
    `/documents?tipo=${tipo}${q ? `&q=${encodeURIComponent(q)}` : ""}`
  );

// ── Integración ERP ────────────────────────────────────────────────────────

export const estadoErp = () =>
  pedir<{
    estado: EstadoIntegracion;
    connectorKey: string | null;
    displayName: string | null;
    capacidades: string[];
    conectoresDisponibles: string[];
    documentosRecibidos: number;
    outbox: Record<string, number>;
    errores: Record<string, unknown>[];
    config: Record<string, unknown> | null;
  }>("/erp/status");

export const probarErp = () => pedir<{ ok: boolean; mensaje: string }>("/erp/test", json({}));
export const sincronizarErp = () => pedir<{ importados: number }>("/erp/sync", json({}));
export const reintentarErp = () =>
  pedir<{ reencolados: number; tratados: number }>("/erp/retry", json({}));

export const guardarConfigErp = (datos: {
  connectorKey: string;
  activo: boolean;
  centro?: string;
  permiteCobroParcial?: boolean;
}) => pedir<{ config: Record<string, unknown> }>("/erp/config", { method: "PUT", body: JSON.stringify(datos) });

// ── Ajustes del módulo ─────────────────────────────────────────────────────

export const fijarAjuste = (clave: string, valor: string | null) =>
  // El method va DESPUÉS del spread: json() trae POST y lo pisaría.
  pedir<{ ajustes: Ajustes }>("/settings", { ...json({ clave, valor }), method: "PATCH" });

/** Sube la imagen del botón «Mixto» y devuelve los ajustes ya actualizados. */
export const subirImagenMixto = (fichero: File) => {
  const cuerpo = new FormData();
  cuerpo.append("imagen", fichero);
  return pedir<{ ajustes: Ajustes }>("/settings/mixed-image", { method: "POST", body: cuerpo });
};

export const quitarImagenMixto = () =>
  pedir<{ ajustes: Ajustes }>("/settings/mixed-image", { method: "DELETE" });

// ── Secciones de negocio ───────────────────────────────────────────────────

export const listarSecciones = () => pedir<{ secciones: SeccionConfig[] }>("/sections");

export const crearSeccion = (datos: { nombre: string; orden?: number }) =>
  pedir<{ seccion: SeccionConfig }>("/sections", json(datos));

export const actualizarSeccion = (
  id: number,
  datos: {
    nombre?: string;
    activa?: boolean;
    porDefecto?: boolean;
    arqueaAparte?: boolean;
    orden?: number;
  }
) =>
  pedir<{ seccion: SeccionConfig }>(`/sections/${id}`, {
    method: "PATCH",
    body: JSON.stringify(datos),
  });

/** Reclasifica una operación: le cambia la sección. `null` la deja sin ninguna. */
export const cambiarSeccionOperacion = (operationId: number, sectionId: number | null) =>
  pedir<{ operacionId: number; sectionId: number | null; seccionNombre: string | null }>(
    `/operations/${operationId}/section`,
    { method: "PATCH", body: JSON.stringify({ sectionId }) }
  );

/**
 * Regulariza la caja contra el último arqueo: deja el teórico igual a lo
 * contado y escribe la diferencia como ajuste auditado.
 */
export const regularizarArqueo = (sessionId: number, motivo?: string) =>
  pedir<{
    operacionId: number;
    numero: string;
    diferenciaCentimos: number;
    arqueoId: number;
  }>(`/sessions/${sessionId}/regularize`, json({ motivo }));

// ── Escáner de facturas ────────────────────────────────────────────────────

/**
 * Manda la factura y devuelve lo que propone. NO cobra.
 *
 * El fichero va y vuelve en la misma petición y no se guarda en ningún sitio:
 * el original se cuelga del cobro por la vía de siempre, cuando el cobro
 * existe.
 */
export const escanearFactura = (
  fichero: File,
  sessionId?: number | null,
  /*
   * Para qué se escanea. Decide dos cosas en el servidor: qué permiso se exige
   * —cobro manual o pago manual— y contra qué se mira el duplicado, si esa
   * factura ya se cobró o si esa factura de proveedor ya se pagó.
   */
  sentido: "COBRO" | "PAGO" = "COBRO"
) => {
  const cuerpo = new FormData();
  /*
   * Los campos ANTES del fichero, y no es cosmético: `multer` solo deja en
   * `req.body` lo que llega antes del adjunto. Estaban después, así que el
   * `sessionId` no ha llegado nunca al servidor y los escaneos se guardaban
   * sin jornada. Puesto así, el rastro vuelve a atarse a su día.
   */
  if (sessionId != null) cuerpo.append("sessionId", String(sessionId));
  cuerpo.append("sentido", sentido);
  cuerpo.append("documento", fichero);
  return pedir<{ propuesta: PropuestaEscaneo }>(`/invoice-scan`, {
    method: "POST",
    body: cuerpo,
  });
};

/**
 * Qué hizo la persona con lo que se le propuso.
 *
 * Se llama después de confirmar el cobro y solo sirve para medir. Nunca debe
 * tumbar nada: quien la llama la ignora si falla.
 */
export const anotarResultadoEscaneo = (
  scanId: number,
  datos: { operationId: number; formaPagoFinal: string; camposCorregidos: string[] }
) => pedir<{ ok: true }>(`/invoice-scan/${scanId}/resultado`, json(datos));

// ── Reglas del escáner ─────────────────────────────────────────────────────

export const reglasPago = () => pedir<{ reglas: ReglaPagoConfig[] }>(`/payment-rules`);

export const crearReglaPago = (datos: {
  campo: CampoRegla;
  patron: string;
  formaPago: string;
  confianza?: number;
  autoSeleccionar?: boolean;
  prioridad?: number;
  notas?: string;
}) => pedir<{ regla: ReglaPagoConfig }>(`/payment-rules`, json(datos));

export const actualizarReglaPago = (
  id: number,
  cambios: {
    formaPago?: string;
    confianza?: number;
    autoSeleccionar?: boolean;
    prioridad?: number;
    activa?: boolean;
    notas?: string;
  }
) =>
  // El method va DESPUÉS del spread: json() trae POST y lo pisaría.
  pedir<{ regla: ReglaPagoConfig }>(`/payment-rules/${id}`, { ...json(cambios), method: "PATCH" });

export const borrarReglaPago = (id: number) =>
  pedir<{ ok: true }>(`/payment-rules/${id}`, { method: "DELETE" });

/** Cambio a un cliente con piezas de lo pendiente de ingresar. El cajón no se mueve. */
export const cambioClienteIngreso = (datos: {
  registerId: number;
  sessionIds: number[];
  recibido: LineaDenominacion[];
  entregado: LineaDenominacion[];
}) => pedir<{ swapId: number; valorCentimos: number }>("/bank-deposits/customer-change", json(datos));

export const deshacerCanjeIngreso = (swapId: number) =>
  pedir<{ operacionId: number | null; numero: string | null; valorCentimos: number }>(
    `/bank-deposits/swap/${swapId}/undo`,
    { method: "POST" }
  );

// ── Conceptos de gasto ─────────────────────────────────────────────────────

/**
 * El catálogo entero de una vez: conceptos y destinos.
 *
 * Los dos juntos y no en dos peticiones porque la pantalla de Pagos necesita
 * los dos para pintar el segundo desplegable en cuanto se elige el primero, y
 * pedirlos por separado añadiría una espera justo en mitad de un gesto.
 */
export const conceptosDeGasto = () =>
  pedir<{ conceptos: ConceptoGasto[]; destinos: DestinoGasto[] }>("/expense-concepts");

export const crearConceptoGasto = (datos: {
  nombre: string;
  tipoDestino?: "NINGUNO" | "PERSONA" | "CENTRO_COSTE";
}) => pedir<{ concepto: ConceptoGasto }>("/expense-concepts", json(datos));

export const actualizarConceptoGasto = (
  id: number,
  datos: { nombre?: string; tipoDestino?: "NINGUNO" | "PERSONA" | "CENTRO_COSTE"; activo?: boolean }
) => pedir<{ concepto: ConceptoGasto }>(`/expense-concepts/${id}`, { method: "PATCH", body: JSON.stringify(datos) });

export const crearDestinoGasto = (datos: { nombre: string; tipo: "PERSONA" | "CENTRO_COSTE" }) =>
  pedir<{ destino: DestinoGasto }>("/expense-targets", json(datos));

export const actualizarDestinoGasto = (id: number, datos: { nombre?: string; activo?: boolean }) =>
  pedir<{ destino: DestinoGasto }>(`/expense-targets/${id}`, { method: "PATCH", body: JSON.stringify(datos) });

/** Solo si no se ha usado nunca: con historia, se desactiva. */
export const borrarDestinoGasto = (id: number) =>
  pedir<{ ok: true }>(`/expense-targets/${id}`, { method: "DELETE" });

/**
 * El informe de gasto.
 *
 * `centro` vacío pide el **consolidado de la empresa**; con un id, el de ese
 * taller. A un usuario con el ámbito limitado a un taller el servidor le impone
 * el suyo pase lo que pase: pedir el consolidado no puede ser la forma de ver
 * el gasto de los centros que no le tocan.
 *
 * `conceptoId` es el modo detalle: con él, el desglose por destino pasa a ser
 * «gasto en dietas por operario», que es la pregunta útil. Sin él, la lista de
 * destinos mezclaría personas y centros de coste.
 */
export const estadisticasDeGasto = (p: {
  desde: string;
  hasta: string;
  granularidad: GranularidadGasto;
  centro?: string | null;
  conceptoId?: number | null;
  comparar?: boolean;
}) => {
  const q = new URLSearchParams({
    desde: p.desde,
    hasta: p.hasta,
    granularidad: p.granularidad,
  });
  if (p.centro) q.set("centro", p.centro);
  if (p.conceptoId != null) q.set("conceptoId", String(p.conceptoId));
  if (p.comparar) q.set("comparar", "1");
  return pedir<InformeGasto>(`/expense-stats?${q.toString()}`);
};

type FiltroProveedores = {
  desde: string;
  hasta: string;
  centro?: string | null;
  conceptoId?: number | null;
};

function consultaDeProveedores(p: FiltroProveedores): URLSearchParams {
  const q = new URLSearchParams({ desde: p.desde, hasta: p.hasta });
  if (p.centro) q.set("centro", p.centro);
  if (p.conceptoId != null) q.set("conceptoId", String(p.conceptoId));
  return q;
}

export const gastoPorProveedor = (p: FiltroProveedores) =>
  pedir<InformeProveedores>(`/expense-stats/suppliers?${consultaDeProveedores(p).toString()}`);

/** `clave` `null` = los pagos sin proveedor. */
export const pagosDeProveedor = (p: FiltroProveedores, clave: string | null) => {
  const q = consultaDeProveedores(p);
  if (clave) q.set("clave", clave);
  return pedir<{ pagos: PagoDeProveedor[] }>(`/expense-stats/suppliers/payments?${q.toString()}`);
};

/** Un gasto, desde el detalle. `lineaId` = el ticket, si el pago es de una liquidación. */
export const clasificarGasto = (operacionId: number, datos: { lineaId: number | null; conceptoId: number }) =>
  pedir<{ destinoQuitado: boolean }>(`/operations/${operacionId}/expense-concept`, {
    ...json(datos),
    method: "PATCH",
  });

/** «Clasificar como…»: lo sin clasificar de un proveedor en el periodo consultado. */
export const clasificarProveedor = (
  p: FiltroProveedores,
  datos: { clave: string; conceptoId: number; recordar: boolean }
) =>
  pedir<ResultadoClasificarProveedor>(
    `/expense-stats/suppliers/classify?${consultaDeProveedores(p).toString()}`,
    json(datos)
  );

// ── AutoScan ───────────────────────────────────────────────────────────────

export const resumenAutoScan = () => pedir<ResumenAutoScan>("/autoscan/inbox/summary");

export const bandejaAutoScan = () =>
  pedir<{ documentos: DocumentoAutoScan[]; resumen: ResumenAutoScan }>("/autoscan/inbox");

/**
 * El documento con SU análisis, el que ya se hizo cuando llegó.
 *
 * Abrirlo NO vuelve a llamar a la IA: cuesta dinero, tarda, y podría dar un
 * resultado distinto del que ya está auditado.
 */
export const documentoAutoScan = (id: number, sentido: "COBRO" | "PAGO" = "COBRO") =>
  pedir<{ documento: DocumentoAutoScan; propuesta: PropuestaEscaneo | null }>(
    `/autoscan/inbox/${id}?sentido=${sentido}`
  );

export const descartarAutoScan = (id: number, motivo?: string) =>
  pedir<{ documento: DocumentoAutoScan }>(`/autoscan/inbox/${id}/discard`, json({ motivo }));

export const reintentarAutoScan = (id: number) =>
  pedir<{ documento: DocumentoAutoScan }>(`/autoscan/inbox/${id}/retry`, { method: "POST" });

/** Cuelga el documento del cobro ya registrado. Es lo que lo pasa a USADO. */
export const promoverAutoScan = (id: number, operationId: number) =>
  pedir<{ documentoId: number; inboxId: number; operationId: number }>(
    `/autoscan/inbox/${id}/promote`,
    json({ operationId })
  );

export const dispositivosAutoScan = () =>
  pedir<{ dispositivos: DispositivoAutoScan[] }>("/autoscan/devices");

export const crearDispositivoAutoScan = (datos: { nombre: string; centroId?: string }) =>
  pedir<{ codigo: string; expiraAtMs: number }>("/autoscan/devices", json(datos));

export const revocarDispositivoAutoScan = (id: number) =>
  pedir<{ dispositivo: DispositivoAutoScan }>(`/autoscan/devices/${id}/revoke`, {
    method: "POST",
  });

// ── Reposición del fondo desde el dinero pendiente de ingresar ─────────────

export const proponerReposicionFondo = (registerId: number, sessionIds: number[]) =>
  pedir<PropuestaReposicion>(
    `/registers/${registerId}/bank-deposits/float-topup?cierres=${sessionIds.join(",")}`
  );

export const reponerFondo = (datos: {
  registerId: number;
  sessionIds: number[];
  sacar: LineaDenominacion[];
  devolver: LineaDenominacion[];
}) =>
  pedir<{ operacionId: number; numero: string; importeCentimos: number }>(
    `/bank-deposits/float-topup`,
    json(datos)
  );

// ── Cotejo con el ERP ──────────────────────────────────────────────────────

export const equivalenciasErp = () =>
  pedir<{ equivalencias: EquivalenciaErp[] }>(`/erp-payment-map`);

export const guardarEquivalenciaErp = (datos: { etiquetaErp: string; formaPago: string }) =>
  pedir<{ equivalencia: EquivalenciaErp }>(`/erp-payment-map`, {
    ...json(datos),
    method: "PUT",
  });

export const borrarEquivalenciaErp = (id: number) =>
  pedir<{ ok: true }>(`/erp-payment-map/${id}`, { method: "DELETE" });

/**
 * Manda la captura y devuelve el cotejo.
 *
 * La imagen viaja como data-URI y no se guarda en ningún sitio: el servidor la
 * lee y la tira. Lleva nombres de clientes y números de factura.
 */
export const cotejarConErp = (sessionId: number, imagen: string) =>
  pedir<ResultadoCotejo>(`/sessions/${sessionId}/erp-reconcile`, json({ imagen }));

// ── Reglas de sección: qué papel es del taller y cuál de la gasolinera ──────

export type ReglaSeccionConfig = {
  id: number;
  campo: "CIF_EMISOR" | "NOMBRE_EMISOR" | "SERIE" | "CONCEPTO";
  patron: string;
  sectionId: number;
  seccionNombre: string;
  /** La sección existe Y está activa. Si no, la regla no propone nada. */
  seccionVigente: boolean;
  confianza: number;
  autoSeleccionar: boolean;
  prioridad: number;
  activa: boolean;
  notas: string;
};

export const reglasSeccion = () => pedir<{ reglas: ReglaSeccionConfig[] }>("/section-rules");

export const guardarReglaSeccion = (datos: {
  campo: string;
  patron: string;
  sectionId: number;
  autoSeleccionar?: boolean;
}) =>
  pedir<{ regla: ReglaSeccionConfig }>("/section-rules", { ...json(datos), method: "PUT" });

export const borrarReglaSeccion = (id: number) =>
  pedir<void>(`/section-rules/${id}`, { method: "DELETE" });

// ── Liquidaciones de gastos de trabajadores ────────────────────────────────

export const liquidaciones = (filtros: { estado?: string; expenseTargetId?: number } = {}) => {
  const q = new URLSearchParams();
  if (filtros.estado) q.set("estado", filtros.estado);
  if (filtros.expenseTargetId) q.set("expenseTargetId", String(filtros.expenseTargetId));
  const qs = q.toString();
  return pedir<{ liquidaciones: Liquidacion[] }>(`/expense-claims${qs ? `?${qs}` : ""}`);
};

export const crearLiquidacion = (datos: { expenseTargetId?: number; employeeId?: string; notas?: string }) =>
  pedir<{ liquidacion: Liquidacion }>("/expense-claims", json(datos));

export const liquidacion = (id: number) => pedir<DetalleLiquidacion>(`/expense-claims/${id}`);

/**
 * Sube los tickets de UNO en uno, como el taco de Informes: si el tercero
 * falla, los dos primeros ya están y no hay que volver a escanearlos.
 */
export const subirTicket = (id: number, fichero: File) => {
  const cuerpo = new FormData();
  cuerpo.append("documentos", fichero);
  return pedir<{ lineas: LineaLiquidacion[] }>(`/expense-claims/${id}/lines`, { method: "POST", body: cuerpo });
};

export type CambiosLineaLiquidacion = Partial<{
  fecha: string | null;
  emisorNombre: string;
  emisorNif: string | null;
  numeroDocumento: string | null;
  concepto: string;
  baseCentimos: number | null;
  ivaCentimos: number | null;
  importeCentimos: number;
  moneda: string;
  expenseConceptId: number | null;
  expenseTargetId: number | null;
  revisada: boolean;
}>;

export const editarLineaLiquidacion = (id: number, lineId: number, cambios: CambiosLineaLiquidacion) =>
  pedir<{ linea: LineaLiquidacion }>(`/expense-claims/${id}/lines/${lineId}`, {
    method: "PATCH",
    body: JSON.stringify(cambios),
  });

export const excluirLineaLiquidacion = (id: number, lineId: number, motivo: string) =>
  pedir<{ linea: LineaLiquidacion }>(`/expense-claims/${id}/lines/${lineId}/exclude`, json({ motivo }));

export const incluirLineaLiquidacion = (id: number, lineId: number) =>
  pedir<{ linea: LineaLiquidacion }>(`/expense-claims/${id}/lines/${lineId}/include`, json({}));

export const resolverDuplicadoLiquidacion = (
  id: number,
  dupId: number,
  datos: { resolucion: "ACEPTADA" | "EXCLUIDA"; motivo: string }
) => pedir<{ linea: LineaLiquidacion }>(`/expense-claims/${id}/duplicates/${dupId}/resolve`, json(datos));

export const presentarLiquidacion = (id: number) =>
  pedir<{ liquidacion: Liquidacion }>(`/expense-claims/${id}/present`, json({}));

export const aprobarLiquidacion = (id: number) =>
  pedir<{ liquidacion: Liquidacion }>(`/expense-claims/${id}/approve`, json({}));

export const rechazarLiquidacion = (id: number, motivo: string) =>
  pedir<{ liquidacion: Liquidacion }>(`/expense-claims/${id}/reject`, json({ motivo }));

export const reabrirLiquidacion = (id: number) =>
  pedir<{ liquidacion: Liquidacion }>(`/expense-claims/${id}/reopen`, json({}));

export const anularLiquidacion = (id: number, motivo: string) =>
  pedir<{ liquidacion: Liquidacion }>(`/expense-claims/${id}/void`, json({ motivo }));

/**
 * Paga una liquidación aprobada. La clave de idempotencia la genera quien
 * abre la ventana de pago y se REPITE si hay que reintentar: si la respuesta
 * se perdió por el camino, el servidor devuelve el pago que ya existe en vez
 * de sacar el dinero otra vez.
 */
export const pagarLiquidacion = (
  id: number,
  datos: {
    sessionId: number;
    importeCentimos: number;
    formasPago: { forma: string; importe: number; referencia?: string | null }[];
    efectivoEntregado: LineaDenominacion[];
    efectivoRecibido: LineaDenominacion[];
  },
  idempotencyKey: string
) =>
  pedir<{ liquidacion: Liquidacion; pago: { operacionId: number; numero: string }; repetido: boolean }>(
    `/expense-claims/${id}/pay`,
    // En el cuerpo, como el resto del módulo: `pedir` pone sus propias
    // cabeceras de sesión. El servidor acepta la clave por los dos sitios.
    json({ ...datos, idempotencyKey })
  );

export const reintentarLecturaTicket = (id: number, lineId: number) =>
  pedir<{ ok: true }>(`/expense-claims/${id}/lines/${lineId}/retry`, json({}));

/** Las reglas de concepto, y si la lectura automática está disponible. */
export const reglasGasto = () =>
  pedir<{ reglas: ReglaGastoConfig[]; lecturaDisponible: boolean }>("/expense-rules");

export const guardarReglaGasto = (datos: { campo: string; patron: string; conceptoId: number }) =>
  pedir<{ regla: ReglaGastoConfig }>("/expense-rules", { ...json(datos), method: "PUT" });

/** Vuelve a pasar las reglas de concepto por los tickets ya leídos de una liquidación. */
export const aplicarReglasDeConcepto = (claimId: number) =>
  pedir<{ propuestas: number; rellenadas: number }>(`/expense-claims/${claimId}/apply-rules`, { method: "POST" });

export const borrarReglaGasto = (id: number) =>
  pedir<{ ok: true }>(`/expense-rules/${id}`, { method: "DELETE" });

/** Las fichas de empleado activas. `disponible` = false si la instalación no las tiene. */
export const empleados = () => pedir<{ disponible: boolean; empleados: Empleado[] }>("/employees");

export const propuestasVinculo = () =>
  pedir<{ disponible: boolean; propuestas: PropuestaVinculo[] }>("/expense-targets/employee-links");

/** Ata una persona de Cash a su ficha de empleado; `null` la desata. */
export const vincularPersona = (destinoId: number, employeeId: string | null) =>
  pedir<{ destinoId: number; employeeId: string | null; liquidacionesActualizadas: number }>(
    `/expense-targets/${destinoId}/employee`,
    { ...json({ employeeId }), method: "PUT" }
  );
