/**
 * Fase 2 · Unidad 4 — Lógica PURA de la hoja de reparación, sustitución y
 * desmontaje de ruedas. Sin React, sin red y sin base de datos: la usan el
 * panel (`src/components/tyrecontrol/HojaRueda.tsx`) y el servidor (fotos
 * obligatorias al enviar a validar, `server/tyrecontrol/operacionesRuedas/hoja.ts`).
 *
 * La verdad de lo que se admite está en el servidor (`dominio.ts` de la
 * unidad 1, `validarDatos`). Aquí se repite el vocabulario con sus rótulos y
 * lo que hace falta para enviar a validar, para que la hoja avise ANTES de
 * mandar; `hojaRuedas.test.ts` comprueba que las listas son las mismas que las
 * del servidor, así que si una cambia sin la otra, la prueba falla.
 */

/* ── Vocabulario con sus rótulos ─────────────────────────────────────────── */

export type TipoOperacion = "REPARACION" | "SUSTITUCION" | "DESMONTAJE";
export const TIPOS_OPERACION: TipoOperacion[] = ["REPARACION", "SUSTITUCION", "DESMONTAJE"];
export const ROTULO_TIPO: Record<TipoOperacion, string> = {
  REPARACION: "Reparación", SUSTITUCION: "Sustitución", DESMONTAJE: "Desmontaje",
};
export const VERBO_TIPO: Record<TipoOperacion, string> = {
  REPARACION: "Reparar", SUSTITUCION: "Sustituir", DESMONTAJE: "Desmontar",
};
/** Insignia de la caja del plano (diseño §7.2). */
export const LETRA_TIPO: Record<TipoOperacion, string> = { REPARACION: "R", SUSTITUCION: "S", DESMONTAJE: "D" };

/** `tc_cat_tipos_reparacion` (server/tyrecontrol/reparacion.ts). */
export const TIPOS_REPARACION = ["pinchazo", "valvula", "presion", "equilibrado", "llanta", "interior", "objeto", "otra"] as const;
export const ROTULO_TIPO_REPARACION: Record<(typeof TIPOS_REPARACION)[number], string> = {
  pinchazo: "Pinchazo", valvula: "Válvula", presion: "Presión", equilibrado: "Equilibrado",
  llanta: "Llanta", interior: "Interior / cámara", objeto: "Objeto clavado", otra: "Otra",
};
/** Los que se hacen con la rueda puesta (mismo criterio que `admiteEnSitio`). */
export const REPARACION_EN_SITIO: readonly string[] = ["pinchazo", "valvula", "presion", "equilibrado"];

/** `tc_cat_resultados_reparacion`. */
export const RESULTADOS_REPARACION = ["reparado", "provisional", "seguimiento", "no_reparable", "proveedor", "sustituido"] as const;
export const ROTULO_RESULTADO: Record<(typeof RESULTADOS_REPARACION)[number], string> = {
  reparado: "Reparado", provisional: "Provisional", seguimiento: "Requiere seguimiento",
  no_reparable: "No reparable", proveedor: "Enviado a proveedor", sustituido: "Sustituido",
};

/** CHECK de `operaciones_neumaticos.motivo` (server/tyrecontrol/sustitucion.ts). */
export const MOTIVOS_DESMONTAJE = [
  "desgaste", "pinchazo", "rotura", "preventivo", "desgaste_irregular",
  "cambio_estacional", "reparacion", "fin_vida", "error_montaje", "otro",
] as const;
export const ROTULO_MOTIVO: Record<(typeof MOTIVOS_DESMONTAJE)[number], string> = {
  desgaste: "Desgaste", pinchazo: "Pinchazo", rotura: "Rotura", preventivo: "Preventivo",
  desgaste_irregular: "Desgaste irregular", cambio_estacional: "Cambio estacional", reparacion: "Para reparar",
  fin_vida: "Fin de vida", error_montaje: "Error de montaje", otro: "Otro",
};

/** D5 · a dónde va de verdad el neumático que se quita. */
export const DESTINOS_RETIRADO = [
  "almacen_cliente", "recogido_taller", "entregado_cliente", "reciclaje_desecho", "recauchutado", "pendiente",
] as const;
export type DestinoRetirado = (typeof DESTINOS_RETIRADO)[number];
export const ROTULO_DESTINO: Record<DestinoRetirado, string> = {
  almacen_cliente: "Almacén del cliente", recogido_taller: "Lo recoge el taller", entregado_cliente: "Entregado al cliente",
  reciclaje_desecho: "Reciclaje o desecho", recauchutado: "A recauchutar", pendiente: "Pendiente de determinar",
};

