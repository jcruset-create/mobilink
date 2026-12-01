/**
 * Plantillas de contrato versionadas (Configuración → Plantillas de contrato).
 *
 *   borrador → se edita, se previsualiza y se compara
 *   publicar → queda fija (la base de datos impide tocarla) y rige desde su
 *              fecha de entrada en vigor; nunca con efecto retroactivo
 *   archivar → deja de usarse en contratos nuevos
 *
 * Los contratos ya firmados no cambian nunca: cada documento guarda su texto
 * ya relleno y qué plantilla usó.
 */

import { createHash } from "node:crypto";
import { auditar, type Actor } from "../../shared/audit.ts";
import { enTx, pool, type Ejecutor } from "../../shared/db.ts";
import { leerAjuste } from "../../shared/settings.ts";
import { hoyMadrid } from "../../shared/numeracion.ts";
import { ErrorSelfStorage, noExiste } from "../../errors.ts";
import { camposDesconocidos, diffLineas, plantillaVigente } from "../../domain/plantillas.ts";
import { rellenarCondiciones } from "../../domain/condiciones.ts";
import { pdfContrato } from "../../documentos/pdf.ts";
import { CONDICIONES_MODELO } from "./modelo.ts";

const COLUMNAS = `t.id, t.center_id AS "centerId", c.name AS "centerName", t.version_label AS "versionLabel", t.name, t.status,
  to_char(t.effective_from, 'YYYY-MM-DD') AS "effectiveFrom", t.notes, t.body_sha256 AS "bodySha256",
  t.created_at AS "createdAt", t.updated_at AS "updatedAt", t.published_at AS "publishedAt", t.archived_at AS "archivedAt",
  (SELECT count(*)::int FROM self_storage_contract_documents d WHERE d.template_id = t.id) AS documentos`;

type Fila = {
  id: string;
  centerId: string | null;
  centerName: string | null;
  versionLabel: string;
  name: string;
  status: "draft" | "published" | "archived";
  effectiveFrom: string | null;
  body?: string;
};

async function filas(db: Ejecutor, empresaId: string): Promise<Fila[]> {
  const { rows } = await db.query(
    `SELECT ${COLUMNAS} FROM self_storage_contract_templates t LEFT JOIN self_storage_centers c ON c.id = t.center_id
      WHERE t.empresa_id = $1 ORDER BY t.center_id NULLS FIRST, t.effective_from DESC NULLS FIRST, t.created_at DESC`,
    [empresaId]
  );
  return rows;
}

/** Todas las versiones, con cuál rige HOY en la empresa y en cada centro que tenga las suyas. */
export async function listar(empresaId: string) {
  const lista = await filas(pool, empresaId);
  const hoy = hoyMadrid();
  const vigenteEmpresa = plantillaVigente(lista, null, hoy)?.id ?? null;
  const centros = [...new Set(lista.map((p) => p.centerId).filter((x): x is string => !!x))];
  const vigentePorCentro = Object.fromEntries(centros.map((c) => [c, plantillaVigente(lista, c, hoy)?.id ?? null]));
  return { items: lista, vigenteEmpresa, vigentePorCentro, hoy };
}

export async function obtener(empresaId: string, id: string, db: Ejecutor = pool) {
  const { rows } = await db.query(
    `SELECT ${COLUMNAS}, t.body FROM self_storage_contract_templates t LEFT JOIN self_storage_centers c ON c.id = t.center_id
      WHERE t.empresa_id = $1 AND t.id = $2`,
    [empresaId, id]
  );
  if (!rows.length) throw noExiste("La plantilla");
  return { ...rows[0], unknownFields: camposDesconocidos(rows[0].body) };
}

/** El texto de partida de una versión nueva: el de otra versión, el que rige ahora o el de la configuración. */
async function textoDePartida(c: Ejecutor, empresaId: string, centerId: string | null, copiarDe: string | null): Promise<string> {
  if (copiarDe) return (await obtener(empresaId, copiarDe, c)).body;
  const vigente = await vigenteParaContrato(c, empresaId, centerId, hoyMadrid());
  if (vigente) return vigente.body;
  return leerAjuste(c, empresaId, centerId, "contracts.terms_text");
}

async function exigirCentro(c: Ejecutor, empresaId: string, centerId: string | null) {
  if (!centerId) return;
  const { rows } = await c.query(`SELECT 1 FROM self_storage_centers WHERE empresa_id = $1 AND id = $2`, [empresaId, centerId]);
  if (!rows.length) throw noExiste("El centro");
}

