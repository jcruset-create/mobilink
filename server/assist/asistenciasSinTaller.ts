/**
 * Mobilink Assist · revisión y asignación manual de asistencias sin taller.
 *
 * Herramienta administrativa (Fase 1.3). NO asigna nada sola: enseña cada
 * asistencia sin `tallerId`, el taller que proponen las evidencias y su grado
 * de certeza, y solo escribe cuando un administrador lo confirma, de una en
 * una, con motivo. Cada asignación se puede deshacer.
 *
 * Evidencias (las mismas del informe de docs/assist-taller-de-asistencias.md):
 *
 *   · taller del técnico asignado   (`techs.tallerId`, por `assignedTechName`)
 *   · taller de la furgoneta        (`roadside_vehicles.tallerId`, por
 *                                     Webfleet o por nombre)
 *
 *   A alta        técnico y furgoneta del mismo taller
 *   B media       solo una de las dos
 *   C conflicto   las dos, de talleres distintos (sin propuesta)
 *   D sin evidencia
 *
 * Garantías:
 *   · `UPDATE … WHERE id = $1 AND "tallerId" IS NULL`: nunca pisa un taller
 *     ya puesto, y repetir no hace nada.
 *   · Deshacer: `… SET "tallerId" = NULL WHERE id = $1 AND "tallerId" = <el
 *     asignado>`, solo si la asignación la hizo esta herramienta y no se ha
 *     deshecho ya.
 *   · Cada cambio y su línea de auditoría (`app_auditoria`: quién, cuándo,
 *     taller, motivo, clase y evidencias) van en la MISMA transacción: o
 *     constan los dos o ninguno.
 *   · No toca el técnico, la furgoneta, el estado ni `updatedAtMs`.
 *   · No crea tablas: usa `app_auditoria`, que ya existe.
 */

import { Router, json, type RequestHandler } from "express";
import type { Pool } from "pg";

import { registrarAuditoriaEnTransaccion } from "../core/auditoria.ts";

/* Las filas de `pg` llegan sin tipo; se convierten campo a campo con `num()`. */
/* eslint-disable @typescript-eslint/no-explicit-any */

export type Clase = "A" | "B" | "C" | "D";

/** Clase y taller propuesto a partir de las dos evidencias. Pura, para probarla. */
export function clasificar(tec: number | null, fur: number | null): { clase: Clase; propuesta: number | null } {
  if (tec != null && fur != null) return tec === fur ? { clase: "A", propuesta: tec } : { clase: "C", propuesta: null };
  if (tec != null || fur != null) return { clase: "B", propuesta: (tec ?? fur) as number };
  return { clase: "D", propuesta: null };
}

export const ACCION_ASIGNAR = "assist.taller_asignado";
export const ACCION_DESHACER = "assist.taller_desasignado";
/** Origen que queda en la fila (columna de #871): la asignó una persona con esta herramienta. */
export const ORIGEN_HERRAMIENTA = "herramienta_sin_taller";
const MOTIVO_MIN = 5;
const MOTIVO_MAX = 500;

/*
 * Solo lo necesario para reconocer la asistencia y decidir: fecha, estado,
 * matrícula, dirección, técnico y furgoneta. Ni teléfonos ni datos del
 * conductor.
 */
const SQL_SIN_TALLER = `
  SELECT a.id, a."createdAtMs", a.status, a.plate, a.address, a.origen,
         a."assignedTechName", a."assignedVehicleName",
         (SELECT t."tallerId" FROM techs t WHERE t.name = a."assignedTechName" LIMIT 1) AS tec,
         (SELECT v."tallerId" FROM roadside_vehicles v
           WHERE (a."webfleetVehicleId" IS NOT NULL AND v."webfleetVehicleId" = a."webfleetVehicleId")
              OR (a."assignedVehicleName" IS NOT NULL AND v.name = a."assignedVehicleName")
           LIMIT 1) AS fur
    FROM roadside_assistances a
   WHERE a."tallerId" IS NULL
   ORDER BY a.id`;

/** Asignaciones hechas con esta herramienta que no se han deshecho. */
const SQL_ASIGNADAS = `
  SELECT DISTINCT ON (au.entidad_id)
         au.entidad_id, au.accion, au.detalle, au.user_id, au.created_at
    FROM app_auditoria au
   WHERE au.entidad = 'roadside_assistance' AND au.accion IN ($1, $2)
   ORDER BY au.entidad_id, au.created_at DESC, au.id DESC`;

