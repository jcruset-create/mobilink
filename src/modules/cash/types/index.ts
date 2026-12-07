/**
 * Tipos de Mobilink Cash en el navegador.
 *
 * Espejo de lo que devuelve `/api/cash/*`. Igual que en el servidor, **el
 * dinero son céntimos enteros**: la interfaz nunca calcula con euros en coma
 * flotante, solo formatea al pintar.
 */

export type TipoDenominacion = "BILLETE" | "MONEDA";

export type Denominacion = {
  id: number;
  valor: number;
  tipo: TipoDenominacion;
  etiqueta: string;
  piezasPorCartucho: number | null;
  /** Monedas a granel que trae una bolsa del banco; null = sin bolsa. */
  piezasPorBolsa: number | null;
  /** Foto del billete o de la moneda; null = solo la etiqueta. */
  imagenUrl: string | null;
  activa: boolean;
  orden: number;
};

export type LineaDenominacion = { valor: number; cantidad: number };

export type Caja = {
  id: number;
  centro: string;
  /**
   * El taller al que pertenece, ya como vínculo y no como texto.
   *
   * `null` es «sin asignar»: la caja funciona igual, pero no se puede agrupar
   * por taller. La pantalla de configuración lo avisa.
   */
  centroId: string | null;
  nombre: string;
  /** Iniciales que abren el número de sus documentos: `TAR1-IB-26-001`. */
  codigo: string;
  /** Las secciones que tiene la caja. Vacío o ausente = todas las de la empresa. */
  secciones?: number[];
  /**
   * Fondo fijo del cajón: lo que esta caja tiene que tener SIEMPRE al empezar
   * el día. 0 = sin fondo fijo, y entonces el cierre lo pregunta.
   */
  fondoObjetivoCentimos: number;
  /** Esta caja no se cierra sin haberla cotejado con el ERP. Apagado por defecto. */
  exigirCotejoErp: boolean;
};

export type EstadoSesion =
  | "DRAFT"
  | "OPEN"
  | "PENDING_CLOSE"
  | "CLOSED"
  | "REOPENED"
  | "CANCELLED";

export type Sesion = {
  id: number;
  empresaId: string;
  registerId: number;
  fecha: string;
  estado: EstadoSesion;
  abiertaPor: string | null;
  abiertaAtMs: number | null;
  cerradaPor: string | null;
  cerradaAtMs: number | null;
  fondoInicialCentimos: number;
  fondoInicialHeredado: boolean;
  sesionAnteriorId: number | null;
  contadoCentimos: number | null;
  diferenciaCentimos: number | null;
  denominacionesCuadran: boolean | null;
  cambioFinalCentimos: number | null;
  ingresoBancarioCentimos: number | null;
  notas: string | null;
};

export type TipoOperacion =
  | "COLLECTION"
  /** Abono a un cliente: un cobro devuelto. Sale dinero, resta de los cobros. */
  | "REFUND"
  | "PAYMENT"
  | "MANUAL_IN"
  | "MANUAL_OUT"
  | "CASH_DELIVERY"
  | "BANK_DEPOSIT"
  | "ADJUSTMENT"
  | "OPENING_FLOAT"
  | "CLOSING_FLOAT";

export type OrigenOperacion = "MANUAL" | "ERP" | "API" | "IMPORT" | "POS" | "OTHER";

export type FormaPago =
  | "CASH"
  | "BBVA_CARD"
  | "CAIXABANK_CARD"
  | "AMEX"
  | "BANK_TRANSFER"
  | "BIZUM"
  | "OTHER";

export type EstadoSyncErp =
  | "NOT_APPLICABLE"
  | "PENDING"
  | "SYNCING"
  | "SYNCED"
  | "ERROR"
  | "RETRY_PENDING"
  | "CANCELLED";

export type Operacion = {
  id: number;
  numero: string;
  tipo: TipoOperacion;
  origen: OrigenOperacion;
  importeCentimos: number;
  efectivoNetoCentimos: number;
  estado: string;
  erpSyncStatus: EstadoSyncErp;
  partyNombre: string;
  concepto: string;
  referencia: string | null;
  externalSystem: string | null;
  externalDocumentId: string | null;
  externalDocumentReference: string | null;
  createdAtMs: number;
  /**
   * Con qué se cobró o se pagó. Un cobro mixto trae varias líneas; la suma de
   * sus importes es el importe de la operación.
   */
  formas: { forma: string; importe: number; referencia: string | null }[];
  sectionId: number | null;
  seccionNombre: string | null;
};

export type Movimiento = {
  id: number;
  operationId: number | null;
  valor: number;
  cantidad: number;
  direccion: "IN" | "OUT";
  motivo: string;
  importe: number;
  createdAtMs: number;
};

/** Envases que hay que abrir para poder entregar una combinación. */
export type AperturaCartucho = {
  valor: number;
  cartuchos: number;
  /** Bolsas abiertas; se rompe el envase más pequeño primero. */
  bolsas?: number;
  /** Monedas que salen del envase al abrirlo. */
  piezas: number;
};

