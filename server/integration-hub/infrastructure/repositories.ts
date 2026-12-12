/**
 * Repositorios del Integration Hub. Acceso a BD mediante el pool `pg` del proyecto.
 * Sin ORM, siguiendo el estilo de server/index.ts (SQL parametrizado).
 */

import pool from "../../db.ts";
import { formatCorrelationId } from "../domain/identifiers.ts";
import type { CorrelationId, TenantId } from "../domain/identifiers.ts";
import type { OperationStatus, OperationType } from "../domain/operation.ts";

function now(): number {
  return Date.now();
}

// ── CorrelationId: contador atómico por día ─────────────────────────────────
export async function nextCorrelationId(date = new Date()): Promise<CorrelationId> {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const day = `${y}${m}${d}`;
  const { rows } = await pool.query(
    `INSERT INTO integration_correlation_counters (day, last_seq)
     VALUES ($1, 1)
     ON CONFLICT (day) DO UPDATE SET last_seq = integration_correlation_counters.last_seq + 1
     RETURNING last_seq`,
    [day]
  );
  return formatCorrelationId(date, rows[0].last_seq);
}

// ── Numeración de documentos internos de Mobilink (p. ej. MQ-000258) ────────
export async function nextDocumentNumber(key: string, prefix: string): Promise<string> {
  const { rows } = await pool.query(
    `INSERT INTO integration_document_counters (key, last_seq)
     VALUES ($1, 1)
     ON CONFLICT (key) DO UPDATE SET last_seq = integration_document_counters.last_seq + 1
     RETURNING last_seq`,
    [key]
  );
  return `${prefix}-${String(rows[0].last_seq).padStart(6, "0")}`;
}

// ── Operaciones ─────────────────────────────────────────────────────────────
export interface OperationRow {
  id: number;
  tenant_id: string;
  connector_key: string | null;
  operation_type: string;
  source_system: string;
  target_system: string;
  correlation_id: string;
  work_order_id: string | null;
  request_payload: unknown;
  response_payload: unknown;
  status: OperationStatus;
  retry_count: number;
  error_code: string | null;
  error_message: string | null;
  created_at_ms: number;
  updated_at_ms: number;
  completed_at_ms: number | null;
}

export async function createOperation(params: {
  tenantId: TenantId;
  connectorKey?: string;
  operationType: OperationType;
  sourceSystem: string;
  targetSystem: string;
  correlationId: CorrelationId;
  workOrderId?: string;
  requestPayload?: unknown;
}): Promise<OperationRow> {
  const ts = now();
  const { rows } = await pool.query(
    `INSERT INTO integration_operations
       (tenant_id, connector_key, operation_type, source_system, target_system,
        correlation_id, work_order_id, request_payload, status, retry_count,
        created_at_ms, updated_at_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'RECEIVED',0,$9,$9)
     RETURNING *`,
    [
      params.tenantId,
      params.connectorKey ?? null,
      params.operationType,
      params.sourceSystem,
      params.targetSystem,
      params.correlationId,
      params.workOrderId ?? null,
      params.requestPayload ? JSON.stringify(params.requestPayload) : null,
      ts,
    ]
  );
  return rows[0];
}

export async function updateOperationStatus(
  operationId: number,
  status: OperationStatus,
  extra: {
    responsePayload?: unknown;
    errorCode?: string | null;
    errorMessage?: string | null;
    completed?: boolean;
    incrementRetry?: boolean;
  } = {}
): Promise<OperationRow> {
  const ts = now();
  const { rows } = await pool.query(
    `UPDATE integration_operations SET
       status = $2,
       response_payload = COALESCE($3, response_payload),
       error_code = $4,
       error_message = $5,
       retry_count = retry_count + $6,
       completed_at_ms = CASE WHEN $7 THEN $8 ELSE completed_at_ms END,
       updated_at_ms = $8
     WHERE id = $1
     RETURNING *`,
    [
      operationId,
      status,
      extra.responsePayload !== undefined ? JSON.stringify(extra.responsePayload) : null,
      extra.errorCode ?? null,
      extra.errorMessage ?? null,
      extra.incrementRetry ? 1 : 0,
      extra.completed ?? false,
      ts,
    ]
  );
  return rows[0];
}

export async function getOperation(operationId: number): Promise<OperationRow | null> {
  const { rows } = await pool.query(`SELECT * FROM integration_operations WHERE id = $1`, [operationId]);
  return rows[0] ?? null;
}

export async function listOperations(filters: {
  tenantId?: string;
  status?: OperationStatus;
  limit?: number;
}): Promise<OperationRow[]> {
  const where: string[] = [];
  const args: unknown[] = [];
  if (filters.tenantId) {
    args.push(filters.tenantId);
    where.push(`tenant_id = $${args.length}`);
  }
  if (filters.status) {
    args.push(filters.status);
    where.push(`status = $${args.length}`);
  }
  args.push(Math.min(filters.limit ?? 100, 500));
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const { rows } = await pool.query(
    `SELECT * FROM integration_operations ${whereSql}
     ORDER BY created_at_ms DESC LIMIT $${args.length}`,
    args
  );
  return rows;
}

// ── Audit log ───────────────────────────────────────────────────────────────
export async function appendLog(params: {
  operationId: number;
  tenantId: string;
  correlationId: string;
  level?: "info" | "warn" | "error";
  status?: OperationStatus;
  message: string;
  data?: unknown;
}): Promise<void> {
  await pool.query(
    `INSERT INTO integration_operation_logs
       (operation_id, tenant_id, correlation_id, level, status, message, data, created_at_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      params.operationId,
      params.tenantId,
      params.correlationId,
      params.level ?? "info",
      params.status ?? null,
      params.message,
      params.data !== undefined ? JSON.stringify(params.data) : null,
      now(),
    ]
  );
}

export async function listLogs(operationId: number) {
  const { rows } = await pool.query(
    `SELECT * FROM integration_operation_logs WHERE operation_id = $1 ORDER BY created_at_ms ASC`,
    [operationId]
  );
  return rows;
}

// ── Enlace de documentos Mobilink ⇄ sistema externo ─────────────────────────
export async function linkDocument(params: {
  tenantId: string;
  correlationId: string;
  workOrderId?: string;
  mobilinkDocType: string;
  mobilinkDocId: string;
  targetSystem: string;
  externalDocType: string;
  externalDocNumber: string;
  externalDocId?: string;
}): Promise<void> {
  await pool.query(
    `INSERT INTO integration_document_links
       (tenant_id, correlation_id, work_order_id, mobilink_doc_type, mobilink_doc_id,
        target_system, external_doc_type, external_doc_number, external_doc_id, created_at_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (tenant_id, mobilink_doc_type, mobilink_doc_id) DO NOTHING`,
    [
      params.tenantId,
      params.correlationId,
      params.workOrderId ?? null,
      params.mobilinkDocType,
      params.mobilinkDocId,
      params.targetSystem,
      params.externalDocType,
      params.externalDocNumber,
      params.externalDocId ?? null,
      now(),
    ]
  );
}

// ── Ofertas de proveedor (supplier_offers) ──────────────────────────────────
export interface SupplierOfferInput {
  supplierId: string;
  supplierPartNumber: string;
  manufacturerReference?: string;
  oeReferences?: string[];
  unitCost: number;
  currency: string;
  availableQuantity: number;
  estimatedDelivery?: string;
  validUntil?: string;
}

export async function saveSupplierOffers(
  tenantId: string,
  correlationId: string,
  offers: SupplierOfferInput[]
): Promise<void> {
  if (!offers.length) return;
  const ts = now();
  for (const o of offers) {
    await pool.query(
      `INSERT INTO supplier_offers
         (tenant_id, correlation_id, supplier_id, supplier_part_number, manufacturer_reference,
          oe_references, unit_cost, currency, available_quantity, estimated_delivery, valid_until, created_at_ms)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        tenantId,
        correlationId,
        o.supplierId,
        o.supplierPartNumber,
        o.manufacturerReference ?? null,
        o.oeReferences ? JSON.stringify(o.oeReferences) : null,
        o.unitCost,
        o.currency,
        o.availableQuantity,
        o.estimatedDelivery ?? null,
        o.validUntil ?? null,
        ts,
      ]
    );
  }
}