/** D4 · de dónde sale el neumático que se monta. */
export const PROCEDENCIAS = ["almacen_empresa_tc", "stock_taller", "aportado_cliente", "proveedor_externo"] as const;
export type Procedencia = (typeof PROCEDENCIAS)[number];
export const ROTULO_PROCEDENCIA: Record<Procedencia, string> = {
  almacen_empresa_tc: "Almacén de la empresa (TyreControl)", stock_taller: "Stock del taller de asistencia",
  aportado_cliente: "Aportado por el cliente", proveedor_externo: "Proveedor externo",
};
export const EXPLICA_PROCEDENCIA: Record<Procedencia, string> = {
  almacen_empresa_tc: "Se descuenta del almacén de la empresa del vehículo en TyreControl.",
  stock_taller: "No toca el almacén de TyreControl. Se anotan los datos del neumático; la ficha se crea al sincronizar.",
  aportado_cliente: "No toca el almacén de TyreControl. Se anotan los datos del neumático; la ficha se crea al sincronizar.",
  proveedor_externo: "No toca el almacén de TyreControl. Indica el proveedor y los datos del neumático.",
};

export const CONDICIONES = ["nuevo", "usado"] as const;
export type Condicion = (typeof CONDICIONES)[number];

export const ORIGENES_KM = ["manual", "foto_cuadro"] as const;
export type OrigenKm = (typeof ORIGENES_KM)[number];
export const ROTULO_ORIGEN_KM: Record<OrigenKm, string> = { manual: "Tecleado", foto_cuadro: "Leído de la foto del cuadro" };

/* ── Fotos (evidencias, bucket privado de la unidad 2) ───────────────────── */

export type KindFoto = "tc_antes" | "tc_despues" | "tc_dot" | "tc_profundimetro" | "tc_serie" | "tc_dano" | "tc_km";
export const ROTULO_FOTO: Record<KindFoto, string> = {
  tc_antes: "Antes", tc_despues: "Después", tc_dot: "DOT del que sale", tc_profundimetro: "Profundímetro",
  tc_serie: "DOT / serie del que entra", tc_dano: "Daño", tc_km: "Cuadro (km)",
};

/**
 * Fotos sin las que una operación no se puede enviar a validar (diseño §6,
 * paso 3). El kilometraje nunca es obligatorio (D8).
 */
export const FOTOS_OBLIGATORIAS: Record<TipoOperacion, KindFoto[]> = {
  REPARACION: ["tc_antes", "tc_despues"],
  SUSTITUCION: ["tc_antes", "tc_dot", "tc_serie", "tc_despues"],
  DESMONTAJE: ["tc_antes", "tc_profundimetro"],
};
/** Las que se ofrecen además, sin exigirlas. */
export const FOTOS_OPCIONALES: Record<TipoOperacion, KindFoto[]> = {
  REPARACION: ["tc_dano", "tc_dot", "tc_km"],
  SUSTITUCION: ["tc_dano", "tc_km"],
  DESMONTAJE: ["tc_dano", "tc_dot", "tc_km"],
};

export function fotosQueFaltan(tipo: TipoOperacion, presentes: Iterable<string>): KindFoto[] {
  const hay = new Set(presentes);
  return FOTOS_OBLIGATORIAS[tipo].filter((k) => !hay.has(k));
}

/* ── D8 · kilometraje ────────────────────────────────────────────────────── */

/**
 * ¿Se puede mandar este km a TC? Nunca si TC tiene uno MÁS RECIENTE, ni uno
 * mayor (el odómetro no baja). Sin km de Assist, nada: no se inventa.
 * (La usa el dominio del servidor y la hoja, para avisar antes.)
 */
export function kmParaEnvio(assist: { km: number; atMs: number } | null, tc: { km: number; atMs: number } | null):
  { km: number | null; motivo: "sin_dato" | "tc_mas_reciente" | "menor_que_tc" | "ok" } {
  if (!assist) return { km: null, motivo: "sin_dato" };
  if (tc && tc.atMs > assist.atMs) return { km: null, motivo: "tc_mas_reciente" };
  if (tc && tc.km > assist.km) return { km: null, motivo: "menor_que_tc" };
  return { km: assist.km, motivo: "ok" };
}

