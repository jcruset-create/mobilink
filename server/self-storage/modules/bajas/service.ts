/**
 * Bajas: el cliente (o el personal en su nombre) pide dejar el trastero.
 *
 *   1. Se pide la baja → el contrato queda «en proceso de baja», con fecha de
 *      fin = la que pide, respetando el preaviso del contrato (7 días por
 *      defecto, `contracts.commercial_terms.noticeDays`). Un administrador
 *      puede acortar el preaviso, siempre con motivo.
 *   2. Mientras no llegue la fecha, la baja se puede retirar.
 *   3. Pasada la fecha de fin sin que conste la entrega, el contrato queda
 *      «pendiente de devolución del trastero» (trabajo diario): lo ve el
 *      personal, que confirma la devolución (= finalizar) o retira la baja.
 *
 * Nada de esto abre el trastero ni toca lo que hay dentro: son estados y
 * avisos. Finalizar lo hace siempre una persona.
 */

import { auditar, type Actor } from "../../shared/audit.ts";
import { enTx, pool, type Ejecutor } from "../../shared/db.ts";
import { leerAjuste } from "../../shared/settings.ts";
import { hoyMadrid } from "../../shared/numeracion.ts";
import { ErrorSelfStorage, noExiste } from "../../errors.ts";
import { sumarDias } from "../../domain/facturacion.ts";
import { fechaFinDeBaja } from "../../domain/bajas.ts";
import { exigirMotivo } from "../contratos/activacion.ts";
import { encolar } from "../notificaciones/service.ts";
import { sistema } from "../facturas/service.ts";
import * as tareas from "../tareas/service.ts";

const CAMPOS = `
  r.id, r.contract_id AS "contractId", r.source, r.status, r.requested_at AS "requestedAt", r.requested_by_name AS "requestedByName",
  to_char(r.desired_end_date,'YYYY-MM-DD') AS "desiredEndDate", r.notice_days AS "noticeDays",
  to_char(r.earliest_end_date,'YYYY-MM-DD') AS "earliestEndDate", to_char(r.effective_end_date,'YYYY-MM-DD') AS "effectiveEndDate",
  r.notice_waived AS "noticeWaived", r.waiver_reason AS "waiverReason", r.reason,
  r.withdrawn_at AS "withdrawnAt", r.withdrawal_reason AS "withdrawalReason", r.completed_at AS "completedAt"`;

const fechaEs = (d: string) => d.split("-").reverse().join("/");

async function contratoBloqueado(c: Ejecutor, empresaId: string, id: string) {
  const { rows } = await c.query(
    `SELECT k.id, k.status, k.stage, k.customer_id, k.center_id, k.contract_number, to_char(k.end_date,'YYYY-MM-DD') AS end_date,
            u.code AS unit_code, cu.email,
            CASE WHEN cu.customer_type = 'company' THEN cu.company_name ELSE btrim(coalesce(cu.first_name,'') || ' ' || coalesce(cu.last_name,'')) END AS customer_name
       FROM self_storage_contracts k
       JOIN self_storage_units u ON u.id = k.storage_unit_id
       JOIN self_storage_customers cu ON cu.id = k.customer_id
      WHERE k.empresa_id = $1 AND k.id = $2 FOR UPDATE OF k`,
    [empresaId, id]
  );
  if (!rows.length) throw noExiste("El contrato");
  return rows[0];
}

export async function listar(empresaId: string, contractId: string, db: Ejecutor = pool) {
  const { rows: k } = await db.query(`SELECT 1 FROM self_storage_contracts WHERE empresa_id = $1 AND id = $2`, [empresaId, contractId]);
  if (!k.length) throw noExiste("El contrato");
  const { rows } = await db.query(`SELECT ${CAMPOS} FROM self_storage_cancellation_requests r WHERE r.contract_id = $1 ORDER BY r.requested_at DESC`, [contractId]);
  return rows;
}

/** Lo que se le enseña a quien va a pedir la baja: preaviso y primera fecha posible. */
export async function condiciones(empresaId: string, contractId: string) {
  const { rows } = await pool.query(`SELECT center_id FROM self_storage_contracts WHERE empresa_id = $1 AND id = $2`, [empresaId, contractId]);
  if (!rows.length) throw noExiste("El contrato");
  const t = await leerAjuste(pool, empresaId, rows[0].center_id, "contracts.commercial_terms");
  return { noticeDays: t.noticeDays, earliestEndDate: sumarDias(hoyMadrid(), t.noticeDays) };
}

export type PeticionBaja = { desiredEndDate?: string | null; reason?: string | null; waiveNotice?: boolean; waiverReason?: string | null };