export async function listSupplierOffers(tenantId: string, correlationId?: string) {
  const args: unknown[] = [tenantId];
  let sql = `SELECT * FROM supplier_offers WHERE tenant_id = $1`;
  if (correlationId) {
    args.push(correlationId);
    sql += ` AND correlation_id = $2`;
  }
  sql += ` ORDER BY created_at_ms DESC LIMIT 200`;
  const { rows } = await pool.query(sql, args);
  return rows;
}

// ── Automatización del checklist (Fase 4) ───────────────────────────────────
export interface ChecklistRunInput {
  tenantId: string;
  correlationId: string;
  workOrderId?: string;
  checklistId?: string;
  incidentId: string;
  category?: string;
  status: "COMPLETED" | "PARTIAL" | "FAILED";
  vehicleRef?: string;
  selectedPartRef?: string;
  oeReferences?: string[];
  bestOffer?: unknown;
  mobilinkQuoteId?: string;
  externalQuoteNumber?: string;
  quoteAmount?: number;
  decision?: unknown;
  steps?: unknown;
}

export async function saveChecklistRun(run: ChecklistRunInput): Promise<number> {
  const { rows } = await pool.query(
    `INSERT INTO integration_checklist_runs
       (tenant_id, correlation_id, work_order_id, checklist_id, incident_id, category, status,
        vehicle_ref, selected_part_ref, oe_references, best_offer, mobilink_quote_id,
        external_quote_number, quote_amount, decision, steps, created_at_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING id`,
    [
      run.tenantId,
      run.correlationId,
      run.workOrderId ?? null,
      run.checklistId ?? null,
      run.incidentId,
      run.category ?? null,
      run.status,
      run.vehicleRef ?? null,
      run.selectedPartRef ?? null,
      run.oeReferences ? JSON.stringify(run.oeReferences) : null,
      run.bestOffer !== undefined ? JSON.stringify(run.bestOffer) : null,
      run.mobilinkQuoteId ?? null,
      run.externalQuoteNumber ?? null,
      run.quoteAmount ?? null,
      run.decision !== undefined ? JSON.stringify(run.decision) : null,
      run.steps !== undefined ? JSON.stringify(run.steps) : null,
      now(),
    ]
  );
  return rows[0].id;
}

// ── Aceptación de presupuestos (§7 pasos 11-14) ─────────────────────────────

/** Busca un enlace de documento por tipo+id de Mobilink (p. ej. sales_quote MQ-000258). */
export async function findDocumentLink(tenantId: string, mobilinkDocType: string, mobilinkDocId: string) {
  const { rows } = await pool.query(
    `SELECT * FROM integration_document_links
      WHERE tenant_id = $1 AND mobilink_doc_type = $2 AND mobilink_doc_id = $3`,
    [tenantId, mobilinkDocType, mobilinkDocId]
  );
  return rows[0] ?? null;
}

/** Busca un enlace de documento por correlationId y tipo (para idempotencia). */
export async function findDocumentLinkByCorrelation(tenantId: string, correlationId: string, mobilinkDocType: string) {
  const { rows } = await pool.query(
    `SELECT * FROM integration_document_links
      WHERE tenant_id = $1 AND correlation_id = $2 AND mobilink_doc_type = $3`,
    [tenantId, correlationId, mobilinkDocType]
  );
  return rows[0] ?? null;
}

/** Última operación COMPLETED de un tipo dentro de un correlationId. */
export async function findCompletedOperation(tenantId: string, correlationId: string, operationType: string) {
  const { rows } = await pool.query(
    `SELECT * FROM integration_operations
      WHERE tenant_id = $1 AND correlation_id = $2 AND operation_type = $3 AND status = 'COMPLETED'
      ORDER BY id DESC LIMIT 1`,
    [tenantId, correlationId, operationType]
  );
  return rows[0] ?? null;
}

/** Run del checklist por correlationId. */
export async function findChecklistRun(tenantId: string, correlationId: string) {
  const { rows } = await pool.query(
    `SELECT * FROM integration_checklist_runs WHERE tenant_id = $1 AND correlation_id = $2`,
    [tenantId, correlationId]
  );
  return rows[0] ?? null;
}

/** Marca el run como aceptado con los números de pedido resultantes. */
export async function markChecklistRunAccepted(params: {
  tenantId: string;
  correlationId: string;
  salesOrderNumber?: string;
  purchaseOrderNumber?: string;
}): Promise<void> {
  await pool.query(
    `UPDATE integration_checklist_runs SET
       accepted_at_ms = COALESCE(accepted_at_ms, $3),
       sales_order_number = COALESCE($4, sales_order_number),
       purchase_order_number = COALESCE($5, purchase_order_number)
     WHERE tenant_id = $1 AND correlation_id = $2`,
    [params.tenantId, params.correlationId, now(), params.salesOrderNumber ?? null, params.purchaseOrderNumber ?? null]
  );
}

// ── Configuración de conectores por tenant ──────────────────────────────────
//
// Un cliente puede tener VARIAS cuentas del mismo conector (dos cuentas de
// telemática, una por flota). `accountKey` las distingue y vale 'default'
// cuando no se indica, que es el caso de todo lo que ya existía: quien tiene
// una sola cuenta no nota ningún cambio.
export const CUENTA_POR_DEFECTO = "default";

export async function getConnectorConfig(
  tenantId: string,
  connectorKey: string,
  accountKey: string = CUENTA_POR_DEFECTO
) {
  const { rows } = await pool.query(
    `SELECT * FROM integration_connector_configs
      WHERE tenant_id = $1 AND connector_key = $2 AND account_key = $3`,
    [tenantId, connectorKey, accountKey]
  );
  return rows[0] ?? null;
}

export async function upsertConnectorConfig(params: {
  tenantId: string;
  connectorKey: string;
  enabled: boolean;
  config: Record<string, unknown>;
  accountKey?: string;
  /** Nombre legible de la cuenta, p. ej. «Plana autobuses». */
  name?: string | null;
}) {
  const ts = now();
  const { rows } = await pool.query(
    `INSERT INTO integration_connector_configs
       (tenant_id, connector_key, account_key, name, enabled, config, created_at_ms, updated_at_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$7)
     ON CONFLICT (tenant_id, connector_key, account_key)
     DO UPDATE SET enabled = EXCLUDED.enabled,
                   config = EXCLUDED.config,
                   -- Sin nombre en el patch se conserva el que hubiera: guardar
                   -- «activa/desactiva» no puede borrar cómo se llama la cuenta.
                   name = COALESCE(EXCLUDED.name, integration_connector_configs.name),
                   updated_at_ms = $7
     RETURNING *`,
    [
      params.tenantId,
      params.connectorKey,
      params.accountKey ?? CUENTA_POR_DEFECTO,
      params.name ?? null,
      params.enabled,
      JSON.stringify(params.config),
      ts,
    ]
  );
  return rows[0];
}

