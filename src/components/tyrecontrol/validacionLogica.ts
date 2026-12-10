/**
 * F2-5 · Textos y reglas puras de la validación de oficina de ruedas
 * (server/tyrecontrol/operacionesRuedas/routerValidacion.ts). Sin red ni React.
 */

export type Rol = "tractora" | "remolque";
export type TipoOp = "REPARACION" | "SUSTITUCION" | "DESMONTAJE";
export type EstadoOp = "BORRADOR" | "PENDIENTE_VALIDAR" | "VALIDADA" | "RECHAZADA" | "ANULADA";
export type EstadoSync = "SIMULADA" | "PENDIENTE" | "ENVIADA" | "CONFIRMADA" | "ERROR" | "CONFLICTO";
export type FiltroBandeja = "PENDIENTE_VALIDAR" | "CONFLICTO" | "VALIDADA" | "RECHAZADA";

export type OperacionTc = {
  id: number; assistanceId: number; rol: Rol; codigoPosicion: string; tipo: TipoOp; secuencia: number;
  estado: EstadoOp; estadoSync: EstadoSync | null; aviso: string | null; version: number;
  montajeEsperado: string | null; neumaticoEsperado: string | null;
  saliente: Record<string, string | number> | null; profundidadMm: number | null;
  datos: Record<string, unknown>; km: { valor: number; origen: string } | null; observaciones: string | null;
  creadoPor: string; origen: string; enviadoValidarAtMs: number | null; validadoPor: string | null; validadoAtMs: number | null;
  motivoRechazo: string | null; destinoPorConfirmar: boolean; requiereRectificacion: boolean; updatedAtMs: number;
};

export type Bloqueo = { campo: string; codigo: string; faltan?: string[] };

export const ROTULO_ROL: Record<Rol, string> = { tractora: "Tractora", remolque: "Remolque" };
export const ROTULO_TIPO: Record<TipoOp, string> = { REPARACION: "Reparación", SUSTITUCION: "Sustitución", DESMONTAJE: "Desmontaje" };
export const LETRA_TIPO: Record<TipoOp, string> = { REPARACION: "R", SUSTITUCION: "S", DESMONTAJE: "D" };

export const FILTROS: { id: FiltroBandeja; texto: string }[] = [
  { id: "PENDIENTE_VALIDAR", texto: "Por validar" },
  { id: "CONFLICTO", texto: "Conflictos" },
  { id: "VALIDADA", texto: "Validadas" },
  { id: "RECHAZADA", texto: "Rechazadas" },
];

export const ROTULO_FOTO: Record<string, string> = {
  tc_antes: "Antes", tc_despues: "Después", tc_dot: "DOT", tc_profundimetro: "Profundímetro",
  tc_serie: "Serie / DOT entrante", tc_dano: "Daño", tc_km: "Cuadro (km)",
};

/** `E2_IZQ_EXT` → `E2 IZQ EXT`. */
export const codigoLegible = (c: string) => c.replace(/_/g, " ");

/** Chip del estado (§7.6 del diseño). Nunca dice «sincronizada» en simulacro. */
export function chipEstado(op: Pick<OperacionTc, "estado" | "estadoSync" | "aviso">): { texto: string; clase: string } {
  if (op.estado === "VALIDADA") {
    switch (op.estadoSync) {
      case "CONFLICTO": return { texto: "Conflicto · revalidar", clase: "border-rose-400/60 bg-rose-500/15 text-rose-200" };
      case "PENDIENTE": return { texto: "En cola", clase: "border-sky-400/50 bg-sky-500/15 text-sky-200" };
      case "ENVIADA": return { texto: "Enviada", clase: "border-cyan-400/50 bg-cyan-500/15 text-cyan-200" };
      case "CONFIRMADA": return { texto: "Confirmada por TC", clase: "border-emerald-400/50 bg-emerald-500/15 text-emerald-200" };
      case "ERROR": return { texto: "Error de envío", clase: "border-orange-400/60 bg-orange-500/15 text-orange-200" };
      default: return { texto: "Validada · no enviada", clase: "border-dashed border-violet-400/60 bg-violet-500/10 text-violet-200" };
    }
  }
  if (op.estado === "PENDIENTE_VALIDAR") return { texto: "Pendiente de validar", clase: "border-amber-400/60 bg-amber-500/15 text-amber-200" };
  if (op.estado === "RECHAZADA") return { texto: "Rechazada", clase: "border-rose-400/60 bg-rose-500/15 text-rose-200" };
  if (op.estado === "ANULADA") return { texto: "Anulada", clase: "border-slate-600 bg-slate-800 text-slate-400" };
  return op.aviso
    ? { texto: "Devuelta a revisión", clase: "border-amber-400/60 bg-amber-500/10 text-amber-200" }
    : { texto: "Borrador", clase: "border-slate-600 bg-slate-800 text-slate-300" };
}