export type ResumenJornada = {
  sesion: Sesion;
  /** Piezas totales por valor, tubos incluidos. */
  stock: LineaDenominacion[];
  /** De esas piezas, cuántas están sueltas. */
  stockSueltas: LineaDenominacion[];
  /** Tubos precintados por valor de la moneda. */
  stockCartuchos: LineaDenominacion[];
  /** Bolsas precintadas por valor de la moneda. */
  stockBolsas: LineaDenominacion[];
  totalStockCentimos: number;
  piezas: number;
  porFormaPago: { forma: string; importeCentimos: number }[];
  cobros: { erpCentimos: number; manualCentimos: number; totalCentimos: number };
  /** Cobros devueltos. Aparte, para poder enseñar «cobros X · abonos −Y». */
  abonos: { erpCentimos: number; manualCentimos: number; totalCentimos: number };
  pagos: { erpCentimos: number; manualCentimos: number; totalCentimos: number };
  salidasCentimos: number;
  entregasCentimos: number;
  operaciones: number;
  pendientesErp: number;
  /** Lo repuesto hoy al cajón desde lo pendiente de ingresar. El cierre lo deja como cambio. */
  fondoRepuestoCentimos?: number;
  /** Lo que hay que anular antes de poder anular la jornada (sin el fondo de apertura). */
  bloqueanAnulacion?: { id: number; numero: string; tipo: TipoOperacion; concepto: string | null }[];
  /** El arqueo más reciente. El cierre reparte esto, no el teórico. */
  ultimoArqueo: {
    id: number;
    sueltas: LineaDenominacion[];
    cartuchos: LineaDenominacion[];
    bolsas: LineaDenominacion[];
    totalCentimos: number;
    diferenciaCentimos: number;
    creadoAtMs: number;
  } | null;
  /** Reparto por sección. Informativo: el cajón y su arqueo son uno solo. */
  porSeccion: {
    sectionId: number | null;
    nombre: string;
    cobrosCentimos: number;
    pagosCentimos: number;
    efectivoNetoCentimos: number;
    operaciones: number;
  }[];
};

export type ResultadoCambio =
  | {
      ok: true;
      lineas: LineaDenominacion[];
      piezas: number;
      /** Vacío cuando ha bastado con las monedas sueltas. */
      aperturas: AperturaCartucho[];
    }
  | { ok: false; motivo: string; mensaje: string };

export type DiferenciaDenominacion = {
  valor: number;
  teorico: number;
  contado: number;
  diferencia: number;
  importeDiferencia: number;
};

export type ResultadoArqueo = {
  arqueoId: number;
  totalTeorico: number;
  totalContado: number;
  diferencia: number;
  estado: "CUADRADA" | "SOBRANTE" | "FALTANTE";
  cuadraImporte: boolean;
  cuadranDenominaciones: boolean;
  piezasTeoricas: number;
  piezasContadas: number;
  lineas: DiferenciaDenominacion[];
  descuadres: DiferenciaDenominacion[];
};

export type DocumentoExterno = {
  id: number;
  external_system: string;
  external_id: string;
  external_reference: string | null;
  tipo: string;
  party_nombre: string;
  numero: string;
  fecha: string | null;
  vencimiento: string | null;
  total_centimos: string | number;
  pendiente_centimos: string | number;
  estado: string;
  metadata: Record<string, unknown> | null;
};

export type EstadoIntegracion = "NO_CONFIGURADA" | "CONECTADA" | "ERROR" | "DESACTIVADA";

export type FormaPagoConfig = {
  id: number;
  /** Lo que se guarda en cada cobro. No cambia nunca. */
  codigo: string;
  nombre: string;
  /** Imagen del botón. Si no hay, el botón sale con el nombre. */
  imagenUrl: string | null;
  /** La única que mueve el cajón físico. Solo el efectivo. */
  afectaEfectivo: boolean;
  pideReferencia: boolean;
  activa: boolean;
  /** Sale como botón al cobrar. */
  enCobros: boolean;
  /** Sale como botón al pagar. */
  enPagos: boolean;
  orden: number;
  usos: number;
};

/** Justificante escaneado colgado de un cobro o un pago. */
export type DocumentoOperacion = {
  id: number;
  /** null = documento de la jornada entera, no de una operación suelta. */
  operationId: number | null;
  sessionId: number;
  nombre: string;
  mime: string;
  tamanoBytes: number;
  anulado: boolean;
  anuladoMotivo: string | null;
  subidoAtMs: number;
  /** Enlace temporal: caduca, así que no vale guardarlo en ningún sitio. */
  url: string | null;
  /** `CIERRE_ERP` = el cierre de caja de Genes del día; null = un justificante. */
  clase?: string | null;
};

// ── Conceptos de gasto ─────────────────────────────────────────────────────

/**
 * Qué segundo desplegable pide un concepto.
 *
 * No es decoración: es lo que hace que al elegir «Dietas» salgan los operarios
 * y al elegir «Ferretería» salgan los centros de coste. El servidor comprueba
 * que la pareja encaja, así que esto solo decide qué se ENSEÑA.
 */
export type TipoDestinoGasto = "NINGUNO" | "PERSONA" | "CENTRO_COSTE";

export type ConceptoGasto = {
  id: number;
  codigo: string;
  nombre: string;
  tipoDestino: TipoDestinoGasto;
  activo: boolean;
  orden: number;
  /** Cuántos pagos lo usan. Es lo que impide cambiarlo sin enterarse. */
  usos: number;
};

export type DestinoGasto = {
  id: number;
  tipo: "PERSONA" | "CENTRO_COSTE";
  codigo: string;
  nombre: string;
  activo: boolean;
  orden: number;
  usos: number;
};

/**
 * El informe de gasto, tal cual lo devuelve `/expense-stats`.
 *
 * Los importes son céntimos enteros de punta a punta. Aquí no se divide entre
 * 100 para guardarlo en el estado: se divide al pintarlo, con `euros()`.
 */

export type GranularidadGasto = "dia" | "mes" | "anio";

