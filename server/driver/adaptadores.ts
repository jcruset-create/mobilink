/**
 * Mobilink Driver · cómo se habla con el expediente de cada sistema.
 *
 * Mismo patrón que `dispatch/fuentes.ts`: el servicio no menciona ninguna
 * tabla de negocio. Cada sistema aporta un adaptador que sabe:
 *
 *   · cargar su expediente DENTRO de un ámbito (el tenant de quien pregunta),
 *   · decir qué sabe ya de los campos que se le pueden pedir al conductor,
 *   · aplicar los campos que la central ha aceptado.
 *
 * No se unifican tablas ni máquinas de estado: Assist sigue con su
 * `roadside_assistances` y sus estados en castellano, Central con su
 * `connect_assistances` y los suyos en inglés.
 *
 * ── El ámbito va en el WHERE, no en un if después ───────────────────────────
 *
 * `cargar` recibe el ámbito y lo pone en la consulta. Un expediente de otro
 * tenant no se lee y luego se descarta: directamente no sale. Y quien llama
 * contesta 404 tanto si no existe como si es de otro, para no confirmar que
 * existe.
 */

import type { PoolClient } from "pg";

import db from "../db.ts";
import type { CampoDriver, PuntoCarretera, Ubicacion } from "./campos.ts";
import { activoEnAssist, activoEnCentral, ajustesCentral, type AjustesCentral } from "./activacion.ts";
import type { Conocidos } from "./comparar.ts";

export type SistemaDriver = "assist" | "central";

/**
 * Sobre qué expedientes puede actuar quien pregunta.
 *   · todos: el superadministrador (o el admin de Assist sin taller fijo).
 *   · tenantId: su taller (Assist) o su centro de control (Central).
 */
export type Ambito = { todos: true } | { todos: false; tenantId: number };

export type Expediente = {
  sistema: SistemaDriver;
  id: number;
  tenantId: number | null;
  /** Cómo se nombra por teléfono: «AST-215», «CP-2026-0042». */
  referencia: string;
  /** Quién firma el mensaje al conductor. */
  firma: string;
  telefono: string | null;
  nombreContacto: string | null;
  conocidos: Conocidos;
  cerrado: boolean;
  /** ¿Está Mobilink Driver encendido para el taller o la central de este expediente? */
  activo: boolean;
  /** Solo Central: los ajustes del centro (canales). */
  ajustes: AjustesCentral | null;
};

export type Cambio =
  | { campo: "ubicacion"; valor: Ubicacion }
  | { campo: "puntoCarretera"; valor: PuntoCarretera }
  | { campo: Exclude<CampoDriver, "ubicacion" | "fotos" | "puntoCarretera">; valor: string };

export interface AdaptadorDriver {
  sistema: SistemaDriver;
  /** Campos que este sistema guarda en columna propia. El resto va a la nota. */
  columnas: readonly CampoDriver[];
  cargar(id: number, ambito: Ambito, cliente?: PoolClient): Promise<Expediente | null>;
  /** Escribe dentro de la transacción de la incorporación. */
  aplicar(cliente: PoolClient, id: number, cambios: Cambio[], nota: string | null, cuandoMs: number): Promise<void>;
}

/** El tenant del ámbito, o `null` si es «todos». (Sin `strict` no se estrecha la unión.) */
export function tenantDeAmbito(a: Ambito): number | null {
  return a.todos ? null : (a as { tenantId: number }).tenantId;
}

const q = (cliente: PoolClient | undefined) => (cliente ?? db) as Pick<PoolClient, "query">;

function filtroAmbito(ambito: Ambito, columna: string, n: number): { sql: string; params: unknown[] } {
  const t = tenantDeAmbito(ambito);
  if (t == null) return { sql: "", params: [] };
  return { sql: ` AND ${columna} = $${n}`, params: [t] };
}

const urlMapa = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;

/** Añade la nota al final del texto que ya había, con la fecha delante. */
function anexar(previo: string | null, nota: string): string {
  const base = (previo ?? "").trimEnd();
  return base ? `${base}\n\n${nota}` : nota;
}

/* ── Assist ──────────────────────────────────────────────────────────────── */

