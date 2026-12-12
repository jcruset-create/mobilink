/**
 * Conector de telemática para los equipos Teltonika que llegan por el
 * receptor TCP propio (server/telematica).
 *
 * A diferencia de Movertis o Webfleet, aquí no hay una API de terceros: los
 * datos ya están en la base, en las tablas `tel_*` que escribe el receptor.
 * Este conector solo los traduce al modelo normalizado del Hub
 * (`VehicleTelemetry`), para que la conciliación de flota, «Vehículos en
 * bases» y el resto lo traten como un proveedor más.
 *
 * ── Qué NO da, a propósito ──────────────────────────────────────────────────
 *
 * **Odómetro.** El FMC650 puede mandar kilometrajes de origen distinto —el
 * que acumula el propio equipo (AVL 216 «Total Odometer», 199 «Trip
 * Odometer»), los de un adaptador CAN (16, 36), el del tacógrafo (192) y el
 * del cuadro por FMS cuando se confirme la vía—, y la instrucción es no cambiar la fuente del kilometraje
 * oficial hasta que se autorice y sin mezclarlos. Los servicios del Hub solo
 * usan las lecturas que traen `odometerKm`, así que no declarar
 * `telematics:odometer` ni rellenar ese campo garantiza que nada de esto
 * llegue a `tc_vehiculos.km_actual`. Los valores siguen en `raw.io` para el
 * diagnóstico y el estudio en paralelo (docs/telematica/KILOMETRAJE_PARALELO.md).
 *
 * **Combustible.** Igual: sin CAN confirmado en el vehículo, no se inventa.
 *
 * ── Aislamiento ─────────────────────────────────────────────────────────────
 *
 * El tenant del Hub es el id de la empresa. Solo se ven los equipos con
 * `tel_dispositivos.empresa_id` igual a ese id, que no son simulados y que
 * no están de baja. Un equipo sin empresa no lo ve nadie por esta vía.
 *
 * El identificador del vehículo en el proveedor es el IMEI: es lo que se
 * guarda como `external_code` en `integration_mappings` al enlazarlo con un
 * vehículo de TyreControl, con la conciliación de siempre.
 */

import pool from "../../../../db.ts";
import type { ITelematicsConnector, ConnectorInfo } from "../../../domain/connectors.ts";
import type { OperationContext } from "../../../domain/identifiers.ts";
import {
  TELEMATICS_CAPABILITIES,
  esPosicionValida,
  type IFleetPositionProvider,
  type ProviderVehicle,
  type TelemetryWindow,
  type VehicleTelemetry,
} from "../../../domain/telematics.ts";