export const TEXTO_BLOQUEO: Record<string, string> = {
  vehiculo_cambiado: "El vehículo vinculado ha cambiado: hay que recomprobar la operación.",
  montaje_cambiado: "La rueda cambió en TyreControl: hay que recomprobar la operación.",
  destino_por_confirmar: "Falta confirmar el destino del neumático retirado.",
  fotos_obligatorias: "Faltan fotos obligatorias",
  obligatorio: "Falta un dato obligatorio",
  confirmar_almacen: "Falta confirmar que el neumático va al almacén del cliente.",
};

export function textoBloqueo(b: Bloqueo): string {
  if (b.codigo === "fotos_obligatorias") {
    return `${TEXTO_BLOQUEO.fotos_obligatorias}: ${(b.faltan ?? []).map((k) => ROTULO_FOTO[k] ?? k).join(", ")}.`;
  }
  if (b.codigo === "obligatorio") return `${TEXTO_BLOQUEO.obligatorio}: ${b.campo.replace(/^datos\./, "")}.`;
  return TEXTO_BLOQUEO[b.codigo] ?? `${b.campo}: ${b.codigo}`;
}

export type Aviso = { tono: "error" | "conflicto" | "ok"; titulo: string; detalle?: string };

/**
 * El mensaje de una respuesta de validar / rechazar / revalidar. Los 409 de
 * conflicto explican qué ha pasado y qué hacer: no se ha validado nada.
 */
export function mensajeRespuesta(status: number, body: { error?: string; motivo?: string; campo?: string; errores?: Bloqueo[] } | null,
  accion: "validar" | "rechazar" | "revalidar"): Aviso {
  const hecho = { validar: "Operación validada", rechazar: "Operación rechazada", revalidar: "Operación validada de nuevo" }[accion];
  if (status >= 200 && status < 300) {
    return { tono: "ok", titulo: hecho, detalle: accion === "rechazar" ? undefined : "Queda lista para enviarse a TyreControl cuando se enciendan las escrituras. Ahora no se envía nada." };
  }
  const e = body?.error ?? "";
  if (status === 409 && e === "conflicto_tc") {
    return {
      tono: "conflicto",
      titulo: "No se ha validado: la rueda ha cambiado en TyreControl",
      detalle: body?.motivo === "sin_testigo"
        ? "La operación no guardaba qué neumático había montado. Ha vuelto a revisión: hay que recomprobarla con lo que hay ahora en TyreControl y volver a enviarla."
        : "Desde que se preparó la operación, en esa posición hay otro neumático (o ya no hay ninguno). Ha vuelto a revisión: hay que recomprobarla y volver a enviarla a validar.",
    };
  }
  if (status === 409 && e === "vehiculo_cambiado") {
    return {
      tono: "conflicto",
      titulo: "No se ha validado: el vehículo vinculado ha cambiado",
      detalle: "La asistencia ya no apunta al mismo vehículo de TyreControl. La operación ha vuelto a revisión y no se enviará hasta recomprobarla.",
    };
  }
  if (status === 409 && (e === "version_obsoleta" || e === "transicion_no_permitida")) {
    return {
      tono: "conflicto",
      titulo: "Alguien ha cambiado esta operación mientras la revisabas",
      detalle: "No se ha aplicado nada. Se ha recargado con su estado actual: revísala otra vez.",
    };
  }
  if (status === 409 && e === "fuera_de_piloto") return { tono: "error", titulo: "Esta asistencia no está en el piloto de TyreControl." };
  if (status === 422 && e === "no_validable") {
    return { tono: "error", titulo: "Todavía no se puede validar", detalle: (body?.errores ?? []).map(textoBloqueo).join(" ") };
  }
  if (status === 400 && e === "falta_motivo") return { tono: "error", titulo: "Escribe el motivo del rechazo." };
  if (status === 403) return { tono: "error", titulo: "No tienes permiso de validador de neumáticos para esta operación." };
  if (status === 404) return { tono: "error", titulo: "La operación ya no está disponible." };
  if (status === 503) return { tono: "error", titulo: "TyreControl no responde ahora mismo", detalle: "No se ha validado nada. Prueba de nuevo en un momento." };
  return { tono: "error", titulo: "No se ha podido completar la operación." };
}

