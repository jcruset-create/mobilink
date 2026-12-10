/**
 * Qué se copia de una asistencia de Central (`connect_assistances`) a la fila
 * de Mobilink Assist (`roadside_assistances`) cuando se asigna a un taller de
 * tipo Assist.
 *
 * Antes la inyección copiaba lo mínimo (cliente final, ubicación, matrícula y
 * descripción) y se perdía lo que Central sí sabía: quién pide el servicio y
 * a quién se le factura, el remolque, el tipo de servicio, lo pactado de
 * antemano… Sin el solicitante, el vínculo con TyreControl
 * (tyrecontrol/vinculoEmpresa.ts) no tenía ámbito y no podía vincular solo; sin
 * el remolque, el remolque no aparecía.
 *
 * El mapeo vive aquí, en una función pura y con pruebas, para que el campo que
 * se añada mañana a la ficha de Central tenga un sitio obvio donde decidir si
 * pasa al taller o no.
 *
 * ── Reglas ──────────────────────────────────────────────────────────────────
 *
 *  · El cliente de Central y el solicitante de Assist son LA MISMA ficha
 *    (`connect_clients`): el panel de Assist guarda su id en
 *    `solicitanteClienteId` y su nombre en `solicitanteEmpresa`
 *    (RoadsideAssistanceView · aplicarCliente). Aquí se hace lo mismo con el
 *    `clientId` de Central; no hay que casar nombres.
 *  · Lo que Assist no tiene como columna (correo del solicitante, carretera y
 *    punto kilométrico, SLA, VIN, peso, carga…) va a `notes`, que el taller
 *    lee, en vez de perderse.
 *  · NO se tocan `tallerId`/`tallerOrigen` (los pone el disparador del taller
 *    automático, assist/tallerAutomatico.ts) ni técnico ni furgoneta.
 *  · Minimización de datos: `externalMetadata` NUNCA se copia.
 *  · Tampoco se copian los importes: el coste de Central es su venta a su
 *    cliente, no lo que el taller cobra.
 */

import { descripcionVehiculo, type VehicleData } from "./vehicle.ts";

type Fila = Record<string, unknown>;

/** Lo que la inyección busca en otras tablas antes de construir la fila. */
export interface ExtrasCore {
  /** `connect_workshops.coreWorkshopId` del taller asignado. */
  coreWorkshopId: string | null;
  /** Nombre de la ficha `connect_clients` del solicitante, si lo hay. */
  clienteNombre?: string | null;
  /** Nombre legible del tipo de servicio (`connect_service_types.name`). */
  servicioNombre?: string | null;
  /** Conceptos pactados de antemano que siguen vigentes. */
  conceptos?: ConceptoPrevisto[];
  trackingToken: string;
  now: number;
}

export interface ConceptoPrevisto {
  kind: string;
  size?: string | null;
  brand?: string | null;
  position?: string | null;
  conceptCode?: string | null;
  quantity?: number | null;
}

const POSICIONES: Record<string, string> = {
  STEER: "eje de dirección", DRIVE: "eje de tracción", TRAILER: "remolque",
};

function leerJson(value: unknown): Fila {
  if (value && typeof value === "object") return value as Fila;
  try {
    const v = typeof value === "string" ? JSON.parse(value) : null;
    return v && typeof v === "object" ? v : {};
  } catch { return {}; }
}

function texto(value: unknown): string | null {
  const s = String(value ?? "").trim();
  return s || null;
}

/** Igual que el alta del panel: en mayúsculas y sin espacios en los extremos. */
function matricula(value: unknown): string | null {
  const s = String(value ?? "").trim().toUpperCase();
  return s || null;
}

function idOpcional(value: unknown): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** «Montar 2 × 315/70R22.5 Michelin (eje de dirección)». */
export function lineaConcepto(c: ConceptoPrevisto): string {
  const cantidad = Number(c.quantity) > 0 ? Number(c.quantity) : 1;
  if (c.kind === "TIRE") {
    const pos = c.position ? POSICIONES[c.position] : undefined;
    return `Montar ${cantidad} × ${[c.size, c.brand].filter(Boolean).join(" ")}${pos ? ` (${pos})` : ""}`;
  }
  return `Material ${c.conceptCode ?? "?"} × ${cantidad}`;
}