export async function listConnectorConfigs(tenantId: string) {
  const { rows } = await pool.query(
    `SELECT * FROM integration_connector_configs
      WHERE tenant_id = $1 ORDER BY connector_key, account_key`,
    [tenantId]
  );
  return rows;
}

/**
 * Clientes con alguno de estos conectores activo.
 *
 * Lo necesita el proceso quincenal de conciliación: sin esto tendría que
 * recorrer la tabla de empresas de TyreControl y preguntar por cada una, y la
 * inmensa mayoría no tiene telemática. Se pregunta por la configuración, que es
 * donde consta quién la tiene.
 */
export async function listTenantsWithConnectors(connectorKeys: string[]): Promise<string[]> {
  if (connectorKeys.length === 0) return [];
  const { rows } = await pool.query(
    `SELECT DISTINCT tenant_id FROM integration_connector_configs
      WHERE enabled AND connector_key = ANY($1::text[])
      ORDER BY tenant_id`,
    [connectorKeys]
  );
  return rows.map((r: any) => String(r.tenant_id));
}

// ── Mapeos entre identificadores de Mobilink y de sistemas externos (§4.3) ──

export type MappingEntityType = "customer" | "product" | "vehicle" | "warehouse";

export interface MappingRow {
  id: number;
  tenant_id: string;
  entity_type: string;
  system: string;
  /** Cuenta del proveedor. 'default' en todo lo anterior a las cuentas múltiples. */
  account_key: string;
  external_code: string;
  mobilink_id: string;
  /** Un enlace desactivado se conserva por su histórico, pero ya no se usa. */
  active: boolean;
  metadata: Record<string, unknown> | null;
}

/**
 * Mobilink → sistema externo. Es la dirección que usa la creación de documentos.
 *
 * La búsqueda va acotada a una cuenta. Sin acotar, con dos cuentas del mismo
 * proveedor el `LIMIT 1` devolvería la primera que apareciera, que es una
 * forma silenciosa de consultar la plataforma equivocada.
 *
 * ── Por qué filtra por `active` ─────────────────────────────────────────────
 *
 * Desvincular no borra la fila: la deja con `active = false` para conservar el
 * histórico. Sin este filtro, desvincular no serviría de nada —el odómetro
 * seguiría preguntando por el vehículo del que alguien acaba de decir que ya no
 * es—. Para los mapeos anteriores no cambia nada: la columna nació con
 * `NOT NULL DEFAULT true`, así que todas las filas que ya existían están activas.
 */
export async function findExternalCode(params: {
  tenantId: string;
  entityType: MappingEntityType;
  system: string;
  mobilinkId: string;
  accountKey?: string;
}): Promise<string | null> {
  const { rows } = await pool.query(
    `SELECT external_code FROM integration_mappings
      WHERE tenant_id = $1 AND entity_type = $2 AND system = $3
        AND account_key = $4 AND mobilink_id = $5 AND active
      LIMIT 1`,
    [
      params.tenantId,
      params.entityType,
      params.system,
      params.accountKey ?? CUENTA_POR_DEFECTO,
      params.mobilinkId,
    ]
  );
  return rows[0]?.external_code ?? null;
}

/**
 * Sistema externo → Mobilink. Para importaciones y webhooks entrantes.
 *
 * Filtra por `active` por el mismo motivo que `findExternalCode`.
 */
export async function findMobilinkId(params: {
  tenantId: string;
  entityType: MappingEntityType;
  system: string;
  externalCode: string;
  accountKey?: string;
}): Promise<string | null> {
  const { rows } = await pool.query(
    `SELECT mobilink_id FROM integration_mappings
      WHERE tenant_id = $1 AND entity_type = $2 AND system = $3
        AND account_key = $4 AND external_code = $5 AND active
      LIMIT 1`,
    [
      params.tenantId,
      params.entityType,
      params.system,
      params.accountKey ?? CUENTA_POR_DEFECTO,
      params.externalCode,
    ]
  );
  return rows[0]?.mobilink_id ?? null;
}

export async function upsertMapping(params: {
  tenantId: string;
  entityType: MappingEntityType;
  system: string;
  externalCode: string;
  mobilinkId: string;
  metadata?: Record<string, unknown>;
  /** Cuenta del proveedor a la que pertenece el mapeo. */
  accountKey?: string;
  /**
   * Estado del enlace. Por defecto `true`: un upsert dice «este enlace vale
   * ahora», y eso incluye revivir uno que se había desvinculado, que es el
   * caso «volver a vincular». Los llamantes anteriores no lo pasan y siguen
   * comportándose igual, porque las filas que ya existen están todas activas.
   */
  active?: boolean;
}): Promise<MappingRow> {
  const ts = now();
  const { rows } = await pool.query(
    `INSERT INTO integration_mappings
       (tenant_id, entity_type, system, account_key, external_code, mobilink_id,
        metadata, active, created_at_ms, updated_at_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$9,$8,$8)
     ON CONFLICT (tenant_id, entity_type, system, account_key, external_code)
     DO UPDATE SET mobilink_id = EXCLUDED.mobilink_id,
                   metadata = EXCLUDED.metadata,
                   active = EXCLUDED.active,
                   updated_at_ms = $8
     RETURNING *`,
    [
      params.tenantId,
      params.entityType,
      params.system,
      params.accountKey ?? CUENTA_POR_DEFECTO,
      params.externalCode,
      params.mobilinkId,
      params.metadata ? JSON.stringify(params.metadata) : null,
      ts,
      params.active ?? true,
    ]
  );
  return rows[0];
}

// ── Enlaces de vehículo: lo que necesita la conciliación ────────────────────
//
// Van aquí, junto al resto del Mapping Engine, y no en una infraestructura
// nueva: son consultas sobre `integration_mappings` con `entity_type='vehicle'`.

/**
 * Todos los enlaces de vehículo de una cuenta, activos e inactivos.
 *
 * Los inactivos hacen falta: son los que explican que un vehículo que hoy
 * aparece como «solo en TyreControl» estuvo enlazado hasta el mes pasado.
 */
export async function listVehicleMappings(params: {
  tenantId: string;
  system: string;
  accountKey?: string;
}): Promise<MappingRow[]> {
  const { rows } = await pool.query(
    `SELECT id, tenant_id, entity_type, system, account_key, external_code,
            mobilink_id, active, metadata, last_seen_at_ms
       FROM integration_mappings
      WHERE tenant_id = $1 AND entity_type = 'vehicle' AND system = $2
        AND account_key = $3
      ORDER BY updated_at_ms DESC`,
    [params.tenantId, params.system, params.accountKey ?? CUENTA_POR_DEFECTO]
  );
  return rows;
}

/**
 * Enlaces de vehículo ACTIVOS, de todos los conectores y cuentas.
 *
 * Lo pide la lista de vehículos del panel, para poder decir de qué telemática
 * es cada uno en vez de preguntar solo por Webfleet. Devuelve el `system` tal
 * cual: quien lo enseñe decide cómo se llama cada proveedor, y así un conector
 * nuevo aparece sin tocar esta consulta.
 *
 * Sin `tenantIds` devuelve los de todos los clientes; con ellos, solo esos. La
 * lista vacía devuelve vacío y NO todos, que es el fallo caro de este patrón.
 */
export async function listActiveVehicleLinks(params: { tenantIds?: string[] } = {}): Promise<
  Array<{ tenant_id: string; mobilink_id: string; system: string; account_key: string }>