export type LineaConceptoGasto = {
  /** `null` es la línea de los pagos SIN clasificar. Se enseña, no se esconde. */
  conceptoId: number | null;
  codigo: string | null;
  nombre: string;
  importeCentimos: number;
  operaciones: number;
};

export type LineaDestinoGasto = {
  destinoId: number | null;
  nombre: string;
  importeCentimos: number;
  operaciones: number;
};

export type PuntoGasto = {
  /** `2026-09-07`, `2026-09` o `2026`, según la granularidad pedida. */
  periodo: string;
  importeCentimos: number;
  operaciones: number;
};

export type InformeGasto = {
  desde: string;
  hasta: string;
  granularidad: GranularidadGasto;
  centroId: string | null;
  totalCentimos: number;
  operaciones: number;
  sinClasificarCentimos: number;
  conceptos: LineaConceptoGasto[];
  destinos: LineaDestinoGasto[];
  serie: PuntoGasto[];
  comparacion: {
    desde: string;
    hasta: string;
    totalCentimos: number;
    operaciones: number;
    diferenciaCentimos: number;
    /** `null` si el tramo anterior fue cero: eso no es «+100 %». */
    variacion: number | null;
  } | null;
};

/** Cómo se ha reconocido al proveedor de un gasto. Ver `server/cash/expensestats.ts`. */
export type ViaProveedor = "ERP" | "NIF" | "NOMBRE";

export type LineaProveedorGasto = {
  /** `null` = los pagos sin proveedor reconocible. */
  clave: string | null;
  nombre: string;
  via: ViaProveedor | null;
  identificador: string | null;
  importeCentimos: number;
  operaciones: number;
  conceptoPrincipal: string | null;
  /** Cuántos de sus gastos están sin clasificar: lo que «Clasificar como…» rellenaría. */
  pendientesDeClasificar: number;
};

export type InformeProveedores = {
  desde: string;
  hasta: string;
  centroId: string | null;
  conceptoId: number | null;
  totalCentimos: number;
  operaciones: number;
  sinProveedorCentimos: number;
  proveedores: LineaProveedorGasto[];
};

export type PagoDeProveedor = {
  operacionId: number;
  /** El ticket, si sale de una liquidación: se clasifica ticket a ticket. */
  lineaId: number | null;
  conceptoId: number | null;
  numero: string;
  fecha: string;
  caja: string;
  documento: string | null;
  concepto: string | null;
  destino: string | null;
  importeCentimos: number;
};

export type ResultadoClasificarProveedor = {
  clasificados: number;
  destinosQuitados: number;
  regla: { campo: string; patron: string } | null;
  /** Por qué no se ha guardado la regla aunque se pidiera. */
  reglaOmitida: string | null;
};

// ── AutoScan ───────────────────────────────────────────────────────────────

export type EstadoAutoScan =
  | "PENDIENTE"
  | "ANALIZANDO"
  | "LISTO"
  | "USADO"
  | "FALLIDO"
  | "DESCARTADO";

/** Una factura que ha dejado un escáner y todavía no es de ningún cobro. */
export type DocumentoAutoScan = {
  id: number;
  centroId: string;
  deviceId: number;
  deviceNombre: string | null;
  nombreOriginal: string;
  mime: string;
  tamanoBytes: number;
  estado: EstadoAutoScan;
  error: string | null;
  scanId: number | null;
  operationId: number | null;
  recibidoAtMs: number;
  /** Más de 30 días esperando. Derivado, no es un estado. */
  esAntiguo: boolean;
};

export type ResumenAutoScan = {
  /** false = el centro no tiene escáneres: la pantalla no enseña el bloque. */
  hayDispositivos: boolean;
  /** PENDIENTE + ANALIZANDO + LISTO + FALLIDO. Lo dice el servidor. */
  pendientes: number;
  listos: number;
  analizando: number;
  fallidos: number;
  antiguos: number;
};

export type DispositivoAutoScan = {
  id: number;
  centroId: string;
  nombre: string;
  version: string | null;
  ultimoVistoAtMs: number | null;
  revocadoAtMs: number | null;
  /** Derivado del último latido, no guardado. */
  conectado: boolean;
};

// ── Ingresos bancarios ─────────────────────────────────────────────────────

/** Cierre de jornada cuyo importe "para el banco" aún no se ha ingresado. */
export type CierrePendiente = {
  sessionId: number;
  fecha: string;
  importeCentimos: number;
  cerradaPor: string | null;
  cerradaPorNombre: string | null;
  dias: number;
};

export type IngresoBancario = {
  id: number;
  numero: string;
  estado: "CONFIRMADO" | "ANULADO";
  registerId: number;
  fechaIngreso: string | null;
  referencia: string | null;
  /** Cuenta a la que fue el dinero. null en los anteriores al catálogo. */
  bankAccountId: number | null;
  banco: string | null;
  iban: string | null;
  observaciones: string | null;
  remanenteAnteriorCentimos: number;
  totalCierresCentimos: number;
  /** Lo que se sacó del montón para reponer el fondo del cajón. */
  repuestoCentimos: number;
  importeCentimos: number;
  remanenteNuevoCentimos: number;
  cierres: { sessionId: number; fecha: string; importeCentimos: number }[];
  creadoPor: string | null;
  creadoAtMs: number;
  anuladoAtMs: number | null;
  anuladoMotivo: string | null;
  /** Solo el último confirmado se puede anular: el remanente es una cadena. */
  esUltimo: boolean;
};

/** Canje de monedas del montón pendiente por billetes del cajón. */
export type CanjeIngreso = {
  monedasEntregadas: LineaDenominacion[];
  billetesEntregados: LineaDenominacion[];
  billetesRecibidos: LineaDenominacion[];
  /** Lo que sube el ingreso: el valor de las monedas convertidas. */
  valorMonedasCentimos: number;
  valorCanjeCentimos: number;
};