export function crear(
  actor: Actor,
  d: { versionLabel: string; name?: string | null; centerId?: string | null; body?: string | null; copyFrom?: string | null; fromModel?: boolean; notes?: string | null }
) {
  return enTx(async (c) => {
    await exigirCentro(c, actor.empresaId, d.centerId ?? null);
    const body = d.body?.trim() ? d.body : d.fromModel ? CONDICIONES_MODELO : await textoDePartida(c, actor.empresaId, d.centerId ?? null, d.copyFrom ?? null);
    const { rows } = await c.query(
      `INSERT INTO self_storage_contract_templates (empresa_id, center_id, version_label, name, body, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [actor.empresaId, d.centerId ?? null, d.versionLabel, d.name || "Condiciones generales", body, d.notes ?? null, actor.userId || null]
    );
    await auditar(c, actor, { action: "contract_template.created", entityType: "contract_template", entityId: rows[0].id, after: { versionLabel: d.versionLabel, centerId: d.centerId ?? null, copyFrom: d.copyFrom ?? null, fromModel: Boolean(d.fromModel) } });
    return obtener(actor.empresaId, rows[0].id, c);
  });
}

async function bloquearBorrador(c: Ejecutor, empresaId: string, id: string) {
  const { rows } = await c.query(`SELECT status FROM self_storage_contract_templates WHERE empresa_id = $1 AND id = $2 FOR UPDATE`, [empresaId, id]);
  if (!rows.length) throw noExiste("La plantilla");
  return rows[0].status as string;
}

export function actualizar(actor: Actor, id: string, d: { versionLabel?: string; name?: string; body?: string; notes?: string | null }) {
  return enTx(async (c) => {
    if ((await bloquearBorrador(c, actor.empresaId, id)) !== "draft") {
      throw new ErrorSelfStorage("PLANTILLA_NO_EDITABLE", "Una plantilla publicada no se modifica: crea una versión nueva a partir de ella.", 409);
    }
    const sets: string[] = [];
    const vals: unknown[] = [actor.empresaId, id];
    for (const [k, col] of [["versionLabel", "version_label"], ["name", "name"], ["body", "body"], ["notes", "notes"]] as const) {
      if (d[k] !== undefined) {
        vals.push(d[k]);
        sets.push(`${col} = $${vals.length}`);
      }
    }
    if (sets.length) await c.query(`UPDATE self_storage_contract_templates SET ${sets.join(", ")} WHERE empresa_id = $1 AND id = $2`, vals);
    await auditar(c, actor, { action: "contract_template.updated", entityType: "contract_template", entityId: id, after: { fields: Object.keys(d) } });
    return obtener(actor.empresaId, id, c);
  });
}

export function borrar(actor: Actor, id: string) {
  return enTx(async (c) => {
    if ((await bloquearBorrador(c, actor.empresaId, id)) !== "draft") {
      throw new ErrorSelfStorage("PLANTILLA_NO_BORRABLE", "Sólo se borran los borradores. Una publicada se archiva.", 409);
    }
    await c.query(`DELETE FROM self_storage_contract_templates WHERE empresa_id = $1 AND id = $2`, [actor.empresaId, id]);
    await auditar(c, actor, { action: "contract_template.deleted", entityType: "contract_template", entityId: id });
    return { deleted: true };
  });
}

/**
 * Publica un borrador: desde ese momento es inmutable y rige a partir de
 * `effectiveFrom` (hoy o una fecha futura: nunca con efecto retroactivo).
 * No se publica un texto con campos que no existen.
 */
export function publicar(actor: Actor, id: string, d: { effectiveFrom: string }) {
  return enTx(async (c) => {
    if ((await bloquearBorrador(c, actor.empresaId, id)) !== "draft") throw new ErrorSelfStorage("PLANTILLA_YA_PUBLICADA", "Esta plantilla ya está publicada o archivada.", 409);
    if (d.effectiveFrom < hoyMadrid()) {
      throw new ErrorSelfStorage("VIGOR_RETROACTIVO", "La fecha de entrada en vigor no puede ser anterior a hoy: una plantilla nueva no cambia contratos ya hechos.", 422);
    }
    const p = await obtener(actor.empresaId, id, c);
    if (p.unknownFields.length) {
      throw new ErrorSelfStorage("CAMPOS_DESCONOCIDOS", `El texto tiene campos que no existen: ${p.unknownFields.map((x: string) => `{{${x}}}`).join(", ")}. Corrígelos antes de publicar.`, 422);
    }
    const sha = createHash("sha256").update(p.body).digest("hex");
    await c.query(
      `UPDATE self_storage_contract_templates SET status = 'published', effective_from = $3, body_sha256 = $4, published_at = now(), published_by = $5
        WHERE empresa_id = $1 AND id = $2`,
      [actor.empresaId, id, d.effectiveFrom, sha, actor.userId || null]
    );
    await auditar(c, actor, { action: "contract_template.published", entityType: "contract_template", entityId: id, after: { versionLabel: p.versionLabel, effectiveFrom: d.effectiveFrom, sha256: sha } });
    return obtener(actor.empresaId, id, c);
  });
}

export function archivar(actor: Actor, id: string) {
  return enTx(async (c) => {
    const estado = await bloquearBorrador(c, actor.empresaId, id);
    if (estado !== "published") throw new ErrorSelfStorage("PLANTILLA_NO_ARCHIVABLE", "Sólo se archiva una plantilla publicada (un borrador se borra).", 409);
    await c.query(`UPDATE self_storage_contract_templates SET status = 'archived', archived_at = now(), archived_by = $3 WHERE empresa_id = $1 AND id = $2`, [actor.empresaId, id, actor.userId || null]);
    await auditar(c, actor, { action: "contract_template.archived", entityType: "contract_template", entityId: id });
    return obtener(actor.empresaId, id, c);
  });
}

export async function comparar(empresaId: string, a: string, b: string) {
  const [pa, pb] = await Promise.all([obtener(empresaId, a), obtener(empresaId, b)]);
  return { from: { id: pa.id, versionLabel: pa.versionLabel }, to: { id: pb.id, versionLabel: pb.versionLabel }, lines: diffLineas(pa.body, pb.body) };
}

/** La plantilla que se usa para un contrato del centro `centerId` generado el día `dia`. */
export async function vigenteParaContrato(c: Ejecutor, empresaId: string, centerId: string | null, dia: string): Promise<{ id: string; versionLabel: string; body: string } | null> {
  const { rows } = await c.query(
    `SELECT id, center_id AS "centerId", status, to_char(effective_from, 'YYYY-MM-DD') AS "effectiveFrom", version_label AS "versionLabel", body
       FROM self_storage_contract_templates WHERE empresa_id = $1 AND status = 'published'`,
    [empresaId]
  );
  const p = plantillaVigente(rows, centerId, dia);
  return p ? { id: p.id, versionLabel: p.versionLabel, body: p.body } : null;
}

/**
 * Vista previa en PDF: el contrato tal como saldría, con los datos REALES de
 * la empresa (emisor y centro) y un cliente y un trastero de ejemplo. No se
 * guarda nada: no es un contrato.
 */
export async function vistaPrevia(empresaId: string, id: string): Promise<Buffer> {
  const p = await obtener(empresaId, id);
  const em = await leerAjuste(pool, empresaId, null, "billing.issuer");
  const { rows: ce } = await pool.query(
    `SELECT name, concat_ws(', ', address, postal_code, city) AS address FROM self_storage_centers WHERE empresa_id = $1 ${p.centerId ? "AND id = $2" : ""} ORDER BY created_at LIMIT 1`,
    p.centerId ? [empresaId, p.centerId] : [empresaId]
  );
  const centro = ce[0] ?? { name: "Centro", address: "" };
  const emisor = em ?? { name: "[falta el emisor]", taxId: "—", address: "—", email: null, phone: null };
  return pdfContrato({
    documentType: "contract",
    version: 0,
    contractNumber: "VISTA PREVIA — SIN VALOR CONTRACTUAL",
    generatedAt: hoyMadrid(),
    termsVersion: `${p.versionLabel} (${p.status === "draft" ? "borrador" : p.status === "published" ? "publicada" : "archivada"})`,
    termsText: rellenarCondiciones(p.body, { empresa: emisor.name, nif: emisor.taxId, domicilio: emisor.address, email: emisor.email ?? null, telefono: emisor.phone ?? null, centro: centro.name }),
    issuer: { name: emisor.name, taxId: emisor.taxId, address: emisor.address },
    customer: { name: "Cliente de ejemplo", taxId: "00000000T", address: "Dirección de ejemplo", email: "cliente@ejemplo.invalid", phone: "600 000 000", type: "individual" },
    center: { name: centro.name, address: centro.address },
    unit: { code: "0", zone: "Zona", widthCm: 100, lengthCm: 200, heightCm: 250, areaM2: 2, volumeM3: 5 },
    price: { monthlyBase: 100, taxRate: 21, monthlyGross: 121, listMonthlyBase: null },
    deposit: { amount: 100, taxRate: 0 },
    extras: [],
    dates: { start: hoyMadrid(), end: null, billingDay: 1, billingPeriod: "monthly" },
    paymentMethod: null,
  });
}
