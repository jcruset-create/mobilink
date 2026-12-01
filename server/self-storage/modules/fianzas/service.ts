/**
 * Fianzas: la ficha de cada fianza, su estado y su historial.
 *
 * La fianza entra con la primera factura (línea `deposit`, aparte de la
 * renta). Desde entonces:
 *
 *   · al pagarse esa factura → cobrada (automático, venga el pago de Stripe o
 *     de un empleado);
 *   · al acabar el contrato → pendiente de devolución, con fecha límite
 *     (`depositRefundDays` días naturales desde la entrega del trastero);
 *   · se puede retener (revisión, daños, discrepancia) y levantar la retención;
 *   · con el contrato acabado: deducciones justificadas, aplicación a facturas
 *     pendientes del cliente y devoluciones, hasta dejarla liquidada.
 *
 * Nada de esto lo decide el frontend: cada paso lo comprueba el servidor,
 * deja un movimiento en el historial (que no se modifica) y su auditoría.
 * Cuando queda liquidada, se envía al cliente el detalle por correo.
 */

import type { PoolClient } from "pg";
import { auditar, type Actor } from "../../shared/audit.ts";
import { enTx, pool, type Ejecutor } from "../../shared/db.ts";
import { leerAjuste } from "../../shared/settings.ts";
import { hoyMadrid } from "../../shared/numeracion.ts";
import * as archivos from "../../shared/archivos.ts";
import { ErrorSelfStorage, noExiste } from "../../errors.ts";
import { exigirMotivo } from "../contratos/activacion.ts";
import { enviarAhora } from "../notificaciones/service.ts";
import {
  admiteDevolucion,
  admiteLiquidacion,
  admiteRetencion,
  estadoTrasMovimiento,
  fechaLimiteDevolucion,
  fianzaLiquidada,
  saldo,
  type CategoriaDeduccion,
  type EstadoFianza,
} from "../../domain/fianzas.ts";

export const ETIQUETA_CATEGORIA: Record<CategoriaDeduccion, string> = {
  damage: "Daños imputables al cliente",
  cleaning: "Limpieza extraordinaria",
  access_device: "Dispositivo de acceso perdido o dañado",
  legal_costs: "Gastos por incumplimiento del contrato",
  other: "Otros",
};
const ETIQUETA_DEVOLUCION = { bank_transfer: "transferencia", cash: "efectivo", card: "devolución a la tarjeta" } as const;

const eur = (v: number) => `${Number(v).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const fecha = (d: string | Date) => new Date(d).toLocaleDateString("es-ES", { timeZone: "Europe/Madrid" });

/** Tipos de fichero admitidos como justificante (fotos y documentos). */
export const TIPOS_ADJUNTO: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};
export const MAX_ADJUNTO = 10 * 1024 * 1024;

type Fila = {
  id: string;
  empresa_id: string;
  contract_id: string;
  customer_id: string;
  status: EstadoFianza;
  amount: number;
  collected: number;
  deducted: number;
  applied: number;
  refunded: number;
  held_from: EstadoFianza | null;
  refund_due_date: string | null;
  contract_status: string;
  contract_number: string;
  center_id: string;
  unit_code: string;
  email: string | null;
  customer_name: string;
};

const SELECT_FILA = `
  SELECT d.id, d.empresa_id, d.contract_id, d.customer_id, d.status, d.amount::float8 AS amount,
         d.collected_amount::float8 AS collected, d.deducted_amount::float8 AS deducted,
         d.applied_amount::float8 AS applied, d.refunded_amount::float8 AS refunded, d.held_from,
         to_char(d.refund_due_date,'YYYY-MM-DD') AS refund_due_date,
         k.status::text AS contract_status, k.contract_number, k.center_id, u.code AS unit_code, cu.email,
         CASE WHEN cu.customer_type = 'company' THEN cu.company_name ELSE btrim(coalesce(cu.first_name,'') || ' ' || coalesce(cu.last_name,'')) END AS customer_name
    FROM self_storage_deposits d
    JOIN self_storage_contracts k ON k.id = d.contract_id
    JOIN self_storage_units u ON u.id = k.storage_unit_id
    JOIN self_storage_customers cu ON cu.id = d.customer_id`;

async function bloquear(c: Ejecutor, empresaId: string, id: string): Promise<Fila> {
  const { rows } = await c.query(`${SELECT_FILA} WHERE d.empresa_id = $1 AND d.id = $2 FOR UPDATE OF d`, [empresaId, id]);
  if (!rows.length) throw noExiste("La fianza");
  return rows[0];
}

const importes = (f: Pick<Fila, "collected" | "deducted" | "applied" | "refunded">) => ({ collected: f.collected, deducted: f.deducted, applied: f.applied, refunded: f.refunded });
const contratoAcabado = (f: Fila) => f.contract_status === "terminated" || f.contract_status === "cancelled";

async function movimiento(
  c: Ejecutor,
  actor: Actor,
  f: Pick<Fila, "id" | "empresa_id">,
  m: {
    kind: string;
    amount?: number | null;
    before?: string | null;
    after?: string | null;
    category?: string | null;
    description?: string | null;
    invoiceId?: string | null;
    paymentId?: string | null;
    refundMethod?: string | null;
    refundReference?: string | null;
  }
): Promise<string> {
  const { rows } = await c.query(
    `INSERT INTO self_storage_deposit_movements
       (empresa_id, deposit_id, kind, amount, status_before, status_after, category, description, invoice_id, payment_id,
        refund_method, refund_reference, created_by, actor_type)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [
      f.empresa_id, f.id, m.kind, m.amount ?? null, m.before ?? null, m.after ?? null, m.category ?? null, m.description ?? null,
      m.invoiceId ?? null, m.paymentId ?? null, m.refundMethod ?? null, m.refundReference ?? null,
      actor.userId || null, actor.tipo ?? (actor.userId ? "staff" : "system"),
    ]
  );
  return rows[0].id;
}