> {
  if (params.tenantIds && params.tenantIds.length === 0) return [];
  const filtro = params.tenantIds ? ` AND tenant_id = ANY($1::text[])` : "";
  const { rows } = await pool.query(
    `SELECT tenant_id, mobilink_id, system, account_key
       FROM integration_mappings
      WHERE entity_type = 'vehicle' AND active${filtro}`,
    params.tenantIds ? [params.tenantIds] : []
  );
  return rows.map((r: any) => ({
    tenant_id: String(r.tenant_id),
    mobilink_id: String(r.mobilink_id),
    system: String(r.system),
    account_key: String(r.account_key),
  }));
}

/**
 * Desactiva un enlace conservándolo. Nunca borra.
 *
 * Devuelve la fila resultante, o `null` si no había enlace que desactivar: la
 * diferencia importa para no contestar «desvinculado» cuando no había nada.
 */
export async function setVehicleMappingActive(params: {
  tenantId: string;
  system: string;
  accountKey?: string;
  mobilinkId: string;
  externalCode: string;
  active: boolean;
}): Promise<MappingRow | null> {
  const { rows } = await pool.query(
    `UPDATE integration_mappings
        SET active = $6, updated_at_ms = $7
      WHERE tenant_id = $1 AND entity_type = 'vehicle' AND system = $2
        AND account_key = $3 AND mobilink_id = $4 AND external_code = $5
      RETURNING *`,
    [
      params.tenantId,
      params.system,
      params.accountKey ?? CUENTA_POR_DEFECTO,
      params.mobilinkId,
      params.externalCode,
      params.active,
      now(),
    ]
  );
  return rows[0] ?? null;
}

/**
 * Marca que estos vehículos externos se acaban de ver en el proveedor.
 *
 * Quien llame es responsable de invocarla SOLO cuando la cuenta respondió y el
 * listado se obtuvo entero. Ese contrato no se puede comprobar desde aquí, y de
 * él depende que una caída no envejezca la flota: por eso el listado de códigos
 * que llega tiene que salir de una respuesta buena, nunca de una parcial.
 */
export async function touchVehiclesLastSeen(params: {
  tenantId: string;
  system: string;
  accountKey?: string;
  externalCodes: string[];
  at?: number;
}): Promise<number> {
  if (params.externalCodes.length === 0) return 0;
  const { rowCount } = await pool.query(
    `UPDATE integration_mappings
        SET last_seen_at_ms = $5
      WHERE tenant_id = $1 AND entity_type = 'vehicle' AND system = $2
        AND account_key = $3 AND external_code = ANY($4::text[])`,
    [
      params.tenantId,
      params.system,
      params.accountKey ?? CUENTA_POR_DEFECTO,
      params.externalCodes,
      params.at ?? now(),
    ]
  );
  return rowCount ?? 0;
}

// ── Externos ignorados ──────────────────────────────────────────────────────

export interface IgnoredExternalRow {
  id: number;
  tenant_id: string;
  entity_type: string;
  system: string;
  account_key: string;
  external_code: string;
  reason: string | null;
  created_at_ms: number;
}

export async function listIgnoredExternals(params: {
  tenantId: string;
  entityType: MappingEntityType;
  system: string;
  accountKey?: string;
}): Promise<IgnoredExternalRow[]> {
  const { rows } = await pool.query(
    `SELECT * FROM integration_ignored_externals
      WHERE tenant_id = $1 AND entity_type = $2 AND system = $3 AND account_key = $4
      ORDER BY created_at_ms DESC`,
    [params.tenantId, params.entityType, params.system, params.accountKey ?? CUENTA_POR_DEFECTO]
  );
  return rows;
}

export async function ignoreExternal(params: {
  tenantId: string;
  entityType: MappingEntityType;
  system: string;
  accountKey?: string;
  externalCode: string;
  reason?: string | null;
}): Promise<IgnoredExternalRow> {
  const { rows } = await pool.query(
    `INSERT INTO integration_ignored_externals
       (tenant_id, entity_type, system, account_key, external_code, reason, created_at_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (tenant_id, entity_type, system, account_key, external_code)
     DO UPDATE SET reason = EXCLUDED.reason
     RETURNING *`,
    [
      params.tenantId,
      params.entityType,
      params.system,
      params.accountKey ?? CUENTA_POR_DEFECTO,
      params.externalCode,
      params.reason ?? null,
      now(),
    ]
  );
  return rows[0];
}

/** Deshace un «ignorar». Devuelve true si había algo que deshacer. */
export async function unignoreExternal(params: {
  tenantId: string;
  entityType: MappingEntityType;
  system: string;
  accountKey?: string;
  externalCode: string;
}): Promise<boolean> {
  const { rowCount } = await pool.query(
    `DELETE FROM integration_ignored_externals
      WHERE tenant_id = $1 AND entity_type = $2 AND system = $3
        AND account_key = $4 AND external_code = $5`,
    [
      params.tenantId,
      params.entityType,
      params.system,
      params.accountKey ?? CUENTA_POR_DEFECTO,
      params.externalCode,
    ]
  );
  return (rowCount ?? 0) > 0;
}

export async function listMappings(filters: {
  tenantId: string;
  entityType?: string;
  system?: string;
  search?: string;
  limit?: number;
}): Promise<MappingRow[]> {
  const where: string[] = ["tenant_id = $1"];
  const values: unknown[] = [filters.tenantId];

  if (filters.entityType) {
    values.push(filters.entityType);
    where.push(`entity_type = $${values.length}`);
  }
  if (filters.system) {
    values.push(filters.system);
    where.push(`system = $${values.length}`);
  }
  if (filters.search) {
    values.push(`%${filters.search}%`);
    where.push(`(external_code ILIKE $${values.length} OR mobilink_id ILIKE $${values.length})`);
  }
  values.push(Math.min(filters.limit ?? 200, 1000));

  const { rows } = await pool.query(
    `SELECT * FROM integration_mappings
      WHERE ${where.join(" AND ")}
      ORDER BY entity_type, mobilink_id
      LIMIT $${values.length}`,
    values
  );
  return rows;
}

export async function deleteMapping(tenantId: string, id: number): Promise<boolean> {
  const { rowCount } = await pool.query(
    `DELETE FROM integration_mappings WHERE tenant_id = $1 AND id = $2`,
    [tenantId, id]
  );
  return (rowCount ?? 0) > 0;
}

// ── Catálogo controlado de WorkPlanner (SPEC §4) ────────────────────────────

export interface CatalogItemUpsert {
  tenantId: string;
  bcItemId: string;
  bcNumber: string;
  tipo?: string;
  descripcion: string;
  umBase?: string;
  categoria?: string;
  precioOrientativo?: number;
  activo: boolean;
  motivoInactivo?: string;
  bcLastModifiedMs?: number;
  syncRunId: string;
}

