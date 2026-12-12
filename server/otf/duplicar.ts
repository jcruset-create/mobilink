/**
 * Duplicar una OTF: una orden NUEVA con la misma planificación que otra.
 *
 * Se copia lo que la oficina planificó:
 *   - de la orden: cliente, base, dirección, operario, furgoneta, notas,
 *     teléfono de aviso, correo del informe y persona de contacto;
 *   - de cada trabajo: matrícula (y remolque, y país), tipo de vehículo,
 *     trabajo, plantilla, detalle, observaciones y las ruedas marcadas con lo
 *     que se hace en cada una;
 *   - el neumático a montar como material, igual que al crear el trabajo.
 *
 * NO se copia nada de la ejecución: estados (la orden nace «planificada» y
 * cada trabajo «pendiente»), horas de inicio y fin, motivos de no realizado,
 * checklist rellenado, fotos, matrícula leída, montajes en TyreControl,
 * firma, salida y llegada, avisos, informes enviados, enlace de seguimiento,
 * presupuestos ni mensajes con el operario. Tampoco la fecha: la nueva queda
 * sin fecha hasta que se reprograma, para no duplicar una visita el mismo día
 * sin querer.
 *
 * Todo en una transacción: o se crea la orden con todos sus trabajos, o nada.
 */

import type { PoolClient } from "pg";

import { codigosCambio, limpiarNeumaticos, type NeumaticosTrabajo } from "./neumaticosTc.ts";

/** Columnas de la orden que se copian tal cual. */
export const CAMPOS_OTF_DUPLICADOS = [
  "workshopId", "clientName", "clientId", "knownPlaceId", "baseName", "direccion", "lat", "lng",
  "assignedVehicleName", "webfleetVehicleId", "notas",
  "telefonoAviso", "emailInforme", "contactoNombre", "contactoTelefono", "contactoCargo",
] as const;

/** Columnas de cada trabajo que se copian tal cual (las ruedas van aparte, limpias). */
export const CAMPOS_TRABAJO_DUPLICADOS = [
  "plate", "plateRemolque", "paisMatricula", "tipoVehiculo", "trabajoPlantilla", "detalleManual", "trabajo", "observaciones",
] as const;

const col = (c: string) => `"${c}"`;

/** Las ruedas, solo con lo planificado (lo que valida `limpiarNeumaticos`). Si no valen, sin ruedas. */
export function neumaticosDuplicados(n: unknown): NeumaticosTrabajo | null {
  if (!n) return null;
  try {
    return limpiarNeumaticos(typeof n === "string" ? JSON.parse(n) : n);
  } catch {
    return null;
  }
}

export type ResultadoDuplicar = { id: number; trabajos: number };

/**
 * Crea la copia. `operario` es el que se le asigna (null = sin operario):
 * quien llama decide, con la misma regla que al crear una OTF.
 */
export async function duplicarOtf(
  tx: PoolClient,
  origenId: number,
  opciones: { operario: string | null; esperaAsistenciaId: number | null; ahora: number },
): Promise<ResultadoDuplicar | null> {
  const o = await tx.query(`SELECT * FROM otf WHERE id = $1`, [origenId]);
  if (!o.rows.length) return null;
  const orig = o.rows[0];

  const cols = [...CAMPOS_OTF_DUPLICADOS, "assignedTechName", "esperaAsistenciaId", "status", "createdAtMs", "updatedAtMs"];
  const vals: unknown[] = [
    ...CAMPOS_OTF_DUPLICADOS.map((c) => orig[c] ?? null),
    opciones.operario, opciones.esperaAsistenciaId, "planificada", opciones.ahora, opciones.ahora,
  ];
  const nueva = await tx.query(
    `INSERT INTO otf (${cols.map(col).join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`,
    vals,
  );
  const nuevaId = Number(nueva.rows[0].id);

  const trabajos = await tx.query(`SELECT * FROM otf_trabajos WHERE "otfId" = $1 ORDER BY id`, [origenId]);
  for (const t of trabajos.rows) {
    const neumaticos = neumaticosDuplicados(t.neumaticos);
    const tcols = ["otfId", ...CAMPOS_TRABAJO_DUPLICADOS, "neumaticos", "status", "origen", "createdAtMs", "updatedAtMs"];
    const tvals: unknown[] = [
      nuevaId, ...CAMPOS_TRABAJO_DUPLICADOS.map((c) => t[c] ?? null),
      neumaticos ? JSON.stringify(neumaticos) : null, "pendiente", "oficina", opciones.ahora, opciones.ahora,
    ];
    const ins = await tx.query(
      `INSERT INTO otf_trabajos (${tcols.map(col).join(",")})
       VALUES (${tcols.map((c, i) => (c === "neumaticos" ? `$${i + 1}::jsonb` : `$${i + 1}`)).join(",")}) RETURNING id`,
      tvals,
    );
    // El neumático a montar, como al crear el trabajo (POST /api/otf/:id/trabajos).
    if (neumaticos && codigosCambio(neumaticos).length > 0) {
      await tx.query(
        `INSERT INTO otf_trabajo_material ("trabajoId","otfId",tipo,descripcion,marca,estado,cantidad,"creadoPor","createdAtMs")
         VALUES ($1,$2,'neumatico',$3,$4,$5,$6,'oficina',$7)`,
        [ins.rows[0].id, nuevaId, neumaticos.medida, [neumaticos.marca, neumaticos.modelo].filter(Boolean).join(" ") || null,
         neumaticos.condicion, codigosCambio(neumaticos).length, opciones.ahora],
      );
    }
  }
  return { id: nuevaId, trabajos: trabajos.rows.length };
}