// ── Lo que pasa solo ─────────────────────────────────────────────────────────

/**
 * Se ha cobrado una factura: si llevaba la fianza, queda cobrada. Lo llama
 * `aplicarCobro` (Stripe o pago registrado), en su misma transacción.
 */
export async function alCobrarFactura(c: Ejecutor, actor: Actor, invoiceId: string): Promise<void> {
  const { rows } = await c.query(
    `SELECT i.contract_id, i.empresa_id, sum(it.total)::float8 AS importe
       FROM self_storage_invoices i JOIN self_storage_invoice_items it ON it.invoice_id = i.id
      WHERE i.id = $1 AND it.item_type = 'deposit' AND i.contract_id IS NOT NULL
      GROUP BY i.contract_id, i.empresa_id`,
    [invoiceId]
  );
  if (!rows.length || !(rows[0].importe > 0)) return;
  const { rows: d } = await c.query(
    `SELECT id, empresa_id, status FROM self_storage_deposits WHERE empresa_id = $1 AND contract_id = $2 FOR UPDATE`,
    [rows[0].empresa_id, rows[0].contract_id]
  );
  if (!d.length || d[0].status !== "pending_collection") return;
  await c.query(
    `UPDATE self_storage_deposits SET status = 'collected', collected_amount = $2, collected_at = now(), collected_invoice_id = $3, updated_at = now()
      WHERE id = $1`,
    [d[0].id, rows[0].importe, invoiceId]
  );
  await movimiento(c, actor, d[0], { kind: "collected", amount: rows[0].importe, before: "pending_collection", after: "collected", invoiceId });
  await auditar(c, actor, { action: "deposit.collected", entityType: "deposit", entityId: d[0].id, after: { amount: rows[0].importe, invoiceId } });
}

/**
 * El contrato ha acabado: la fianza cobrada pasa a pendiente de devolución,
 * con fecha límite desde la entrega del trastero. Una que nunca se cobró de un
 * contrato cancelado antes de empezar no tiene nada que devolver: desaparece.
 */
