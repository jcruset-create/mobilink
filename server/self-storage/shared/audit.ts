/**
 * Auditoría del módulo (`self_storage_audit_logs`, sólo inserción).
 *
 * Se escribe en la MISMA transacción que el cambio: un cambio de precio sin
 * su rastro, o un rastro de un cambio que luego hizo ROLLBACK, son dos formas
 * de mentir. Por eso recibe el cliente de la transacción y lanza si falla.
 */

import type { Ejecutor } from "./db.ts";
import { ETIQUETA_BLOCK_REASON, type BlockReason } from "../../../src/modules/self-storage/types/enums.ts";

export type Actor = {
  empresaId: string;
  userId: string;
  nombre: string;
  ip?: string | null;
  /** Quién es: un empleado (por defecto si hay userId), un cliente del portal, el sistema o Stripe. */
  tipo?: "staff" | "customer" | "system" | "stripe";
  /** Lo hace el Asistente IA (en la auditoría figura como «system» con su nombre). */
  esIA?: boolean;
};

export type EntradaAuditoria = {
  action: string;
  entityType: string;
  entityId: string | null;
  before?: unknown;
  after?: unknown;
};

export async function auditar(c: Ejecutor, actor: Actor, e: EntradaAuditoria): Promise<void> {
  await c.query(
    `INSERT INTO self_storage_audit_logs
       (empresa_id, actor_type, actor_id, actor_name, action, entity_type, entity_id, before, after, ip)
     VALUES ($1, $10, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      actor.empresaId,
      actor.userId || null,
      actor.nombre || null,
      e.action,
      e.entityType,
      e.entityId,
      e.before === undefined ? null : JSON.stringify(e.before),
      e.after === undefined ? null : JSON.stringify(e.after),
      actor.ip ?? null,
      actor.tipo ?? (actor.userId ? "staff" : "system"),
    ]
  );
  // Historial de estados del contrato: la base apunta cada cambio de situación
  // (disparador), y aquí se completa quién lo ha hecho y por qué. Sólo alcanza
  // a los apuntes de ESTA transacción que aún no lo tienen.
  const motivo = e.entityType === "contract" && e.action.startsWith("contract.") ? motivoDe(e.action, e.after) : null;
  await c.query(
    `UPDATE self_storage_contract_status_history
        SET actor_type = coalesce(actor_type, $2), actor_id = coalesce(actor_id, $3::uuid), actor_name = coalesce(actor_name, $4),
            reason = CASE WHEN contract_id = $5::uuid THEN coalesce(reason, $6) ELSE reason END
      WHERE txid = txid_current() AND empresa_id = $1
        AND (actor_type IS NULL OR (reason IS NULL AND contract_id = $5::uuid AND $6::text IS NOT NULL))`,
    [
      actor.empresaId,
      actor.esIA ? "system" : (actor.tipo ?? (actor.userId ? "staff" : "system")),
      actor.userId || null,
      actor.nombre || null,
      e.entityType === "contract" ? e.entityId : null,
      motivo,
    ]
  );
}

/** El motivo de un cambio de estado, tal como lo dejó escrito quien lo hizo. */
function motivoDe(action: string, after: unknown): string | null {
  const a = after && typeof after === "object" ? (after as Record<string, unknown>) : {};
  // La suspensión guarda el TIPO de bloqueo (un código): se escribe para leer.
  if (action === "contract.suspended") {
    const etiqueta = ETIQUETA_BLOCK_REASON[a.reason as BlockReason];
    return etiqueta ? `Acceso bloqueado: ${etiqueta.toLowerCase()}` : "Acceso bloqueado";
  }
  if (action === "contract.reactivated") return "Sin bloqueos pendientes";
  const m = a.reason ?? a.motivo ?? a.overrideReason;
  return typeof m === "string" && m.trim() ? m.trim().slice(0, 500) : null;
}
/** Sólo los campos que cambian, para no llenar la auditoría de ruido. */
export function diferencias<T extends Record<string, unknown>>(antes: T, despues: Partial<T>): { before: Partial<T>; after: Partial<T> } | null {
  const before: Partial<T> = {};
  const after: Partial<T> = {};
  for (const k of Object.keys(despues) as (keyof T)[]) {
    const a = antes[k];
    const b = despues[k];
    const igual = typeof a === "number" || typeof b === "number" ? Number(a) === Number(b) : JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    if (!igual) {
      before[k] = a;
      after[k] = b as T[keyof T];
    }
  }
  return Object.keys(after).length ? { before, after } : null;
}
