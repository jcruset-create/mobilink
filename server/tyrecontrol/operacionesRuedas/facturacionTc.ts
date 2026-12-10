/**
 * Fase 2 · Unidad 5 — Estado de facturación de las operaciones de ruedas (D10).
 *
 * D10: «validada, pendiente, enviada, confirmada, error, conflicto. Enviada ≠
 * registrada. Por defecto se factura tras la validación administrativa sin
 * depender de TC. Política configurable por empresa para exigir Confirmada. No
 * modificar el flujo actual de facturación mientras las escrituras estén
 * apagadas».
 *
 * Aquí hay tres cosas, y ninguna toca la facturación de verdad:
 *
 *   1. `estadoFacturacionOp` / `estadoFacturacionAsistencia`: el estado
 *      DERIVADO (no se guarda) a partir de `estado` y `estado_sync`.
 *   2. `decidirFacturacion`: con la política de la empresa, ¿se podría
 *      facturar? Función pura y probada.
 *   3. `tc_politica_facturacion`: la política por empresa de TC
 *      (`tras_validacion` por defecto, `requiere_confirmada`). Sin fila = por
 *      defecto. Se cambia por SQL (migración); no hay pantalla todavía.
 *
 * ── Dónde iría el bloqueo real (NO conectado) ───────────────────────────────
 *
 * El flujo de facturación de Assist está en `server/documentos/servicio.ts`:
 * `recalcularEstadoAdmin` decide cuándo una asistencia pasa a
 * `LISTA_PARA_FACTURAR` y `marcarFacturada` pone `facturadaAtMs`. Cuando se
 * decida encenderlo, el enganche sería en esos dos sitios, para el sistema
 * `assist`: llamar a `facturacionTcDeAsistencia(id)` (SIN filtro de quien mira)
 * y, si `facturable` es false, no pasar a LISTA_PARA_FACTURAR / responder 409
 * con el `motivo`. Hoy no se llama desde ahí: la facturación sigue igual.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";
import type { Estado, EstadoSync } from "./dominio.ts";

type Ejecutor = Pick<PoolClient, "query">;

/** Los seis estados de D10, en orden de avance. */
export const ESTADOS_FACTURACION_TC = ["validada", "pendiente", "enviada", "confirmada", "error", "conflicto"] as const;
export type EstadoFacturacionTc = (typeof ESTADOS_FACTURACION_TC)[number];
/** Operación viva que aún no ha pasado la validación de oficina. */
export type EstadoFacturacionOp = EstadoFacturacionTc | "sin_validar";

export const POLITICAS_FACTURACION = ["tras_validacion", "requiere_confirmada"] as const;
export type PoliticaFacturacion = (typeof POLITICAS_FACTURACION)[number];
export const POLITICA_POR_DEFECTO: PoliticaFacturacion = "tras_validacion";

export const esPolitica = (v: unknown): v is PoliticaFacturacion =>
  typeof v === "string" && (POLITICAS_FACTURACION as readonly string[]).includes(v);

type OpFact = { estado: Estado; estadoSync: EstadoSync | null; requiereRectificacion?: boolean };

/**
 * El estado de facturación de UNA operación. `null` = no cuenta (rechazada o
 * anulada: nunca va a TC ni se factura como intervención de neumático).
 *
 * Una ya aplicada en TC que requiere rectificación (el vínculo cambió de
 * vehículo después, D4) cuenta como conflicto: hay que mirarla antes de
 * facturarla.
 */
export function estadoFacturacionOp(op: OpFact): EstadoFacturacionOp | null {
  if (op.estado === "RECHAZADA" || op.estado === "ANULADA") return null;
  if (op.estado !== "VALIDADA") return "sin_validar";
  if (op.requiereRectificacion) return "conflicto";
  switch (op.estadoSync) {
    case null: case undefined: case "SIMULADA": return "validada";
    case "PENDIENTE": return "pendiente";
    case "ENVIADA": return "enviada";
    case "CONFIRMADA": return "confirmada";
    case "ERROR": return "error";
    case "CONFLICTO": return "conflicto";
    default: return "error";
  }
}

/** Del más atrasado al más avanzado: el de la asistencia es el peor de sus operaciones. */
const ORDEN: EstadoFacturacionOp[] = ["conflicto", "error", "sin_validar", "validada", "pendiente", "enviada", "confirmada"];

export type ResumenFacturacion = {
  /** `null`: la asistencia no tiene operaciones de ruedas vivas. */
  estado: EstadoFacturacionOp | null;
  porEstado: Partial<Record<EstadoFacturacionOp, number>>;
  total: number;
};

export function estadoFacturacionAsistencia(ops: OpFact[]): ResumenFacturacion {
  const porEstado: Partial<Record<EstadoFacturacionOp, number>> = {};
  let total = 0;
  for (const op of ops) {
    const e = estadoFacturacionOp(op);
    if (!e) continue;
    porEstado[e] = (porEstado[e] ?? 0) + 1;
    total++;
  }
  const estado = ORDEN.find((e) => porEstado[e]) ?? null;
  return { estado, porEstado, total };
}