export async function alAcabarContrato(c: Ejecutor, actor: Actor, empresaId: string, contractId: string, entrega: string, cancelado: boolean): Promise<void> {
  const { rows } = await c.query(
    `SELECT d.id, d.empresa_id, d.status, k.center_id,
            (SELECT count(*) FROM self_storage_deposit_movements m WHERE m.deposit_id = d.id)::int AS movimientos
       FROM self_storage_deposits d JOIN self_storage_contracts k ON k.id = d.contract_id
      WHERE d.empresa_id = $1 AND d.contract_id = $2 FOR UPDATE OF d`,
    [empresaId, contractId]
  );
  const d = rows[0];
  if (!d) return;
  if (d.status === "pending_collection") {
    if (cancelado && d.movimientos === 0) await c.query(`DELETE FROM self_storage_deposits WHERE id = $1`, [d.id]);
    return;
  }
  if (d.status !== "collected" && d.status !== "held") return;
  const condiciones = await leerAjuste(c, empresaId, d.center_id, "contracts.commercial_terms");
  const limite = fechaLimiteDevolucion(entrega, condiciones.depositRefundDays);
  // Retenida: sigue retenida, pero al levantarla irá a pendiente de devolución.
  const nuevo = d.status === "held" ? "held" : "pending_refund";
  await c.query(
    `UPDATE self_storage_deposits SET status = $2, returned_unit_at = $3, refund_due_date = $4,
            held_from = CASE WHEN status = 'held' THEN 'pending_refund' ELSE held_from END, updated_at = now()
      WHERE id = $1`,
    [d.id, nuevo, entrega, limite]
  );
  await movimiento(c, actor, d, {
    kind: "contract_ended",
    before: d.status,
    after: nuevo,
    description: `Trastero entregado el ${fecha(entrega)}; devolución, como tarde, el ${fecha(limite)}.`,
  });
  await auditar(c, actor, { action: "deposit.pending_refund", entityType: "deposit", entityId: d.id, after: { status: nuevo, refundDueDate: limite } });
}

// ── Consultas ────────────────────────────────────────────────────────────────

const CAMPOS_FICHA = `
  d.id, d.contract_id AS "contractId", d.customer_id AS "customerId", d.status, d.amount::float8 AS amount,
  d.collected_amount::float8 AS "collectedAmount", d.deducted_amount::float8 AS "deductedAmount",
  d.applied_amount::float8 AS "appliedAmount", d.refunded_amount::float8 AS "refundedAmount",
  (d.collected_amount - d.deducted_amount - d.applied_amount - d.refunded_amount)::float8 AS balance,
  d.collected_at AS "collectedAt", d.collected_invoice_id AS "collectedInvoiceId",
  to_char(d.returned_unit_at,'YYYY-MM-DD') AS "returnedUnitAt", to_char(d.refund_due_date,'YYYY-MM-DD') AS "refundDueDate",
  d.hold_reason AS "holdReason", d.settled_at AS "settledAt", d.statement_sent_at AS "statementSentAt",
  d.created_at AS "createdAt", d.updated_at AS "updatedAt",
  k.contract_number AS "contractNumber", k.status::text AS "contractStatus", u.code AS "unitCode", ce.name AS "centerName",
  CASE WHEN cu.customer_type = 'company' THEN cu.company_name ELSE btrim(coalesce(cu.first_name,'') || ' ' || coalesce(cu.last_name,'')) END AS "customerName",
  (d.refund_due_date IS NOT NULL AND d.refund_due_date < $HOY::date
     AND d.status IN ('held','pending_refund','partially_refunded')
     AND d.collected_amount - d.deducted_amount - d.applied_amount - d.refunded_amount > 0) AS overdue`;
const FROM_FICHA = `
  FROM self_storage_deposits d
  JOIN self_storage_contracts k ON k.id = d.contract_id
  JOIN self_storage_units u ON u.id = k.storage_unit_id
  JOIN self_storage_centers ce ON ce.id = k.center_id
  JOIN self_storage_customers cu ON cu.id = d.customer_id`;

