/**
 * Fase 1 · F1-1 — Flotas que gestiona un cliente («Recordar para este cliente»).
 *
 * Se guardan en `integration_mappings`, sin tabla nueva:
 *
 *   entity_type = 'customer_fleet', system = 'tyrecontrol', tenant_id = 'assist'
 *   mobilink_id = connect_clients.id   external_id = tc_empresas.id
 *   external_code = '<cliente>:<empresa>'   account_key = 'flota'   active
 *
 * Cardinalidad: un cliente puede gestionar varias empresas y una empresa puede
 * estar gestionada por varios clientes (renting, gestor de flota). La única
 * restricción general de la tabla es UNIQUE (tenant_id, entity_type, system,
 * account_key, external_code): con `external_code` = pareja, impide la misma
 * relación dos veces y nada más. El índice 1 a 1 de `customer`
 * (`idx_integration_mappings_tc_cliente`) es parcial y no la toca.
 *
 * Revocar no borra: deja `active = false`, para que la auditoría y el histórico
 * sigan sabiendo qué hubo. Volver a crearla la reactiva.
 */

import type { PoolClient } from "pg";

import db from "../db.ts";
import { TENANT_ASSIST } from "./vinculoEmpresa.ts";

export type RelacionFlota = { id: number; clienteId: number; empresaId: string; activa: boolean; creadaPor: string | null; creadaAtMs: number | null };

type FilaMapeo = { id: number | string; mobilink_id: string; external_id: string; active: boolean | null;
  metadata: { porQuien?: string } | null; created_at_ms: number | string | null };
const fila = (f: FilaMapeo): RelacionFlota => ({
  id: Number(f.id), clienteId: Number(f.mobilink_id), empresaId: String(f.external_id),
  activa: f.active !== false, creadaPor: f.metadata?.porQuien ?? null, creadaAtMs: f.created_at_ms == null ? null : Number(f.created_at_ms),
});

export async function guardarRelacionFlota(c: Pick<PoolClient, "query">, clienteId: number, empresaId: string, porQuien: string): Promise<RelacionFlota> {
  const ahora = Date.now();
  const r = await c.query(
    `INSERT INTO integration_mappings
       (tenant_id, entity_type, system, account_key, external_code, external_id, mobilink_id, active, metadata, created_at_ms, updated_at_ms)
     VALUES ($1, 'customer_fleet', 'tyrecontrol', 'flota', $2, $3, $4, true, $5, $6, $6)
     ON CONFLICT (tenant_id, entity_type, system, account_key, external_code)
       DO UPDATE SET active = true, metadata = EXCLUDED.metadata, updated_at_ms = EXCLUDED.updated_at_ms
     RETURNING *`,
    [TENANT_ASSIST, `${clienteId}:${empresaId}`, empresaId, String(clienteId), JSON.stringify({ porQuien }), ahora],
  );
  return fila(r.rows[0]);
}

export async function revocarRelacionFlota(c: Pick<PoolClient, "query">, id: number): Promise<RelacionFlota | null> {
  const r = await c.query(
    `UPDATE integration_mappings SET active = false, updated_at_ms = $2
      WHERE id = $1 AND tenant_id = $3 AND entity_type = 'customer_fleet' AND system = 'tyrecontrol' RETURNING *`,
    [id, Date.now(), TENANT_ASSIST]);
  return r.rows[0] ? fila(r.rows[0]) : null;
}

export async function listarRelacionesFlota(): Promise<RelacionFlota[]> {
  const r = await db.query(
    `SELECT * FROM integration_mappings WHERE tenant_id = $1 AND entity_type = 'customer_fleet' AND system = 'tyrecontrol'
      ORDER BY active DESC, updated_at_ms DESC`, [TENANT_ASSIST]);
  return r.rows.map(fila);
}