export type Quien = { userId: string | null; nombre: string | null; via: string };

export type DepsSinTaller = {
  db: Pool;
  /** Solo administradores. */
  requireAdmin: RequestHandler;
  /** Quién hace la petición, para la auditoría. */
  quien: (req: Parameters<RequestHandler>[0]) => Promise<Quien>;
  empresaId: () => string;
};

const num = (v: unknown) => (v == null ? null : Number(v));

function motivoValido(v: unknown): string | null {
  const m = typeof v === "string" ? v.trim() : "";
  return m.length >= MOTIVO_MIN && m.length <= MOTIVO_MAX ? m : null;
}

export function routerAsistenciasSinTaller(deps: DepsSinTaller): Router {
  const r = Router();
  const { db } = deps;

  /** Lista de asistencias sin taller, con propuesta, clase y evidencias. */
  r.get("/api/assist-sin-taller", deps.requireAdmin, async (_req, res) => {
    try {
      const [filas, talleres, asignadas] = await Promise.all([
        db.query(SQL_SIN_TALLER),
        db.query(`SELECT id, nombre, activo FROM assist_talleres ORDER BY nombre`),
        db.query(SQL_ASIGNADAS, [ACCION_ASIGNAR, ACCION_DESHACER]),
      ]);
      const nombre = new Map(talleres.rows.map((t: any) => [Number(t.id), String(t.nombre)]));
      const asistencias = filas.rows.map((f: any) => {
        const tec = num(f.tec);
        const fur = num(f.fur);
        const { clase, propuesta } = clasificar(tec, fur);
        return {
          id: Number(f.id),
          createdAtMs: num(f.createdAtMs),
          status: f.status,
          plate: f.plate,
          address: f.address,
          origen: f.origen,
          tecnico: f.assignedTechName,
          furgoneta: f.assignedVehicleName,
          evidencias: {
            tecnico: tec == null ? null : { tallerId: tec, taller: nombre.get(tec) ?? null },
            furgoneta: fur == null ? null : { tallerId: fur, taller: nombre.get(fur) ?? null },
          },
          clase,
          propuesta: propuesta == null ? null : { tallerId: propuesta, taller: nombre.get(propuesta) ?? null },
        };
      });
      // Las asignadas con esta herramienta (y aún no deshechas), para poder deshacerlas.
      const ids = asignadas.rows.filter((a: any) => a.accion === ACCION_ASIGNAR).map((a: any) => Number(a.entidad_id));
      const actuales = ids.length
        ? (await db.query(`SELECT id, "tallerId", plate FROM roadside_assistances WHERE id = ANY($1::int[])`, [ids])).rows
        : [];
      const tallerActual = new Map(actuales.map((a: any) => [Number(a.id), { tallerId: num(a.tallerId), plate: a.plate }]));
      const deshacibles = asignadas.rows
        .filter((a: any) => a.accion === ACCION_ASIGNAR)
        .map((a: any) => {
          const id = Number(a.entidad_id);
          const det = a.detalle ?? {};
          const actual = tallerActual.get(id);
          return {
            id,
            plate: actual?.plate ?? null,
            tallerId: num(det.tallerId),
            taller: nombre.get(Number(det.tallerId)) ?? null,
            motivo: det.motivo ?? null,
            usuario: det.usuario ?? null,
            fecha: a.created_at,
            // Solo se puede deshacer si sigue con el taller que se le puso.
            sePuedeDeshacer: actual != null && actual.tallerId === num(det.tallerId),
          };
        });
      res.json({
        asistencias,
        talleres: talleres.rows.map((t: any) => ({ id: Number(t.id), nombre: t.nombre, activo: t.activo === true })),
        asignadas: deshacibles,
      });
    } catch (e: any) {
      console.error("GET /api/assist-sin-taller:", e?.message);
      res.status(500).json({ error: "No se pudo cargar la lista." });
    }
  });

  /** Asignar UNA asistencia a un taller. Confirmación expresa y motivo obligatorios. */
  r.post("/api/assist-sin-taller/:id/asignar", deps.requireAdmin, json(), async (req, res) => {
    const id = Number(req.params.id);
    const tallerId = Number(req.body?.tallerId);
    const motivo = motivoValido(req.body?.motivo);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Asistencia no válida." });
    if (!Number.isInteger(tallerId) || tallerId <= 0) return res.status(400).json({ error: "Elige un taller." });
    if (req.body?.confirmar !== true) return res.status(400).json({ error: "Falta la confirmación." });
    if (!motivo) return res.status(400).json({ error: `Escribe el motivo (${MOTIVO_MIN} a ${MOTIVO_MAX} caracteres).` });

    const quien = await deps.quien(req);
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const taller = await client.query(`SELECT id, nombre FROM assist_talleres WHERE id = $1 AND activo = true`, [tallerId]);
      if (!taller.rows.length) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Ese taller no existe o no está activo." });
      }
      // Evidencias en el momento de asignar, para que la traza diga qué se vio.
      const ev = (await client.query(`SELECT * FROM (${SQL_SIN_TALLER}) s WHERE s.id = $1`, [id])).rows[0];
      const upd = await client.query(
        `UPDATE roadside_assistances
            SET "tallerId" = $2, "tallerOrigen" = '${ORIGEN_HERRAMIENTA}', "tallerRevisar" = NULL, "tallerRevisarDetalle" = NULL
          WHERE id = $1 AND "tallerId" IS NULL RETURNING id`,
        [id, tallerId],
      );
      if (!upd.rows.length) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Esa asistencia ya tiene taller o no existe. No se ha cambiado nada." });
      }
      const { clase, propuesta } = clasificar(num(ev?.tec), num(ev?.fur));
      await registrarAuditoriaEnTransaccion(client, {
        empresaId: deps.empresaId(),
        userId: quien.userId,
        accion: ACCION_ASIGNAR,
        entidad: "roadside_assistance",
        entidadId: String(id),
        detalle: {
          tallerId,
          motivo,
          usuario: quien.nombre,
          via: quien.via,
          clase,
          propuesta,
          coincideConPropuesta: propuesta === tallerId,
          evidencias: { tecnico: num(ev?.tec), furgoneta: num(ev?.fur) },
        },
        ip: req.ip,
      });
      await client.query("COMMIT");
      res.json({ ok: true, id, tallerId });
    } catch (e: any) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("POST /api/assist-sin-taller/:id/asignar:", e?.message);
      res.status(500).json({ error: "No se pudo asignar. No se ha cambiado nada." });
    } finally {
      client.release();
    }
  });

  /** Deshacer una asignación hecha con esta herramienta. */
  r.post("/api/assist-sin-taller/:id/deshacer", deps.requireAdmin, json(), async (req, res) => {
    const id = Number(req.params.id);
    const motivo = motivoValido(req.body?.motivo);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Asistencia no válida." });
    if (req.body?.confirmar !== true) return res.status(400).json({ error: "Falta la confirmación." });
    if (!motivo) return res.status(400).json({ error: `Escribe el motivo (${MOTIVO_MIN} a ${MOTIVO_MAX} caracteres).` });

    const quien = await deps.quien(req);
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const ultima = (await client.query(
        `SELECT accion, detalle FROM app_auditoria
          WHERE entidad = 'roadside_assistance' AND entidad_id = $1 AND accion IN ($2, $3)
          ORDER BY created_at DESC, id DESC LIMIT 1`,
        [String(id), ACCION_ASIGNAR, ACCION_DESHACER],
      )).rows[0];
      if (!ultima || ultima.accion !== ACCION_ASIGNAR) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Esta asistencia no tiene una asignación hecha con esta herramienta pendiente de deshacer." });
      }
      const tallerId = Number(ultima.detalle?.tallerId);
      const upd = await client.query(
        `UPDATE roadside_assistances SET "tallerId" = NULL, "tallerOrigen" = NULL WHERE id = $1 AND "tallerId" = $2 RETURNING id`,
        [id, tallerId],
      );
      if (!upd.rows.length) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "El taller de la asistencia ha cambiado desde la asignación. No se ha tocado." });
      }
      await registrarAuditoriaEnTransaccion(client, {
        empresaId: deps.empresaId(),
        userId: quien.userId,
        accion: ACCION_DESHACER,
        entidad: "roadside_assistance",
        entidadId: String(id),
        detalle: { tallerIdQuitado: tallerId, motivo, usuario: quien.nombre, via: quien.via },
        ip: req.ip,
      });
      await client.query("COMMIT");
      res.json({ ok: true, id });
    } catch (e: any) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("POST /api/assist-sin-taller/:id/deshacer:", e?.message);
      res.status(500).json({ error: "No se pudo deshacer. No se ha cambiado nada." });
    } finally {
      client.release();
    }
  });

  return r;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