export async function obtener(empresaId: string, id: string, db: Ejecutor = pool) {
  const { rows } = await db.query(`SELECT ${CAMPOS_FICHA.replace("$HOY", "$3")} ${FROM_FICHA} WHERE d.empresa_id = $1 AND d.id = $2`, [empresaId, id, hoyMadrid()]);
  if (!rows.length) throw noExiste("La fianza");
  const movimientos = await db.query(
    `SELECT m.id, m.kind, m.amount::float8 AS amount, m.status_before AS "statusBefore", m.status_after AS "statusAfter",
            m.category, m.description, m.invoice_id AS "invoiceId", i.invoice_number AS "invoiceNumber",
            m.refund_method AS "refundMethod", m.refund_reference AS "refundReference",
            m.created_by AS "createdBy", m.actor_type AS "actorType", m.created_at AS "createdAt"
       FROM self_storage_deposit_movements m LEFT JOIN self_storage_invoices i ON i.id = m.invoice_id AND i.empresa_id = m.empresa_id
      WHERE m.deposit_id = $1 ORDER BY m.created_at, m.id`,
    [id]
  );
  const adjuntos = await db.query(
    `SELECT id, movement_id AS "movementId", file_name AS "fileName", content_type AS "contentType", size_bytes AS "sizeBytes",
            description, created_at AS "createdAt"
       FROM self_storage_deposit_attachments WHERE deposit_id = $1 ORDER BY created_at, id`,
    [id]
  );
  const ultimaDeduccion = movimientos.rows.filter((m) => m.kind === "deduction" || m.kind === "applied_to_debt").at(-1)?.createdAt ?? null;
  const ficha = rows[0];
  return {
    ...ficha,
    movements: movimientos.rows,
    attachments: adjuntos.rows,
    // Hay deducciones que el cliente aún no ha recibido por escrito.
    statementPending: !!ultimaDeduccion && (!ficha.statementSentAt || new Date(ficha.statementSentAt) < new Date(ultimaDeduccion)),
  };
}

/** La fianza de un contrato (o null si no tiene). Otra empresa: 404. */
export async function deContrato(empresaId: string, contractId: string) {
  const { rows } = await pool.query(
    `SELECT k.id, d.id AS deposit_id FROM self_storage_contracts k LEFT JOIN self_storage_deposits d ON d.contract_id = k.id
      WHERE k.empresa_id = $1 AND k.id = $2`,
    [empresaId, contractId]
  );
  if (!rows.length) throw noExiste("El contrato");
  return rows[0].deposit_id ? obtener(empresaId, rows[0].deposit_id) : null;
}

export async function listar(empresaId: string, f: { status?: EstadoFianza; centerId?: string; overdue?: boolean; q?: string }) {
  const v: unknown[] = [empresaId, hoyMadrid()];
  const cond = ["d.empresa_id = $1"];
  if (f.status) {
    v.push(f.status);
    cond.push(`d.status = $${v.length}`);
  }
  if (f.centerId) {
    v.push(f.centerId);
    cond.push(`k.center_id = $${v.length}`);
  }
  if (f.q) {
    v.push(`%${f.q.replace(/[%_\\]/g, "\\$&")}%`);
    cond.push(`(k.contract_number ILIKE $${v.length} OR u.code ILIKE $${v.length} OR cu.company_name ILIKE $${v.length}
                 OR (coalesce(cu.first_name,'') || ' ' || coalesce(cu.last_name,'')) ILIKE $${v.length})`);
  }
  const { rows } = await pool.query(
    `SELECT * FROM (SELECT ${CAMPOS_FICHA.replace("$HOY", "$2")} ${FROM_FICHA} WHERE ${cond.join(" AND ")}) x
      ${f.overdue ? "WHERE x.overdue" : ""}
      ORDER BY x.overdue DESC, x."refundDueDate" NULLS LAST, x."createdAt" DESC LIMIT 500`,
    v
  );
  const { rows: t } = await pool.query(
    `SELECT coalesce(sum(collected_amount - deducted_amount - applied_amount - refunded_amount)
                       FILTER (WHERE status IN ('collected','held','pending_refund','partially_refunded')), 0)::float8 AS "heldTotal",
            coalesce(sum(amount) FILTER (WHERE status = 'pending_collection'), 0)::float8 AS "pendingCollectionTotal",
            coalesce(sum(collected_amount - deducted_amount - applied_amount - refunded_amount)
                       FILTER (WHERE status IN ('held','pending_refund','partially_refunded')), 0)::float8 AS "toRefundTotal",
            count(*) FILTER (WHERE refund_due_date < $2::date AND status IN ('held','pending_refund','partially_refunded')
                               AND collected_amount - deducted_amount - applied_amount - refunded_amount > 0)::int AS "overdueCount"
       FROM self_storage_deposits WHERE empresa_id = $1`,
    [empresaId, hoyMadrid()]
  );
  return { items: rows, totals: t[0] };
}