export async function upsertCatalogItem(item: CatalogItemUpsert) {
  const ts = now();
  const { rows } = await pool.query(
    `INSERT INTO wp_catalog
       (tenant_id, bc_item_id, bc_number, tipo, descripcion, um_base, categoria,
        precio_orientativo, precio_orientativo_ms, activo, motivo_inactivo,
        bc_last_modified_ms, sync_run_id, created_at_ms, updated_at_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14)
     ON CONFLICT (tenant_id, bc_number)
     DO UPDATE SET bc_item_id = EXCLUDED.bc_item_id,
                   tipo = EXCLUDED.tipo,
                   descripcion = EXCLUDED.descripcion,
                   um_base = EXCLUDED.um_base,
                   categoria = EXCLUDED.categoria,
                   precio_orientativo = EXCLUDED.precio_orientativo,
                   precio_orientativo_ms = EXCLUDED.precio_orientativo_ms,
                   activo = EXCLUDED.activo,
                   motivo_inactivo = EXCLUDED.motivo_inactivo,
                   bc_last_modified_ms = EXCLUDED.bc_last_modified_ms,
                   sync_run_id = EXCLUDED.sync_run_id,
                   updated_at_ms = $14
     RETURNING *`,
    [
      item.tenantId,
      item.bcItemId,
      item.bcNumber,
      item.tipo ?? null,
      item.descripcion,
      item.umBase ?? null,
      item.categoria ?? null,
      item.precioOrientativo ?? null,
      item.precioOrientativo != null ? ts : null,
      item.activo,
      item.motivoInactivo ?? null,
      item.bcLastModifiedMs ?? null,
      item.syncRunId,
      ts,
    ]
  );
  return rows[0];
}

export async function listCatalog(filters: {
  tenantId: string;
  soloActivos?: boolean;
  categoria?: string;
  search?: string;
  limit?: number;
}) {
  const where: string[] = ["tenant_id = $1"];
  const values: unknown[] = [filters.tenantId];
  if (filters.soloActivos) where.push("activo = true");
  if (filters.categoria) {
    values.push(filters.categoria);
    where.push(`categoria = $${values.length}`);
  }
  if (filters.search) {
    values.push(`%${filters.search}%`);
    where.push(`(bc_number ILIKE $${values.length} OR descripcion ILIKE $${values.length})`);
  }
  values.push(Math.min(filters.limit ?? 200, 1000));
  const { rows } = await pool.query(
    `SELECT * FROM wp_catalog WHERE ${where.join(" AND ")} ORDER BY bc_number LIMIT $${values.length}`,
    values
  );
  return rows;
}

/**
 * Desactiva los artículos que NO aparecen en la pasada full indicada.
 * Es la conciliación de huérfanos (§4.3): un artículo borrado en BC no llega
 * nunca por el incremental, así que sólo una pasada completa lo detecta.
 */
export async function deactivateCatalogOrphans(tenantId: string, fullSyncRunId: string): Promise<number> {
  const { rowCount } = await pool.query(
    `UPDATE wp_catalog
        SET activo = false, motivo_inactivo = 'huerfano', updated_at_ms = $3
      WHERE tenant_id = $1 AND activo = true AND sync_run_id <> $2`,
    [tenantId, fullSyncRunId, now()]
  );
  return rowCount ?? 0;
}

export async function getSyncState(tenantId: string, entity: string) {
  const { rows } = await pool.query(
    `SELECT * FROM integration_sync_state WHERE tenant_id = $1 AND entity = $2`,
    [tenantId, entity]
  );
  return rows[0] ?? null;
}

export async function upsertSyncState(params: {
  tenantId: string;
  entity: string;
  lastSyncMs?: number;
  lastFullSyncMs?: number;
  status: string;
  detail?: string;
}) {
  const ts = now();
  await pool.query(
    `INSERT INTO integration_sync_state (tenant_id, entity, last_sync_ms, last_full_sync_ms, status, detail, updated_at_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (tenant_id, entity)
     DO UPDATE SET last_sync_ms = COALESCE(EXCLUDED.last_sync_ms, integration_sync_state.last_sync_ms),
                   last_full_sync_ms = COALESCE(EXCLUDED.last_full_sync_ms, integration_sync_state.last_full_sync_ms),
                   status = EXCLUDED.status,
                   detail = EXCLUDED.detail,
                   updated_at_ms = $7`,
    [params.tenantId, params.entity, params.lastSyncMs ?? null, params.lastFullSyncMs ?? null, params.status, params.detail ?? null, ts]
  );
}

// ── Pedidos BC → órdenes de trabajo WorkPlanner (SPEC §2) ───────────────────

export interface WpOrderUpsert {
  tenantId: string;
  bcOrderId: string;
  bcNumber: string;
  customerNumber?: string;
  customerName?: string;
  shipToAddress?: string;
  requestedDate?: string;
  bcStatus?: string;
  bcLastModifiedMs?: number;
  externalDocumentNumber?: string;
  syncRunId: string;
}

/**
 * Inserta o actualiza la cabecera. La planificación local (wp_status, planning)
 * NUNCA se toca desde la sincronización: pertenece a WorkPlanner.
 */
export async function upsertWpOrder(order: WpOrderUpsert) {
  const ts = now();
  const { rows } = await pool.query(
    `INSERT INTO wp_orders
       (tenant_id, bc_order_id, bc_number, customer_number, customer_name, ship_to_address,
        requested_date, bc_status, bc_last_modified_ms, external_document_number,
        sync_run_id, created_at_ms, updated_at_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12)
     ON CONFLICT (tenant_id, bc_order_id)
     DO UPDATE SET bc_number = EXCLUDED.bc_number,
                   customer_number = EXCLUDED.customer_number,
                   customer_name = EXCLUDED.customer_name,
                   ship_to_address = EXCLUDED.ship_to_address,
                   requested_date = EXCLUDED.requested_date,
                   bc_status = EXCLUDED.bc_status,
                   bc_last_modified_ms = EXCLUDED.bc_last_modified_ms,
                   external_document_number = EXCLUDED.external_document_number,
                   sync_run_id = EXCLUDED.sync_run_id,
                   updated_at_ms = $12
     RETURNING *`,
    [
      order.tenantId,
      order.bcOrderId,
      order.bcNumber,
      order.customerNumber ?? null,
      order.customerName ?? "",
      order.shipToAddress ?? null,
      order.requestedDate ?? null,
      order.bcStatus ?? null,
      order.bcLastModifiedMs ?? null,
      order.externalDocumentNumber ?? null,
      order.syncRunId,
      ts,
    ]
  );
  return rows[0];
}

export interface WpOrderLineUpsert {
  wpOrderId: number;
  tenantId: string;
  bcLineId: string;
  bcLineNo?: number;
  tipo?: string;
  bcItemNumber?: string;
  descripcion?: string;
  qtyPrevista?: number;
  um?: string;
  precioBc?: number;
  descuentoBc?: number;
  importeBc?: number;
}

/**
 * Inserta o actualiza una línea venida de BC.
 *
 * Regla §2.2: una línea EN EJECUCIÓN no se pisa — se anota la divergencia y la
 * resuelve una persona. Devuelve si hubo divergencia para que el servicio la loguee.
 */
