/**
 * Connector Registry (§2.5).
 *
 * Sabe qué conectores existen y cuál usa cada tenant. Los módulos operativos piden
 * "el conector ERP del tenant X" y reciben una implementación de IErpConnector, sin
 * conocer si por debajo es Business Central, SAP u otro.
 */

import type {
  IErpConnector,
  ITechnicalConnector,
  ISupplierConnector,
  ICommunicationConnector,
  ITelematicsConnector,
} from "../domain/connectors.ts";
import type { CommChannel } from "../domain/communication.ts";
import type { ConnectorKind } from "../domain/operation.ts";
import { IntegrationError } from "../domain/errors.ts";
import { CUENTA_POR_DEFECTO, getConnectorConfig, listConnectorConfigs } from "../infrastructure/repositories.ts";
import { BusinessCentralConnector, type BusinessCentralConfig } from "./erp/business-central/BusinessCentralConnector.ts";
import { AutodataConnector, type AutodataConfig } from "./technical/autodata/AutodataConnector.ts";
import { TecDocConnector, type TecDocConfig } from "./technical/tecdoc/TecDocConnector.ts";
import {
  MobilinkHistoricoConnector,
  type MobilinkHistoricoConfig,
} from "./technical/mobilink-historico/MobilinkHistoricoConnector.ts";
import {
  RecambistaGenericoConnector,
  type RecambistaGenericoConfig,
} from "./suppliers/recambista-generico/RecambistaGenericoConnector.ts";
import { TwilioWhatsAppConnector, type TwilioWhatsAppConfig } from "./communications/twilio-whatsapp/TwilioWhatsAppConnector.ts";
import { SmtpEmailConnector, type SmtpEmailConfig } from "./communications/smtp-email/SmtpEmailConnector.ts";
import { MovertisConnector, type MovertisConfig } from "./telematics/movertis/MovertisConnector.ts";
import { WebfleetConnector, type WebfleetConfig } from "./telematics/webfleet/WebfleetConnector.ts";
import { TeltonikaConnector, type TeltonikaConfig } from "./telematics/teltonika/TeltonikaConnector.ts";

/** Fábricas de conectores ERP disponibles, por key. */
const ERP_FACTORIES: Record<string, (config: any) => IErpConnector> = {
  "business-central": (config: BusinessCentralConfig) => new BusinessCentralConnector(config),
  // Futuro: "dynamics-nav", "sap", "sage", "odoo"...
};

/** Conector ERP por defecto cuando el tenant no tiene config (arranca en simulación). */
const DEFAULT_ERP_KEY = "business-central";

export interface ResolvedConnector<T> {
  key: string;
  connector: T;
  /** true si no había config en BD y se usa el conector por defecto en simulación. */
  usingDefault: boolean;
  /** Config guardada del conector. La necesitan servicios como el Mapping Engine. */
  config: Record<string, unknown>;
}

export async function resolveErpConnector(tenantId: string): Promise<ResolvedConnector<IErpConnector>> {
  const cfg = await findEnabledConfig(tenantId, "erp");
  if (!cfg) {
    return {
      key: DEFAULT_ERP_KEY,
      connector: ERP_FACTORIES[DEFAULT_ERP_KEY]({}),
      usingDefault: true,
      config: {},
    };
  }
  const factory = ERP_FACTORIES[cfg.connector_key];
  if (!factory) {
    throw IntegrationError.validation(
      "CONNECTOR_UNKNOWN",
      `No hay implementación para el conector ERP '${cfg.connector_key}'`
    );
  }
  return {
    key: cfg.connector_key,
    connector: factory(cfg.config ?? {}),
    usingDefault: false,
    config: (cfg.config ?? {}) as Record<string, unknown>,
  };
}

/**
 * Busca la primera config habilitada de un tipo (kind) para el tenant.
 * De momento sólo consultamos business-central; al añadir más conectores ERP
 * se generalizará (o se guardará el "conector activo" por kind en la config del tenant).
 */
async function findEnabledConfig(tenantId: string, kind: ConnectorKind) {
  if (kind === "erp") {
    const bc = await getConnectorConfig(tenantId, "business-central");
    if (bc?.enabled) return bc;
  }
  return null;
}