/* ── El formulario ───────────────────────────────────────────────────────── */

export type Entrada = {
  procedencia: Procedencia | "";
  productoAlmacenId: string;
  condicion: Condicion | "";
  marca: string; modelo: string; medida: string;
  proveedor: string; documento: string;
  dot: string; numeroSerie: string; rfidEpc: string;
  profundidadInicialMm: string;
};

export type FormHoja = {
  tipo: TipoOperacion;
  tipoReparacion: string; resultado: string;
  motivoDesmontaje: string; destinoRetirado: DestinoRetirado | ""; confirmaAlmacenCliente: boolean;
  /** D3: confirmar el destino PROPUESTO por la conversión de Fase 0 («descartado» → reciclaje). */
  confirmarDestino: boolean;
  entrante: Entrada;
  profundidadMm: string;
  km: string; kmOrigen: OrigenKm;
  observaciones: string;
};

const ENTRADA_VACIA: Entrada = {
  procedencia: "", productoAlmacenId: "", condicion: "", marca: "", modelo: "", medida: "", proveedor: "", documento: "",
  dot: "", numeroSerie: "", rfidEpc: "", profundidadInicialMm: "",
};

export function formVacio(tipo: TipoOperacion): FormHoja {
  return {
    tipo, tipoReparacion: "", resultado: "", motivoDesmontaje: "", destinoRetirado: "", confirmaAlmacenCliente: false,
    confirmarDestino: false, entrante: { ...ENTRADA_VACIA }, profundidadMm: "", km: "", kmOrigen: "manual", observaciones: "",
  };
}

/** Lo que devuelve el servidor de una operación (lo que usa la hoja). */
export type OperacionHoja = {
  id: number; clientOpId: string; rol: "tractora" | "remolque"; codigoPosicion: string; tipo: TipoOperacion;
  secuencia: number; estado: string; estadoSync: string | null; syncDetalle?: string | null; aviso: string | null;
  datos: Record<string, unknown>; profundidadMm: number | null;
  km: { valor: number; origen: string } | null; observaciones: string | null; version: number;
  montajeEsperado?: string | null; destinoPorConfirmar?: boolean; destinoOriginal?: string | null;
  requiereRectificacion?: boolean; motivoRechazo?: string | null; motivoAnulacion?: string | null;
  saliente?: Record<string, unknown> | null; creadoPor?: string; updatedAtMs?: number;
};

const s = (v: unknown) => (v == null ? "" : String(v));

export function formDeOperacion(op: OperacionHoja): FormHoja {
  const d = op.datos ?? {};
  const e = (d.entrante ?? {}) as Record<string, unknown>;
  const id = (e.identidad ?? {}) as Record<string, unknown>;
  return {
    tipo: op.tipo,
    tipoReparacion: s(d.tipoReparacion), resultado: s(d.resultado),
    motivoDesmontaje: s(d.motivoDesmontaje), destinoRetirado: s(d.destinoRetirado) as DestinoRetirado | "",
    confirmaAlmacenCliente: d.confirmaAlmacenCliente === true, confirmarDestino: false,
    entrante: {
      procedencia: s(e.procedencia) as Procedencia | "", productoAlmacenId: s(e.productoAlmacenId),
      condicion: s(e.condicion) as Condicion | "", marca: s(e.marca), modelo: s(e.modelo), medida: s(e.medida),
      proveedor: s(e.proveedor), documento: s(e.documento), dot: s(id.dot), numeroSerie: s(id.numeroSerie), rfidEpc: s(id.rfidEpc),
      profundidadInicialMm: e.profundidadInicialMm == null ? "" : String(e.profundidadInicialMm).replace(".", ","),
    },
    profundidadMm: op.profundidadMm == null ? "" : String(op.profundidadMm).replace(".", ","),
    km: op.km ? String(op.km.valor) : "", kmOrigen: op.km?.origen === "foto_cuadro" ? "foto_cuadro" : "manual",
    observaciones: op.observaciones ?? "",
  };
}

