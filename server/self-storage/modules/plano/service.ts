/**
 * Plano del centro: subir una versión nueva y leer el vigente con el estado
 * REAL de cada trastero (el color sale de `self_storage_units.status`, no de
 * lo que el SVG traiga pintado).
 *
 * También la versión PÚBLICA (la web del centro): sólo libre o no disponible,
 * sin clientes, contratos, precios ni notas.
 */

import { createHash } from "node:crypto";
import { auditar, type Actor } from "../../shared/audit.ts";
import { enTx, pool } from "../../shared/db.ts";
import { ErrorSelfStorage, noExiste } from "../../errors.ts";
import { emparejarFormas, sanearSvg } from "../../domain/floorPlan.ts";
import { disponibleParaAlquilar } from "../../domain/unitStatus.ts";
import { vistaTrasteroPanel } from "../../domain/vistas.ts";
import { empresaPublica } from "../../auth/empresa.ts";
import { leerAjuste } from "../../shared/settings.ts";
import * as repoCentros from "../centros/repository.ts";
import * as repoTrasteros from "../trasteros/repository.ts";

export async function obtenerPlano(actor: Actor, centerId: string, verClientes: boolean) {
  const centro = await repoCentros.obtenerCentro(pool, actor.empresaId, centerId);
  if (!centro) throw noExiste("El centro");
  const { rows } = await pool.query(
    `SELECT id, version, name, svg, shape_ids AS "shapeIds", created_at AS "createdAt"
       FROM self_storage_floor_plans WHERE empresa_id = $1 AND center_id = $2
      ORDER BY version DESC LIMIT 1`,
    [actor.empresaId, centerId]
  );
  const plano = rows[0] ?? null;
  const filas = await repoTrasteros.listarTrasteros(pool, actor.empresaId, { centerId });
  const ocupadas = verClientes ? await repoTrasteros.ocupaciones(pool, actor.empresaId, filas.map((f) => f.id)) : new Map();
  const trasteros = filas.map((f) => vistaTrasteroPanel(f, ocupadas.get(f.id) ?? null, verClientes));

  const formas = new Set<string>(plano?.shapeIds ?? []);
  const vinculadas = new Set(trasteros.map((t) => t.floorPlanShapeId).filter((s): s is string => !!s));
  return {
    center: { id: centro.id, code: centro.code, name: centro.name, publicVisible: centro.publicVisible },
    plan: plano,
    units: trasteros,
    /** Formas del plano que no tienen trastero (para vincularlas). */
    unlinkedShapes: [...formas].filter((s) => !vinculadas.has(s)),
    /** Trasteros que apuntan a una forma que el plano vigente ya no tiene. */
    orphanUnits: trasteros.filter((t) => t.floorPlanShapeId && !formas.has(t.floorPlanShapeId)).map((t) => ({ id: t.id, code: t.code, shapeId: t.floorPlanShapeId })),
  };
}