/** Facturas pendientes del cliente que la fianza puede pagar enteras. */
export async function facturasAplicables(empresaId: string, id: string) {
  const f = await obtener(empresaId, id);
  const { rows } = await pool.query(
    `SELECT id, invoice_number AS "invoiceNumber", status, total::float8 AS total, to_char(due_date,'YYYY-MM-DD') AS "dueDate",
            stripe_invoice_id IS NOT NULL AS "byStripe"
       FROM self_storage_invoices
      WHERE empresa_id = $1 AND customer_id = $2 AND status IN ('pending','overdue')
      ORDER BY due_date NULLS LAST, issue_date`,
    [empresaId, f.customerId]
  );
  return rows.map((r) => ({ ...r, coverable: !r.byStripe && r.total <= f.balance }));
}

// ── Acciones del personal ───────────────────────────────────────────────────

export function retener(actor: Actor, id: string, motivo: string) {
  return enTx(async (c) => {
    const f = await bloquear(c, actor.empresaId, id);
    if (!admiteRetencion(f.status)) throw new ErrorSelfStorage("FIANZA_NO_RETENIBLE", "Sólo se retiene una fianza cobrada que aún no se ha liquidado.", 409);
    if (saldo(importes(f)) <= 0) throw new ErrorSelfStorage("FIANZA_SIN_SALDO", "Esta fianza ya no tiene saldo que retener.", 409);
    const razon = exigirMotivo(motivo);
    await c.query(`UPDATE self_storage_deposits SET status = 'held', held_from = $2, hold_reason = $3, updated_at = now() WHERE id = $1`, [id, f.status, razon]);
    await movimiento(c, actor, f, { kind: "held", before: f.status, after: "held", description: razon });
    await auditar(c, actor, { action: "deposit.held", entityType: "deposit", entityId: id, before: { status: f.status }, after: { status: "held", reason: razon } });
    return obtener(actor.empresaId, id, c);
  });
}

export function liberar(actor: Actor, id: string, motivo: string) {
  return enTx(async (c) => {
    const f = await bloquear(c, actor.empresaId, id);
    if (f.status !== "held") throw new ErrorSelfStorage("FIANZA_NO_RETENIDA", "Esta fianza no está retenida.", 409);
    const razon = exigirMotivo(motivo);
    // Vuelve a donde estaba; si el contrato acabó mientras tanto, a pendiente de devolución.
    let vuelta: EstadoFianza = f.held_from ?? "collected";
    if (contratoAcabado(f) && vuelta === "collected") vuelta = "pending_refund";
    if (f.refunded > 0) vuelta = "partially_refunded";
    await c.query(`UPDATE self_storage_deposits SET status = $2, held_from = NULL, hold_reason = NULL, updated_at = now() WHERE id = $1`, [id, vuelta]);
    await movimiento(c, actor, f, { kind: "released", before: "held", after: vuelta, description: razon });
    await auditar(c, actor, { action: "deposit.released", entityType: "deposit", entityId: id, before: { status: "held" }, after: { status: vuelta, reason: razon } });
    return obtener(actor.empresaId, id, c);
  });
}

function exigirLiquidable(f: Fila) {
  if (!contratoAcabado(f)) {
    throw new ErrorSelfStorage(
      "CONTRATO_VIVO",
      "Mientras el contrato sigue vivo, la fianza no se toca: no se puede usar para pagar mensualidades sin autorización expresa y escrita (cláusula 4).",
      409
    );
  }
  if (fianzaLiquidada(f.status, importes(f))) throw new ErrorSelfStorage("FIANZA_LIQUIDADA", "Esta fianza ya está liquidada.", 409);
  if (!admiteLiquidacion(f.status)) throw new ErrorSelfStorage("FIANZA_NO_LIQUIDABLE", "Esta fianza no está pendiente de liquidar.", 409);
}

function exigirImporte(f: Fila, importe: number) {
  const queda = saldo(importes(f));
  if (!(importe > 0)) throw new ErrorSelfStorage("IMPORTE_NO_VALIDO", "El importe tiene que ser mayor que cero.", 422);
  if (Math.round(importe * 100) > Math.round(queda * 100)) {
    throw new ErrorSelfStorage("SUPERA_SALDO", `El importe (${eur(importe)}) supera lo que queda de la fianza (${eur(queda)}).`, 422);
  }
}