export type Consultable = {
  query(texto: string, valores?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
};

export interface TeltonikaConfig {
  accountKey?: string;
  /** Para las pruebas. Por defecto, el pool del servidor. */
  db?: Consultable;
}

/** Máximo de lecturas por ventana: la trazabilidad pide puntos, no el histórico entero. */
const MAXIMO_HISTORICO = 5000;

const IMEI = /^\d{15}$/;

export class TeltonikaConnector implements ITelematicsConnector, IFleetPositionProvider {
  readonly info: ConnectorInfo = {
    key: "teltonika",
    kind: "telematics",
    displayName: "Teltonika (receptor propio)",
    capabilities: [
      TELEMATICS_CAPABILITIES.LIST_VEHICLES,
      TELEMATICS_CAPABILITIES.CURRENT_TELEMETRY,
      TELEMATICS_CAPABILITIES.HISTORY,
      TELEMATICS_CAPABILITIES.POSITION,
      TELEMATICS_CAPABILITIES.FLEET_POSITIONS,
    ],
  };

  private readonly db: Consultable;
  private readonly accountKey: string;

  constructor(config: TeltonikaConfig = {}) {
    this.db = config.db ?? (pool as unknown as Consultable);
    this.accountKey = config.accountKey ?? "default";
  }

  private async hayTablas(): Promise<boolean> {
    const { rows } = await this.db.query(`select to_regclass('public.tel_dispositivos') is not null as hay`);
    return Boolean(rows[0]?.hay);
  }

  async testConnection(ctx: OperationContext): Promise<{ ok: boolean; message: string }> {
    if (!(await this.hayTablas())) {
      return { ok: false, message: "Las tablas de Telemática no están instaladas en esta base (migraciones supabase/migrations/telematica)." };
    }
    const { rows } = await this.db.query(
      `select count(*)::int as equipos,
              count(*) filter (where d.estado = 'autorizado')::int as autorizados,
              max(e.ultimo_contacto_en) as ultimo
         from tel_dispositivos d
         left join tel_estado_actual e on e.dispositivo_id = d.id
        where d.empresa_id::text = $1 and not d.simulado and d.estado <> 'baja'`,
      [ctx.tenantId],
    );
    const r = rows[0] ?? {};
    const equipos = Number(r.equipos ?? 0);
    if (equipos === 0) return { ok: false, message: "Esta empresa no tiene ningún equipo Teltonika asignado." };
    const ultimo = r.ultimo ? (r.ultimo as Date).toISOString() : "nunca";
    return {
      ok: true,
      message: `${equipos} equipo(s), ${Number(r.autorizados ?? 0)} autorizado(s). Último contacto: ${ultimo}. Sin odómetro: la fuente del kilometraje oficial no cambia.`,
    };
  }

  async listVehicles(ctx: OperationContext): Promise<ProviderVehicle[]> {
    if (!(await this.hayTablas())) return [];
    const { rows } = await this.db.query(
      `select d.imei, d.modelo, d.estado, e.ultimo_contacto_en
         from tel_dispositivos d
         left join tel_estado_actual e on e.dispositivo_id = d.id
        where d.empresa_id::text = $1 and not d.simulado and d.estado <> 'baja'
        order by d.imei`,
      [ctx.tenantId],
    );
    return rows.map((r) => ({
      providerVehicleId: String(r.imei),
      // El equipo no sabe la matrícula del vehículo: el enlace es manual,
      // en la conciliación, como con un alias de Movertis.
      name: `${r.modelo} ${r.imei}`,
      active: r.estado === "autorizado",
      lastContactAt: (r.ultimo_contacto_en as Date | null) ?? undefined,
    }));
  }

  async getCurrentTelemetry(ctx: OperationContext, imei: string): Promise<VehicleTelemetry | null> {
    if (!IMEI.test(imei) || !(await this.hayTablas())) return null;
    const { rows } = await this.db.query(
      `select d.imei, e.ultimo_momento, e.prioridad, e.velocidad, e.satelites, e.io,
              e.posicion_momento, e.latitud, e.longitud, e.altitud, e.rumbo
         from tel_dispositivos d
         join tel_estado_actual e on e.dispositivo_id = d.id
        where d.imei = $1 and d.empresa_id::text = $2 and not d.simulado and d.estado <> 'baja'`,
      [imei, ctx.tenantId],
    );
    const r = rows[0];
    if (!r || !r.ultimo_momento) return null;
    return this.lectura(r, r.ultimo_momento as Date, r.posicion_momento as Date | null);
  }

  async getTelemetryHistory(ctx: OperationContext, imei: string, window: TelemetryWindow): Promise<VehicleTelemetry[]> {
    if (!IMEI.test(imei) || !(await this.hayTablas())) return [];
    const { rows } = await this.db.query(
      `select d.imei, r.momento, r.prioridad, r.velocidad, r.satelites, r.io,
              r.latitud, r.longitud, r.altitud, r.rumbo
         from tel_dispositivos d
         join tel_registros r on r.dispositivo_id = d.id
        where d.imei = $1 and d.empresa_id::text = $2 and not d.simulado and d.estado <> 'baja'
          and r.momento >= $3 and r.momento <= $4
        order by r.momento
        limit ${MAXIMO_HISTORICO}`,
      [imei, ctx.tenantId, window.from, window.to],
    );
    return rows.map((r) => this.lectura(r, r.momento as Date, r.satelites && Number(r.satelites) > 0 ? (r.momento as Date) : null));
  }

  async getTelemetryAt(ctx: OperationContext, imei: string, at: Date, toleranceMinutes: number): Promise<VehicleTelemetry | null> {
    const margen = toleranceMinutes * 60_000;
    const cercanas = await this.getTelemetryHistoryCercana(ctx, imei, at, margen);
    let mejor: VehicleTelemetry | null = null;
    for (const l of cercanas) {
      const d = Math.abs(l.capturedAt.getTime() - at.getTime());
      if (d > margen) continue;
      if (!mejor || d < Math.abs(mejor.capturedAt.getTime() - at.getTime())) mejor = l;
    }
    return mejor;
  }

  /** La lectura inmediatamente anterior y la inmediatamente posterior. No interpola. */
  private async getTelemetryHistoryCercana(ctx: OperationContext, imei: string, at: Date, margenMs: number): Promise<VehicleTelemetry[]> {
    if (!IMEI.test(imei) || !(await this.hayTablas())) return [];
    const desde = new Date(at.getTime() - margenMs);
    const hasta = new Date(at.getTime() + margenMs);
    const salida: VehicleTelemetry[] = [];
    for (const [cond, orden] of [["r.momento <= $3 and r.momento >= $4", "desc"], ["r.momento > $3 and r.momento <= $4", "asc"]] as const) {
      const { rows } = await this.db.query(
        `select d.imei, r.momento, r.prioridad, r.velocidad, r.satelites, r.io, r.latitud, r.longitud, r.altitud, r.rumbo
           from tel_dispositivos d
           join tel_registros r on r.dispositivo_id = d.id
          where d.imei = $1 and d.empresa_id::text = $2 and not d.simulado and d.estado <> 'baja' and ${cond}
          order by r.momento ${orden} limit 1`,
        [imei, ctx.tenantId, at, orden === "desc" ? desde : hasta],
      );
      for (const r of rows) salida.push(this.lectura(r, r.momento as Date, r.satelites && Number(r.satelites) > 0 ? (r.momento as Date) : null));
    }
    return salida;
  }

  async getFleetPositions(ctx: OperationContext): Promise<VehicleTelemetry[]> {
    if (!(await this.hayTablas())) return [];
    const { rows } = await this.db.query(
      `select d.imei, e.ultimo_momento, e.prioridad, e.velocidad, e.satelites, e.io,
              e.posicion_momento, e.latitud, e.longitud, e.altitud, e.rumbo
         from tel_dispositivos d
         join tel_estado_actual e on e.dispositivo_id = d.id
        where d.empresa_id::text = $1 and not d.simulado and d.estado <> 'baja'
          and e.posicion_momento is not null`,
      [ctx.tenantId],
    );
    // La fecha de una posición de flota es la de la POSICIÓN, no la del último
    // contacto: un equipo sin cobertura GPS sigue hablando, pero no está donde
    // dice el estado de hace tres horas.
    return rows
      .map((r) => this.lectura(r, r.posicion_momento as Date, r.posicion_momento as Date))
      .filter((l) => l.latitude !== undefined);
  }

  private lectura(r: Record<string, unknown>, capturedAt: Date, positionAt: Date | null): VehicleTelemetry {
    const l: VehicleTelemetry = {
      provider: "teltonika",
      accountKey: this.accountKey,
      providerVehicleId: String(r.imei),
      capturedAt,
      raw: {
        prioridad: r.prioridad === null ? null : Number(r.prioridad),
        satelites: r.satelites === null ? null : Number(r.satelites),
        // Los IO tal cual llegaron, sin convertir. El catálogo los interpreta
        // en el diagnóstico; aquí no se toma ninguna decisión con ellos.
        io: r.io ?? null,
      },
    };
    if (positionAt && esPosicionValida(r.latitud, r.longitud)) {
      l.latitude = Number(r.latitud);
      l.longitude = Number(r.longitud);
      l.positionAt = positionAt;
      // Teltonika da la velocidad GPS en km/h (campo Speed del registro AVL).
      if (r.velocidad !== null && r.velocidad !== undefined) l.speedKmh = Number(r.velocidad);
    }
    return l;
  }
}