export type PropuestaCanjeIngreso = {
  pendiente: {
    billetes: LineaDenominacion[];
    monedas: LineaDenominacion[];
    /** Piezas que se sacaron de la bolsa y que, según los cierres, no estaban. */
    faltan?: LineaDenominacion[];
  };
  /** Lo que se puede ingresar hoy: solo los billetes del montón. */
  ingresableCentimos: number;
  /** Lo que se quedaría en tienda si no se canjea nada. */
  enMonedasCentimos: number;
  /** Lo que quedó sin ingresar en ingresos anteriores: está en la bolsa, sin desglose. */
  remanenteCentimos?: number;
  canje: CanjeIngreso | null;
  sinJornadaAbierta: boolean;
};

/**
 * Reposición de fondo que aún no ha entrado en ningún ingreso.
 *
 * Va en la misma lista que los cierres, restando: ese dinero salió de la bolsa
 * y está otra vez en el cajón.
 */
export type ReposicionPendiente = {
  id: number;
  fecha: string;
  /** Lo repuesto, en positivo. Se pinta con el signo menos delante. */
  importeCentimos: number;
};

/** Un canje ya hecho que todavía espera a que se registre el ingreso. */
export type CanjePreparado = {
  id: number;
  /** Con el cajón, o un cambio dado a un cliente (el cajón no se movió). */
  tipo?: "CAJON" | "CLIENTE";
  fecha: string;
  /** Entra y sale lo mismo: es UN importe, no dos. */
  valorCentimos: number;
  /** Cierres contra los que se hizo. El ingreso tiene que llevarlos todos. */
  sessionIds: number[];
  /** Lo que salió de lo pendiente: al cajón, o al cliente como cambio. */
  entregado: LineaDenominacion[];
  /** Lo que entró en lo pendiente: del cajón, o lo que dio el cliente. */
  recibido: LineaDenominacion[];
};

export type PanelIngresos = {
  pendientes: CierrePendiente[];
  reposiciones: ReposicionPendiente[];
  /** Canjes hechos y sin ingresar. NO entran en ningún total. */
  canjes: CanjePreparado[];
  remanenteCentimos: number;
  /** Cierres MENOS reposiciones: lo que de verdad se puede llevar al banco. */
  totalPendienteCentimos: number;
  ingresos: IngresoBancario[];
};

// ── Tesorería ──────────────────────────────────────────────────────────────

export type LineaConCartuchos = LineaDenominacion & {
  cartuchos: number;
  bolsas?: number;
  motivo?: string | null;
};

export type PedidoCambio = {
  id: number;
  numero: string;
  estado: "PENDIENTE" | "RECIBIDO" | "CANCELADO";
  registerId: number;
  importeCentimos: number;
  importeRecibidoCentimos: number | null;
  diferenciaMotivo: string | null;
  /** Lo que se le pide al banco. */
  solicitado: LineaConCartuchos[];
  /** Los billetes que salieron de la caja. */
  enviado: LineaConCartuchos[];
  /** Lo que el banco acabó dando. */
  recibido: LineaConCartuchos[];
  notas: string | null;
  creadoAtMs: number;
  cerradoAtMs: number | null;
};

export type EntregaDinero = {
  id: number;
  numero: string;
  estado: "ABIERTA" | "LIQUIDADA" | "DEVUELTA" | "CANCELADA";
  registerId: number;
  persona: string;
  motivo: string;
  importeCentimos: number;
  gastoCentimos: number | null;
  devueltoCentimos: number | null;
  diferenciaCentimos: number | null;
  diferenciaMotivo: string | null;
  facturaReferencia: string | null;
  proveedor: string | null;
  /** Pago generado al liquidar: donde se cuelga la factura del empleado. */
  operationPagoId: number | null;
  entregado: LineaDenominacion[];
  notas: string | null;
  creadoAtMs: number;
  cerradoAtMs: number | null;
};

export type LineaPropuesta = {
  valor: number;
  piezas: number;
  cartuchos: number;
  bolsas?: number;
  importe: number;
  /** Por qué se pide esta línea, en una frase. */
  motivo: string;
};

export type PropuestaPedido = {
  lineas: LineaPropuesta[];
  totalCentimos: number;
  sobranteCentimos: number;
  aviso: string | null;
  /** Billetes que saldrían de la caja para pagar el pedido. */
  salida: LineaDenominacion[];
  salidaPosible: boolean;
};

/** Dinero que ahora mismo no está en el cajón y se espera de vuelta. */
export type Pendientes = {
  pedidos: PedidoCambio[];
  entregas: EntregaDinero[];
  totalFueraCentimos: number;
};

/**
 * Ajustes sueltos del módulo, por empresa.
 *
 * La imagen de «Mixto» vive aquí y no en el catálogo de formas de pago porque
 * Mixto no es una forma de pago: es un reparto entre varias.
 */
export type Ajustes = {
  mixtoImagenUrl: string | null;
  /** Destinatarios del resguardo de ingreso, separados por coma. */
  correoCentral: string | null;
};

/**
 * Sección de negocio dentro de una misma caja: taller, gasolinera…
 *
 * El cajón y su arqueo siguen siendo uno solo; lo que se parte por sección es
 * la liquidación, no el inventario.
 */
export type SeccionConfig = {
  id: number;
  codigo: string;
  nombre: string;
  activa: boolean;
  porDefecto: boolean;
  /** Tiene su propia caja en la ERP: su efectivo se arquea por separado. */
  arqueaAparte: boolean;
  orden: number;
  usos: number;
};