const ESTADOS_CERRADOS_ASSIST = ["finalizada", "cancelada", "llegada_taller"];

export const adaptadorAssist: AdaptadorDriver = {
  sistema: "assist",
  columnas: ["ubicacion", "matricula", "matriculaRemolque", "nombreConductor"],

  async cargar(id, ambito, cliente) {
    const f = filtroAmbito(ambito, `"tallerId"`, 2);
    const r = await q(cliente).query(
      `SELECT id, "tallerId", status, plate, "plateRemolque", latitude, longitude, address,
              "customerName", "customerPhone", "conductorNombre", "solicitanteNombre", "solicitanteTelefono"
         FROM roadside_assistances
        WHERE id = $1${f.sql}`,
      [id, ...f.params],
    );
    const a = r.rows[0];
    if (!a) return null;
    return {
      sistema: "assist",
      id: Number(a.id),
      tenantId: a.tallerId == null ? null : Number(a.tallerId),
      referencia: `AST-${a.id}`,
      firma: process.env.DRIVER_FIRMA_ASSIST || "Mobilink Assist",
      // El teléfono de la asistencia suele ser el del conductor o el de su empresa:
      // se propone, el operador lo confirma o lo cambia en el modal.
      telefono: a.customerPhone || a.solicitanteTelefono || null,
      nombreContacto: a.conductorNombre || a.customerName || a.solicitanteNombre || null,
      conocidos: {
        ubicacion: {
          lat: a.latitude == null ? null : Number(a.latitude),
          lng: a.longitude == null ? null : Number(a.longitude),
          direccion: a.address || null,
        },
        matricula: a.plate || null,
        matriculaRemolque: a.plateRemolque || null,
        nombreConductor: a.conductorNombre || null,
      },
      cerrado: ESTADOS_CERRADOS_ASSIST.includes(a.status),
      activo: activoEnAssist(a.tallerId == null ? null : Number(a.tallerId)),
      ajustes: null,
    };
  },

  async aplicar(cliente, id, cambios, nota, cuandoMs) {
    const sets: string[] = [];
    const params: unknown[] = [id];
    const poner = (col: string, v: unknown) => { params.push(v); sets.push(`${col} = $${params.length}`); };
    for (const c of cambios) {
      if (c.campo === "ubicacion") {
        poner("latitude", c.valor.lat);
        poner("longitude", c.valor.lng);
        if (c.valor.direccion) poner("address", c.valor.direccion);
        if (c.valor.lat != null && c.valor.lng != null) poner(`"googleMapsUrl"`, urlMapa(c.valor.lat, c.valor.lng));
      } else if (c.campo === "matricula") poner("plate", c.valor);
      else if (c.campo === "matriculaRemolque") poner(`"plateRemolque"`, c.valor);
      else if (c.campo === "nombreConductor") poner(`"conductorNombre"`, c.valor);
    }
    if (nota) {
      const prev = await cliente.query(`SELECT notes FROM roadside_assistances WHERE id = $1 FOR UPDATE`, [id]);
      poner("notes", anexar(prev.rows[0]?.notes ?? null, nota));
    }
    if (!sets.length) return;
    poner(`"updatedAtMs"`, cuandoMs);
    await cliente.query(`UPDATE roadside_assistances SET ${sets.join(", ")} WHERE id = $1`, params);
  },
};

/* ── Central Pro ─────────────────────────────────────────────────────────── */

const ESTADOS_CERRADOS_CENTRAL = ["finished", "cancelled"];

