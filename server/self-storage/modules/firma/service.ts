/**
 * Firma del contrato por enlace seguro, sin iniciar sesión.
 *
 *   1. El personal pide la firma: se crea una solicitud con un enlace secreto
 *      de un solo uso y con caducidad (sólo se guarda el hash del token) y se
 *      envía al correo del cliente.
 *   2. El cliente abre el enlace, lee el contrato y las condiciones, marca que
 *      las acepta y pide un CÓDIGO de 6 dígitos, que llega al MISMO correo.
 *   3. Con el código, firma. Se guardan las evidencias con el documento (que
 *      ya no se puede modificar), se registran los consentimientos que haya
 *      marcado (cada uno por separado y nunca premarcados) y se le envía una
 *      copia firmada.
 *
 * Es una firma electrónica SIMPLE con verificación del correo del firmante:
 * no es avanzada ni cualificada y no se presenta como tal. `provider` deja
 * sitio para delegar en un proveedor externo de firma más adelante.
 */

import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { auditar, type Actor } from "../../shared/audit.ts";
import { enTx, pool, type Ejecutor } from "../../shared/db.ts";
import { leerAjuste } from "../../shared/settings.ts";
import { baseApp, urlsRetorno } from "../../shared/urls.ts";
import { ErrorSelfStorage, noExiste } from "../../errors.ts";
import { nombreCliente } from "../facturas/service.ts";
import { enviarAhora } from "../notificaciones/service.ts";
import * as contratos from "../contratos/service.ts";

export const MINUTOS_CODIGO = 10;
export const MAX_CODIGOS = 5;
export const MAX_FALLOS = 5;

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const hashCodigo = (solicitud: string, codigo: string) => hash(`${solicitud}:${codigo}`);
const iguales = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const rutaFirma = (token: string) => `${baseApp()}/trasteros/firmar/${token}`;

export type EstadoSolicitud = "pending" | "signed" | "expired" | "revoked";
export function estadoDe(s: { signed_at: Date | null; revoked_at: Date | null; expires_at: Date }, ahora = new Date()): EstadoSolicitud {
  if (s.signed_at) return "signed";
  if (s.revoked_at) return "revoked";
  return new Date(s.expires_at) <= ahora ? "expired" : "pending";
}

async function datosContrato(c: Ejecutor, empresaId: string, contractId: string) {
  const { rows } = await c.query(
    `SELECT k.id, k.status, k.contract_number, k.customer_id, k.collection_method, k.monthly_price_gross::float8 AS monthly_gross,
            k.deposit_amount::float8 AS deposit, cu.email, cu.customer_type, cu.first_name, cu.last_name, cu.company_name,
            u.code AS unit_code, ce.name AS center_name
       FROM self_storage_contracts k
       JOIN self_storage_customers cu ON cu.id = k.customer_id
       JOIN self_storage_units u ON u.id = k.storage_unit_id
       JOIN self_storage_centers ce ON ce.id = k.center_id
      WHERE k.empresa_id = $1 AND k.id = $2`,
    [empresaId, contractId]
  );
  if (!rows.length) throw noExiste("El contrato");
  return rows[0];
}

/**
 * El personal pide la firma por correo. Anula las solicitudes anteriores sin
 * firmar del mismo contrato. Devuelve el enlace UNA vez (para copiarlo si el
 * correo no sale); no se guarda en ningún sitio.
 */
