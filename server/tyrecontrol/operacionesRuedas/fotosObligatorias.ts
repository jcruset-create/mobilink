/**
 * Fase 2 · La ÚNICA regla de fotos obligatorias de una operación de ruedas.
 *
 * La usan la hoja (unidad 4, al enviar a validar) y la validación de oficina
 * (unidad 5, al validar y en la bandeja). Si cada una llevara su lista o su
 * consulta, una operación podría pasar el envío y quedarse atascada en la
 * validación, o al revés. Por eso:
 *
 *   - La TABLA (qué clases exige cada tipo) es `FOTOS_OBLIGATORIAS` de
 *     `shared/hojaRuedas.ts`, la misma que pinta la APK/panel.
 *   - Las clases son las de evidencia de la unidad 2 (`KINDS_EVIDENCIA`): si
 *     alguien añade o quita una en un lado y no en el otro, `tsc` falla aquí.
 *   - El FILTRO de qué evidencias cuentan es uno solo: las del `clientOpId` de
 *     la operación, de su papel (tractora/remolque) y de SU empresa de TC
 *     (una foto subida con el vehículo de antes de un cambio de vínculo no
 *     cuenta). Las subidas sin empresa (antiguas) sí cuentan.
 *
 * Sin la tabla de evidencias (llave de la unidad 2 nunca encendida) no hay
 * ninguna foto: falta todo, que es lo seguro.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";
import { FOTOS_OBLIGATORIAS, fotosQueFaltan, type KindFoto } from "../../../shared/hojaRuedas.ts";
import type { KindEvidencia } from "../evidenciasTc.ts";
import type { Operacion } from "./servicio.ts";

export { FOTOS_OBLIGATORIAS, fotosQueFaltan, type KindFoto };

// Las clases de la hoja y las de evidencia son EXACTAMENTE las mismas.
type Igual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const mismasClases: Igual<KindFoto, KindEvidencia> = true;
void mismasClases;

type Ejecutor = Pick<PoolClient, "query">;
export type OpConFotos = Pick<Operacion, "assistanceId" | "clientOpId" | "rol" | "tcEmpresaId">;

const sinTabla = (e: unknown) => {
  if ((e as { code?: string })?.code === "42P01") return { rows: [] as Record<string, unknown>[] };
  throw e;
};

/** Clases de foto que cuentan para la operación (el filtro único). */
export async function clasesDeFoto(op: OpConFotos, c: Ejecutor = db): Promise<string[]> {
  const r = await c.query(
    `SELECT DISTINCT kind FROM asistencia_tc_evidencias
      WHERE assistance_id = $1 AND client_op_id = $2 AND rol = $3
        AND (tc_empresa_id IS NULL OR tc_empresa_id = $4)`,
    [op.assistanceId, op.clientOpId, op.rol, op.tcEmpresaId]).catch(sinTabla);
  return r.rows.map((x) => String(x.kind));
}

/** Lo mismo para una página de operaciones (bandeja), en una consulta. Clave: clientOpId. */
export async function clasesDeFotoPorOperacion(ops: OpConFotos[], c: Ejecutor = db): Promise<Map<string, string[]>> {
  const m = new Map<string, string[]>();
  if (!ops.length) return m;
  const r = await c.query(
    `SELECT client_op_id::text AS op, assistance_id, rol, tc_empresa_id::text AS empresa, kind
       FROM asistencia_tc_evidencias WHERE client_op_id = ANY($1::uuid[])`,
    [ops.map((o) => o.clientOpId)]).catch(sinTabla);
  for (const op of ops) m.set(op.clientOpId, []);
  for (const f of r.rows) {
    const op = ops.find((o) => o.clientOpId === f.op && o.assistanceId === Number(f.assistance_id) && o.rol === f.rol
      && (f.empresa == null || f.empresa === o.tcEmpresaId));
    if (!op) continue;
    const kinds = m.get(op.clientOpId)!;
    if (!kinds.includes(String(f.kind))) kinds.push(String(f.kind));
  }
  return m;
}

/** Las clases obligatorias que le faltan a la operación, en el orden de la tabla. */
export async function fotosQueFaltanDe(op: OpConFotos & Pick<Operacion, "tipo">, c: Ejecutor = db): Promise<KindFoto[]> {
  return fotosQueFaltan(op.tipo, await clasesDeFoto(op, c));
}