export function knownErpConnectorKeys(): string[] {
  return Object.keys(ERP_FACTORIES);
}

// ── Technical Data Hub (Fase 2) ─────────────────────────────────────────────

/** Fábricas de conectores técnicos disponibles, por key. */
const TECHNICAL_FACTORIES: Record<string, (config: any) => ITechnicalConnector> = {
  autodata: (config: AutodataConfig) => new AutodataConnector(config),
  tecdoc: (config: TecDocConfig) => new TecDocConnector(config),
  "mobilink-historico": (config: MobilinkHistoricoConfig) => new MobilinkHistoricoConnector(config),
};

/**
 * Preferencia de conector por capacidad técnica: TecDoc para catálogo/OE,
 * Autodata para tiempos/mantenimiento/medidas. Se puede sobreescribir por config.
 */
const TECHNICAL_CAPABILITY_PREFERENCE: Record<string, string[]> = {
  // El histórico propio va primero: son datos reales del taller, no simulación.
  identifyVehicle: ["mobilink-historico", "tecdoc", "autodata"],
  getTechnicalSpecifications: ["autodata", "tecdoc"],
  getCompatibleParts: ["tecdoc", "autodata"],
  getOeReferences: ["tecdoc", "autodata"],
  getRepairTimes: ["autodata", "tecdoc"],
  getMaintenancePlan: ["autodata", "tecdoc"],
  getTyreSpecifications: ["mobilink-historico", "autodata", "tecdoc"],
};

export function knownTechnicalConnectorKeys(): string[] {
  return Object.keys(TECHNICAL_FACTORIES);
}

/** Construye un conector técnico concreto por key, con la config del tenant. */
export async function buildTechnicalConnector(tenantId: string, key: string): Promise<ITechnicalConnector> {
  const factory = TECHNICAL_FACTORIES[key];
  if (!factory) {
    throw IntegrationError.validation("CONNECTOR_UNKNOWN", `No hay implementación para el conector técnico '${key}'`);
  }
  const cfg = await getConnectorConfig(tenantId, key);
  return factory(cfg?.config ?? {});
}

/**
 * Resuelve el mejor conector técnico para una capacidad. Prioriza los conectores
 * habilitados en la config del tenant; si ninguno lo está, usa la preferencia por
 * defecto (que arranca en simulación).
 */
export async function resolveTechnicalConnector(
  tenantId: string,
  capability: keyof typeof TECHNICAL_CAPABILITY_PREFERENCE
): Promise<ResolvedConnector<ITechnicalConnector>> {
  const preference = TECHNICAL_CAPABILITY_PREFERENCE[capability] ?? knownTechnicalConnectorKeys();

  // 1) ¿Algún conector preferido está habilitado para el tenant?
  for (const key of preference) {
    const cfg = await getConnectorConfig(tenantId, key);
    if (cfg?.enabled) {
      return {
        key, connector: await buildTechnicalConnector(tenantId, key), usingDefault: false,
        config: (cfg.config ?? {}) as Record<string, unknown>,
      };
    }
  }

  // 2) Ninguno configurado → primer preferido en simulación.
  const key = preference[0];
  // Sin config guardada el conector va en simulación: `config` vacía, no ausente.
  return { key, connector: await buildTechnicalConnector(tenantId, key), usingDefault: true, config: {} };
}

// ── Supplier Hub (Fase 3) ────────────────────────────────────────────────────

/** Fábricas de conectores de recambista disponibles, por key. */
const SUPPLIER_FACTORIES: Record<string, (config: any) => ISupplierConnector> = {
  "recambista-generico": (config: RecambistaGenericoConfig) => new RecambistaGenericoConnector(config),
  // Futuro: recambistas reales (cada uno su subclase de SimulatedSupplierConnector).
};

const DEFAULT_SUPPLIER_KEY = "recambista-generico";

export function knownSupplierConnectorKeys(): string[] {
  return Object.keys(SUPPLIER_FACTORIES);
}

