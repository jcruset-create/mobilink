/**
 * Configuración del módulo (`self_storage_settings`): el valor del centro gana
 * al de la empresa, y el de la empresa al valor por defecto del código.
 *
 * Cada clave conocida tiene aquí su valor por defecto y su validación. Una
 * clave que no está en la lista no se puede leer ni guardar: así no aparecen
 * ajustes «fantasma» que nadie sabe qué hacen.
 */

import { z } from "zod";
import type { Ejecutor } from "./db.ts";
import { PROVEEDORES_IA, PROVEEDORES_TELEFONIA, PROVEEDORES_VOZ } from "../integrations/ai/nombres.ts";
import { CONDICIONES_COMERCIALES_DEFECTO, type CondicionesComerciales } from "../domain/comercial.ts";

export const AJUSTES = {
  /**
   * IVA general de la empresa: TIPO (porcentaje, 21.00), nunca una cuota en
   * euros. Lo usan los contratos NUEVOS (que se quedan con una copia) y los
   * conceptos con política `inherit_default`. Cambiarlo no toca contratos ni
   * facturas existentes. Sustituye a `units.default_rental_tax_rate` (0008).
   */
  default_vat_rate: {
    esquema: z.number().min(0).max(100).refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "como mucho dos decimales"),
    defecto: 21,
  },
  /** Minutos que dura una reserva temporal (fase 2/4). */
  "reservations.ttl_minutes": { esquema: z.number().int().min(1).max(24 * 60), defecto: 15 },
  /**
   * Primer cobro SEPA de un cliente NUEVO (fase 2): por defecto NO se da acceso
   * hasta que el cobro se confirma. Un cliente con contrato activo cuyo recibo
   * está en `processing` no se bloquea: eso es otra regla, no esta.
   */
  "billing.first_sepa_payment_access_policy": {
    esquema: z.enum(["wait_for_success", "allow_while_processing"]),
    defecto: "wait_for_success" as "wait_for_success" | "allow_while_processing",
  },
  /**
   * Datos fiscales del EMISOR de las facturas y los contratos. Sin ellos no se
   * emite nada: una factura sin NIF del emisor no es una factura.
   */
  "billing.issuer": {
    esquema: z
      .object({
        name: z.string().trim().min(1).max(200),
        taxId: z.string().trim().min(5).max(20),
        address: z.string().trim().min(1).max(400),
        email: z.string().trim().max(200).optional(),
        phone: z.string().trim().max(40).optional(),
      })
      .nullable(),
    defecto: null as null | { name: string; taxId: string; address: string; email?: string; phone?: string },
  },
  /**
   * Plano público (web del centro): adónde lleva el botón «Ver precio y
   * contratar». Sin enlace no hay botón. El del centro gana al de la empresa.
   */
  "public_plan.contract_url": {
    esquema: z.string().trim().max(500).regex(/^https:\/\/\S+$/, "tiene que ser un enlace https://").nullable(),
    defecto: null as string | null,
  },
  /** Intentos de apertura por persona y minuto (app, enlace temporal, administración). */
  "access.rate_limit_per_minute": { esquema: z.number().int().min(1).max(120), defecto: 6 },
  /**
   * Bloqueo del acceso por impago (paso «bloqueo» del flujo de deuda). La
   * empresa decidió que sea automático; se puede apagar aquí sin tocar
   * código: el flujo sigue avisando y creando tareas, pero no bloquea.
   */
  "access.payment_block_enabled": { esquema: z.boolean(), defecto: true },
  /**
   * Call Center: activación FUNCIONAL por empresa. El interruptor global es
   * la variable SELF_STORAGE_CALL_CENTER_ENABLED (apagarla lo para en todas).
   */
  "call_center.enabled": { esquema: z.boolean(), defecto: false },
  /** Centro que se propone por defecto al registrar una llamada. */
  "call_center.default_center_id": { esquema: z.uuid().nullable(), defecto: null as string | null },
  /**
   * Enlaces que el Call Center da a quien llama («la web vende»). Son de la
   * empresa, no del código: ni TLC ni ninguna marca escrita a mano.
   */
  "call_center.links": {
    esquema: z.object({
      brandName: z.string().trim().max(120).nullable(),
      web: z.url().nullable(),
      calculator: z.url().nullable(),
      contracting: z.url().nullable(),
      virtualVisit: z.url().nullable(),
    }),
    defecto: { brandName: null, web: null, calculator: null, contracting: null, virtualVisit: null } as {
      brandName: string | null;
      web: string | null;
      calculator: string | null;
      contracting: string | null;
      virtualVisit: string | null;
    },
  },
  /** Guardar la transcripción de las llamadas (desactivado por defecto) y cuántos días. */
  "call_center.store_transcripts": { esquema: z.boolean(), defecto: false },
  "call_center.transcript_retention_days": { esquema: z.number().int().min(1).max(730), defecto: 90 },
  /**
   * Grabación de audio: NO disponible hasta conectar telefonía real. El ajuste
   * existe para que el «no» sea explícito y no se pueda encender sin querer.
   */
  "call_center.store_audio": { esquema: z.literal(false), defecto: false as const },
  /**
   * Asistente IA: activación FUNCIONAL por empresa (el interruptor global es
   * SELF_STORAGE_AI_ASSISTANT_ENABLED). Apagarlo no afecta al Call Center.
   */
  "ai_assistant.enabled": { esquema: z.boolean(), defecto: false },
  /** Cómo se atiende: sólo IA, sólo humano o IA con humano detrás (escalado). */
  "ai_assistant.mode": { esquema: z.enum(["ai", "human", "hybrid"]), defecto: "hybrid" as "ai" | "human" | "hybrid" },
  /** Proveedores. Nunca claves aquí: viven en variables de entorno. */
  "ai_assistant.provider": { esquema: z.enum(PROVEEDORES_IA), defecto: "mock" as (typeof PROVEEDORES_IA)[number] },
  "ai_assistant.fallback_provider": { esquema: z.enum(PROVEEDORES_IA).nullable(), defecto: null as (typeof PROVEEDORES_IA)[number] | null },
  "ai_assistant.voice_provider": { esquema: z.enum(PROVEEDORES_VOZ).nullable(), defecto: null as (typeof PROVEEDORES_VOZ)[number] | null },
  "ai_assistant.telephony_provider": { esquema: z.enum(PROVEEDORES_TELEFONIA).nullable(), defecto: null as (typeof PROVEEDORES_TELEFONIA)[number] | null },
  /** Idiomas en los que atiende (sigue el de quien llama si está aquí). */
  "ai_assistant.languages": { esquema: z.array(z.string().regex(/^[a-z]{2}$/)).min(1).max(10), defecto: ["es", "ca"] as string[] },
  /** Guardar la conversación (por defecto NO) y el resumen (por defecto sí). */
  "ai_assistant.store_transcripts": { esquema: z.boolean(), defecto: false },
  "ai_assistant.store_summary": { esquema: z.boolean(), defecto: true },
  /** Pasar a una persona cuando hace falta. Apagado, se remite a la web y se marca para revisión. */
  "ai_assistant.human_escalation": { esquema: z.boolean(), defecto: true },
  /** Reglas propias de la empresa (las obligatorias van en el código y no se pueden quitar). */
  "ai_assistant.extra_rules": { esquema: z.array(z.string().trim().min(1).max(300)).max(30), defecto: [] as string[] },
  /** Herramientas activadas y si piden confirmación. Por defecto sólo las de lectura. */
  "ai_assistant.tools": {
    esquema: z.record(z.string().regex(/^[a-z][a-z0-9_]{1,59}$/), z.object({ active: z.boolean(), requiresConfirmation: z.boolean() })),
    defecto: {} as Record<string, { active: boolean; requiresConfirmation: boolean }>,
  },
  /** Límite de vueltas por sesión (coste acotado). */
  "ai_assistant.max_turns": { esquema: z.number().int().min(1).max(100), defecto: 30 },
  /** Series de numeración: facturas, rectificativas y contratos. */
  "billing.invoice_series": { esquema: z.string().regex(/^[A-Z]{1,5}$/), defecto: "F" },
  "billing.rectifying_series": { esquema: z.string().regex(/^[A-Z]{1,5}$/), defecto: "R" },
  "contracts.series": { esquema: z.string().regex(/^[A-Z]{1,5}$/), defecto: "C" },
  /** Días hasta el vencimiento de una factura de cobro manual (transferencia/efectivo). */
  "billing.due_days": { esquema: z.number().int().min(0).max(120), defecto: 7 },
  /**
   * Flujo de deuda, en días desde el impago (día 0): aviso, recordatorio,
   * requerimiento, bloqueo automático del acceso, aviso formal y las dos
   * tareas de revisión humana (posible resolución y reclamación legal). Los
   * valores guardados antes del flujo completo siguen valiendo: lo que les
   * falta toma el valor por defecto.
   */
  "dunning.policy": {
    esquema: z.object({
      firstNoticeDays: z.number().int().min(0).max(365),
      secondNoticeDays: z.number().int().min(0).max(365),
      suspendDays: z.number().int().min(0).max(365),
      demandDays: z.number().int().min(0).max(365).default(10),
      formalNoticeDays: z.number().int().min(0).max(365).default(20),
      resolutionReviewDays: z.number().int().min(0).max(365).default(30),
      legalReviewDays: z.number().int().min(0).max(365).default(45),
    }),
    defecto: { firstNoticeDays: 1, secondNoticeDays: 5, suspendDays: 10, demandDays: 10, formalNoticeDays: 20, resolutionReviewDays: 30, legalReviewDays: 45 },
  },
  /**
   * Condiciones comerciales por defecto (duración, preaviso, fianza,
   * devolución, aviso de subida). Ver domain/comercial.ts.
   */
  "contracts.commercial_terms": {
    esquema: z.strictObject({
      minDurationMonths: z.number().int().min(1).max(120),
      autoRenewal: z.boolean(),
      noticeDays: z.number().int().min(0).max(365),
      depositMonths: z.number().min(0).max(12).refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "como mucho dos decimales"),
      depositRefundDays: z.number().int().min(0).max(365),
      priceIncreaseNoticeDays: z.number().int().min(0).max(365),
      annualCpiRevision: z.boolean(),
    }),
    defecto: CONDICIONES_COMERCIALES_DEFECTO as CondicionesComerciales,
  },
  /** Días que vale el enlace de firma que se envía al cliente. */
  "contracts.signature_link_days": { esquema: z.number().int().min(1).max(60), defecto: 7 },
  /** Condiciones generales que se imprimen en el contrato, con su versión. */
  "contracts.terms_version": { esquema: z.string().trim().min(1).max(40), defecto: "v1" },
  "contracts.terms_text": {
    esquema: z.string().trim().min(1).max(50_000),
    defecto: [
      "1. Objeto. El arrendador cede al cliente el uso del trastero indicado para guardar bienes muebles de lícito comercio.",
      "2. Duración. El contrato se renueva por meses salvo preaviso de cualquiera de las partes.",
      "3. Precio y pago. La cuota mensual se factura por adelantado en el día de facturación indicado. El impago permite al arrendador suspender el acceso al trastero según los plazos comunicados al cliente.",
      "4. Fianza. La fianza se devuelve al finalizar el contrato, una vez comprobado el estado del trastero y saldadas las deudas.",
      "5. Uso. Queda prohibido almacenar materiales peligrosos, perecederos, ilegales o animales.",
      "6. Acceso. El acceso se realiza con los medios facilitados por el arrendador y en el horario del centro.",
      "Estas condiciones son un texto de ejemplo: sustitúyalas por las revisadas por su asesoría en Configuración.",
    ].join("\n\n"),
  },
} as const;