/** «6,5» o «6.5» → 6.5; vacío → null; basura → NaN (lo marca la validación). */
export function leerNumero(v: string): number | null {
  const t = v.trim();
  if (!t) return null;
  const n = Number(t.replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
}

/** Kilómetros: entero, admite «812.400» o «812 400». Vacío → null; basura → NaN. */
export function leerKm(v: string): number | null {
  const t = v.trim().replace(/[.\s]/g, "");
  if (!t) return null;
  return /^\d+$/.test(t) ? Number(t) : NaN;
}

const sinVacios = <T extends Record<string, unknown>>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v != null && !(typeof v === "object" && !Object.keys(v as object).length))) as Partial<T>;

/** Lo que el servidor admite para cada procedencia (D4): lo que no aplica no se manda. */
const CAMPOS_PROCEDENCIA: Record<Procedencia, (keyof Entrada)[]> = {
  almacen_empresa_tc: ["productoAlmacenId", "condicion", "documento", "dot", "numeroSerie", "rfidEpc", "profundidadInicialMm", "marca", "modelo", "medida"],
  stock_taller: ["marca", "modelo", "medida", "condicion", "documento", "dot", "numeroSerie", "rfidEpc", "profundidadInicialMm"],
  aportado_cliente: ["marca", "modelo", "medida", "condicion", "documento", "dot", "numeroSerie", "rfidEpc", "profundidadInicialMm"],
  proveedor_externo: ["proveedor", "marca", "modelo", "medida", "condicion", "documento", "dot", "numeroSerie", "rfidEpc", "profundidadInicialMm"],
};

/**
 * El `datos` que se manda (unidad 1). Solo los campos del tipo y, en la
 * sustitución, solo los de la procedencia elegida: lo que se quedó escrito de
 * otra procedencia no viaja (el servidor lo rechazaría como `no_aplica`).
 */
export function datosDeForm(f: FormHoja): Record<string, unknown> {
  if (f.tipo === "REPARACION") return sinVacios({ tipoReparacion: f.tipoReparacion, resultado: f.resultado });
  const retirada = sinVacios({
    motivoDesmontaje: f.motivoDesmontaje, destinoRetirado: f.destinoRetirado,
    confirmaAlmacenCliente: f.destinoRetirado === "almacen_cliente" ? f.confirmaAlmacenCliente : undefined,
  });
  if (f.tipo === "DESMONTAJE") return retirada;
  const e = f.entrante;
  const vale = (k: keyof Entrada) => !e.procedencia || CAMPOS_PROCEDENCIA[e.procedencia].includes(k);
  const v = (k: keyof Entrada) => (vale(k) ? e[k].trim() : "");
  const prof = leerNumero(v("profundidadInicialMm"));
  const entrante = sinVacios({
    procedencia: e.procedencia, productoAlmacenId: v("productoAlmacenId"), condicion: v("condicion"),
    marca: v("marca"), modelo: v("modelo"), medida: v("medida"), proveedor: v("proveedor"), documento: v("documento"),
    identidad: sinVacios({ dot: v("dot"), numeroSerie: v("numeroSerie"), rfidEpc: v("rfidEpc") }),
    profundidadInicialMm: prof == null || Number.isNaN(prof) ? undefined : prof,
  });
  return { ...retirada, ...(Object.keys(entrante).length ? { entrante } : {}) };
}

/** Cuerpo completo para crear o editar (sin `clientOpId`, `rol`, `codigoPosicion` ni `tipo`). */
export function cuerpoDeForm(f: FormHoja, opts: { destinoPorConfirmar?: boolean } = {}): Record<string, unknown> {
  const prof = leerNumero(f.profundidadMm);
  const km = leerKm(f.km);
  return {
    datos: datosDeForm(f),
    profundidadMm: prof == null || Number.isNaN(prof) ? null : prof,
    km: km == null || Number.isNaN(km) ? null : { valor: km, origen: f.kmOrigen },
    observaciones: f.observaciones.trim() || null,
    ...(opts.destinoPorConfirmar && f.confirmarDestino ? { confirmarDestino: true } : {}),
  };
}

/* ── Validación en la hoja ───────────────────────────────────────────────── */

export type ErrorCampo = { campo: string; codigo: string };

/**
 * Lo que impide guardar (`completo = false`: solo formato) o enviar a validar
 * (`completo = true`: además, lo obligatorio, confirmaciones y fotos). Mismas
 * reglas que `validarDatos` del servidor, que es quien decide al final.
 */