/** Después de un movimiento de dinero: nuevo estado y, si queda liquidada, la fecha. */
async function recalcular(c: Ejecutor, id: string, antes: EstadoFianza, f: ReturnType<typeof importes>) {
  const nuevo = estadoTrasMovimiento(antes, f);
  const liquidada = fianzaLiquidada(nuevo, f);
  await c.query(
    `UPDATE self_storage_deposits SET status = $2, settled_at = CASE WHEN $3 THEN now() ELSE settled_at END,
            held_from = CASE WHEN $2 = 'held' THEN held_from ELSE NULL END,
            hold_reason = CASE WHEN $2 = 'held' THEN hold_reason ELSE NULL END, updated_at = now()
      WHERE id = $1`,
    [id, nuevo, liquidada]
  );
  return { nuevo, liquidada };
}

export async function deducir(actor: Actor, id: string, d: { category: CategoriaDeduccion; amount: number; description: string }) {
  const r = await enTx(async (c) => {
    const f = await bloquear(c, actor.empresaId, id);
    exigirLiquidable(f);
    exigirImporte(f, d.amount);
    const justificacion = exigirMotivo(d.description);
    await c.query(`UPDATE self_storage_deposits SET deducted_amount = deducted_amount + $2 WHERE id = $1`, [id, d.amount]);
    const despues = { ...importes(f), deducted: f.deducted + d.amount };
    const { nuevo, liquidada } = await recalcular(c, id, f.status, despues);
    const movementId = await movimiento(c, actor, f, { kind: "deduction", amount: d.amount, before: f.status, after: nuevo, category: d.category, description: justificacion });
    await auditar(c, actor, { action: "deposit.deduction", entityType: "deposit", entityId: id, after: { amount: d.amount, category: d.category, description: justificacion, status: nuevo } });
    return { movementId, liquidada };
  });
  if (r.liquidada) await enviarLiquidacion(actor, id).catch(() => null);
  return { ...(await obtener(actor.empresaId, id)), movementId: r.movementId };
}

export async function aplicarADeuda(actor: Actor, id: string, invoiceId: string) {
  const r = await enTx(async (c) => {
    const f = await bloquear(c, actor.empresaId, id);
    exigirLiquidable(f);
    const { rows } = await c.query(
      `SELECT id, invoice_number, status, total::float8 AS total, stripe_invoice_id, contract_id
         FROM self_storage_invoices WHERE empresa_id = $1 AND id = $2 AND customer_id = $3 FOR UPDATE`,
      [actor.empresaId, invoiceId, f.customer_id]
    );
    const fa = rows[0];
    if (!fa) throw noExiste("La factura");
    if (!["pending", "overdue"].includes(fa.status)) throw new ErrorSelfStorage("FACTURA_NO_COBRABLE", "Esta factura no está pendiente de cobro.", 409);
    if (fa.stripe_invoice_id) {
      throw new ErrorSelfStorage("FACTURA_DE_STRIPE", "Esta factura la cobra Stripe: aplicarle la fianza la dejaría descuadrada con Stripe. Anúlala allí primero.", 409);
    }
    exigirImporte(f, fa.total);
    const { rows: p } = await c.query(
      `INSERT INTO self_storage_payments (empresa_id, customer_id, contract_id, invoice_id, amount, payment_method, status, paid_at, recorded_by, notes)
       VALUES ($1,$2,$3,$4,$5,'deposit','succeeded',now(),$6,$7) RETURNING id`,
      [actor.empresaId, f.customer_id, fa.contract_id, fa.id, fa.total, actor.userId || null, `Aplicado de la fianza del contrato ${f.contract_number}`]
    );
    await c.query(`UPDATE self_storage_deposits SET applied_amount = applied_amount + $2 WHERE id = $1`, [id, fa.total]);
    const despues = { ...importes(f), applied: f.applied + fa.total };
    const { nuevo, liquidada } = await recalcular(c, id, f.status, despues);
    await movimiento(c, actor, f, {
      kind: "applied_to_debt",
      amount: fa.total,
      before: f.status,
      after: nuevo,
      invoiceId: fa.id,
      paymentId: p[0].id,
      description: `Aplicada a la factura ${fa.invoice_number}`,
    });
    await auditar(c, actor, { action: "deposit.applied_to_debt", entityType: "deposit", entityId: id, after: { invoiceId: fa.id, amount: fa.total, paymentId: p[0].id, status: nuevo } });
    const { aplicarCobro } = await import("../pagos/service.ts");
    await aplicarCobro(c, actor, fa.id);
    return { liquidada };
  });
  if (r.liquidada) await enviarLiquidacion(actor, id).catch(() => null);
  return obtener(actor.empresaId, id);
}