export type Bootstrap = {
  denominaciones: Denominacion[];
  formasPago: FormaPagoConfig[];
  secciones: SeccionConfig[];
  ajustes: Ajustes;
  cajas: Caja[];
  permisos: string[];
  rol: string | null;
  erp: { estado: EstadoIntegracion; connectorKey: string | null; displayName: string | null };
  cambioMaximoCentimos: number;
};

/**
 * Etiquetas de respaldo de las formas de pago.
 *
 * La fuente de verdad es el catálogo de la empresa (`cash_payment_methods`),
 * que llega en el arranque. Esto solo se usa para poner nombre a un código que
 * ya no está en el catálogo —una forma borrada a mano en base de datos— para
 * que el histórico no acabe enseñando "BBVA_CARD" en crudo.
 */
export const ETIQUETA_FORMA_PAGO: Record<string, string> = {
  CASH: "Efectivo",
  BBVA_CARD: "TPV BBVA",
  CAIXABANK_CARD: "TPV CaixaBank",
  AMEX: "American Express",
  BANK_TRANSFER: "Transferencia",
  BIZUM: "Bizum",
  OTHER: "Otra",
};

export const ETIQUETA_TIPO_OPERACION: Record<TipoOperacion, string> = {
  COLLECTION: "Cobro",
  REFUND: "Abono",
  PAYMENT: "Pago",
  MANUAL_IN: "Ingreso manual",
  MANUAL_OUT: "Salida manual",
  CASH_DELIVERY: "Entrega de efectivo",
  BANK_DEPOSIT: "Ingreso bancario",
  ADJUSTMENT: "Ajuste",
  OPENING_FLOAT: "Fondo inicial",
  CLOSING_FLOAT: "Cambio final",
};

export const ETIQUETA_MOTIVO: Record<string, string> = {
  OPENING_FLOAT: "Fondo inicial",
  CUSTOMER_PAYMENT: "Entrega del cliente",
  CHANGE_GIVEN: "Cambio devuelto",
  CUSTOMER_REFUND: "Devolución al cliente",
  SUPPLIER_PAYMENT: "Pago a proveedor",
  MANUAL_IN: "Ingreso manual",
  MANUAL_OUT: "Salida manual",
  CASH_DELIVERY: "Entrega de efectivo",
  BANK_DEPOSIT: "Ingreso bancario",
  ADJUSTMENT: "Ajuste",
  CLOSING_FLOAT: "Cambio final",
};

export const ETIQUETA_ESTADO_SESION: Record<EstadoSesion, string> = {
  DRAFT: "Borrador",
  OPEN: "Abierta",
  PENDING_CLOSE: "Pendiente de cierre",
  CLOSED: "Cerrada",
  REOPENED: "Reabierta",
  CANCELLED: "Anulada",
};

// ── Jerarquía de la red (MC Central, fase 1) ───────────────────────────────

/** Agrupación de talleres dentro de una empresa. Opcional. */
export type Zona = { id: string; nombre: string; activa: boolean; centros: number };

/** Taller. Se da de alta en Administración; aquí solo se consulta y se agrupa. */
export type Centro = { id: string; nombre: string; zonaId: string | null; activo: boolean };

/** Un usuario de Mobilink Cash con su taller y sus cajas (Configuración → Usuarios y cajas). */
export type AccesoUsuario = {
  userId: string;
  nombre: string;
  username: string;
  activo: boolean;
  rol: string | null;
  /** Taller. `null` = toda la empresa. */
  centroId: string | null;
  cajas: number[];
  /** Cajero o consulta: con la asignación obligatoria, solo ve sus cajas. */
  limitadoPorCaja: boolean;
  /** Entra en Configuración. Admin siempre; responsable salvo que se le quite. */
  puedeConfigurar: boolean;
};

export type Accesos = {
  exigirAsignacion: boolean;
  usuarios: AccesoUsuario[];
  /** Cajeros y consulta activos sin ninguna caja. */
  sinCaja: number;
  talleres: Centro[];
  cajas: { id: number; nombre: string; centroId: string | null; activa: boolean }[];
  /** Taller del admin que mira, si está limitado a uno. */
  ambitoCentroId: string | null;
};

/** Cuenta bancaria de la empresa: a dónde se ingresa el efectivo. */
export type CuentaBancariaConfig = {
  id: number;
  banco: string;
  iban: string;
  alias: string;
  /** Logotipo, propio o heredado del maestro de bancos. */
  logoUrl: string | null;
  /** true si el logotipo es uno subido a mano, y por tanto se puede quitar. */
  logoPropio: boolean;
  activa: boolean;
  porDefecto: boolean;
  orden: number;
  /** Ingresos que ya apuntan a ella. Con usos no se borra, se desactiva. */
  usos: number;
};

/**
 * Estado de un ingreso TAL Y COMO SE LEE, que no es el de la base de datos.
 *
 * En la tabla, `estado` solo distingue vivo de anulado: «CONFIRMADO» ahí
 * significa «registrado en la aplicación», no «el dinero ya está en el banco».
 * Son dos cosas distintas y en el mostrador importa la segunda: entre que se
 * prepara la bolsa y que alguien vuelve con el resguardo pasan horas o días, y
 * ese hueco es justo donde se pierde el dinero.
 *
 * La señal de que ya se hizo de verdad es tener FECHA REAL, que es lo que se
 * rellena al volver del banco. Se deriva en vez de guardar otra columna:
 * un estado aparte podría acabar diciendo «confirmado» sin fecha, o al revés.
 */