export async function upsertWpOrderLine(line: WpOrderLineUpsert): Promise<{ row: any; divergencia: boolean }> {
  const ts = now();
  const { rows: existing } = await pool.query(
    `SELECT * FROM wp_order_lines WHERE tenant_id = $1 AND bc_line_id = $2`,
    [line.tenantId, line.bcLineId]
  );
  const previa = existing[0];

  if (previa?.en_ejecucion) {
    const cambio =
      Number(previa.qty_prevista) !== Number(line.qtyPrevista ?? 0) ||
      previa.bc_item_number !== (line.bcItemNumber ?? null);
    if (cambio) {
      const { rows } = await pool.query(
        `UPDATE wp_order_lines
            SET aviso_divergencia = $3, updated_at_ms = $4
          WHERE tenant_id = $1 AND bc_line_id = $2
          RETURNING *`,
        [
          line.tenantId,
          line.bcLineId,
          `La línea cambió en BC durante la ejecución (cantidad/artículo). Revisar antes de devolver.`,
          ts,
        ]
      );
      return { row: rows[0], divergencia: true };
    }
    return { row: previa, divergencia: false };
  }

  const { rows } = await pool.query(
    `INSERT INTO wp_order_lines
       (wp_order_id, tenant_id, bc_line_id, bc_line_no, origen, estado_sync, tipo,
        bc_item_number, descripcion, qty_prevista, um, precio_bc, descuento_bc,
        importe_bc, created_at_ms, updated_at_ms)
     VALUES ($1,$2,$3,$4,'bc','synced',$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)
     ON CONFLICT (tenant_id, bc_line_id)
     DO UPDATE SET bc_line_no = EXCLUDED.bc_line_no,
                   tipo = EXCLUDED.tipo,
                   bc_item_number = EXCLUDED.bc_item_number,
                   descripcion = EXCLUDED.descripcion,
                   qty_prevista = EXCLUDED.qty_prevista,
                   um = EXCLUDED.um,
                   precio_bc = EXCLUDED.precio_bc,
                   descuento_bc = EXCLUDED.descuento_bc,
                   importe_bc = EXCLUDED.importe_bc,
                   updated_at_ms = $13
     RETURNING *`,
    [
      line.wpOrderId,
      line.tenantId,
      line.bcLineId,
      line.bcLineNo ?? null,
      line.tipo ?? null,
      line.bcItemNumber ?? null,
      line.descripcion ?? "",
      line.qtyPrevista ?? null,
      line.um ?? null,
      line.precioBc ?? null,
      line.descuentoBc ?? null,
      line.importeBc ?? null,
      ts,
    ]
  );
  return { row: rows[0], divergencia: false };
}

export async function markWpOrderCancelledByErp(tenantId: string, bcOrderId: string) {
  await pool.query(
    `UPDATE wp_orders
        SET wp_status = 'cancelada_por_erp', updated_at_ms = $3
      WHERE tenant_id = $1 AND bc_order_id = $2 AND wp_status <> 'cancelada_por_erp'`,
    [tenantId, bcOrderId, now()]
  );
}

export async function listWpOrders(filters: {
  tenantId: string;
  wpStatus?: string;
  search?: string;
  limit?: number;
}) {
  const where: string[] = ["o.tenant_id = $1"];
  const values: unknown[] = [filters.tenantId];
  if (filters.wpStatus) {
    values.push(filters.wpStatus);
    where.push(`o.wp_status = $${values.length}`);
  }
  if (filters.search) {
    values.push(`%${filters.search}%`);
    where.push(`(o.bc_number ILIKE $${values.length} OR o.customer_name ILIKE $${values.length})`);
  }
  values.push(Math.min(filters.limit ?? 100, 500));
  const { rows } = await pool.query(
    `SELECT o.*,
            (SELECT COUNT(*)::int FROM wp_order_lines l WHERE l.wp_order_id = o.id) AS num_lineas
       FROM wp_orders o
      WHERE ${where.join(" AND ")}
      ORDER BY o.updated_at_ms DESC
      LIMIT $${values.length}`,
    values
  );
  return rows;
}