/** Construye un conector de recambista concreto por key, con la config del tenant. */
export async function buildSupplierConnector(tenantId: string, key: string): Promise<ISupplierConnector> {
  const factory = SUPPLIER_FACTORIES[key];
  if (!factory) {
    throw IntegrationError.validation("CONNECTOR_UNKNOWN", `No hay implementación para el recambista '${key}'`);
  }
  const cfg = await getConnectorConfig(tenantId, key);
  return factory(cfg?.config ?? {});
}

/**
 * Resuelve TODOS los recambistas habilitados del tenant (para consultar precios/stock
 * en paralelo y comparar). Si ninguno está configurado, devuelve el recambista por
 * defecto en simulación.
 */
export async function resolveSupplierConnectors(
  tenantId: string
): Promise<Array<ResolvedConnector<ISupplierConnector>>> {
  const configs = await listConnectorConfigs(tenantId);
  const enabled = configs.filter((c: any) => c.enabled && SUPPLIER_FACTORIES[c.connector_key]);

  if (enabled.length === 0) {
    return [
      {
        key: DEFAULT_SUPPLIER_KEY,
        connector: await buildSupplierConnector(tenantId, DEFAULT_SUPPLIER_KEY),
        usingDefault: true,
        config: {},
      },
    ];
  }

  return Promise.all(
    enabled.map(async (c: any) => ({
      key: c.connector_key as string,
      connector: await buildSupplierConnector(tenantId, c.connector_key),
      usingDefault: false,
      config: (c.config ?? {}) as Record<string, unknown>,
    }))
  );
}

// ── Communication Hub ────────────────────────────────────────────────────────

/** Fábricas de conectores de comunicación, por key. */
const COMMUNICATION_FACTORIES: Record<string, (config: any) => ICommunicationConnector> = {
  "twilio-whatsapp": (config: TwilioWhatsAppConfig) => new TwilioWhatsAppConnector(config),
  "smtp-email": (config: SmtpEmailConfig) => new SmtpEmailConnector(config),
  // Futuro: sms, push, teams, outlook...
};

/** Canal que atiende cada conector registrado. */
const COMMUNICATION_CHANNELS: Record<string, CommChannel> = {
  "twilio-whatsapp": "whatsapp",
  "smtp-email": "email",
};

export function knownCommunicationConnectorKeys(): string[] {
  return Object.keys(COMMUNICATION_FACTORIES);
}

/** Construye un conector de comunicación concreto por key, con la config del tenant. */
export async function buildCommunicationConnector(
  tenantId: string,
  key: string
): Promise<ICommunicationConnector> {
  const factory = COMMUNICATION_FACTORIES[key];
  if (!factory) {
    throw IntegrationError.validation(
      "CONNECTOR_UNKNOWN",
      `No hay implementación para el conector de comunicación '${key}'`
    );
  }
  const cfg = await getConnectorConfig(tenantId, key);
  return factory(cfg?.config ?? {});
}

/**
 * Resuelve el conector para un canal. Si no se especifica canal, prioriza los
 * conectores HABILITADOS del tenant (whatsapp antes que email); sin ninguno
 * habilitado, usa whatsapp en simulación.
 */
export async function resolveCommunicationConnector(
  tenantId: string,
  channel?: CommChannel
): Promise<ResolvedConnector<ICommunicationConnector> & { channel: CommChannel }> {
  const keysForChannel = (ch: CommChannel) =>
    Object.entries(COMMUNICATION_CHANNELS)
      .filter(([, c]) => c === ch)
      .map(([k]) => k);

  const candidates = channel
    ? keysForChannel(channel)
    : ["twilio-whatsapp", "smtp-email"]; // preferencia por defecto

  if (candidates.length === 0) {
    throw IntegrationError.validation("COMM_CHANNEL_UNSUPPORTED", `Canal no soportado: ${channel}`);
  }

  for (const key of candidates) {
    const cfg = await getConnectorConfig(tenantId, key);
    if (cfg?.enabled) {
      return {
        key,
        channel: COMMUNICATION_CHANNELS[key],
        connector: await buildCommunicationConnector(tenantId, key),
        usingDefault: false,
        config: (cfg.config ?? {}) as Record<string, unknown>,
      };
    }
  }

  const key = candidates[0];
  return {
    key,
    channel: COMMUNICATION_CHANNELS[key],
    connector: await buildCommunicationConnector(tenantId, key),
    usingDefault: true,
    config: {},
  };
}