export async function devolver(actor: Actor, id: string, d: { amount: number; method: keyof typeof ETIQUETA_DEVOLUCION; reference?: string | null; refundedOn?: string | null }) {
  const r = await enTx(async (c) => {
    const f = await bloquear(c, actor.empresaId, id);
    exigirLiquidable(f);
    if (!admiteDevolucion(f.status)) throw new ErrorSelfStorage("FIANZA_RETENIDA", "La fianza está retenida: levanta la retención antes de devolverla.", 409);
    exigirImporte(f, d.amount);
    const dia = d.refundedOn ?? hoyMadrid();
    if (dia > hoyMadrid()) throw new ErrorSelfStorage("FECHA_FUTURA", "La devolución no puede tener fecha futura: se registra cuando se ha hecho.", 422);
    await c.query(`UPDATE self_storage_deposits SET refunded_amount = refunded_amount + $2 WHERE id = $1`, [id, d.amount]);
    const despues = { ...importes(f), refunded: f.refunded + d.amount };
    const { nuevo, liquidada } = await recalcular(c, id, f.status, despues);
    await movimiento(c, actor, f, {
      kind: "refund",
      amount: d.amount,
      before: f.status,
      after: nuevo,
      refundMethod: d.method,
      refundReference: d.reference?.trim() || null,
      description: `Devuelto por ${ETIQUETA_DEVOLUCION[d.method]} el ${fecha(dia)}`,
    });
    await auditar(c, actor, { action: "deposit.refunded", entityType: "deposit", entityId: id, after: { amount: d.amount, method: d.method, reference: d.reference ?? null, date: dia, status: nuevo } });
    return { liquidada };
  });
  if (r.liquidada) await enviarLiquidacion(actor, id).catch(() => null);
  return obtener(actor.empresaId, id);
}

/**
 * Envía al cliente, por escrito, el detalle de la fianza: lo cobrado, cada
 * deducción con su motivo, lo aplicado a facturas y lo devuelto (cláusula 4:
 * toda deducción se justifica y se comunica).
 */
export async function enviarLiquidacion(actor: Actor, id: string) {
  const f = await obtener(actor.empresaId, id);
  const { rows } = await pool.query(`SELECT email FROM self_storage_customers WHERE empresa_id = $1 AND id = $2`, [actor.empresaId, f.customerId]);
  const email = rows[0]?.email as string | null;
  if (!email) throw new ErrorSelfStorage("SIN_EMAIL", "El cliente no tiene correo electrónico.", 422);
  const emisor = await leerAjuste(pool, actor.empresaId, null, "billing.issuer").catch(() => null);
  const lineas = [
    `Hola, ${f.customerName}:`,
    "",
    `Este es el detalle de la fianza del contrato ${f.contractNumber} (trastero ${f.unitCode}, ${f.centerName}).`,
    "",
    `Fianza cobrada: ${eur(f.collectedAmount)}`,
  ];
  const deducciones = f.movements.filter((m: { kind: string }) => m.kind === "deduction");
  if (deducciones.length) {
    lineas.push("", "Deducciones:");
    for (const m of deducciones) lineas.push(`  · ${ETIQUETA_CATEGORIA[m.category as CategoriaDeduccion]}: ${eur(m.amount)}. ${m.description}`);
  }
  const aplicadas = f.movements.filter((m: { kind: string }) => m.kind === "applied_to_debt");
  if (aplicadas.length) {
    lineas.push("", "Aplicado a facturas pendientes:");
    for (const m of aplicadas) lineas.push(`  · Factura ${m.invoiceNumber ?? ""}: ${eur(m.amount)}`);
  }
  const devoluciones = f.movements.filter((m: { kind: string }) => m.kind === "refund");
  if (devoluciones.length) {
    lineas.push("", "Devuelto:");
    for (const m of devoluciones) lineas.push(`  · ${eur(m.amount)}. ${m.description}`);
  }
  lineas.push("", `Pendiente de devolver: ${eur(f.balance)}`);
  if (f.balance > 0 && f.refundDueDate) lineas.push(`Fecha límite de devolución: ${fecha(f.refundDueDate)}`);
  if (f.attachments.length) lineas.push("", "Los justificantes de las deducciones están a tu disposición si los pides.");
  lineas.push("", `Si tienes cualquier duda sobre esta liquidación, responde a este correo${emisor?.name ? ` o contacta con ${emisor.name}` : ""}.`);
  const enviado = await enviarAhora(email, `Liquidación de tu fianza · contrato ${f.contractNumber}`, lineas.join("\n"));
  if (!enviado) throw new ErrorSelfStorage("CORREO_NO_ENVIADO", "No se ha podido enviar el correo: revisa la configuración del envío de correo.", 503);
  await enTx(async (c) => {
    const fila = await bloquear(c, actor.empresaId, id);
    await c.query(`UPDATE self_storage_deposits SET statement_sent_at = now() WHERE id = $1`, [id]);
    await movimiento(c, actor, fila, { kind: "statement_sent", description: `Detalle enviado a ${email}` });
    await auditar(c, actor, { action: "deposit.statement_sent", entityType: "deposit", entityId: id, after: { to: email } });
  });
  return obtener(actor.empresaId, id);
}