export async function getWpOrderWithLines(tenantId: string, id: number) {
  const { rows } = await pool.query(`SELECT * FROM wp_orders WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
  const order = rows[0];
  if (!order) return null;
  const { rows: lines } = await pool.query(
    `SELECT * FROM wp_order_lines WHERE wp_order_id = $1 ORDER BY bc_line_no ASC NULLS LAST, id ASC`,
    [order.id]
  );
  return { order, lines };
}

const WP_STATUSES = ["nueva", "planificada", "en_curso", "finalizada"] as const;

/** Actualiza estado y/o planificación local. La sync jamás pasa por aquí. */
export async function updateWpOrderPlanning(params: {
  tenantId: string;
  id: number;
  wpStatus?: string;
  planning?: Record<string, unknown>;
}) {
  if (params.wpStatus && !WP_STATUSES.includes(params.wpStatus as any)) {
    throw new Error(`Estado de WorkPlanner no válido: ${params.wpStatus}`);
  }
  const { rows } = await pool.query(
    `UPDATE wp_orders
        SET wp_status = COALESCE($3, wp_status),
            planning = COALESCE($4, planning),
            updated_at_ms = $5
      WHERE tenant_id = $1 AND id = $2 AND wp_status <> 'cancelada_por_erp'
      RETURNING *`,
    [params.tenantId, params.id, params.wpStatus ?? null, params.planning ? JSON.stringify(params.planning) : null, now()]
  );
  return rows[0] ?? null;
}

// ── Ejecución del parte y devolución a BC (SPEC §3, It.3) ───────────────────

/** Registra consumo sobre una línea venida de BC y la marca en ejecución. */
export async function setLineConsumption(params: {
  tenantId: string;
  lineId: number;
  qtyConsumida: number;
}) {
  const { rows } = await pool.query(
    `UPDATE wp_order_lines
        SET qty_consumida = $3,
            en_ejecucion = true,
            estado_sync = CASE WHEN estado_sync = 'returned' THEN 'pending_return' ELSE estado_sync END,
            updated_at_ms = $4
      WHERE tenant_id = $1 AND id = $2
      RETURNING *`,
    [params.tenantId, params.lineId, params.qtyConsumida, now()]
  );
  return rows[0] ?? null;
}

/** Línea añadida en campo (origen 'wp'): producto/servicio del catálogo controlado. */
export async function addWpLine(params: {
  tenantId: string;
  wpOrderId: number;
  bcItemNumber: string;
  tipo?: string;
  descripcion?: string;
  qty: number;
  um?: string;
  usuario?: string;
}) {
  const ts = now();
  const { rows } = await pool.query(
    `INSERT INTO wp_order_lines
       (wp_order_id, tenant_id, bc_line_id, origen, estado_sync, tipo, bc_item_number,
        descripcion, qty_prevista, qty_consumida, um, en_ejecucion, created_at_ms, updated_at_ms)
     VALUES ($1,$2,NULL,'wp','pending_return',$3,$4,$5,$6,$6,$7,true,$8,$8)
     RETURNING *`,
    [
      params.wpOrderId,
      params.tenantId,
      params.tipo ?? "Item",
      params.bcItemNumber,
      params.descripcion ?? "",
      params.qty,
      params.um ?? null,
      ts,
    ]
  );
  return rows[0];
}

export async function getCatalogItemByNumber(tenantId: string, bcNumber: string) {
  const { rows } = await pool.query(
    `SELECT * FROM wp_catalog WHERE tenant_id = $1 AND bc_number = $2`,
    [tenantId, bcNumber]
  );
  return rows[0] ?? null;
}

/** Marca el resultado de la devolución de una línea. */
export async function setLineReturnResult(params: {
  tenantId: string;
  lineId: number;
  estadoSync: "returned" | "rejected" | "pending_return";
  bcLineId?: string;
  bcLineNo?: number;
  aviso?: string | null;
}) {
  await pool.query(
    `UPDATE wp_order_lines
        SET estado_sync = $3,
            bc_line_id = COALESCE($4, bc_line_id),
            bc_line_no = COALESCE($5, bc_line_no),
            aviso_divergencia = $6,
            updated_at_ms = $7
      WHERE tenant_id = $1 AND id = $2`,
    [params.tenantId, params.lineId, params.estadoSync, params.bcLineId ?? null, params.bcLineNo ?? null, params.aviso ?? null, now()]
  );
}

/** Tenants con el conector BC habilitado — los que entran en la sync programada. */
export async function tenantsWithEnabledConnector(connectorKey: string): Promise<string[]> {
  const { rows } = await pool.query(
    `SELECT DISTINCT tenant_id FROM integration_connector_configs
      WHERE connector_key = $1 AND enabled = true`,
    [connectorKey]
  );
  return rows.map((r) => r.tenant_id);
}

// ── Kilómetros mensuales por vehículo, desde la telemática ──────────────────

export interface MonthlyMileageRow {
  id: number;
  tenant_id: string;
  system: string;
  account_key: string;
  mobilink_id: string;
  external_code: string;
  year: number;
  month: number;
  period_start_ms: number;
  period_end_ms: number;
  timezone: string;
  distance_km: number | null;
  initial_odometer_km: number | null;
  final_odometer_km: number | null;
  trips: number | null;
  source: string;
  sync_status: "ok" | "empty" | "error";
  closed: boolean;
  synced_at_ms: number;
  last_error: string | null;
}

export interface MonthlyMileageUpsert {
  tenantId: string;
  system: string;
  accountKey: string;
  mobilinkId: string;
  externalCode: string;
  year: number;
  month: number;
  periodStartMs: number;
  periodEndMs: number;
  timezone: string;
  distanceKm: number | null;
  initialOdometerKm?: number | null;
  finalOdometerKm?: number | null;
  trips?: number | null;
  source: string;
  syncStatus: MonthlyMileageRow["sync_status"];
  closed: boolean;
  lastError?: string | null;
}

/**
 * Escribe el mes de un vehículo. Idempotente: la misma (vehículo, cuenta, mes)
 * es siempre la misma fila, se sincronice las veces que se sincronice.
 *
 * Un error NO pisa un dato bueno: si la fila ya tenía kilómetros y esta vez
 * el proveedor falló, se conserva la distancia y se anota el error aparte. Lo
 * contrario dejaría la ficha en blanco cada vez que Movertis tuviera un mal
 * día, que es justo cuando alguien mira el histórico para ver si pasa algo.
 */
export async function upsertMonthlyMileage(r: MonthlyMileageUpsert): Promise<void> {
  const ts = now();
  await pool.query(
    `INSERT INTO integration_vehicle_monthly_mileage
       (tenant_id, system, account_key, mobilink_id, external_code, year, month,
        period_start_ms, period_end_ms, timezone, distance_km, initial_odometer_km,
        final_odometer_km, trips, source, sync_status, closed, synced_at_ms, last_error,
        created_at_ms, updated_at_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$20)
     ON CONFLICT (tenant_id, system, account_key, mobilink_id, year, month)
     DO UPDATE SET
       external_code = EXCLUDED.external_code,
       period_start_ms = EXCLUDED.period_start_ms,
       period_end_ms = EXCLUDED.period_end_ms,
       timezone = EXCLUDED.timezone,
       distance_km = CASE WHEN EXCLUDED.sync_status = 'error'
                          THEN integration_vehicle_monthly_mileage.distance_km
                          ELSE EXCLUDED.distance_km END,
       initial_odometer_km = CASE WHEN EXCLUDED.sync_status = 'error'
                          THEN integration_vehicle_monthly_mileage.initial_odometer_km
                          ELSE EXCLUDED.initial_odometer_km END,
       final_odometer_km = CASE WHEN EXCLUDED.sync_status = 'error'
                          THEN integration_vehicle_monthly_mileage.final_odometer_km
                          ELSE EXCLUDED.final_odometer_km END,
       trips = CASE WHEN EXCLUDED.sync_status = 'error'
                    THEN integration_vehicle_monthly_mileage.trips
                    ELSE EXCLUDED.trips END,
       source = EXCLUDED.source,
       -- Un error tampoco degrada el estado de un mes que ya estaba bien: se
       -- deja en 'ok' y el fallo queda en last_error, que es donde se mira.
       sync_status = CASE WHEN EXCLUDED.sync_status = 'error'
                               AND integration_vehicle_monthly_mileage.sync_status = 'ok'
                          THEN 'ok' ELSE EXCLUDED.sync_status END,
       closed = CASE WHEN EXCLUDED.sync_status = 'error'
                     THEN integration_vehicle_monthly_mileage.closed
                     ELSE EXCLUDED.closed END,
       synced_at_ms = CASE WHEN EXCLUDED.sync_status = 'error'
                           THEN integration_vehicle_monthly_mileage.synced_at_ms
                           ELSE EXCLUDED.synced_at_ms END,
       last_error = EXCLUDED.last_error,
       updated_at_ms = EXCLUDED.updated_at_ms`,
    [
      r.tenantId, r.system, r.accountKey, r.mobilinkId, r.externalCode, r.year, r.month,
      r.periodStartMs, r.periodEndMs, r.timezone, r.distanceKm, r.initialOdometerKm ?? null,
      r.finalOdometerKm ?? null, r.trips ?? null, r.source, r.syncStatus, r.closed, ts,
      r.lastError ?? null, ts,
    ]
  );
}

/**
 * Todos los meses guardados de TODA la flota de un cliente.
 *
 * Es lo que necesita el ranking de kilómetros: una sola consulta en vez de una
 * por vehículo. Para Autocares Plana, con 751 vehículos y un año de histórico,
 * son unas 9.000 filas — nada para Postgres y muchísimo menos que 751 viajes.
 *
 * Se devuelve TODO, incluidos los meses en error o sin datos: quién entra en
 * la media lo decide `resumirKilometraje`, que es el único sitio donde vive
 * ese criterio. Filtrar aquí sería tener la regla en dos lados.
 */
export async function listMonthlyMileageByTenant(params: {
  tenantId: string;
  /** Acota a los meses desde este año inclusive. Sin él, todo lo guardado. */
  desdeYear?: number;
}): Promise<MonthlyMileageRow[]> {
  const { rows } = await pool.query(
    `SELECT * FROM integration_vehicle_monthly_mileage
      WHERE tenant_id = $1 AND ($2::int IS NULL OR year >= $2::int)
      ORDER BY mobilink_id, year DESC, month DESC`,
    [params.tenantId, params.desdeYear ?? null]
  );
  return rows.map(aFilaMensual);
}

/**
 * Descarta los meses cuya distancia es imposible a la luz de su odómetro.
 *
 * Misma regla que aplica el conector al RECIBIR la respuesta
 * (`distanciaCreible` en el mapeo de Movertis), aquí contra lo ya guardado:
 * hace falta porque las filas malas entraron antes de que existiera la regla,
 * y una sola basta para poner a un autobús el primero del ranking con 37
 * millones de kilómetros al año.
 *
 * El factor lo pasa quien llama para que la regla siga viviendo en un solo
 * sitio; no se repite aquí un 2 suelto que mañana se desincronice del otro.
 *
 * `aplicar: false` solo cuenta, sin tocar nada: quien pulsa el botón ve
 * cuántas filas se va a llevar por delante antes de confirmar.
 */
export async function revisarCoherenciaMensual(params: {
  tenantId: string;
  vecesOdometroMaximo: number;
  aplicar: boolean;
}): Promise<{
  filas: number;
  vehiculos: number;
  muestra: Array<{ mobilinkId: string; externalCode: string; year: number; month: number; km: number; avance: number }>;
}> {
  // El odómetro solo sirve de vara cuando está y cuando avanza. Sin él no se
  // juzga: es el caso de los vehículos sin CAN, y ahí no hay con qué comparar.
  const condicion = `
      tenant_id = $1
      AND sync_status = 'ok'
      AND distance_km IS NOT NULL
      AND initial_odometer_km IS NOT NULL
      AND final_odometer_km IS NOT NULL
      AND final_odometer_km > initial_odometer_km
      AND distance_km > (final_odometer_km - initial_odometer_km) * $2`;

  const { rows: previa } = await pool.query(
    `SELECT mobilink_id, external_code, year, month, distance_km,
            (final_odometer_km - initial_odometer_km) AS avance
       FROM integration_vehicle_monthly_mileage
      WHERE ${condicion}
      ORDER BY distance_km DESC
      LIMIT 10`,
    [params.tenantId, params.vecesOdometroMaximo]
  );
  const { rows: cuenta } = await pool.query(
    `SELECT COUNT(*)::int AS filas, COUNT(DISTINCT mobilink_id)::int AS vehiculos
       FROM integration_vehicle_monthly_mileage
      WHERE ${condicion}`,
    [params.tenantId, params.vecesOdometroMaximo]
  );

  if (params.aplicar && cuenta[0].filas > 0) {
    await pool.query(
      `UPDATE integration_vehicle_monthly_mileage
          SET sync_status = 'error',
              distance_km = NULL,
              closed = false,
              last_error = 'Distancia incoherente con el odómetro; descartada',
              updated_at_ms = $3
        WHERE ${condicion}`,
      [params.tenantId, params.vecesOdometroMaximo, now()]
    );
  }

  return {
    filas: cuenta[0].filas,
    vehiculos: cuenta[0].vehiculos,
    muestra: previa.map((r: any) => ({
      mobilinkId: String(r.mobilink_id),
      externalCode: String(r.external_code),
      year: Number(r.year),
      month: Number(r.month),
      km: Number(r.distance_km),
      avance: Number(r.avance),
    })),
  };
}

/** Todos los meses guardados de un vehículo, del más reciente al más antiguo. */
export async function listMonthlyMileage(params: {
  tenantId: string;
  mobilinkId: string;
}): Promise<MonthlyMileageRow[]> {
  const { rows } = await pool.query(
    `SELECT * FROM integration_vehicle_monthly_mileage
      WHERE tenant_id = $1 AND mobilink_id = $2
      ORDER BY year DESC, month DESC`,
    [params.tenantId, params.mobilinkId]
  );
  return rows.map(aFilaMensual);
}

/**
 * Qué vehículos de una cuenta tienen ya CERRADO un mes.
 *
 * Es lo que permite no volver a preguntar por agosto cada noche: la
 * sincronización pide el mes a todos los enlazados MENOS a estos.
 */
/**
 * Qué vehículos de una cuenta YA tienen fila de ese mes, y en qué estado.
 *
 * Es lo que permite reanudar un relleno tras un reinicio sin guardar nada en
 * memoria: el pendiente son los que no salen aquí. A diferencia de
 * `listVehiclesWithClosedMonth`, no mira `closed`, porque un «sin datos»
 * pedido de uno en uno nunca se cierra (ver `kilometrajeMensual/relleno.ts`) y
 * mirarlo dejaría esos vehículos pendientes para siempre.
 */
export async function listMonthlyMileageStatus(params: {
  tenantId: string;
  system: string;
  accountKey: string;
  year: number;
  month: number;
}): Promise<Map<string, { syncStatus: string; closed: boolean }>> {
  const { rows } = await pool.query(
    `SELECT mobilink_id, sync_status, closed FROM integration_vehicle_monthly_mileage
      WHERE tenant_id = $1 AND system = $2 AND account_key = $3
        AND year = $4 AND month = $5`,
    [params.tenantId, params.system, params.accountKey, params.year, params.month]
  );
  return new Map(
    rows.map((r: any) => [
      String(r.mobilink_id),
      { syncStatus: String(r.sync_status), closed: r.closed === true },
    ])
  );
}

export async function listVehiclesWithClosedMonth(params: {
  tenantId: string;
  system: string;
  accountKey: string;
  year: number;
  month: number;
}): Promise<Set<string>> {
  const { rows } = await pool.query(
    `SELECT mobilink_id FROM integration_vehicle_monthly_mileage
      WHERE tenant_id = $1 AND system = $2 AND account_key = $3
        AND year = $4 AND month = $5 AND closed`,
    [params.tenantId, params.system, params.accountKey, params.year, params.month]
  );
  return new Set(rows.map((r: any) => String(r.mobilink_id)));
}

function aFilaMensual(r: any): MonthlyMileageRow {
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    id: Number(r.id),
    tenant_id: String(r.tenant_id),
    system: String(r.system),
    account_key: String(r.account_key),
    mobilink_id: String(r.mobilink_id),
    external_code: String(r.external_code),
    year: Number(r.year),
    month: Number(r.month),
    period_start_ms: Number(r.period_start_ms),
    period_end_ms: Number(r.period_end_ms),
    timezone: String(r.timezone),
    distance_km: num(r.distance_km),
    initial_odometer_km: num(r.initial_odometer_km),
    final_odometer_km: num(r.final_odometer_km),
    trips: num(r.trips),
    source: String(r.source),
    sync_status: r.sync_status,
    closed: r.closed === true,
    synced_at_ms: Number(r.synced_at_ms),
    last_error: r.last_error ?? null,
  };
}

/**
 * Meses sin cerrar de un cliente entre `desde` (incluido) y `hasta` (excluido),
 * solo de vehículos con el enlace activo: un enlace inactivo no se pediría, y
 * su fila se quedaría para siempre al principio de la cola de reintentos.
 * Ver `domain/mesesAtrasados.ts`.
 */
export async function listMonthlyMileageAtrasados(params: {
  tenantId: string;
  desde: { year: number; month: number };
  hasta: { year: number; month: number };
}): Promise<Array<{ system: string; accountKey: string; mobilinkId: string; year: number; month: number; updatedAtMs: number }>> {
  const { rows } = await pool.query(
    `SELECT m.system, m.account_key, m.mobilink_id, m.year, m.month, m.updated_at_ms
       FROM integration_vehicle_monthly_mileage m
      WHERE m.tenant_id = $1 AND NOT m.closed
        AND (m.year * 12 + m.month) >= $2 AND (m.year * 12 + m.month) < $3
        AND EXISTS (SELECT 1 FROM integration_mappings e
                     WHERE e.tenant_id = m.tenant_id AND e.entity_type = 'vehicle' AND e.system = m.system
                       AND e.account_key = m.account_key AND e.mobilink_id = m.mobilink_id
                       AND e.active IS NOT FALSE)`,
    [params.tenantId, params.desde.year * 12 + params.desde.month, params.hasta.year * 12 + params.hasta.month]
  );
  return rows.map((r: any) => ({
    system: String(r.system), accountKey: String(r.account_key), mobilinkId: String(r.mobilink_id),
    year: Number(r.year), month: Number(r.month), updatedAtMs: Number(r.updated_at_ms ?? 0),
  }));
}

/**
 * El odómetro final guardado de cada vehículo en un mes (solo meses en 'ok'
 * con odómetro). Sirve para comprobar que el mes siguiente empieza donde
 * acabó este. Ver `domain/kmPorOdometro.ts`.
 */
export async function mapFinalOdometersOfMonth(params: {
  tenantId: string;
  system: string;
  accountKey: string;
  year: number;
  month: number;
}): Promise<Map<string, number>> {
  const { rows } = await pool.query(
    `SELECT mobilink_id, final_odometer_km FROM integration_vehicle_monthly_mileage
      WHERE tenant_id = $1 AND system = $2 AND account_key = $3
        AND year = $4 AND month = $5 AND sync_status = 'ok' AND final_odometer_km IS NOT NULL`,
    [params.tenantId, params.system, params.accountKey, params.year, params.month]
  );
  return new Map(rows.map((r: any) => [String(r.mobilink_id), Number(r.final_odometer_km)]));
}