/**
 * Mapa supplierId (el de las ofertas normalizadas, p. ej. "SUP-001") → key del
 * conector. Necesario para crear el pedido de compra de una oferta guardada.
 */
const SUPPLIER_ID_TO_CONNECTOR: Record<string, string> = {
  "SUP-001": "recambista-generico",
};

export function supplierConnectorKeyForSupplierId(supplierId: string): string | null {
  return SUPPLIER_ID_TO_CONNECTOR[supplierId] ?? null;
}

// ── Telematics Hub ───────────────────────────────────────────────────────────

/** Fábricas de conectores de telemática, por key. */
const TELEMATICS_FACTORIES: Record<string, (config: any) => ITelematicsConnector> = {
  movertis: (config: MovertisConfig) => new MovertisConnector(config),
  webfleet: (config: WebfleetConfig) => new WebfleetConnector(config),
  // Equipos propios por el receptor TCP (server/telematica). Lee las tablas
  // tel_* de la misma base; no tiene credenciales ni secretos.
  teltonika: (config: TeltonikaConfig) => new TeltonikaConnector({ accountKey: config.accountKey }),
  // Futuro: "geotab", "samsara", OEM...
};

export function knownTelematicsConnectorKeys(): string[] {
  return Object.keys(TELEMATICS_FACTORIES);
}

/**
 * Construye un conector de telemática con la config de UNA cuenta del tenant.
 *
 * La cuenta es un parámetro de primera clase, no un detalle: en telemática un
 * mismo cliente puede tener varias cuentas del mismo proveedor —la flota de
 * autobuses y la auxiliar—, cada una con su token. Por eso
 * `integration_connector_configs` dejó de tener UNIQUE (tenant, connector).
 */
export async function buildTelematicsConnector(
  tenantId: string,
  key: string,
  accountKey: string = CUENTA_POR_DEFECTO
): Promise<ITelematicsConnector> {
  const factory = TELEMATICS_FACTORIES[key];
  if (!factory) {
    throw IntegrationError.validation(
      "CONNECTOR_UNKNOWN",
      `No hay implementación para el conector de telemática '${key}'`
    );
  }
  const cfg = await getConnectorConfig(tenantId, key, accountKey);
  // `accountKey` viaja a la config para que la lectura sepa decir de qué
  // cuenta salió: sin eso, dos cuentas del mismo proveedor son indistinguibles
  // en `VehicleTelemetry`.
  return factory({ accountKey, ...(cfg?.config ?? {}) });
}

/**
 * Resuelve TODAS las cuentas de telemática habilitadas del tenant.
 *
 * Devuelve una lista, no un conector: para saber el kilometraje de un vehículo
 * hay que preguntar a la cuenta que lo tiene, y quién lo tiene no se sabe hasta
 * haber listado. Una lista vacía significa que el tenant no tiene telemática
 * configurada, y quien llame debe tratarlo como «no hay dato», nunca como cero.
 */
export async function resolveTelematicsConnectors(
  tenantId: string
): Promise<Array<ResolvedConnector<ITelematicsConnector> & { accountKey: string; nombre: string | null }>> {
  const configs = await listConnectorConfigs(tenantId);
  const enabled = configs.filter((c: any) => c.enabled && TELEMATICS_FACTORIES[c.connector_key]);

  return Promise.all(
    enabled.map(async (c: any) => {
      const accountKey = (c.account_key as string) ?? CUENTA_POR_DEFECTO;
      return {
        key: c.connector_key as string,
        accountKey,
        // El nombre legible de la cuenta («Plana autobuses») vive en su propia
        // columna, no dentro de `config`. Sin propagarlo, el panel solo podía
        // enseñar el `account_key` y una cuenta llamada 'default' se veía como
        // «default», que no dice nada de qué flota es.
        nombre: (c.name as string | null) ?? null,
        connector: await buildTelematicsConnector(tenantId, c.connector_key, accountKey),
        usingDefault: false,
        config: (c.config ?? {}) as Record<string, unknown>,
      };
    })
  );
}