export type EstadoIngresoVisible = "PENDIENTE_CONFIRMAR" | "CONFIRMADO" | "ANULADO";

export function estadoIngreso(i: {
  estado: "CONFIRMADO" | "ANULADO";
  fechaIngreso: string | null;
}): EstadoIngresoVisible {
  if (i.estado === "ANULADO") return "ANULADO";
  return i.fechaIngreso ? "CONFIRMADO" : "PENDIENTE_CONFIRMAR";
}

export const ETIQUETA_ESTADO_INGRESO: Record<EstadoIngresoVisible, string> = {
  PENDIENTE_CONFIRMAR: "Pendiente de confirmar",
  CONFIRMADO: "Confirmado",
  ANULADO: "Anulado",
};

/** Banco del maestro: su código de entidad y su logotipo. */
export type BancoConfig = {
  id: number;
  /** Cuatro cifras de entidad del IBAN: es como se reconoce el banco. */
  codigo: string;
  nombre: string;
  /** El subido; si no hay, el que trae la aplicación para esa entidad. */
  logoUrl: string | null;
  /** true si el logotipo es uno subido a mano, y por tanto se puede quitar. */
  logoPropio: boolean;
  activo: boolean;
  cuentas: number;
};

// ── Escáner de facturas ────────────────────────────────────────────────────

/**
 * Un campo que ha rellenado el escáner.
 *
 * `estado` dice qué hacer con él en la pantalla: `RELLENAR` va sin más,
 * `REVISAR` va marcado para que alguien lo mire, y `VACIO` no va —o no se ha
 * leído, o no merecía la pena—.
 */
export type CampoPropuesto<T> = {
  valor: T;
  confianza: number;
  estado: "RELLENAR" | "REVISAR" | "VACIO";
};

export type CodigoAvisoEscaneo =
  | "NO_ES_FACTURA"
  /** Se leyó, pero con tan poca seguridad que no se ha rellenado. */
  | "LEIDO_SIN_SEGURIDAD"
  /** Es un justificante válido, pero NO una factura: albarán, ticket, parte… */
  | "TIPO_DE_DOCUMENTO"
  | "VARIAS_FACTURAS"
  | "VARIOS_RECIBOS"
  | "SIN_NUMERO_FACTURA"
  | "SIN_TOTAL"
  | "SIN_EVIDENCIA_DE_PAGO"
  | "PAYMENT_AMOUNT_MISMATCH"
  | "TOTALES_NO_CUADRAN"
  | "POSIBLE_DUPLICADO";

export type AvisoEscaneo = {
  codigo: CodigoAvisoEscaneo;
  mensaje: string;
  /** Grave = no se preselecciona forma de cobro y hay algo que mirar. */
  grave: boolean;
};

/** Lo que propone el escáner. Nunca un cobro: una propuesta. */
export type PropuestaEscaneo = {
  scanId: number;
  referencia: CampoPropuesto<string | null>;
  importeCentimos: CampoPropuesto<number | null>;
  cliente: CampoPropuesto<string | null>;
  /**
   * Quien EMITE el documento, que en un ticket de compra es el proveedor.
   *
   * Va al lado de `cliente` y no en su lugar: son las dos partes del mismo
   * papel y cuál interesa depende de la pantalla. Cobros usa `cliente`, Pagos
   * usa `proveedor`, y el análisis se hace UNA vez para los dos.
   */
  proveedor: CampoPropuesto<string | null>;
  concepto: CampoPropuesto<string | null>;
  formaCobro: {
    /** Código del catálogo, o null. null es NO LO SÉ, nunca «efectivo». */
    formaPago: string | null;
    confianza: number;
    motivo: string;
    autoSeleccionar: boolean;
    reglaId: number | null;
  };
  /**
   * Taller o gasolinera. Misma forma que `formaCobro` porque es el mismo tipo
   * de decisión: el papel sugiere, la persona confirma.
   *
   * `sectionId` a null es NO LO SÉ, nunca «la de siempre».
   */
  seccion: {
    sectionId: number | null;
    confianza: number;
    motivo: string;
    autoSeleccionar: boolean;
    reglaId: number | null;
  };
  /**
   * El papel es un abono: el dinero se DEVUELVE. El importe llega en positivo;
   * el signo lo lleva esto. Se registra como abono, no como cobro.
   */
  esAbono: boolean;
  /** null = no hay justificante con el que comparar. */
  importeCuadra: boolean | null;
  avisos: AvisoEscaneo[];
  /**
   * El cobro que ya existe de esta misma factura, si lo hay.
   *
   * Va aparte del aviso porque la pantalla necesita DATOS para decidir qué
   * botón enseña, no un texto para leer. null = no consta cobrada.
   */
  cobroPrevio: {
    operacionId: number;
    numero: string;
    fecha: string;
    importeCentimos: number;
    partyNombre: string | null;
  } | null;
  extra: {
    fecha: string | null;
    cliente: { codigo: string | null; nombre: string | null; nif: string | null };
    vehiculo: { marca: string | null; modelo: string | null; matricula: string | null };
    recibo: {
      detectado: boolean;
      importeCentimos: number | null;
      tarjetaUltimos4: string | null;
      /** Número de operación del datáfono: es lo que concilia con el banco. */
      numOperacion: string | null;
      codAutorizacion: string | null;
      adquirente: string | null;
      comercio: string | null;
      terminal: string | null;
      red: string | null;
      cuenta: string | null;
      fechaHora: string | null;
    };
  };
};