export function subirPlano(actor: Actor, centerId: string, d: { name?: string | null; svg: string }) {
  const saneado = sanearSvg(d.svg);
  return enTx(async (c) => {
    // El centro bloqueado serializa dos subidas a la vez: la versión no se repite.
    const centro = await repoCentros.obtenerCentro(c, actor.empresaId, centerId, true);
    if (!centro) throw noExiste("El centro");
    const { rows } = await c.query(`SELECT coalesce(max(version), 0) + 1 AS v FROM self_storage_floor_plans WHERE center_id = $1`, [centerId]);
    const version = Number(rows[0].v);
    const sha = createHash("sha256").update(saneado.svg).digest("hex");
    const ins = await c.query(
      `INSERT INTO self_storage_floor_plans (empresa_id, center_id, version, name, svg, shape_ids, sha256, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [actor.empresaId, centerId, version, d.name || "Planta", saneado.svg, saneado.shapeIds, sha, actor.userId || null]
    );
    await auditar(c, actor, {
      action: "floor_plan.uploaded",
      entityType: "floor_plan",
      entityId: ins.rows[0].id,
      after: { centerId, version, shapes: saneado.shapeIds.length, removed: saneado.eliminados, sha256: sha },
    });
    return {
      id: ins.rows[0].id as string,
      version,
      shapeIds: saneado.shapeIds,
      removed: saneado.eliminados,
      warnings: saneado.avisos,
    };
  });
}

/**
 * Vincula de una vez cada forma sin trastero con el trastero del MISMO
 * número (ver `emparejarFormas`). No toca lo que ya está vinculado ni lo que
 * casa con más de una cosa: eso se hace a mano, forma a forma.
 */
export function autoVincular(actor: Actor, centerId: string) {
  return enTx(async (c) => {
    const centro = await repoCentros.obtenerCentro(c, actor.empresaId, centerId, true);
    if (!centro) throw noExiste("El centro");
    const plano = await c.query(
      `SELECT version, shape_ids FROM self_storage_floor_plans WHERE empresa_id = $1 AND center_id = $2 ORDER BY version DESC LIMIT 1`,
      [actor.empresaId, centerId]
    );
    if (!plano.rows.length) throw new ErrorSelfStorage("SIN_PLANO", "El centro todavía no tiene plano.", 409);
    const formas = plano.rows[0].shape_ids as string[];
    const { rows: trasteros } = await c.query(
      `SELECT id, code, floor_plan_shape_id AS "shapeId" FROM self_storage_units
        WHERE empresa_id = $1 AND center_id = $2 ORDER BY code FOR UPDATE`,
      [actor.empresaId, centerId]
    );
    const r = emparejarFormas(formas, trasteros);
    // Primero se sueltan las formas antiguas de los que se revinculan: el índice
    // único (centro, forma) no admite dos trasteros con la misma forma ni un instante.
    if (r.vinculos.length) {
      await c.query(`UPDATE self_storage_units SET floor_plan_shape_id = NULL WHERE empresa_id = $1 AND id = ANY($2::uuid[])`, [
        actor.empresaId,
        r.vinculos.map((v) => v.unitId),
      ]);
      for (const v of r.vinculos) {
        await c.query(`UPDATE self_storage_units SET floor_plan_shape_id = $3 WHERE empresa_id = $1 AND id = $2`, [actor.empresaId, v.unitId, v.shapeId]);
      }
    }
    await auditar(c, actor, {
      action: "floor_plan.auto_linked",
      entityType: "floor_plan",
      entityId: null,
      after: { centerId, version: plano.rows[0].version, linked: r.vinculos.map((v) => ({ code: v.code, shapeId: v.shapeId })), ambiguous: r.ambiguos },
    });
    const vinculadas = new Set([...trasteros.map((t) => t.shapeId), ...r.vinculos.map((v) => v.shapeId)]);
    const conForma = new Set(r.vinculos.map((v) => v.unitId));
    return {
      linked: r.vinculos.map((v) => ({ code: v.code, shapeId: v.shapeId })),
      ambiguous: r.ambiguos,
      shapesWithoutUnit: formas.filter((f) => !vinculadas.has(f)).length,
      unitsWithoutShape: trasteros.filter((t) => !conForma.has(t.id) && (!t.shapeId || !formas.includes(t.shapeId))).length,
    };
  });
}

/**
 * El plano tal como lo ve un visitante de la web. Sólo existe si el centro
 * está activo y marcado como visible en la web, y la empresa puede usar Self
 * Storage; si no, «no existe» (404), igual que un id inventado.
 */
export async function planoPublico(centerId: string) {
  const { rows: centros } = await pool.query(
    `SELECT id, empresa_id AS "empresaId", name, address, city FROM self_storage_centers
      WHERE id = $1 AND public_visible AND status = 'active'`,
    [centerId]
  );
  const centro = centros[0];
  if (!centro || !(await empresaPublica(pool, centro.empresaId))) throw noExiste("El plano");
  const { rows } = await pool.query(
    `SELECT version, svg, shape_ids AS "shapeIds" FROM self_storage_floor_plans
      WHERE empresa_id = $1 AND center_id = $2 ORDER BY version DESC LIMIT 1`,
    [centro.empresaId, centerId]
  );
  const plano = rows[0];
  if (!plano) throw noExiste("El plano");
  const orden = new Map<string, number>((plano.shapeIds as string[]).map((s, i) => [s, i]));
  const filas = await repoTrasteros.listarTrasteros(pool, centro.empresaId, { centerId });
  return {
    center: { name: centro.name as string, address: centro.address as string | null, city: centro.city as string | null },
    plan: { version: plano.version as number, svg: plano.svg as string },
    units: filas
      .filter((f) => f.floor_plan_shape_id && orden.has(f.floor_plan_shape_id))
      .sort((a, b) => orden.get(a.floor_plan_shape_id!)! - orden.get(b.floor_plan_shape_id!)!)
      .map((f) => ({
        shapeId: f.floor_plan_shape_id as string,
        code: f.code,
        areaM2: f.area_m2,
        volumeM3: f.volume_m3,
        available: disponibleParaAlquilar(f.status, f.public_visible),
      })),
    contractUrl: await leerAjuste(pool, centro.empresaId, centerId, "public_plan.contract_url"),
  };
}