export async function solicitar(actor: Actor, contractId: string, d: { email?: string | null }) {
  const token = randomBytes(32).toString("base64url");
  const r = await enTx(async (c) => {
    const k = await datosContrato(c, actor.empresaId, contractId);
    if (k.status !== "pending_signature") throw new ErrorSelfStorage("CONTRATO_NO_PENDIENTE_DE_FIRMA", "El contrato no está pendiente de firma: emítelo primero.", 409);
    const { rows: docs } = await c.query(
      `SELECT id FROM self_storage_contract_documents WHERE contract_id = $1 AND document_type = 'contract' AND status = 'draft' ORDER BY version DESC LIMIT 1`,
      [contractId]
    );
    if (!docs.length) throw new ErrorSelfStorage("SIN_DOCUMENTO_PENDIENTE", "No hay ningún documento pendiente de firma.", 409);
    const email = (d.email || k.email || "").trim();
    if (!email) throw new ErrorSelfStorage("SIN_EMAIL", "El cliente no tiene correo electrónico: añádelo o firma en presencia.", 422);
    const dias = await leerAjuste(c, actor.empresaId, null, "contracts.signature_link_days");
    await c.query(`UPDATE self_storage_signature_requests SET revoked_at = now(), revoked_by = $2 WHERE contract_id = $1 AND signed_at IS NULL AND revoked_at IS NULL`, [contractId, actor.userId || null]);
    const { rows } = await c.query(
      `INSERT INTO self_storage_signature_requests (empresa_id, contract_id, document_id, customer_id, token_hash, email, expires_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(days => $7), $8) RETURNING id, expires_at`,
      [actor.empresaId, contractId, docs[0].id, k.customer_id, hash(token), email, dias, actor.userId || null]
    );
    await auditar(c, actor, { action: "contract.signature_requested", entityType: "contract", entityId: contractId, after: { requestId: rows[0].id, email, expiresAt: rows[0].expires_at, documentId: docs[0].id } });
    return { id: rows[0].id as string, expiresAt: rows[0].expires_at as Date, email, k };
  });
  const url = rutaFirma(token);
  const enviado = await enviarAhora(
    r.email,
    `Firma tu contrato ${r.k.contract_number}`,
    `Hola ${nombreCliente(r.k)},\n\nTu contrato de alquiler del trastero ${r.k.unit_code} (${r.k.center_name}) está listo para firmar. Ábrelo en este enlace, léelo y fírmalo desde el móvil o el ordenador:\n\n${url}\n\nPara firmar te enviaremos un código a este mismo correo. El enlace caduca el ${new Date(r.expiresAt).toLocaleDateString("es-ES")}. Si no esperabas este mensaje, ignóralo.`
  ).catch(() => false);
  await auditar(pool, actor, { action: enviado ? "contract.signature_link_sent" : "contract.signature_link_not_sent", entityType: "contract", entityId: contractId, after: { requestId: r.id } });
  return { id: r.id, url, expiresAt: r.expiresAt, email: r.email, emailed: enviado };
}

export async function listar(empresaId: string, contractId: string) {
  // Un contrato de otra empresa «no existe» (404), no «no tiene solicitudes».
  await datosContrato(pool, empresaId, contractId);
  const { rows } = await pool.query(
    `SELECT id, email, provider, created_at, expires_at, opened_at, signed_at, revoked_at, otp_sent_count, otp_failed
       FROM self_storage_signature_requests WHERE empresa_id = $1 AND contract_id = $2 ORDER BY created_at DESC`,
    [empresaId, contractId]
  );
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    provider: r.provider,
    status: estadoDe(r),
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    openedAt: r.opened_at,
    signedAt: r.signed_at,
    revokedAt: r.revoked_at,
    codesSent: r.otp_sent_count,
    failedCodes: r.otp_failed,
  }));
}

export async function anular(actor: Actor, contractId: string, requestId: string) {
  return enTx(async (c) => {
    const { rows } = await c.query(
      `UPDATE self_storage_signature_requests SET revoked_at = now(), revoked_by = $4
        WHERE empresa_id = $1 AND contract_id = $2 AND id = $3 AND signed_at IS NULL AND revoked_at IS NULL RETURNING id`,
      [actor.empresaId, contractId, requestId, actor.userId || null]
    );
    if (!rows.length) throw new ErrorSelfStorage("SOLICITUD_NO_ANULABLE", "Esa solicitud ya está firmada, anulada o no existe.", 409);
    await auditar(c, actor, { action: "contract.signature_revoked", entityType: "contract", entityId: contractId, after: { requestId } });
    return { revoked: true };
  });
}

// ── Lado del cliente (sin sesión: el token es la credencial) ────────────────

async function porToken(c: Ejecutor, token: string, bloquear = false) {
  const { rows } = await c.query(
    `SELECT * FROM self_storage_signature_requests WHERE token_hash = $1 ${bloquear ? "FOR UPDATE" : ""}`,
    [hash(String(token))]
  );
  if (!rows.length) throw new ErrorSelfStorage("ENLACE_NO_VALIDO", "Este enlace de firma no es válido.", 404);
  return rows[0];
}

function exigirFirmable(s: { signed_at: Date | null; revoked_at: Date | null; expires_at: Date }) {
  const e = estadoDe(s);
  if (e === "signed") throw new ErrorSelfStorage("YA_FIRMADO", "Este contrato ya está firmado.", 409);
  if (e === "revoked") throw new ErrorSelfStorage("ENLACE_ANULADO", "Este enlace ya no es válido: se ha enviado uno nuevo o se ha anulado.", 410);
  if (e === "expired") throw new ErrorSelfStorage("ENLACE_CADUCADO", "Este enlace ha caducado. Pide uno nuevo a la empresa.", 410);
}