export function erroresHoja(f: FormHoja, completo: boolean, extra: { fotos?: Iterable<string>; destinoPorConfirmar?: boolean } = {}): ErrorCampo[] {
  const e: ErrorCampo[] = [];
  const num = (campo: string, v: string, min: number, max: number) => {
    const n = leerNumero(v);
    if (n != null && (Number.isNaN(n) || n < min || n > max)) e.push({ campo, codigo: "fuera_de_rango" });
  };
  num("profundidadMm", f.profundidadMm, 0, 30);
  const km = leerKm(f.km);
  if (km != null && (Number.isNaN(km) || km > 9_999_999)) e.push({ campo: "km.valor", codigo: "fuera_de_rango" });
  if (f.tipo === "SUSTITUCION") num("datos.entrante.profundidadInicialMm", f.entrante.profundidadInicialMm, 0, 30);
  if (!completo) return e;
  const falta = (campo: string, v: unknown) => { if (v == null || v === "") e.push({ campo, codigo: "obligatorio" }); };
  if (f.tipo === "REPARACION") {
    falta("datos.tipoReparacion", f.tipoReparacion); falta("datos.resultado", f.resultado);
  } else {
    falta("datos.motivoDesmontaje", f.motivoDesmontaje); falta("datos.destinoRetirado", f.destinoRetirado);
    if (f.destinoRetirado === "almacen_cliente" && !f.confirmaAlmacenCliente) e.push({ campo: "datos.confirmaAlmacenCliente", codigo: "confirmar_almacen" });
    if (extra.destinoPorConfirmar && !f.confirmarDestino) e.push({ campo: "datos.destinoRetirado", codigo: "confirmar_destino" });
  }
  if (f.tipo === "SUSTITUCION") {
    const p = f.entrante.procedencia;
    if (!p) falta("datos.entrante.procedencia", "");
    else {
      const oblig: Record<Procedencia, (keyof Entrada)[]> = {
        almacen_empresa_tc: ["productoAlmacenId", "condicion"],
        stock_taller: ["marca", "medida", "condicion"],
        aportado_cliente: ["marca", "medida", "condicion"],
        proveedor_externo: ["proveedor", "marca", "medida", "condicion"],
      };
      for (const k of oblig[p]) falta(`datos.entrante.${k}`, f.entrante[k].trim());
    }
  }
  if (extra.fotos) for (const k of fotosQueFaltan(f.tipo, extra.fotos)) e.push({ campo: `fotos.${k}`, codigo: "foto_obligatoria" });
  return e;
}

const ROTULO_CAMPO: Record<string, string> = {
  "datos.tipoReparacion": "Tipo de reparación", "datos.resultado": "Resultado",
  "datos.motivoDesmontaje": "Motivo", "datos.destinoRetirado": "Destino del neumático retirado",
  "datos.confirmaAlmacenCliente": "Confirmar que va al almacén del cliente",
  "datos.entrante": "Neumático que entra", "datos.entrante.procedencia": "Procedencia del neumático que entra",
  "datos.entrante.productoAlmacenId": "Neumático del almacén", "datos.entrante.condicion": "Nuevo o usado",
  "datos.entrante.marca": "Marca", "datos.entrante.modelo": "Modelo", "datos.entrante.medida": "Medida",
  "datos.entrante.proveedor": "Proveedor", "datos.entrante.documento": "Albarán o factura",
  "datos.entrante.identidad.dot": "DOT", "datos.entrante.identidad.numeroSerie": "Número de serie",
  "datos.entrante.profundidadInicialMm": "Profundidad del que entra",
  profundidadMm: "Profundidad medida", "km.valor": "Kilómetros", km: "Kilómetros", observaciones: "Observaciones",
};

const TEXTO_CODIGO: Record<string, string> = {
  obligatorio: "falta", fuera_de_rango: "valor fuera de rango", valor_no_admitido: "valor no admitido",
  confirmar_almacen: "hay que confirmarlo", confirmar_destino: "es una propuesta de la marca antigua: confírmalo o elige otro",
  no_aplica_a_la_procedencia: "no corresponde a esa procedencia", foto_obligatoria: "falta la foto", largo: "demasiado largo",
};