function vehiculo(texto: unknown): Record<string, unknown> {
  try {
    const v = JSON.parse(String(texto ?? "{}"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export const adaptadorCentral: AdaptadorDriver = {
  sistema: "central",
  // `puntoCarretera` va a `locationDetails` (road, km, direction), el campo
  // que ya existe para eso en Central: no se duplica nada.
  columnas: ["ubicacion", "puntoCarretera", "matricula", "matriculaRemolque"],

  async cargar(id, ambito, cliente) {
    const f = filtroAmbito(ambito, `ca."controlCenterId"`, 2);
    /*
     * Solo las columnas que hacen falta. Nada de costes, tarifas, cliente de
     * facturación ni metadatos del partner: este módulo no los necesita y así
     * no hay manera de que se escapen por ningún camino.
     */
    const r = await q(cliente).query(
      `SELECT ca.id, ca."controlCenterId", ca.status, ca."expedientNumber", ca.uuid,
              ca.latitude, ca.longitude, ca.address, ca.vehicle, ca."customerName", ca."customerPhone", ca."locationDetails",
              cc.name AS "centroNombre", cc.settings AS "centroAjustes"
         FROM connect_assistances ca
         LEFT JOIN connect_control_centers cc ON cc.id = ca."controlCenterId"
        WHERE ca.id = $1${f.sql}`,
      [id, ...f.params],
    );
    const a = r.rows[0];
    if (!a) return null;
    const v = vehiculo(a.vehicle);
    const loc = vehiculo(a.locationDetails);
    return {
      sistema: "central",
      id: Number(a.id),
      tenantId: a.controlCenterId == null ? null : Number(a.controlCenterId),
      referencia: a.expedientNumber || `CP-${a.id}`,
      firma: a.centroNombre || "Central de asistencia",
      telefono: a.customerPhone || null,
      nombreContacto: a.customerName || null,
      conocidos: {
        ubicacion: {
          lat: a.latitude == null ? null : Number(a.latitude),
          lng: a.longitude == null ? null : Number(a.longitude),
          direccion: a.address || null,
        },
        matricula: typeof v.plate === "string" && v.plate ? v.plate : null,
        matriculaRemolque: typeof v.trailerPlate === "string" && v.trailerPlate ? v.trailerPlate : null,
        puntoCarretera: loc.road
          ? { carretera: String(loc.road), km: loc.km == null || loc.km === "" ? null : Number(String(loc.km).replace(",", ".")), sentido: loc.direction ? String(loc.direction) : null }
          : null,
      },
      cerrado: ESTADOS_CERRADOS_CENTRAL.includes(a.status),
      activo: activoEnCentral(a.centroAjustes),
      ajustes: ajustesCentral(a.centroAjustes),
    };
  },

  async aplicar(cliente, id, cambios, nota, cuandoMs) {
    const prev = await cliente.query(
      `SELECT vehicle, description, "locationDetails" FROM connect_assistances WHERE id = $1 FOR UPDATE`, [id]);
    if (!prev.rows[0]) return;
    const v = vehiculo(prev.rows[0].vehicle);
    let tocaVehiculo = false;
    const sets: string[] = [];
    const params: unknown[] = [id];
    const poner = (col: string, val: unknown) => { params.push(val); sets.push(`${col} = $${params.length}`); };
    for (const c of cambios) {
      if (c.campo === "ubicacion") {
        poner("latitude", c.valor.lat);
        poner("longitude", c.valor.lng);
        if (c.valor.direccion) poner("address", c.valor.direccion);
      } else if (c.campo === "puntoCarretera") {
        // Se conserva lo demás que hubiera (p. ej. placeRef).
        const loc = vehiculo(prev.rows[0].locationDetails);
        loc.road = c.valor.carretera;
        loc.km = c.valor.km == null ? "" : String(c.valor.km);
        loc.direction = c.valor.sentido ?? "";
        poner(`"locationDetails"`, JSON.stringify(loc));
      } else if (c.campo === "matricula") { v.plate = c.valor; tocaVehiculo = true; }
      else if (c.campo === "matriculaRemolque") { v.trailerPlate = c.valor; tocaVehiculo = true; }
    }
    if (tocaVehiculo) poner("vehicle", JSON.stringify(v));
    // En Central la descripción es lo que lee el taller asignado: lo operativo
    // que trae el conductor (tipo de avería, si puede circular…) es justo eso.
    if (nota) poner("description", anexar(prev.rows[0].description ?? null, nota));
    if (!sets.length) return;
    poner(`"updatedAtMs"`, cuandoMs);
    await cliente.query(`UPDATE connect_assistances SET ${sets.join(", ")} WHERE id = $1`, params);
  },
};

export const ADAPTADORES: Record<SistemaDriver, AdaptadorDriver> = {
  assist: adaptadorAssist,
  central: adaptadorCentral,
};
