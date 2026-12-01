/**
 * Tareas: lo que el sistema NO decide y deja para una persona.
 *
 *   dunning_resolution_review   día 30 de un impago: revisar si procede
 *                               resolver el contrato
 *   dunning_legal_review        día 45: valorar una reclamación legal
 *   unit_return_pending         pasó la fecha de fin de una baja y no consta
 *                               la devolución del trastero
 *
 * El sistema las crea (una por asunto, nunca repetidas) y las cierra como
 * «ya no procede» si el asunto se resuelve solo (se cobra la deuda, se
 * finaliza el contrato). Cerrarlas a mano exige decir qué se ha decidido.
 * Cerrar una tarea NO hace nada más: resolver un contrato o reclamar una
 * deuda son acciones aparte, con su propio permiso.
 */

import { auditar, type Actor } from "../../shared/audit.ts";
import { enTx, pool, type Ejecutor } from "../../shared/db.ts";
import { leerAjuste } from "../../shared/settings.ts";
import { ErrorSelfStorage, noExiste } from "../../errors.ts";
import { exigirMotivo } from "../contratos/activacion.ts";
import { encolar } from "../notificaciones/service.ts";

export const TIPOS_TAREA = ["dunning_resolution_review", "dunning_legal_review", "unit_return_pending"] as const;
export type TipoTarea = (typeof TIPOS_TAREA)[number];

/** Las que tocan decisiones con consecuencias jurídicas: sólo administración. */
export const TAREAS_DE_ADMINISTRACION: readonly TipoTarea[] = ["dunning_resolution_review", "dunning_legal_review"];

export type NuevaTarea = {
  empresaId: string;
  kind: TipoTarea;
  title: string;
  description?: string | null;
  customerId?: string | null;
  contractId?: string | null;
  invoiceId?: string | null;
  dunningCaseId?: string | null;
  /** Identifica el asunto: la misma tarea no se crea dos veces. */
  asunto: string;
  /** Datos para el aviso al personal; `false` si quien la crea ya manda el suyo. */
  aviso?: { cliente?: string; contrato?: string; factura?: string; importe?: string; dias?: number } | false;
};

/** Crea la tarea si no existía y avisa al personal. Devuelve su id (o null si ya estaba). */
export async function crear(c: Ejecutor, t: NuevaTarea): Promise<string | null> {
  const { rows } = await c.query(
    `INSERT INTO self_storage_tasks (empresa_id, kind, title, description, customer_id, contract_id, invoice_id, dunning_case_id, dedupe_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (empresa_id, dedupe_key) DO NOTHING RETURNING id`,
    [t.empresaId, t.kind, t.title, t.description ?? null, t.customerId ?? null, t.contractId ?? null, t.invoiceId ?? null, t.dunningCaseId ?? null, `${t.kind}:${t.asunto}`]
  );
  if (!rows.length) return null;
  if (t.aviso === false) return rows[0].id;
  const emisor = await leerAjuste(c, t.empresaId, null, "billing.issuer").catch(() => null);
  await encolar(c, {
    empresaId: t.empresaId,
    plantilla: "staff.task_created",
    dedupeKey: rows[0].id,
    destinatario: emisor?.email ?? null,
    customerId: t.customerId ?? null,
    contractId: t.contractId ?? null,
    invoiceId: t.invoiceId ?? null,
    datos: { tarea: t.title, ...t.aviso },
  });
  return rows[0].id;
}

/** El asunto se ha resuelto por otro lado: sus tareas abiertas ya no proceden. */
export async function cerrarPorObsoletas(c: Ejecutor, f: { dunningCaseId?: string; contractId?: string; kinds: readonly TipoTarea[] }, motivo: string): Promise<number> {
  const { rowCount } = await c.query(
    `UPDATE self_storage_tasks SET status = 'obsolete', closed_at = now(), closed_by_name = 'Sistema', outcome = 'obsolete', notes = $4
      WHERE status = 'open' AND kind = ANY($3::text[])
        AND (($1::uuid IS NOT NULL AND dunning_case_id = $1::uuid) OR ($2::uuid IS NOT NULL AND contract_id = $2::uuid AND $1::uuid IS NULL))`,
    [f.dunningCaseId ?? null, f.contractId ?? null, [...f.kinds], motivo]
  );
  return rowCount ?? 0;
}