/**
 * Columnas de `roadside_assistances` para una asistencia de Central. `a` es la
 * fila de `connect_assistances` tal cual sale de la base.
 */
export function filaParaCore(a: Fila, extras: ExtrasCore): Fila {
  const vehicle = leerJson(a.vehicle);
  const requester = leerJson(a.requester);
  const lugar = leerJson(a.locationDetails);

  const servicio = texto(extras.servicioNombre)
    ?? (a.serviceType && a.serviceType !== "other" ? String(a.serviceType) : null);

  const descripcionAveria = [
    servicio ? `Servicio: ${servicio}` : "",
    a.description || "",
    a.externalReference ? `Ref. externa: ${a.externalReference}` : "",
    vehicle.dangerousGoods === true ? "ATENCIÓN: mercancía peligrosa" : "",
  ].filter(Boolean).join("\n");

  const trabajos = (extras.conceptos ?? []).map(lineaConcepto).join("\n");

  const ubicacion = [
    lugar.road ? `carretera ${lugar.road}` : "",
    lugar.km ? `km ${lugar.km}` : "",
    lugar.direction ? `sentido ${lugar.direction}` : "",
    lugar.placeRef ? `ref. ${lugar.placeRef}` : "",
    lugar.serviceArea ? `área ${lugar.serviceArea}` : "",
  ].filter(Boolean).join(" · ");

  const detallesVehiculo = [
    vehicle.type ? `tipo ${vehicle.type}` : "",
    vehicle.vin ? `VIN ${vehicle.vin}` : "",
    vehicle.color ? `color ${vehicle.color}` : "",
    vehicle.electric === true ? "eléctrico" : vehicle.fuel ? `combustible ${vehicle.fuel}` : "",
    vehicle.weight ? `peso ${vehicle.weight}` : "",
    vehicle.cargo ? `carga ${vehicle.cargo}` : "",
    vehicle.trailer === true && !vehicle.trailerPlate ? "lleva remolque (matrícula sin indicar)" : "",
  ].filter(Boolean).join(" · ");

  const solicitanteExtra = [
    requester.email ? `email ${requester.email}` : "",
    requester.language && requester.language !== "es" ? `idioma ${requester.language}` : "",
    requester.notes ? `obs. ${requester.notes}` : "",
  ].filter(Boolean).join(" · ");

  const notes = [
    `Connect Pro · ${a.uuid}`,
    solicitanteExtra ? `Solicitante: ${solicitanteExtra}` : "",
    ubicacion ? `Ubicación: ${ubicacion}` : "",
    a.slaMinutes ? `SLA: ${a.slaMinutes} min` : "",
    detallesVehiculo ? `Vehículo: ${detallesVehiculo}` : "",
  ].filter(Boolean).join("\n");

  return {
    workshopId: extras.coreWorkshopId ?? null,
    status: "pendiente",
    priority: a.priority === "urgente" ? "urgente" : "normal",
    customerName: a.customerName ?? "",
    customerPhone: a.customerPhone ?? "",
    address: a.address ?? "",
    latitude: a.latitude ?? null,
    longitude: a.longitude ?? null,
    plate: matricula(vehicle.plate) ?? "",
    plateRemolque: matricula(vehicle.trailerPlate),
    vehicleDescription: descripcionVehiculo(vehicle as VehicleData),
    descripcionAveria: descripcionAveria || null,
    trabajosARealizar: trabajos || null,
    trackingToken: extras.trackingToken,
    notes,
    origen: "central",
    expedienteCentral: a.expedientNumber ?? a.externalReference ?? null,
    // Quién pide y a quién se factura: la misma ficha connect_clients que usa
    // el panel. Con esto el vínculo con TyreControl ya tiene ámbito.
    solicitanteClienteId: idOpcional(a.clientId),
    solicitanteEmpresa: texto(a.clientName) ?? texto(extras.clienteNombre),
    solicitanteNombre: texto(requester.name),
    solicitanteTelefono: texto(requester.phone),
    clienteFacturacionId: idOpcional(a.billingClientId),
    createdAtMs: extras.now,
    updatedAtMs: extras.now,
  };
}