/** «Motivo: falta». Para fotos, «Foto «Antes»: falta la foto». */
export function textoErrorCampo(x: ErrorCampo): string {
  const rotulo = x.campo.startsWith("fotos.")
    ? `Foto «${ROTULO_FOTO[x.campo.slice(6) as KindFoto] ?? x.campo.slice(6)}»`
    : ROTULO_CAMPO[x.campo] ?? x.campo;
  return `${rotulo}: ${TEXTO_CODIGO[x.codigo] ?? x.codigo}`;
}

/* ── Errores del servidor (unidad 1), en claro ───────────────────────────── */

export type ErrorClaro = {
  texto: string;
  /** La operación cambió por otro lado: hay que recargarla antes de seguir. */
  recargar?: boolean;
  /** El vehículo o el montaje cambió: hay que recomprobar la rueda. */
  recomprobar?: boolean;
  campos?: ErrorCampo[];
};

export function errorEnClaro(status: number, body: unknown): ErrorClaro {
  const b = (body ?? {}) as { error?: string; errores?: ErrorCampo[]; codigoPosicion?: string; operacionId?: number; motivo?: string };
  const codigo = String(b.error ?? "");
  switch (codigo) {
    case "posicion_inexistente":
      return { texto: `La posición ${b.codigoPosicion ?? ""} no existe en el plano de TyreControl de este vehículo. Recarga el plano.`.replace("  ", " ") };
    case "montaje_cambiado":
      return { texto: "El neumático montado en esta rueda ha cambiado en TyreControl desde que se abrió la hoja. Recarga y revisa la rueda.", recomprobar: true };
    case "sin_testigo_de_montaje":
      return { texto: "La operación no tiene guardado qué neumático estaba montado. Pulsa «Recomprobar» para leerlo de TyreControl.", recomprobar: true };
    case "sin_neumatico_montado":
      return { texto: "TyreControl no tiene ningún neumático montado en esta rueda: no se puede reparar, sustituir ni desmontar." };
    case "operacion_viva_en_rueda":
      return { texto: `Ya hay una operación de este tipo abierta en esta rueda${b.operacionId ? ` (nº ${b.operacionId})` : ""}. Edítala en lugar de crear otra.` };
    case "operacion_incompatible_en_rueda":
      return { texto: `Esta rueda ya tiene una sustitución o un desmontaje abierto${b.operacionId ? ` (nº ${b.operacionId})` : ""}: son excluyentes. Anula esa antes.` };
    case "version_obsoleta":
      return { texto: "Otra persona ha cambiado esta operación mientras la editabas. Recarga para ver la última versión.", recargar: true };
    case "vehiculo_cambiado":
      return { texto: "El vehículo vinculado ha cambiado. Pulsa «Recomprobar» para revisar la rueda en el vehículo actual.", recomprobar: true };
    case "rol_sin_vinculo":
      return { texto: "Este vehículo ya no está vinculado con TyreControl." };
    case "rol_no_disponible":
      return { texto: "No tienes permiso sobre la empresa de TyreControl de este vehículo." };
    case "tc_no_disponible":
      return { texto: "TyreControl no responde ahora mismo. No se ha guardado nada; inténtalo en un momento." };
    case "vehiculo_no_encontrado_en_tc":
      return { texto: "El vehículo ya no está en TyreControl." };
    case "fuera_de_piloto":
      return { texto: "Esta asistencia no está en el piloto de TyreControl." };
    case "transicion_no_permitida":
      return { texto: "Esta operación ya no se puede cambiar en su estado actual. Recarga la lista.", recargar: true };
    case "client_op_id_en_uso":
      return { texto: "Identificador de operación repetido. Cierra la hoja y vuelve a abrirla." };
    case "operacion_no_encontrada":
      return { texto: "La operación ya no existe. Recarga la lista.", recargar: true };
    case "incompleta":
    case "datos_invalidos": {
      const campos = Array.isArray(b.errores) ? b.errores : [];
      const lista = campos.map(textoErrorCampo).join(" · ");
      return { texto: `${codigo === "incompleta" ? "Falta información para enviar a validar" : "Hay datos que no son válidos"}${lista ? `: ${lista}` : "."}`, campos };
    }
    case "falta_motivo":
      return { texto: "Indica el motivo." };
  }
  if (status === 404) return { texto: "No encontrado. Recarga la asistencia.", recargar: true };
  if (status >= 500) return { texto: "No se ha podido completar. Inténtalo de nuevo." };
  return { texto: `No se ha podido completar (${codigo || status}).` };
}

