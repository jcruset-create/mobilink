/**
 * Lo que puede ver quien abre un enlace público de Assist.
 *
 * ── El problema ─────────────────────────────────────────────────────────────
 *
 * `GET /api/roadside-tracking/:token` y `GET /api/roadside-report/:token`
 * devolvían `normalizeRoadsideAssistanceRow(fila)`: la asistencia ENTERA.
 * Cualquiera con el enlace —que se reenvía por WhatsApp sin fecha de fin—
 * leía las notas internas, el solicitante y su teléfono, la autorización, el
 * expediente de la central, los ids de despacho, la descripción de la avería
 * y todo lo que se añada a la tabla en el futuro.
 *
 * ── La regla ────────────────────────────────────────────────────────────────
 *
 * Lista BLANCA, no negra. Solo sale lo que está escrito aquí. Una columna
 * nueva en `roadside_assistances` no se publica por accidente: hay que
 * añadirla a mano a esta lista, y una prueba (`seguimientoPublico.test.ts`)
 * comprueba que cada campo que usan las páginas públicas está y que nada más
 * sale.
 *
 * Los campos son exactamente los que leen hoy `RoadsideTrackingPage`,
 * `SeguimientoAsistenciaCard` y `RoadsideReportPage`, más el id, el estado y
 * las marcas de tiempo del ciclo. Así las páginas se ven igual que antes.
 */

/** Seguimiento en vivo (`/seguimiento/:token`, `/track/:token` y la tarjeta del panel). */
export const CAMPOS_SEGUIMIENTO = [
  "id",
  "status",
  "plate",
  "plateRemolque",
  "esRemolque",
  "vehicleDescription",
  "address",
  "latitude",
  "longitude",
  "googleMapsUrl",
  "assignedTechName",
  "assignedVehicleName",
  "sinSeguimiento",
  "createdAtMs",
  "assignedAtMs",
  "departedAtMs",
  "arrivedAtPointMs",
  "finishedAtMs",
  "arrivedAtWorkshopMs",
  "cancelledAtMs",
  "updatedAtMs",
  "etaMinutos",
  "etaKm",
  "etaActualizadoAt",
  /*
   * PENDIENTE DE DECISIÓN. La página lo usa para el botón «Llamar». Quitarlo
   * cambiaría lo que ve el cliente, así que se mantiene hasta que se autorice
   * el cambio (ver docs/seguridad/seguimiento-publico.md).
   */
  "customerPhone",
] as const;

/** Informe público (`/informe/:token`). Es el informe del servicio al cliente. */
export const CAMPOS_INFORME = [
  "id",
  "status",
  "plate",
  "plateRemolque",
  "esRemolque",
  "vehicleDescription",
  "address",
  "assignedTechName",
  "assignedVehicleName",
  // Forman parte del informe oficial que firma el conductor.
  "customerName",
  "conductorNombre",
  "conductorDni",
  "createdAtMs",
  "departedAtMs",
  "arrivedAtPointMs",
  "finishedAtMs",
  "arrivedAtWorkshopMs",
  "cancelledAtMs",
  "updatedAtMs",
] as const;

function escoger<K extends string>(fila: Record<string, unknown>, campos: readonly K[]): Record<K, unknown> {
  const out = {} as Record<K, unknown>;
  for (const c of campos) out[c] = fila[c] ?? null;
  return out;
}

/**
 * El teléfono al que llama el botón «Llamar» del seguimiento.
 *
 * Antes era siempre `customerPhone`: el teléfono del propio cliente, es decir,
 * de quien abre el enlace. Lo que el cliente necesita es a quién llamar.
 * Orden:
 *
 *   1. El teléfono del TALLER de la asistencia (`assist_talleres.telefono`),
 *      un número de empresa pensado para atender.
 *   2. Si no hay ninguno configurado, el de siempre (`customerPhone`), para no
 *      cambiar nada hasta que se configure. Hoy (05/12/2026) ningún taller
 *      tiene teléfono, así que el botón sigue igual que antes.
 *
 * El teléfono del técnico NO va aquí: ya tiene su propio botón con su propia
 * política (empresa o taller, nunca el personal; `core/telefonoEmpresa.ts`).
 */
export function telefonoDeAtencion(telefonoTaller: unknown, customerPhone: unknown): string | null {
  const limpio = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return limpio(telefonoTaller) ?? limpio(customerPhone);
}

export function asistenciaParaSeguimiento(fila: Record<string, unknown>) {
  return escoger(fila, CAMPOS_SEGUIMIENTO);
}

export function asistenciaParaInforme(fila: Record<string, unknown>) {
  return escoger(fila, CAMPOS_INFORME);
}

/**
 * Adjuntos que la página de seguimiento NO pinta (audios, vídeos y documentos
 * que llegaron por WhatsApp). Se dejan de mandar: no cambia nada de lo que se
 * ve y deja de circular una URL firmada a un documento que nadie enseña.
 * Es la misma lista que `NON_IMAGE_KINDS` de `RoadsideTrackingPage`, menos la
 * firma, que sí se pinta.
 */
export const TIPOS_FICHERO_NO_PUBLICOS = new Set(["whatsapp_audio", "whatsapp_video", "whatsapp_document"]);

export function ficherosParaSeguimiento<T extends { kind: string }>(filas: T[]): T[] {
  return filas.filter((f) => !TIPOS_FICHERO_NO_PUBLICOS.has(f.kind));
}