/** En qué dato del resguardo mira una regla. */
export type CampoRegla =
  | "ADQUIRENTE"
  | "COMERCIO"
  | "TERMINAL"
  | "RED"
  | "CUENTA"
  | "PLANTILLA"
  | "TEXTO";

/** Regla del escáner: qué TPV es de quién. */
export type ReglaPagoConfig = {
  id: number;
  campo: CampoRegla;
  patron: string;
  formaPago: string;
  /** Vacío si esa forma ya no está en el catálogo. */
  formaPagoNombre: string;
  confianza: number;
  autoSeleccionar: boolean;
  prioridad: number;
  activa: boolean;
  notas: string;
};

// ── Reposición del fondo de la caja ────────────────────────────────────────

/**
 * Qué le falta a la caja para su fondo fijo, y con qué reponerlo.
 *
 * El dinero sale del montón que espera para ir al banco, no de los cobros del
 * día: así la reposición no es una venta y no se cuela en el cierre que se
 * concilia con la ERP.
 */
export type Reposicion = {
  /** Piezas que salen del montón pendiente hacia el cajón. */
  sacar: LineaDenominacion[];
  /** Piezas que el cajón devuelve al montón. Vacío = sin vuelta. */
  devolver: LineaDenominacion[];
  /** `sacar − devolver`: lo que sube el fondo de la caja. */
  netoCentimos: number;
};

export type PropuestaReposicion = {
  fondoObjetivoCentimos: number;
  /** El cambio que dejó el último cierre más lo ya repuesto hoy. */
  fondoCentimos: number;
  /** Lo que falta. 0 = la caja va justa o sobrada. */
  deficitCentimos: number;
  /** Cierres seguidos que han acabado por debajo del fondo. */
  cierresConDeficit: number;
  monton: { billetes: LineaDenominacion[]; monedas: LineaDenominacion[] };
  montonCentimos: number;
  /** Qué sacar y qué devolver. null = no hay con qué reponer todavía. */
  reposicion: Reposicion | null;
  sinJornadaAbierta: boolean;
};

// ── Cotejo con el ERP ──────────────────────────────────────────────────────

export type EquivalenciaErp = {
  id: number;
  etiquetaErp: string;
  formaPago: string;
  /** Nombre de esa forma en el catálogo, o null si ya no existe. */
  formaNombre: string | null;
  /** false = la forma está de baja o borrada. Se enseña, no se esconde. */
  formaVigente: boolean;
};

export type LineaErp = {
  justificante?: string | null;
  referencia?: string | null;
  formaErp: string;
  importeCentimos: number;
  tipo: "COBRO" | "PAGO";
  concepto?: string | null;
};

export type LineaMobilink = {
  id: number;
  numero: string;
  referencia?: string | null;
  formaCodigo: string;
  importeCentimos: number;
  tipo: "COBRO" | "PAGO";
  concepto?: string | null;
  /** Las partes en que el ERP puede apuntarla: el pago de una liquidación, por concepto. */
  desglose?: { concepto: string; importeCentimos: number }[];
};

export type InformeCotejo = {
  emparejadas: {
    erp: LineaErp;
    mobilink: LineaMobilink;
    por: "referencia" | "importe" | "desglose";
    /** Con `desglose`: qué parte de la operación es esa línea del ERP. */
    parte?: string;
  }[];
  soloEnErp: LineaErp[];
  soloEnMobilink: LineaMobilink[];
  ambiguas: { erp: LineaErp; candidatos: LineaMobilink[] }[];
  /** Mismo importe a los dos lados, pero la forma de pago no coincide. */
  discrepanciasDeForma: {
    erp: LineaErp;
    mobilink: LineaMobilink;
    /** Qué forma le tocaría según la tabla. null = etiqueta sin configurar. */
    formaEsperada: string | null;
  }[];
  formasSinEquivalencia: string[];
  /** Etiquetas recortadas que encajan con varias equivalencias. No se elige ninguna. */
  formasAmbiguas: { etiqueta: string; candidatas: string[] }[];
  /** Las resueltas comparando por prefijo, y contra qué equivalencia configurada. */
  formasPorRecorte: { etiqueta: string; configurada: string }[];
  totales: {
    erpCobros: number;
    erpPagos: number;
    mobilinkCobros: number;
    mobilinkPagos: number;
    diferenciaCobros: number;
    diferenciaPagos: number;
  };
  cuadra: boolean;
};

export type ResultadoCotejo = {
  lectura: {
    lineas: LineaErp[];
    totalCobrosDeclarado: number | null;
    totalPagosDeclarado: number | null;
    avisos: string[];
    fiable: boolean;
    /** true = se sabe que la lectura está mal; no hay informe que enseñar. */
    bloqueante: boolean;
  };
  informe: InformeCotejo | null;
  /** Lo que no se ha cotejado: secciones que se arquean aparte (la gasolinera). */
  apartadas: { seccion: string; operaciones: number; cobrosCentimos: number; pagosCentimos: number }[];
};

// ── Liquidaciones de gastos de trabajadores ────────────────────────────────
//
// Espejo de `server/cash/expenseclaims/repository.ts`. Una liquidación NO es
// un movimiento de caja: solo al pagarla aparece una operación.

export type EstadoLiquidacion =
  | "BORRADOR"
  | "PRESENTADA"
  | "APROBADA"
  | "RECHAZADA"
  | "PAGADA"
  | "ANULADA";

export const ETIQUETA_ESTADO_LIQUIDACION: Record<EstadoLiquidacion, string> = {
  BORRADOR: "Borrador",
  PRESENTADA: "Presentada",
  APROBADA: "Aprobada",
  RECHAZADA: "Rechazada",
  PAGADA: "Pagada",
  ANULADA: "Anulada",
};