/** Antigüedad corta: «hace 5 min», «hace 3 h», «hace 2 d». */
export function antiguedad(ms: number | null, ahora = Date.now()): string {
  if (!ms) return "—";
  const min = Math.max(0, Math.round((ahora - ms) / 60_000));
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `hace ${h} h`;
  return `hace ${Math.round(h / 24)} d`;
}

export const ROTULO_FACTURACION: Record<string, string> = {
  sin_validar: "Sin validar", validada: "Validada", pendiente: "Pendiente de envío", enviada: "Enviada",
  confirmada: "Confirmada", error: "Error", conflicto: "Conflicto",
};
export const MOTIVO_FACTURACION: Record<string, string> = {
  sin_operaciones_tc: "Sin operaciones de neumáticos: no depende de TyreControl.",
  validada: "Se podría facturar: todo validado por la oficina.",
  confirmada: "Se podría facturar: todo confirmado por TyreControl.",
  operaciones_sin_validar: "Hay operaciones sin validar.",
  conflicto_tc: "Hay operaciones en conflicto con TyreControl.",
  falta_confirmacion_tc: "La empresa exige confirmación de TyreControl y aún falta.",
};

const ROTULO_ACCION: Record<string, string> = {
  "tc.rueda.creada": "Creada", "tc.rueda.editada": "Editada", "tc.rueda.recomprobada": "Recomprobada con TC",
  "tc.rueda.enviada_validar": "Enviada a validar", "tc.rueda.validada": "Validada", "tc.rueda.revalidada": "Validada de nuevo",
  "tc.rueda.rechazada": "Rechazada", "tc.rueda.anulada": "Anulada", "tc.rueda.a_revision": "Vuelta a revisión",
  "tc.rueda.requiere_rectificacion": "Requiere rectificación", "tc.rueda.convertida_fase0": "Convertida de Fase 0",
};
export const rotuloAccion = (a: string) => ROTULO_ACCION[a] ?? a.replace(/^tc\.rueda\./, "").replace(/_/g, " ");

/** Pares etiqueta/valor de `datos` para enseñarlos. Sin nada desconocido. */
export function filasDatos(tipo: TipoOp, d: Record<string, unknown>): [string, string][] {
  const f: [string, string][] = [];
  const t = (x: unknown) => (x == null || x === "" ? null : String(x).replace(/_/g, " "));
  const add = (k: string, v: unknown) => { const s = t(v); if (s) f.push([k, s]); };
  if (tipo === "REPARACION") { add("Reparación", d.tipoReparacion); add("Resultado", d.resultado); return f; }
  add("Motivo", d.motivoDesmontaje);
  add("Destino del retirado", d.destinoRetirado);
  const e = (d.entrante ?? null) as Record<string, unknown> | null;
  if (tipo === "SUSTITUCION" && e) {
    add("Entra · procedencia", e.procedencia);
    add("Entra · neumático", [e.marca, e.modelo, e.medida].filter(Boolean).join(" ") || null);
    add("Entra · condición", e.condicion);
    add("Entra · proveedor", e.proveedor);
    const id = (e.identidad ?? {}) as Record<string, unknown>;
    add("Entra · DOT", id.dot); add("Entra · serie", id.numeroSerie);
  }
  return f;
}