export type Decision = {
  facturable: boolean;
  motivo: "sin_operaciones_tc" | "validada" | "confirmada" | "operaciones_sin_validar" | "conflicto_tc" | "falta_confirmacion_tc";
};

/**
 * ¿Se podría facturar con esta política? Pura.
 *
 *   tras_validacion      todas las vivas validadas por la oficina y ninguna en
 *                        conflicto. Lo que haga TC después (pendiente, enviada,
 *                        error) no frena la factura: «sin depender de TC».
 *   requiere_confirmada  además, todas CONFIRMADAS por la relectura de TC.
 *                        Enviada no basta (enviada ≠ registrada).
 *
 * Sin operaciones de ruedas, la factura no depende de TC en absoluto.
 */
export function decidirFacturacion(politica: PoliticaFacturacion, ops: OpFact[]): Decision {
  const r = estadoFacturacionAsistencia(ops);
  if (!r.total) return { facturable: true, motivo: "sin_operaciones_tc" };
  if (r.porEstado.conflicto) return { facturable: false, motivo: "conflicto_tc" };
  if (r.porEstado.sin_validar) return { facturable: false, motivo: "operaciones_sin_validar" };
  if (politica === "requiere_confirmada") {
    return r.porEstado.confirmada === r.total
      ? { facturable: true, motivo: "confirmada" }
      : { facturable: false, motivo: "falta_confirmacion_tc" };
  }
  return { facturable: true, motivo: "validada" };
}

/** Con dos empresas (tractora de una, remolque de otra) manda la más exigente. */
export function politicaMasEstricta(politicas: PoliticaFacturacion[]): PoliticaFacturacion {
  return politicas.includes("requiere_confirmada") ? "requiere_confirmada" : POLITICA_POR_DEFECTO;
}

/* ── Base de datos ───────────────────────────────────────────────────────── */

export const DDL_POLITICA_FACTURACION = `
CREATE TABLE IF NOT EXISTS tc_politica_facturacion (
  tc_empresa_id   UUID PRIMARY KEY,
  politica        TEXT NOT NULL DEFAULT 'tras_validacion'
                  CHECK (politica IN ('tras_validacion','requiere_confirmada')),
  actualizado_por TEXT,
  updated_at_ms   BIGINT NOT NULL
);
ALTER TABLE tc_politica_facturacion ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN REVOKE ALL ON tc_politica_facturacion FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$;
`;

export async function initPoliticaFacturacion(c: Ejecutor = db): Promise<void> {
  await c.query(DDL_POLITICA_FACTURACION);
}

/**
 * La política de cada empresa. Sin fila (o sin tabla todavía) = por defecto:
 * leer la política nunca tumba una petición.
 */
export async function politicasDeEmpresas(empresas: string[], c: Ejecutor = db): Promise<Map<string, PoliticaFacturacion>> {
  const m = new Map<string, PoliticaFacturacion>();
  const ids = [...new Set(empresas.filter(Boolean))];
  for (const e of ids) m.set(e, POLITICA_POR_DEFECTO);
  if (!ids.length) return m;
  const r = await c.query(`SELECT tc_empresa_id::text AS e, politica FROM tc_politica_facturacion WHERE tc_empresa_id = ANY($1::uuid[])`, [ids])
    .catch(() => null);
  for (const f of r?.rows ?? []) if (esPolitica(f.politica)) m.set(String(f.e), f.politica);
  return m;
}

export type FacturacionTc = ResumenFacturacion & Decision & {
  politica: PoliticaFacturacion;
  /** Siempre false: el resultado se enseña, pero la facturación real no lo consulta todavía. */
  aplicado: false;
};

/**
 * Estado de facturación de TC de una asistencia, con la política de sus
 * empresas. `visible` filtra lo que ve quien pregunta (para enseñarlo en el
 * panel); el bloqueo real, cuando se conecte, se llama SIN filtro.
 */
export async function facturacionTcDeAsistencia(assistanceId: number,
  visible: (op: { tcEmpresaId: string }) => boolean = () => true, c: Ejecutor = db): Promise<FacturacionTc> {
  const r = await c.query(
    `SELECT estado, estado_sync, requiere_rectificacion, tc_empresa_id::text AS tc_empresa_id
       FROM asistencia_tc_operaciones WHERE assistance_id = $1`, [assistanceId]);
  const ops = r.rows
    .map((x) => ({ estado: x.estado as Estado, estadoSync: x.estado_sync as EstadoSync | null,
      requiereRectificacion: x.requiere_rectificacion === true, tcEmpresaId: String(x.tc_empresa_id) }))
    .filter((o) => visible(o));
  const vivas = ops.filter((o) => estadoFacturacionOp(o) != null);
  const politicas = await politicasDeEmpresas(vivas.map((o) => o.tcEmpresaId), c);
  const politica = politicaMasEstricta([...politicas.values()]);
  return { ...estadoFacturacionAsistencia(ops), ...decidirFacturacion(politica, ops), politica, aplicado: false };
}
