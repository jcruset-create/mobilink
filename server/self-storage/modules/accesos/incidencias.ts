/**
 * Historial persistente de incidencias de accesos (INC-04 e INC-05).
 *
 * Un EPISODIO por fila (`self_storage_access_incidents`): empieza cuando algo
 * falla y se RESUELVE cuando vuelve a ir bien. Mientras sigue abierto, las
 * repeticiones del mismo fallo no crean filas: suben `occurrences` (los
 * episodios se agrupan por dispositivo y tipo).
 *
 *   estado actual   → self_storage_devices.status (online/offline)
 *   último error    → self_storage_devices.last_error (histórico, no «actual»)
 *   activa          → state = 'open'
 *   resuelta        → state = 'resolved', con started_at, resolved_at y duración
 *
 * Todo filtrado por empresa (aislamiento entre clientes de la plataforma).
 * Sin teléfonos ni datos personales: códigos y textos técnicos.
 */

import { pool } from "../../shared/db.ts";
import type { Diagnostico } from "../../integrations/access-devices/types.ts";

export const TIPOS_INCIDENCIA = ["device_offline", "open_failed", "open_unconfirmed", "sync_failed", "sync_manual_review"] as const;
export type TipoIncidencia = (typeof TIPOS_INCIDENCIA)[number];
type Severidad = "high" | "medium" | "low";

type Ejecutor = { query: typeof pool.query };

/** El detalle viene de mensajes del router o de la pasarela: puede traer teléfonos. Sólo quedan las 3 últimas cifras. */
const TELEFONO_EN_TEXTO = /(?<![\w-])(?:\+?\d(?:[ .]?\d){7,14}|\+\d{1,3}(?:-\d{2,4}){2,4}|[6789]\d{2}(?:-\d{2,3}){2,3})(?![\w-])/g;
export function sinTelefonos(t: string): string {
  return t.replace(TELEFONO_EN_TEXTO, (m) => `***${m.replace(/\D/g, "").slice(-3)}`);
}

/** Abre un episodio o, si ya hay uno abierto del mismo tipo en el dispositivo, cuenta otra ocurrencia. */
export async function anotarIncidencia(
  o: {
    deviceId: string;
    kind: TipoIncidencia;
    severity: Severidad;
    detail: string;
    code?: string | null;
    diagnosis?: Diagnostico | null;
    doorId?: string | null;
    correlationId?: string | null;
  },
  c: Ejecutor = pool
): Promise<void> {
  await c.query(
    `INSERT INTO self_storage_access_incidents
       (empresa_id, center_id, device_id, door_id, kind, code, layer, certainty, severity, detail, correlation_id, last_check_at)
     SELECT v.empresa_id, v.center_id, v.id, $2, $3, $4, $5, $6, $7, $8, $9, now()
       FROM self_storage_devices v WHERE v.id = $1
     ON CONFLICT (device_id, kind) WHERE state = 'open' AND device_id IS NOT NULL
     DO UPDATE SET occurrences = self_storage_access_incidents.occurrences + 1,
                   last_occurrence_at = now(), last_check_at = now(),
                   code = EXCLUDED.code, layer = EXCLUDED.layer, certainty = EXCLUDED.certainty,
                   severity = EXCLUDED.severity, detail = EXCLUDED.detail,
                   door_id = coalesce(EXCLUDED.door_id, self_storage_access_incidents.door_id),
                   correlation_id = coalesce(EXCLUDED.correlation_id, self_storage_access_incidents.correlation_id),
                   updated_at = now()`,
    [
      o.deviceId,
      o.doorId ?? null,
      o.kind,
      o.code ?? o.diagnosis?.codigo ?? null,
      o.diagnosis?.capa ?? null,
      o.diagnosis?.certeza ?? null,
      o.severity,
      sinTelefonos(o.detail).slice(0, 500),
      o.correlationId ?? null,
    ]
  );
}

/** Cierra los episodios abiertos de esos tipos (el dispositivo se ha recuperado). */
export async function resolverIncidencias(deviceId: string, kinds: TipoIncidencia[], c: Ejecutor = pool): Promise<number> {
  const r = await c.query(
    `UPDATE self_storage_access_incidents SET state = 'resolved', resolved_at = now(), last_check_at = now(), updated_at = now()
      WHERE device_id = $1 AND state = 'open' AND kind = ANY($2::text[])`,
    [deviceId, kinds]
  );
  return r.rowCount ?? 0;
}

export type FiltroHistorial = {
  centerId?: string | null;
  deviceId?: string | null;
  desde?: string | null;
  hasta?: string | null;
  severity?: Severidad | null;
  state?: "open" | "resolved" | null;
  limit?: number;
};

/** Historial de episodios de UNA empresa, con filtros. La duración la calcula la base. */
export async function historialIncidencias(empresaId: string, f: FiltroHistorial = {}) {
  const { rows } = await pool.query(
    `SELECT i.id, i.kind, i.code, i.layer, i.certainty, i.severity, i.state, i.detail,
            i.started_at AS "startedAt", i.resolved_at AS "resolvedAt", i.last_occurrence_at AS "lastOccurrenceAt",
            i.last_check_at AS "lastCheckAt", i.occurrences, i.correlation_id AS "correlationId",
            round(extract(epoch FROM (coalesce(i.resolved_at, now()) - i.started_at)))::int AS "durationS",
            i.center_id AS "centerId", ce.name AS "centerName", i.device_id AS "deviceId", v.name AS "deviceName",
            i.door_id AS "doorId", d.name AS "doorName"
       FROM self_storage_access_incidents i
       LEFT JOIN self_storage_centers ce ON ce.id = i.center_id
       LEFT JOIN self_storage_devices v ON v.id = i.device_id
       LEFT JOIN self_storage_doors d ON d.id = i.door_id
      WHERE i.empresa_id = $1
        AND ($2::uuid IS NULL OR i.center_id = $2)
        AND ($3::uuid IS NULL OR i.device_id = $3)
        AND ($4::timestamptz IS NULL OR coalesce(i.resolved_at, now()) >= $4)
        AND ($5::timestamptz IS NULL OR i.started_at <= $5)
        AND ($6::text IS NULL OR i.severity = $6)
        AND ($7::text IS NULL OR i.state = $7)
      ORDER BY (i.state = 'open') DESC, i.started_at DESC
      LIMIT $8`,
    [empresaId, f.centerId ?? null, f.deviceId ?? null, f.desde ?? null, f.hasta ?? null, f.severity ?? null, f.state ?? null, Math.min(Math.max(f.limit ?? 200, 1), 500)]
  );
  return rows;
}