export function solicitar(actor: Actor, contractId: string, d: PeticionBaja, origen: "staff" | "portal") {
  return enTx(async (c) => {
    const k = await contratoBloqueado(c, actor.empresaId, contractId);
    if (!["active", "suspended"].includes(k.status)) {
      throw new ErrorSelfStorage("CONTRATO_NO_ACTIVO", "Sólo se pide la baja de un contrato en vigor. Uno que aún no ha empezado se cancela.", 409);
    }
    const { rows: ya } = await c.query(`SELECT 1 FROM self_storage_cancellation_requests WHERE contract_id = $1 AND status = 'scheduled'`, [contractId]);
    if (ya.length) throw new ErrorSelfStorage("BAJA_YA_SOLICITADA", "Este contrato ya tiene una baja en curso.", 409);

    const condicionesCentro = await leerAjuste(c, actor.empresaId, k.center_id, "contracts.commercial_terms");
    const hoy = hoyMadrid();
    // Saltarse el preaviso es una decisión de la empresa (nunca del portal) y lleva motivo.
    const sinPreaviso = origen === "staff" && d.waiveNotice === true;
    const motivoExcepcion = sinPreaviso ? exigirMotivo(d.waiverReason) : null;
    const f = fechaFinDeBaja({ hoy, pedida: d.desiredEndDate ?? null, preaviso: condicionesCentro.noticeDays, sinPreaviso });
    const motivo = d.reason?.trim().slice(0, 500) || null;

    const { rows } = await c.query(
      `INSERT INTO self_storage_cancellation_requests
         (empresa_id, contract_id, customer_id, source, requested_by, requested_by_name, desired_end_date, notice_days,
          earliest_end_date, effective_end_date, notice_waived, waiver_reason, reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [
        actor.empresaId, contractId, k.customer_id, origen, origen === "staff" ? actor.userId || null : null, actor.nombre || null,
        d.desiredEndDate ?? null, condicionesCentro.noticeDays, f.primera, f.efectiva, sinPreaviso, motivoExcepcion, motivo,
      ]
    );
    await c.query(`UPDATE self_storage_contracts SET cancellation_requested_at = now(), end_date = $2, return_pending_since = NULL WHERE id = $1`, [contractId, f.efectiva]);
    await auditar(c, actor, {
      action: "contract.cancellation_requested",
      entityType: "contract",
      entityId: contractId,
      before: { endDate: k.end_date },
      after: {
        requestId: rows[0].id,
        source: origen,
        desiredEndDate: d.desiredEndDate ?? null,
        endDate: f.efectiva,
        noticeDays: condicionesCentro.noticeDays,
        noticeWaived: sinPreaviso,
        reason: motivoExcepcion ?? motivo ?? (origen === "portal" ? "Baja pedida por el cliente desde el portal" : "Baja pedida por el cliente"),
      },
    });
    const emisor = await leerAjuste(c, actor.empresaId, null, "billing.issuer").catch(() => null);
    await encolar(c, {
      empresaId: actor.empresaId,
      plantilla: "contract.cancellation_scheduled",
      dedupeKey: rows[0].id,
      destinatario: k.email,
      customerId: k.customer_id,
      contractId,
      datos: { cliente: k.customer_name, contrato: k.contract_number, trastero: k.unit_code, fecha: fechaEs(f.efectiva), empresa: emisor?.name },
    });
    if (origen === "portal") {
      // Que el personal se entere de una baja que no ha tramitado él.
      await encolar(c, {
        empresaId: actor.empresaId,
        plantilla: "staff.cancellation_requested",
        dedupeKey: rows[0].id,
        destinatario: emisor?.email ?? null,
        contractId,
        datos: { cliente: k.customer_name, contrato: k.contract_number, trastero: k.unit_code, fecha: fechaEs(f.efectiva), motivo: motivo ?? undefined },
      });
    }
    return { id: rows[0].id as string, effectiveEndDate: f.efectiva, earliestEndDate: f.primera, adjusted: f.ajustada, noticeDays: condicionesCentro.noticeDays };
  });
}

/** Retirar la baja: el contrato sigue como estaba, sin fecha de fin. */
export function retirar(actor: Actor, contractId: string, motivo: string, origen: "staff" | "portal") {
  return enTx(async (c) => {
    const k = await contratoBloqueado(c, actor.empresaId, contractId);
    const { rows } = await c.query(`SELECT id FROM self_storage_cancellation_requests WHERE contract_id = $1 AND status = 'scheduled' FOR UPDATE`, [contractId]);
    if (!rows.length) throw new ErrorSelfStorage("SIN_BAJA_EN_CURSO", "Este contrato no tiene una baja en curso.", 409);
    if (!["active", "suspended"].includes(k.status)) throw new ErrorSelfStorage("CONTRATO_NO_ACTIVO", "El contrato ya no está en vigor.", 409);
    // Pasada la fecha de fin, seguir o no ya no depende sólo del cliente.
    if (origen === "portal" && k.stage === "pending_return") {
      throw new ErrorSelfStorage("BAJA_VENCIDA", "La fecha de fin ya ha pasado: ponte en contacto con el centro.", 409);
    }
    const razon = exigirMotivo(motivo);
    await c.query(
      `UPDATE self_storage_cancellation_requests SET status = 'withdrawn', withdrawn_at = now(), withdrawn_by = $2, withdrawal_reason = $3 WHERE id = $1`,
      [rows[0].id, origen === "staff" ? actor.userId || null : null, razon]
    );
    await c.query(`UPDATE self_storage_contracts SET cancellation_requested_at = NULL, end_date = NULL, return_pending_since = NULL WHERE id = $1`, [contractId]);
    await tareas.cerrarPorObsoletas(c, { contractId, kinds: ["unit_return_pending"] }, "Baja retirada: el cliente sigue");
    await auditar(c, actor, {
      action: "contract.cancellation_withdrawn",
      entityType: "contract",
      entityId: contractId,
      before: { endDate: k.end_date },
      after: { requestId: rows[0].id, source: origen, reason: razon },
    });
    const emisor = await leerAjuste(c, actor.empresaId, null, "billing.issuer").catch(() => null);
    await encolar(c, {
      empresaId: actor.empresaId,
      plantilla: "contract.cancellation_withdrawn",
      dedupeKey: rows[0].id,
      destinatario: k.email,
      customerId: k.customer_id,
      contractId,
      datos: { cliente: k.customer_name, contrato: k.contract_number, trastero: k.unit_code, empresa: emisor?.name },
    });
    return { id: rows[0].id as string };
  });
}

/** El contrato se ha finalizado: su baja en curso queda cumplida. En la transacción de `finalizar`. */
export async function alFinalizarContrato(c: Ejecutor, contractId: string): Promise<void> {
  await c.query(`UPDATE self_storage_cancellation_requests SET status = 'completed', completed_at = now() WHERE contract_id = $1 AND status = 'scheduled'`, [contractId]);
  await tareas.cerrarPorObsoletas(c, { contractId, kinds: ["unit_return_pending"] }, "Contrato finalizado");
}

/**
 * Trabajo diario: los contratos en baja cuya fecha de fin ya pasó y siguen sin
 * finalizar quedan «pendientes de devolución del trastero», y se avisa al
 * personal. No finaliza nada: eso lo confirma una persona.
 */
export async function marcarPendientesDeDevolucion(hoy = hoyMadrid()): Promise<number> {
  const { rows } = await pool.query(
    `SELECT id, empresa_id FROM self_storage_contracts
      WHERE status IN ('active','suspended') AND cancellation_requested_at IS NOT NULL
        AND end_date IS NOT NULL AND end_date < $1::date AND return_pending_since IS NULL`,
    [hoy]
  );
  let n = 0;
  for (const r of rows) {
    await enTx(async (c) => {
      const k = await contratoBloqueado(c, r.empresa_id, r.id);
      const { rows: sigue } = await c.query(
        `UPDATE self_storage_contracts SET return_pending_since = $2::date
          WHERE id = $1 AND status IN ('active','suspended') AND cancellation_requested_at IS NOT NULL
            AND end_date < $2::date AND return_pending_since IS NULL RETURNING id`,
        [r.id, hoy]
      );
      if (!sigue.length) return;
      const actor = sistema(r.empresa_id);
      await auditar(c, actor, {
        action: "contract.return_pending",
        entityType: "contract",
        entityId: r.id,
        after: { endDate: k.end_date, reason: `Pasó la fecha de fin (${fechaEs(k.end_date)}) sin que conste la devolución del trastero` },
      });
      const emisor = await leerAjuste(c, r.empresa_id, null, "billing.issuer").catch(() => null);
      await encolar(c, {
        empresaId: r.empresa_id,
        plantilla: "staff.return_pending",
        dedupeKey: `${r.id}:${k.end_date}`,
        destinatario: emisor?.email ?? null,
        contractId: r.id,
        datos: { cliente: k.customer_name, contrato: k.contract_number, trastero: k.unit_code, fecha: fechaEs(k.end_date) },
      });
      await tareas.crear(c, {
        empresaId: r.empresa_id,
        kind: "unit_return_pending",
        title: `Comprobar la devolución del trastero ${k.unit_code}`,
        description: `El contrato ${k.contract_number} terminó el ${fechaEs(k.end_date)} y no consta la devolución. Comprueba el trastero y confirma la devolución en la ficha del contrato, o retira la baja si el cliente sigue.`,
        customerId: k.customer_id,
        contractId: r.id,
        asunto: `${r.id}:${k.end_date}`,
        aviso: false, // el correo de arriba ya lo cuenta
      });
      n++;
    });
  }
  return n;
}

// ── Historial de estados ────────────────────────────────────────────────────

export async function historialDeEstados(empresaId: string, contractId: string) {
  const { rows: k } = await pool.query(`SELECT 1 FROM self_storage_contracts WHERE empresa_id = $1 AND id = $2`, [empresaId, contractId]);
  if (!k.length) throw noExiste("El contrato");
  const { rows } = await pool.query(
    `SELECT id, from_stage AS "fromStage", to_stage AS "toStage", changed_at AS "changedAt",
            actor_type AS "actorType", actor_name AS "actorName", reason
       FROM self_storage_contract_status_history WHERE contract_id = $1 ORDER BY seq`,
    [contractId]
  );
  return rows;
}