export type Liquidacion = {
  id: number;
  numero: string;
  estado: EstadoLiquidacion;
  centroId: string | null;
  employeeId: string | null;
  expenseTargetId: number;
  empleadoNombre: string;
  periodoDesde: string | null;
  periodoHasta: string | null;
  totalCentimos: number;
  notas: string | null;
  presentadaPor: string | null;
  presentadaAtMs: number | null;
  aprobadaPor: string | null;
  aprobadaAtMs: number | null;
  rechazoMotivo: string | null;
  rechazadaAtMs: number | null;
  operationPagoId: number | null;
  pagoNumero: string | null;
  pagadaAtMs: number | null;
  anuladaMotivo: string | null;
  anuladaAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
  /** Solo en el listado: cuántos tickets cuentan. */
  lineas?: number;
};

export type EvidenciaDuplicado = {
  id: number;
  lineId: number;
  tipo: "MISMO_FICHERO" | "MISMA_CLAVE" | "MISMO_NUMERO";
  referenciaTipo: "LINEA" | "DOCUMENTO" | "OPERACION";
  referenciaId: number;
  referenciaNumero: string | null;
  detectadoEn: "SUBIDA" | "ANALISIS" | "PRESENTAR" | "PAGAR";
  detectadoAtMs: number;
  resolucion: "PENDIENTE" | "ACEPTADA" | "EXCLUIDA" | "DESCARTADA";
  resueltoPor: string | null;
  resueltoAtMs: number | null;
  motivo: string | null;
};

export type LineaLiquidacion = {
  id: number;
  claimId: number;
  orden: number;
  nombre: string;
  mime: string;
  tamanoBytes: number;
  /** Qué ha pasado con la lectura automática. OMITIDO = nadie la ha intentado. */
  analisis: "PENDIENTE" | "ANALIZANDO" | "LISTO" | "FALLIDO" | "OMITIDO";
  analisisError: string | null;
  /** Si se paga o no. Lo decide una persona, independiente de la lectura. */
  situacion: "INCLUIDA" | "EXCLUIDA";
  excluidaMotivo: string | null;
  revisada: boolean;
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
  conceptoNombre: string | null;
  conceptoTipoDestino: TipoDestinoGasto | null;
  expenseTargetId: number | null;
  destinoNombre: string | null;
  /** Lo que leyó la máquina, sin tocar. `null` = no se ha leído. */
  leido: LecturaTicket | null;
  camposCorregidos: string[];
  url: string | null;
  duplicados: EvidenciaDuplicado[];
};

/** Lo leído de un ticket. Espejo de `Leido` en `expenseclaims/analisis.ts`. */
export type LecturaTicket = {
  fecha: string | null;
  emisorNombre: string | null;
  importeCentimos: number | null;
  moneda: string | null;
  tipoEstablecimiento: string;
  tipoDocumento: string;
  esAbono: boolean;
  facturasDetectadas: number;
  avisos: { codigo: string; mensaje: string; grave: boolean }[];
  conceptoPropuesto: {
    conceptoId: number | null;
    confianza: number;
    motivo: string;
    autoSeleccionar: boolean;
    reglaId: number | null;
  };
};

export type ReglaGastoConfig = {
  id: number;
  campo: "TIPO_ESTABLECIMIENTO" | "NOMBRE_EMISOR" | "NIF_EMISOR" | "CONCEPTO";
  patron: string;
  conceptoId: number;
  conceptoNombre: string;
  conceptoVigente: boolean;
  confianza: number;
  autoSeleccionar: boolean;
  prioridad: number;
  activa: boolean;
};

export type BloqueoLiquidacion = { codigo: string; lineaId: number | null; mensaje: string };

export type DetalleLiquidacion = {
  liquidacion: Liquidacion;
  lineas: LineaLiquidacion[];
  totales: {
    porConcepto: { conceptoId: number | null; nombre: string; importeCentimos: number; lineas: number }[];
    totalCentimos: number;
    lineas: number;
  };
  bloqueos: BloqueoLiquidacion[];
};

/** Una ficha de empleado, con la persona de Cash que la representa si la hay. */
export type Empleado = {
  id: string;
  nombre: string;
  apellidos: string | null;
  codigo: string | null;
  destinoId: number | null;
  destinoNombre: string | null;
};

export type PropuestaVinculo = {
  destinoId: number;
  destinoNombre: string;
  certeza: "exacta" | "unica" | "ambigua" | "sin_candidato";
  employeeId: string | null;
  employeeNombre: string | null;
  candidatos: { id: string; nombre: string }[];
};

/** Posición global de una caja: el cajón y la bolsa pendiente de ingresar, pieza a pieza. */
export type PosicionCaja = {
  registerId: number;
  nombre: string;
  centro: string | null;
  centroId: string | null;
  /** De dónde sale lo de la caja: la jornada abierta o el cambio del último cierre. */
  estado: "ABIERTA" | "CERRADA" | "SIN_JORNADAS";
  fecha: string | null;
  caja: LineaDenominacion[];
  cajaCentimos: number;
  pendiente: LineaDenominacion[];
  /** Lo pendiente según la cuenta: cierres + remanente − repuesto. */
  pendienteCentimos: number;
  cierresCentimos: number;
  numCierres: number;
  remanenteCentimos: number;
  repuestoCentimos: number;
  /** Lo que quedó del último ingreso sin piezas conocidas. */
  sinDesgloseCentimos: number;
  faltan: LineaDenominacion[];
};
