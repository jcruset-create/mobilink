/**
 * Panel de indicadores de contratos, fianzas y deuda.
 *
 * Los números de contratos los calcula `domain/kpis.ts` (puro y probado) a
 * partir de una fila por contrato; aquí sólo se leen los datos de la empresa
 * (y, si se pide, de un centro) y se añaden fianzas, deuda, firmas y tareas.
 */

import { pool } from "../../shared/db.ts";
import { hoyMadrid } from "../../shared/numeracion.ts";
import { calcularKpis, type ContratoKpi } from "../../domain/kpis.ts";

const SALDO = "d.collected_amount - d.deducted_amount - d.applied_amount - d.refunded_amount";

export async function indicadores(empresaId: string, centerId: string | null, hoy = hoyMadrid()) {
  // $1 = empresa, $2 = centro (o NULL = todos los centros).
  const v = [empresaId, centerId];
  const [contratos, fianzas, deuda, firmas, tareas] = await Promise.all([
    pool.query(
      `SELECT k.stage, k.status::text AS status,
              to_char((k.activated_at AT TIME ZONE 'Europe/Madrid')::date,'YYYY-MM-DD') AS "activatedOn",
              to_char((k.terminated_at AT TIME ZONE 'Europe/Madrid')::date,'YYYY-MM-DD') AS "terminatedOn",
              to_char(k.start_date,'YYYY-MM-DD') AS "startDate",
              k.monthly_price::float8 AS "monthlyNet",
              coalesce(k.monthly_price_gross, round(k.monthly_price * (1 + k.tax_rate / 100), 2))::float8 AS "monthlyGross",
              coalesce((SELECT sum(ci.quantity * ci.unit_price) FROM self_storage_contract_items ci WHERE ci.contract_id = k.id AND ci.is_recurring), 0)::float8 AS "recurringNet",
              coalesce((SELECT sum(round(ci.quantity * ci.unit_price * (1 + ci.tax_rate / 100), 2)) FROM self_storage_contract_items ci WHERE ci.contract_id = k.id AND ci.is_recurring), 0)::float8 AS "recurringGross"
         FROM self_storage_contracts k
        WHERE k.empresa_id = $1 AND ($2::uuid IS NULL OR k.center_id = $2::uuid)`,
      v
    ),
    pool.query(
      `SELECT coalesce(sum(${SALDO}) FILTER (WHERE d.status IN ('collected','held','pending_refund','partially_refunded')), 0)::float8 AS "heldTotal",
              count(*) FILTER (WHERE d.status IN ('collected','held','pending_refund','partially_refunded') AND ${SALDO} > 0)::int AS "heldCount",
              coalesce(sum(${SALDO}) FILTER (WHERE d.status IN ('pending_refund','partially_refunded')), 0)::float8 AS "pendingRefundTotal",
              count(*) FILTER (WHERE d.status IN ('pending_refund','partially_refunded') AND ${SALDO} > 0)::int AS "pendingRefundCount",
              count(*) FILTER (WHERE d.refund_due_date < $3::date AND d.status IN ('held','pending_refund','partially_refunded') AND ${SALDO} > 0)::int AS "overdueRefundCount",
              coalesce(sum(d.amount) FILTER (WHERE d.status = 'pending_collection'), 0)::float8 AS "pendingCollectionTotal"
         FROM self_storage_deposits d JOIN self_storage_contracts k ON k.id = d.contract_id
        WHERE d.empresa_id = $1 AND ($2::uuid IS NULL OR k.center_id = $2::uuid)`,
      [...v, hoy]
    ),
    pool.query(
      `SELECT count(*)::int AS "openCases", coalesce(sum(i.total), 0)::float8 AS "openAmount",
              coalesce(max(GREATEST(0, floor(extract(epoch FROM (now() - d.opened_at)) / 86400))), 0)::int AS "oldestDays"
         FROM self_storage_dunning_cases d
         JOIN self_storage_invoices i ON i.id = d.invoice_id
         LEFT JOIN self_storage_contracts k ON k.id = d.contract_id
        WHERE d.empresa_id = $1 AND d.status = 'open' AND ($2::uuid IS NULL OR k.center_id = $2::uuid)`,
      v
    ),
    pool.query(
      `SELECT count(*) FILTER (WHERE s.signed_at IS NULL AND s.revoked_at IS NULL AND s.expires_at > now())::int AS "linksPending",
              count(*) FILTER (WHERE s.signed_at IS NULL AND s.revoked_at IS NULL AND s.expires_at <= now() AND k.status = 'pending_signature')::int AS "linksExpired"
         FROM self_storage_signature_requests s JOIN self_storage_contracts k ON k.id = s.contract_id
        WHERE s.empresa_id = $1 AND ($2::uuid IS NULL OR k.center_id = $2::uuid)`,
      v
    ),
    pool.query(
      `SELECT count(*)::int AS "openTasks"
         FROM self_storage_tasks t LEFT JOIN self_storage_contracts k ON k.id = t.contract_id
        WHERE t.empresa_id = $1 AND t.status = 'open' AND ($2::uuid IS NULL OR k.center_id = $2::uuid OR t.contract_id IS NULL)`,
      v
    ),
  ]);
  return {
    asOf: hoy,
    contracts: calcularKpis(contratos.rows as ContratoKpi[], hoy),
    deposits: fianzas.rows[0],
    debt: deuda.rows[0],
    signatures: firmas.rows[0],
    tasks: tareas.rows[0],
  };
}