/* ── Lista de operaciones ────────────────────────────────────────────────── */

export type Tono = "slate" | "amber" | "cyan" | "rose" | "violet" | "sky" | "emerald" | "orange";

export function chipEstado(op: Pick<OperacionHoja, "estado" | "estadoSync" | "syncDetalle">): { texto: string; tono: Tono; tachado?: boolean } {
  if (op.estado === "BORRADOR") return { texto: "Borrador", tono: "slate" };
  if (op.estado === "PENDIENTE_VALIDAR") return { texto: "Pendiente de validar", tono: "amber" };
  if (op.estado === "RECHAZADA") return { texto: "Rechazada", tono: "rose" };
  if (op.estado === "ANULADA") return { texto: "Anulada", tono: "slate", tachado: true };
  switch (op.estadoSync) {
    case "SIMULADA": return { texto: "Simulacro · no enviada", tono: "violet" };
    case "PENDIENTE": return { texto: op.syncDetalle === "ENVIANDO" ? "Enviando" : "En cola", tono: "sky" };
    case "ENVIADA": return { texto: "Enviada", tono: "cyan" };
    case "CONFIRMADA": return { texto: "Confirmada por TC", tono: "emerald" };
    case "ERROR": return { texto: op.syncDetalle === "REVISION_MANUAL" ? "Revisión manual" : "Error", tono: "orange" };
    case "CONFLICTO": return { texto: "Conflicto · revalidar", tono: "rose" };
  }
  return { texto: "Validada", tono: "cyan" };
}

export type Aviso = { codigo: string; texto: string; tono: Tono };

/** Avisos de una operación para la lista (D3, D4, D9). */
export function avisosOperacion(op: OperacionHoja): Aviso[] {
  const a: Aviso[] = [];
  const terminal = op.estado === "ANULADA" || op.estado === "RECHAZADA";
  if (op.aviso === "vehiculo_cambiado") a.push({ codigo: "vehiculo_cambiado", texto: "El vehículo vinculado cambió: recomprobar", tono: "amber" });
  else if (op.aviso === "montaje_cambiado") a.push({ codigo: "montaje_cambiado", texto: "La rueda cambió en TC: recomprobar", tono: "amber" });
  else if (op.aviso) a.push({ codigo: op.aviso, texto: op.aviso.replace(/_/g, " "), tono: "amber" });
  if (op.destinoPorConfirmar && !terminal) {
    a.push({ codigo: "destino_por_confirmar", texto: `Destino por confirmar${op.destinoOriginal ? ` (antes «${op.destinoOriginal}»)` : ""}`, tono: "amber" });
  }
  if (!op.montajeEsperado && !terminal) a.push({ codigo: "sin_testigo", texto: "Sin testigo de montaje: recomprobar", tono: "amber" });
  if (op.requiereRectificacion) a.push({ codigo: "requiere_rectificacion", texto: "Ya aplicada en TC y el vehículo cambió: requiere rectificación", tono: "rose" });
  if (op.estadoSync === "CONFLICTO") a.push({ codigo: "conflicto", texto: "La rueda cambió en TC antes de sincronizar", tono: "rose" });
  return a;
}

/** Qué se puede hacer desde el panel (la oficina, en la máquina de estados de la unidad 1). */
export function accionesOperacion(op: Pick<OperacionHoja, "estado" | "estadoSync" | "aviso"> & { montajeEsperado?: string | null }): {
  editar: boolean; enviar: boolean; recomprobar: boolean; anular: boolean;
} {
  const borrador = op.estado === "BORRADOR";
  const pendiente = op.estado === "PENDIENTE_VALIDAR";
  return {
    editar: (borrador && op.aviso !== "vehiculo_cambiado") || pendiente,
    // Sin testigo de montaje el servidor no la deja enviar (D9): primero recomprobar.
    enviar: borrador && op.aviso !== "vehiculo_cambiado" && op.montajeEsperado !== null,
    recomprobar: borrador,
    anular: borrador || pendiente || (op.estado === "VALIDADA" && [null, "SIMULADA", "CONFLICTO"].includes(op.estadoSync)),
  };
}
