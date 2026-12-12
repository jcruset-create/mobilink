/**
 * F2-8 · Lógica pura del bloque de sincronización de la ficha (sin React ni
 * red): etiqueta y color de cada estado, simulacro frente a escritura real,
 * motivo del error en claro y acciones permitidas por estado y permisos.
 * Los datos son los de `GET /api/tyrecontrol/asistencias/:id/ruedas/sincronizacion`
 * (server/tyrecontrol/operacionesRuedas/router.ts → `resumenSincronizacion`).
 */

export type TipoOp = "REPARACION" | "SUSTITUCION" | "DESMONTAJE";

export type OpSync = {
  id: number; tipo: TipoOp; rol: "tractora" | "remolque"; codigoPosicion: string; secuencia: number;
  estado: string; estadoSync: string | null; syncDetalle: string | null; requiereRectificacion: boolean;
  intentos: number | null; colaEstado: string | null; enviadoAtMs: number | null; confirmadoAtMs: number | null;
  ultimoEvento: { evento: string; momentoMs: number } | null;
  updatedAtMs?: number | null; errorCodigo?: string | null; errorMensaje?: string | null; escrituraActiva?: boolean;
};

export type Rectificacion = {
  id: number; operacionId: number; rol: string; motivo: string; estado: string; creadaAtMs: number;
  resolucion: string | null; resueltaPor: string | null;
};

export type Permisos = { encolar: boolean; reintentar: boolean; resolverRectificacion: boolean; recomprobar: boolean };

export type DatosSync = {
  fueraDePiloto?: boolean;
  porEstadoSync: Record<string, number>;
  operaciones: OpSync[];
  rectificacionesPendientes: number;
  rectificaciones: Rectificacion[];
  permisos?: Permisos;
  escrituras?: Partial<Record<TipoOp, boolean>>;
};

export type EntradaHistorial = {
  momentoMs: number; origen: "sincronizacion" | "auditoria"; evento: string; quien: string | null;
  estadoSyncAntes?: string | null; estadoSyncDespues?: string | null; detalle?: unknown; intento?: number | null;
};

export type Tono = "slate" | "amber" | "cyan" | "sky" | "violet" | "emerald" | "rose" | "orange";

/** Las etiquetas de la ficha. SIMULADA va aparte, para que no se confunda con una escritura real. */
export const ETIQUETA_ESTADO = {
  BORRADOR: "Borrador",
  PENDIENTE_VALIDAR: "Pendiente de validar",
  VALIDADA: "Validada",
  SIMULADA: "Simulada",
  PENDIENTE: "Pendiente de envío",
  ENVIADA: "Enviada",
  CONFIRMADA: "Confirmada",
  CONFLICTO: "Conflicto",
  ERROR: "Error",
  ANULADA: "Anulada",
  RECHAZADA: "Rechazada",
} as const;
export type ClaveEstado = keyof typeof ETIQUETA_ESTADO;

export const TONO_ESTADO: Record<ClaveEstado, Tono> = {
  BORRADOR: "slate", PENDIENTE_VALIDAR: "amber", VALIDADA: "cyan", SIMULADA: "violet", PENDIENTE: "sky",
  ENVIADA: "cyan", CONFIRMADA: "emerald", CONFLICTO: "rose", ERROR: "orange", ANULADA: "slate", RECHAZADA: "rose",
};

/** Qué estado se enseña: el de la operación hasta validarla; después, el de la sincronización. */
export function claveEstado(op: Pick<OpSync, "estado" | "estadoSync">): ClaveEstado {
  if (op.estado === "BORRADOR" || op.estado === "PENDIENTE_VALIDAR" || op.estado === "ANULADA" || op.estado === "RECHAZADA") return op.estado;
  switch (op.estadoSync) {
    case "SIMULADA": case "PENDIENTE": case "ENVIADA": case "CONFIRMADA": case "CONFLICTO": case "ERROR": return op.estadoSync;
  }
  return "VALIDADA";
}

export type EstadoVisible = { clave: ClaveEstado; texto: string; tono: Tono; tachado: boolean;
  /** Escritura en TC: «simulacro» (no se ha mandado nada), «real» (ya salió hacia TC) o «ninguna» (aún no toca). */
  escritura: "simulacro" | "real" | "ninguna" };

export function estadoVisible(op: Pick<OpSync, "estado" | "estadoSync" | "syncDetalle">): EstadoVisible {
  const clave = claveEstado(op);
  let texto: string = ETIQUETA_ESTADO[clave];
  if (clave === "PENDIENTE" && op.syncDetalle === "ENVIANDO") texto = `${texto} · enviando`;
  if (clave === "ERROR" && op.syncDetalle === "REVISION_MANUAL") texto = `${texto} · revisión manual`;
  const escritura = clave === "SIMULADA" ? "simulacro" : clave === "ENVIADA" || clave === "CONFIRMADA" ? "real" : "ninguna";
  return { clave, texto, tono: TONO_ESTADO[clave], tachado: clave === "ANULADA", escritura };
}

export const FRASE_SIMULACRO = "Simulacro: no se ha enviado nada a TyreControl.";

/** ¿Están apagadas TODAS las escrituras? Sin el dato (servidor antiguo), se supone que sí: nunca se presume escritura real. */
export function todoSimulacro(escrituras?: Partial<Record<TipoOp, boolean>>): boolean {
  return !escrituras || !Object.values(escrituras).some(Boolean);
}