export type ClaveAjuste = keyof typeof AJUSTES;
export type ValorAjuste<K extends ClaveAjuste> = z.infer<(typeof AJUSTES)[K]["esquema"]>;

export function esClaveAjuste(k: string): k is ClaveAjuste {
  return Object.prototype.hasOwnProperty.call(AJUSTES, k);
}

/** Todos los ajustes de la empresa (o del centro), con su valor efectivo. */
export async function leerTodos(db: Ejecutor, empresaId: string, centerId: string | null) {
  const out: Record<string, { value: unknown; isDefault: boolean }> = {};
  for (const k of Object.keys(AJUSTES) as ClaveAjuste[]) {
    const { rows } = await db.query(
      `SELECT 1 FROM self_storage_settings WHERE empresa_id = $1 AND key = $2 AND (center_id = $3 OR center_id IS NULL) LIMIT 1`,
      [empresaId, k, centerId]
    );
    out[k] = { value: await leerAjuste(db, empresaId, centerId, k), isDefault: rows.length === 0 };
  }
  return out;
}

/** Guarda un ajuste (validado). center_id NULL = valor de la empresa. */
export async function guardarAjuste(db: Ejecutor, empresaId: string, centerId: string | null, clave: ClaveAjuste, valor: unknown, userId: string | null) {
  const r = AJUSTES[clave].esquema.safeParse(valor);
  if (!r.success) {
    const { ErrorSelfStorage } = await import("../errors.ts");
    throw new ErrorSelfStorage("AJUSTE_NO_VALIDO", `Valor no válido para «${clave}»: ${r.error.issues[0]?.message ?? ""}`, 422);
  }
  // Los plazos del flujo de deuda tienen que ir en orden: se rechaza al guardar
  // (al leer no, para que un valor antiguo no pare el motor: allí se ordena).
  if (clave === "dunning.policy") {
    const { validarPolitica } = await import("../domain/impagos.ts");
    validarPolitica(r.data as Parameters<typeof validarPolitica>[0]);
  }
  await db.query(
    `INSERT INTO self_storage_settings (empresa_id, center_id, key, value, updated_by)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (empresa_id, COALESCE(center_id, '00000000-0000-0000-0000-000000000000'::uuid), key)
     DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [empresaId, centerId, clave, JSON.stringify(r.data), userId]
  );
  return r.data;
}

export async function leerAjuste<K extends ClaveAjuste>(
  db: Ejecutor,
  empresaId: string,
  centerId: string | null,
  clave: K
): Promise<ValorAjuste<K>> {
  const { rows } = await db.query(
    `SELECT value FROM self_storage_settings
      WHERE empresa_id = $1 AND key = $2 AND (center_id = $3 OR center_id IS NULL)
      ORDER BY center_id NULLS LAST
      LIMIT 1`,
    [empresaId, clave, centerId]
  );
  const def = AJUSTES[clave];
  if (!rows.length) return def.defecto as ValorAjuste<K>;
  const r = def.esquema.safeParse(rows[0].value);
  // Un valor corrupto en la base no tumba la operación: se usa el defecto y se avisa.
  if (!r.success) {
    console.warn(`[Self Storage] ajuste ${clave} no válido en la base; se usa el valor por defecto`);
    return def.defecto as ValorAjuste<K>;
  }
  return r.data as ValorAjuste<K>;
}