// ── Justificantes ───────────────────────────────────────────────────────────

/** Comprueba que el contenido es de verdad del tipo que dice (por sus primeros bytes). */
export function tipoReal(b: Buffer): string | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (b.length >= 5 && b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  return null;
}

export async function adjuntar(actor: Actor, id: string, d: { nombre: string; tipo: string; contenido: Buffer; movementId?: string | null; descripcion?: string | null }) {
  if (!d.contenido.length) throw new ErrorSelfStorage("FICHERO_VACIO", "El fichero está vacío.", 422);
  if (d.contenido.length > MAX_ADJUNTO) throw new ErrorSelfStorage("FICHERO_GRANDE", "El fichero supera los 10 MB.", 413);
  const tipo = tipoReal(d.contenido);
  if (!tipo || !TIPOS_ADJUNTO[tipo]) throw new ErrorSelfStorage("TIPO_NO_ADMITIDO", "Sólo se admiten fotos (JPG, PNG, WebP) y PDF.", 415);
  const nombre = (d.nombre || `justificante.${TIPOS_ADJUNTO[tipo]}`).replace(/[^\p{L}\p{N} ._()-]/gu, "_").slice(0, 120);
  return enTx(async (c: PoolClient) => {
    const f = await bloquear(c, actor.empresaId, id);
    if (d.movementId) {
      const { rows } = await c.query(`SELECT 1 FROM self_storage_deposit_movements WHERE id = $1 AND deposit_id = $2`, [d.movementId, id]);
      if (!rows.length) throw noExiste("El movimiento");
    }
    const huella = archivos.sha256(d.contenido);
    const ruta = `${actor.empresaId}/fianzas/${id}/${huella}.${TIPOS_ADJUNTO[tipo]}`;
    await archivos.guardar(ruta, d.contenido, tipo);
    const { rows } = await c.query(
      `INSERT INTO self_storage_deposit_attachments (empresa_id, deposit_id, movement_id, file_name, content_type, size_bytes, sha256, storage_path, description, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [actor.empresaId, id, d.movementId ?? null, nombre, tipo, d.contenido.length, huella, ruta, d.descripcion?.trim().slice(0, 500) || null, actor.userId || null]
    );
    await auditar(c, actor, { action: "deposit.attachment_added", entityType: "deposit", entityId: f.id, after: { attachmentId: rows[0].id, fileName: nombre, sha256: huella } });
    return { id: rows[0].id };
  });
}

export async function descargarAdjunto(empresaId: string, id: string, adjuntoId: string) {
  const { rows } = await pool.query(
    `SELECT file_name, content_type, storage_path FROM self_storage_deposit_attachments WHERE empresa_id = $1 AND deposit_id = $2 AND id = $3`,
    [empresaId, id, adjuntoId]
  );
  if (!rows.length) throw noExiste("El justificante");
  const contenido = await archivos.leer(rows[0].storage_path);
  if (!contenido) throw noExiste("El fichero del justificante");
  return { nombre: rows[0].file_name as string, tipo: rows[0].content_type as string, contenido };
}