const actorFirmante = (empresaId: string, nombre: string, ip: string | null): Actor => ({ empresaId, userId: "", nombre: `${nombre} (firma por enlace)`, ip, tipo: "customer" });

/** Lo que ve el cliente al abrir el enlace. La primera apertura queda registrada. */
export async function abrir(token: string, ip: string | null) {
  const s = await porToken(pool, token);
  const k = await datosContrato(pool, s.empresa_id, s.contract_id);
  if (!s.opened_at && estadoDe(s) === "pending") {
    await pool.query(`UPDATE self_storage_signature_requests SET opened_at = now() WHERE id = $1 AND opened_at IS NULL`, [s.id]);
    await auditar(pool, actorFirmante(s.empresa_id, nombreCliente(k), ip), { action: "contract.signature_link_opened", entityType: "contract", entityId: s.contract_id, after: { requestId: s.id } });
  }
  const { rows: doc } = await pool.query(`SELECT terms_version, sha256, snapshot->'issuer'->>'name' AS issuer FROM self_storage_contract_documents WHERE id = $1`, [s.document_id]);
  const em = await leerAjuste(pool, s.empresa_id, null, "billing.issuer");
  return {
    status: estadoDe(s),
    contractNumber: k.contract_number,
    customerName: nombreCliente(k),
    emailMasked: s.email.replace(/^(.).*(@.*)$/, "$1•••$2"),
    company: doc[0]?.issuer ?? em?.name ?? null,
    unitCode: k.unit_code,
    centerName: k.center_name,
    monthlyGross: k.monthly_gross,
    deposit: k.deposit,
    termsVersion: doc[0]?.terms_version ?? null,
    documentSha256: doc[0]?.sha256 ?? null,
    expiresAt: s.expires_at,
    signedAt: s.signed_at,
    canPayOnline: s.signed_at != null && k.status === "pending_payment" && k.collection_method === "stripe",
  };
}

/** El PDF del contrato (el que se va a firmar o, si ya se firmó, el firmado). */
export async function pdf(token: string) {
  const s = await porToken(pool, token);
  if (estadoDe(s) === "revoked") throw new ErrorSelfStorage("ENLACE_ANULADO", "Este enlace ya no es válido.", 410);
  return contratos.descargarDocumento(s.empresa_id, s.contract_id, s.document_id);
}

/** Envía el código de verificación al correo de la solicitud. */
export async function enviarCodigo(token: string, ip: string | null) {
  const codigo = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const s = await enTx(async (c) => {
    const s = await porToken(c, token, true);
    exigirFirmable(s);
    if (s.otp_sent_count >= MAX_CODIGOS) throw new ErrorSelfStorage("DEMASIADOS_CODIGOS", "Se han enviado demasiados códigos. Pide un enlace nuevo a la empresa.", 429);
    await c.query(
      `UPDATE self_storage_signature_requests SET otp_hash = $2, otp_expires_at = now() + make_interval(mins => $3), otp_sent_count = otp_sent_count + 1, otp_failed = 0 WHERE id = $1`,
      [s.id, hashCodigo(s.id, codigo), MINUTOS_CODIGO]
    );
    return s;
  });
  const enviado = await enviarAhora(
    s.email,
    "Tu código para firmar el contrato",
    `Tu código para firmar el contrato es: ${codigo}\n\nCaduca en ${MINUTOS_CODIGO} minutos. No lo compartas con nadie: sirve para firmar en tu nombre.`
  ).catch(() => false);
  await auditar(pool, actorFirmante(s.empresa_id, "Firmante", ip), { action: enviado ? "contract.signature_code_sent" : "contract.signature_code_not_sent", entityType: "contract", entityId: s.contract_id, after: { requestId: s.id } });
  if (!enviado) throw new ErrorSelfStorage("CODIGO_NO_ENVIADO", "No se ha podido enviar el código por correo. Inténtalo más tarde o avisa a la empresa.", 503);
  return { sentTo: s.email.replace(/^(.).*(@.*)$/, "$1•••$2"), minutes: MINUTOS_CODIGO };
}

export type DatosFirma = { signerName: string; code: string; accepted: true; consents: { informative: boolean; commercial: boolean } };