const CAMPOS = `
  t.id, t.kind, t.title, t.description, t.status, t.created_at AS "createdAt", t.closed_at AS "closedAt",
  t.closed_by_name AS "closedByName", t.outcome, t.notes,
  t.customer_id AS "customerId", t.contract_id AS "contractId", t.invoice_id AS "invoiceId", t.dunning_case_id AS "dunningCaseId",
  CASE WHEN cu.customer_type = 'company' THEN cu.company_name ELSE btrim(coalesce(cu.first_name,'') || ' ' || coalesce(cu.last_name,'')) END AS "customerName",
  k.contract_number AS "contractNumber", k.stage AS "contractStage", u.code AS "unitCode", ce.name AS "centerName",
  i.invoice_number AS "invoiceNumber", i.total::float8 AS "invoiceTotal", d.opened_at AS "dunningOpenedAt"`;
const FROM = `
  FROM self_storage_tasks t
  LEFT JOIN self_storage_customers cu ON cu.id = t.customer_id
  LEFT JOIN self_storage_contracts k ON k.id = t.contract_id
  LEFT JOIN self_storage_units u ON u.id = k.storage_unit_id
  LEFT JOIN self_storage_centers ce ON ce.id = k.center_id
  LEFT JOIN self_storage_invoices i ON i.id = t.invoice_id
  LEFT JOIN self_storage_dunning_cases d ON d.id = t.dunning_case_id`;

export async function listar(empresaId: string, f: { status?: "open" | "closed"; kind?: TipoTarea; contractId?: string; centerId?: string }) {
  const v: unknown[] = [empresaId];
  const cond = ["t.empresa_id = $1"];
  if (f.status === "open") cond.push("t.status = 'open'");
  if (f.status === "closed") cond.push("t.status <> 'open'");
  if (f.kind) {
    v.push(f.kind);
    cond.push(`t.kind = $${v.length}`);
  }
  if (f.contractId) {
    v.push(f.contractId);
    cond.push(`t.contract_id = $${v.length}`);
  }
  if (f.centerId) {
    v.push(f.centerId);
    cond.push(`(k.center_id = $${v.length} OR t.contract_id IS NULL)`);
  }
  const { rows } = await pool.query(
    `SELECT ${CAMPOS} ${FROM} WHERE ${cond.join(" AND ")} ORDER BY (t.status = 'open') DESC, t.created_at ${f.status === "closed" ? "DESC" : ""} LIMIT 300`,
    v
  );
  const { rows: n } = await pool.query(`SELECT count(*)::int AS abiertas FROM self_storage_tasks WHERE empresa_id = $1 AND status = 'open'`, [empresaId]);
  return { items: rows, open: n[0].abiertas as number };
}

/**
 * Una persona cierra la tarea diciendo qué ha decidido. `done` = revisada y
 * resuelta; `dismissed` = revisada, no procede hacer nada.
 */
export function cerrar(actor: Actor, id: string, d: { outcome: "done" | "dismissed"; notes: string }, esAdministracion: boolean) {
  return enTx(async (c) => {
    const { rows } = await c.query(`SELECT id, kind, status, contract_id FROM self_storage_tasks WHERE empresa_id = $1 AND id = $2 FOR UPDATE`, [actor.empresaId, id]);
    const t = rows[0];
    if (!t) throw noExiste("La tarea");
    if (t.status !== "open") throw new ErrorSelfStorage("TAREA_CERRADA", "Esta tarea ya está cerrada.", 409);
    if (TAREAS_DE_ADMINISTRACION.includes(t.kind) && !esAdministracion) {
      throw new ErrorSelfStorage("PERMISO_DENEGADO", "Esta tarea la tiene que revisar un administrador.", 403);
    }
    const notas = exigirMotivo(d.notes);
    await c.query(
      `UPDATE self_storage_tasks SET status = $2, closed_at = now(), closed_by = $3, closed_by_name = $4, outcome = $2, notes = $5 WHERE id = $1`,
      [id, d.outcome, actor.userId || null, actor.nombre || null, notas]
    );
    await auditar(c, actor, { action: "task.closed", entityType: "task", entityId: id, after: { kind: t.kind, outcome: d.outcome, notes: notas, contractId: t.contract_id } });
    const { rows: r } = await c.query(`SELECT ${CAMPOS} ${FROM} WHERE t.id = $1`, [id]);
    return r[0];
  });
}