const MOTIVOS: Record<string, string> = {
  tc_error: "TyreControl devolvió un error; se reintentará sola",
  tc_max_reintentos: "Se agotaron los intentos automáticos",
  tc_recuperada: "El intento anterior se interrumpió: antes de repetir se comprobará en TC",
  montaje_cambiado: "La rueda cambió en TC antes de enviar (hay que revalidar)",
  sin_testigo: "Sin testigo de montaje",
  escrituras_apagadas: "Escrituras apagadas",
  empresa_fuera_de_despliegue: "La empresa no está en el despliegue de escrituras",
  destino_sin_equivalente_tc: "El destino del neumático no tiene equivalente en TC",
};

/** Por qué falló o se paró, en claro. null si no hay nada que decir. */
export function motivoEnClaro(op: Pick<OpSync, "errorCodigo" | "errorMensaje" | "syncDetalle" | "estadoSync">): string | null {
  const det = op.syncDetalle ?? "";
  if (det.startsWith("BLOQUEADA:")) {
    const c = det.slice("BLOQUEADA:".length);
    return `No se puede encolar: ${MOTIVOS[c] ?? c.replace(/_/g, " ")}`;
  }
  if (!["ERROR", "CONFLICTO"].includes(String(op.estadoSync)) && !op.errorCodigo) return null;
  const base = op.errorCodigo ? MOTIVOS[op.errorCodigo] ?? op.errorCodigo.replace(/_/g, " ") : null;
  const msg = op.errorMensaje?.trim() || null;
  if (base && msg && msg !== base) return `${base} · ${msg}`;
  return base ?? msg ?? (op.estadoSync === "CONFLICTO" ? MOTIVOS.montaje_cambiado : null);
}

export type Accion = "recomprobar" | "encolar" | "reintentar" | "resolver";
export type AccionVisible = { accion: Accion; texto: string; habilitada: boolean; motivo?: string; rectificacionId?: number };

const SIN_PERMISOS: Permisos = { encolar: false, reintentar: false, resolverRectificacion: false, recomprobar: false };

/** Las acciones que se enseñan para una operación según su estado y los permisos de quien mira. */
export function accionesSync(op: OpSync, permisos: Permisos = SIN_PERMISOS, rectificaciones: Rectificacion[] = []): AccionVisible[] {
  const a: AccionVisible[] = [];
  if (op.estado === "BORRADOR" && permisos.recomprobar) a.push({ accion: "recomprobar", texto: "Recomprobar", habilitada: true });
  const encolable = op.estado === "VALIDADA" && (op.estadoSync == null || op.estadoSync === "SIMULADA") && !op.requiereRectificacion;
  if (encolable && permisos.encolar) {
    a.push(op.escrituraActiva
      ? { accion: "encolar", texto: "Encolar", habilitada: true }
      : { accion: "encolar", texto: "Encolar", habilitada: false, motivo: "Escrituras apagadas para este tipo o esta empresa: se quedaría en simulacro" });
  }
  if (op.estado === "VALIDADA" && op.estadoSync === "ERROR" && permisos.reintentar) a.push({ accion: "reintentar", texto: "Reintentar", habilitada: true });
  if (permisos.resolverRectificacion) {
    for (const r of rectificaciones.filter((x) => x.operacionId === op.id && x.estado === "PENDIENTE")) {
      a.push({ accion: "resolver", texto: "Resolver rectificación", habilitada: true, rectificacionId: r.id });
    }
  }
  return a;
}

/** Eventos del historial en claro. Lo que no está aquí se enseña tal cual. */
export const EVENTO_EN_CLARO: Record<string, string> = {
  "tc.rueda.creada": "Creada", "tc.rueda.editada": "Editada", "tc.rueda.enviada_validar": "Enviada a validar",
  "tc.rueda.validada": "Validada", "tc.rueda.revalidada": "Revalidada", "tc.rueda.rechazada": "Rechazada", "tc.rueda.anulada": "Anulada",
  "tc.rueda.recomprobada": "Recomprobada", "tc.rueda.a_revision": "Vuelve a revisión", "tc.rueda.requiere_rectificacion": "Requiere rectificación",
  "cola.encolada": "Encolada", "cola.enviada": "Enviada a TyreControl", "cola.fallida": "Error al enviar", "cola.reintento": "Reintento programado",
  "cola.tope_reintentos": "Tope de intentos", "cola.revision_manual": "A revisión manual", "cola.incierta": "Resultado incierto",
  "cola.conflicto_tc": "Conflicto: TC la rechazó", "cola.conflicto_testigo": "Conflicto: la rueda cambió en TC",
  "cola.espera_llave": "Espera: escrituras apagadas", "cola.espera_rueda": "Espera: otra operación de la rueda va antes",
  "cola.empresa_fuera": "Empresa fuera del despliegue", "cola.ya_aplicada": "Ya estaba aplicada en TC",
  "cola.reintento_manual": "Reintento manual", "cola.neutralizada": "Retirada de la cola", "cola.no_encolable": "No encolable",
  "cola.no_enviable": "No enviable", "cola.ya_en_cola_fase0": "Ya estaba en la cola de Fase 0",
  "cola.reencolada_revalidada": "Revalidada: vuelve a la cola",
  "relectura.confirmada": "Confirmada al releer TyreControl", "relectura.no_confirmada": "TC no la refleja al releer",
  "relectura.sin_decidir": "Relectura sin decidir", "rectificacion.pendiente": "Rectificación pendiente",
  "rectificacion.resuelta": "Rectificación resuelta", "rectificacion.descartada": "Rectificación descartada",
};

export const eventoEnClaro = (e: string): string => EVENTO_EN_CLARO[e] ?? e;

export function fechaHora(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "—";
  const d = new Date(ms);
  return `${d.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "2-digit" })} ${d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}`;
}