/** Firma con el código. Guarda evidencias y consentimientos y envía la copia firmada. */
export async function firmar(token: string, d: DatosFirma, ip: string | null, userAgent: string | null) {
  // 1) El código, con el enlace bloqueado: dos envíos a la vez no firman dos veces.
  const s = await enTx(async (c) => {
    const s = await porToken(c, token, true);
    exigirFirmable(s);
    if (!s.otp_hash || !s.otp_expires_at) throw new ErrorSelfStorage("SIN_CODIGO", "Pide primero el código que te enviamos por correo.", 409);
    if (s.otp_failed >= MAX_FALLOS) throw new ErrorSelfStorage("DEMASIADOS_FALLOS", "Demasiados códigos incorrectos. Pide un código nuevo.", 429);
    if (new Date(s.otp_expires_at) <= new Date()) throw new ErrorSelfStorage("CODIGO_CADUCADO", "El código ha caducado. Pide uno nuevo.", 410);
    if (!iguales(s.otp_hash, hashCodigo(s.id, d.code.trim()))) {
      await c.query(`UPDATE self_storage_signature_requests SET otp_failed = otp_failed + 1 WHERE id = $1`, [s.id]);
      return null;
    }
    return s;
  });
  if (!s) throw new ErrorSelfStorage("CODIGO_INCORRECTO", "El código no es correcto.", 422);

  // 2) La firma, con sus evidencias, en el documento (que queda inmutable).
  const actor = actorFirmante(s.empresa_id, d.signerName, ip);
  await contratos.firmar(actor, s.contract_id, {
    nombre: d.signerName,
    documentoId: s.document_id,
    ip,
    userAgent,
    por: "customer",
    porId: null,
    metodo: "enlace_email_codigo",
    evidencias: {
      method: "Firma electrónica simple: enlace personal enviado al correo del cliente y código de un solo uso enviado al mismo correo",
      signatureRequestId: s.id,
      email: s.email,
      linkCreatedAt: s.created_at,
      linkOpenedAt: s.opened_at,
      codeVerifiedAt: new Date().toISOString(),
      acceptedTerms: true,
      consents: d.consents,
    },
  });

  // 3) La solicitud firmada y los consentimientos (cada uno, tal como lo marcó).
  await enTx(async (c) => {
    await c.query(`UPDATE self_storage_signature_requests SET signed_at = now(), otp_hash = NULL WHERE id = $1`, [s.id]);
    for (const [kind, granted] of [
      ["informative_communications", d.consents.informative],
      ["commercial_communications", d.consents.commercial],
    ] as const) {
      await c.query(
        `INSERT INTO self_storage_customer_consents (empresa_id, customer_id, kind, granted, source, signature_request_id, document_id, ip, user_agent)
         VALUES ($1,$2,$3,$4,'signature',$5,$6,$7,$8)`,
        [s.empresa_id, s.customer_id, kind, granted, s.id, s.document_id, ip, userAgent?.slice(0, 500) ?? null]
      );
    }
    await auditar(c, actor, { action: "customer.consents_recorded", entityType: "customer", entityId: s.customer_id, after: { ...d.consents, source: "signature", requestId: s.id } });
  });

  // 4) La copia firmada, por correo (si no sale, la puede descargar desde el enlace).
  const doc = await contratos.descargarDocumento(s.empresa_id, s.contract_id, s.document_id);
  const enviado = await enviarAhora(
    s.email,
    "Copia de tu contrato firmado",
    `Hola ${d.signerName},\n\nGracias por firmar. Te adjuntamos una copia de tu contrato firmado. También puedes descargarla desde el mismo enlace con el que firmaste.`,
    [{ nombre: doc.nombre, contenido: doc.contenido, tipo: "application/pdf" }]
  ).catch(() => false);
  await auditar(pool, actor, { action: enviado ? "contract.signed_copy_sent" : "contract.signed_copy_not_sent", entityType: "contract", entityId: s.contract_id, after: { requestId: s.id } });
  return abrir(token, ip);
}

/** Tras firmar, si el primer cobro es por Stripe: el enlace de pago. */
export async function pagar(token: string, ip: string | null) {
  const s = await porToken(pool, token);
  if (estadoDe(s) !== "signed") throw new ErrorSelfStorage("SIN_FIRMAR", "Primero hay que firmar el contrato.", 409);
  const r = await contratos.checkoutPrimerCobro(actorFirmante(s.empresa_id, "Firmante", ip), s.contract_id, urlsRetorno(`/trasteros/firmar/${token}`));
  return { url: r.url };
}
