/**
 * Historial de comunicaciones de un impago: lo que el sistema ha enviado por
 * correo (avisos, recordatorios, requerimientos) y lo que el personal apunta
 * a mano (llamadas, cartas, burofax, conversaciones). Sólo se añade.
 */

import { auditar, type Actor } from "../../shared/audit.ts";
import { enTx, pool } from "../../shared/db.ts";
import { ErrorSelfStorage, noExiste } from "../../errors.ts";

export const CANALES = ["phone", "email", "letter", "registered_letter", "in_person", "sms", "other"] as const;
export type Canal = (typeof CANALES)[number];

const ORDEN_DEL_FLUJO = [
  "invoice.issued",
  "payment.failed",
  "invoice.overdue",
  "dunning.first_notice",
  "dunning.second_notice",
  "dunning.payment_demand",
  "dunning.suspended",
  "dunning.formal_notice",
];

async function caso(empresaId: string, id: string) {
  const { rows } = await pool.query(`SELECT id, customer_id, contract_id, invoice_id FROM self_storage_dunning_cases WHERE empresa_id = $1 AND id = $2`, [empresaId, id]);
  if (!rows.length) throw noExiste("El impago");
  return rows[0];
}

export async function historial(empresaId: string, caseId: string) {
  const d = await caso(empresaId, caseId);
  const [auto, manual] = await Promise.all([
    pool.query(
      `SELECT id, template, recipient, subject, body, status, created_at AS "createdAt", sent_at AS "sentAt", last_error AS "lastError"
         FROM self_storage_notifications
        WHERE empresa_id = $1 AND invoice_id = $2 AND template NOT LIKE 'staff.%'
        ORDER BY created_at`,
      [empresaId, d.invoice_id]
    ),
    pool.query(
      `SELECT id, channel, direction, summary, occurred_at AS "occurredAt", created_by_name AS "createdByName", created_at AS "createdAt"
         FROM self_storage_communications WHERE empresa_id = $1 AND dunning_case_id = $2 ORDER BY occurred_at`,
      [empresaId, caseId]
    ),
  ]);
  const lineas = [
    ...auto.rows.map((n) => ({
      id: n.id as string,
      kind: "automatic" as const,
      at: (n.sentAt ?? n.createdAt) as string,
      channel: "email" as Canal,
      direction: "outbound" as const,
      template: n.template as string,
      subject: n.subject as string,
      body: n.body as string,
      recipient: n.recipient as string | null,
      // pending = en cola; sent = enviado; failed/skipped = no ha salido (p. ej. sin correo).
      status: n.status as string,
      error: n.lastError as string | null,
      by: "Sistema",
    })),
    ...manual.rows.map((m) => ({
      id: m.id as string,
      kind: "manual" as const,
      at: m.occurredAt as string,
      channel: m.channel as Canal,
      direction: m.direction as "outbound" | "inbound",
      template: null,
      subject: null,
      body: m.summary as string,
      recipient: null,
      status: "logged",
      error: null,
      by: (m.createdByName as string | null) ?? "Personal",
    })),
  ];
  // Por fecha; si el motor se pone al día de golpe, varios correos comparten
  // instante: entonces, en el orden del flujo.
  const paso = (t: string | null) => {
    const i = t ? ORDEN_DEL_FLUJO.indexOf(t) : -1;
    return i < 0 ? ORDEN_DEL_FLUJO.length : i;
  };
  return lineas.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime() || paso(a.template) - paso(b.template));
}

export function registrar(actor: Actor, caseId: string, d: { channel: Canal; direction: "outbound" | "inbound"; summary: string; occurredAt?: string | null }) {
  return enTx(async (c) => {
    const { rows } = await c.query(`SELECT id, customer_id, contract_id FROM self_storage_dunning_cases WHERE empresa_id = $1 AND id = $2`, [actor.empresaId, caseId]);
    if (!rows.length) throw noExiste("El impago");
    const cuando = d.occurredAt ? new Date(d.occurredAt) : new Date();
    if (cuando.getTime() > Date.now() + 60_000) throw new ErrorSelfStorage("FECHA_FUTURA", "Se apunta una comunicación que ya ha ocurrido.", 422);
    const { rows: r } = await c.query(
      `INSERT INTO self_storage_communications (empresa_id, customer_id, contract_id, dunning_case_id, channel, direction, summary, occurred_at, created_by, created_by_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [actor.empresaId, rows[0].customer_id, rows[0].contract_id, caseId, d.channel, d.direction, d.summary.trim(), cuando, actor.userId || null, actor.nombre || null]
    );
    await auditar(c, actor, { action: "dunning.communication_logged", entityType: "dunning_case", entityId: caseId, after: { communicationId: r[0].id, channel: d.channel, direction: d.direction } });
    return { id: r[0].id as string };
  });
}
