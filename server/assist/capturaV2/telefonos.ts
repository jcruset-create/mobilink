/**
 * Captura WhatsApp v2 · teléfonos de reenvío.
 *
 * Cada operador da de alta los teléfonos desde los que reenvía. Un teléfono
 * es de UN solo operador mientras no se revoque (índice único), así que dos
 * operadores nunca pueden alimentar la misma captura ni capturas ajenas.
 *
 * VERIFICACIÓN SIN ENVIAR NADA: el panel enseña un código de 6 cifras y el
 * operador lo manda DESDE ese teléfono al número de la empresa («MOBILINK
 * 123456»). El webhook, que ya comprueba la firma de Twilio, ve llegar el
 * código desde ese número y lo da por verificado. Así nadie puede registrar
 * el teléfono de otro, y el sistema no manda ningún WhatsApp.
 *
 * El código no se guarda: solo su resumen. Caduca a los 15 min y se anula al
 * quinto intento fallido. Nunca va a los logs.
 */

import { createHash, randomInt } from "node:crypto";
import type { PoolClient } from "pg";

import db from "../../db.ts";
import { CODIGO_MAX_INTENTOS, CODIGO_VIGENCIA_MS, enmascararTelefono, normalizarTelefono } from "./config.ts";
import type { Operador } from "./identidad.ts";
import { apuntar } from "./registro.ts";
import { codigoPg, type FilaTelefono } from "./filas.ts";

type Consultor = Pick<PoolClient, "query">;

export class ErrorTelefono extends Error {
  constructor(readonly http: number, readonly codigo: string, mensaje: string) {
    super(mensaje);
  }
}

const resumen = (telefono: string, codigo: string) =>
  createHash("sha256").update(`capturaV2:${telefono}:${codigo}`).digest("hex");

const nuevoCodigo = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

export type TelefonoPublico = {
  id: number;
  telefono: string;
  etiqueta: string | null;
  estado: "pendiente" | "verificado" | "revocado";
  creadoAtMs: number;
  verificadoAtMs: number | null;
  revocadoAtMs: number | null;
  codigoCaducaAtMs: number | null;
};

const publico = (f: FilaTelefono): TelefonoPublico => ({
  id: Number(f.id),
  telefono: f.telefono,
  etiqueta: f.etiqueta ?? null,
  estado: f.estado,
  creadoAtMs: Number(f.creadoAtMs),
  verificadoAtMs: f.verificadoAtMs != null ? Number(f.verificadoAtMs) : null,
  revocadoAtMs: f.revocadoAtMs != null ? Number(f.revocadoAtMs) : null,
  codigoCaducaAtMs: f.estado === "pendiente" && f.codigoCaducaAtMs != null ? Number(f.codigoCaducaAtMs) : null,
});

async function enTransaccion<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function listarTelefonos(op: Operador): Promise<TelefonoPublico[]> {
  const r = await db.query<FilaTelefono>(
    `SELECT * FROM assist_telefonos_reenvio WHERE usuario = $1 AND ambito = $2 ORDER BY "creadoAtMs" DESC`,
    [op.usuario, op.ambito],
  );
  return r.rows.map(publico);
}

/**
 * Alta de un teléfono (o código nuevo para uno propio aún pendiente).
 * Devuelve el código UNA vez: no se puede volver a leer.
 */
export async function altaTelefono(
  op: Operador, telefonoBruto: unknown, etiqueta: unknown, ahoraMs = Date.now(),
): Promise<{ telefono: TelefonoPublico; codigo: string }> {
  const telefono = normalizarTelefono(telefonoBruto);
  if (!telefono) throw new ErrorTelefono(400, "TELEFONO_NO_VALIDO", "El teléfono no es válido. Escríbelo con prefijo, por ejemplo +34 600 111 222.");
  const codigo = nuevoCodigo();
  try {
    return await enTransaccion(async (c) => {
      // Un pendiente caducado no bloquea el teléfono para siempre.
      await c.query(
        `UPDATE assist_telefonos_reenvio SET estado = 'revocado', "revocadoAtMs" = $2, "codigoHash" = NULL
          WHERE telefono = $1 AND estado = 'pendiente' AND "codigoCaducaAtMs" < $2`,
        [telefono, ahoraMs],
      );
      const ya = await c.query<FilaTelefono>(
        `SELECT * FROM assist_telefonos_reenvio WHERE telefono = $1 AND estado <> 'revocado' FOR UPDATE`,
        [telefono],
      );
      const f = ya.rows[0];
      if (f && (f.usuario !== op.usuario || f.ambito !== op.ambito)) {
        // No se dice de quién es: solo que no está libre.
        throw new ErrorTelefono(409, "TELEFONO_NO_DISPONIBLE", "Ese teléfono ya está registrado por otra persona. Si es tuyo, pide que lo revoquen.");
      }
      if (f && f.estado === "verificado") {
        throw new ErrorTelefono(409, "TELEFONO_YA_VERIFICADO", "Ese teléfono ya está verificado en tu cuenta.");
      }
      const fila = f
        ? (await c.query<FilaTelefono>(
            `UPDATE assist_telefonos_reenvio SET "codigoHash" = $2, "codigoCaducaAtMs" = $3, "codigoIntentos" = 0,
                    etiqueta = COALESCE($4, etiqueta)
              WHERE id = $1 RETURNING *`,
            [f.id, resumen(telefono, codigo), ahoraMs + CODIGO_VIGENCIA_MS, etiquetaLimpia(etiqueta)],
          )).rows[0]
        : (await c.query<FilaTelefono>(
            `INSERT INTO assist_telefonos_reenvio (usuario, ambito, telefono, etiqueta, estado, "codigoHash", "codigoCaducaAtMs", "creadoAtMs")
             VALUES ($1, $2, $3, $4, 'pendiente', $5, $6, $7) RETURNING *`,
            [op.usuario, op.ambito, telefono, etiquetaLimpia(etiqueta), resumen(telefono, codigo), ahoraMs + CODIGO_VIGENCIA_MS, ahoraMs],
          )).rows[0];
      await apuntar(c, {
        usuario: op.usuario, ambito: op.ambito, accion: f ? "telefono_codigo_nuevo" : "telefono_alta",
        recurso: "telefono", recursoId: fila.id, detalle: { telefono: enmascararTelefono(telefono) },
      });
      return { telefono: publico(fila), codigo };
    });
  } catch (e) {
    if (codigoPg(e) === "23505") throw new ErrorTelefono(409, "TELEFONO_NO_DISPONIBLE", "Ese teléfono ya está registrado por otra persona.");
    throw e;
  }
}

function etiquetaLimpia(v: unknown): string | null {
  // eslint-disable-next-line no-control-regex -- se quitan a propósito los caracteres de control
  const s = String(v ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 60);
  return s || null;
}

/**
 * Revocar: el teléfono deja de alimentar capturas EN ESE MOMENTO. Sus
 * autorizaciones abiertas se cierran en la misma transacción, y la captura
 * que se queda sin ninguna pasa a pausada.
 */
export async function revocarTelefono(op: Operador, id: number, ahoraMs = Date.now()): Promise<boolean> {
  return enTransaccion(async (c) => {
    const r = await c.query(
      `UPDATE assist_telefonos_reenvio SET estado = 'revocado', "revocadoAtMs" = $4, "codigoHash" = NULL
        WHERE id = $1 AND usuario = $2 AND ambito = $3 AND estado <> 'revocado' RETURNING telefono`,
      [id, op.usuario, op.ambito, ahoraMs],
    );
    if (!r.rowCount) return false;
    const telefono = r.rows[0].telefono as string;
    const cerradas = await c.query(
      `UPDATE assist_captura_autorizaciones SET "hastaMs" = $2, "motivoFin" = 'telefono_revocado'
        WHERE telefono = $1 AND "hastaMs" IS NULL RETURNING "sesionId"`,
      [telefono, ahoraMs],
    );
    for (const s of cerradas.rows) await pausarSiSinAutorizaciones(c, Number(s.sesionId), ahoraMs);
    await apuntar(c, {
      usuario: op.usuario, ambito: op.ambito, accion: "telefono_revocado", recurso: "telefono", recursoId: id,
      detalle: { telefono: enmascararTelefono(telefono), capturasAfectadas: cerradas.rows.map((s) => Number(s.sesionId)) },
    });
    return true;
  });
}

/** Una captura activa que se ha quedado sin ningún teléfono autorizado pasa a pausada. */
export async function pausarSiSinAutorizaciones(c: Consultor, sesionId: number, ahoraMs: number): Promise<void> {
  await c.query(
    `UPDATE assist_capturas SET estado = 'pausada', "estadoAtMs" = $2
      WHERE "sesionId" = $1 AND estado = 'activa'
        AND NOT EXISTS (SELECT 1 FROM assist_captura_autorizaciones WHERE "sesionId" = $1 AND "hastaMs" IS NULL)`,
    [sesionId, ahoraMs],
  );
}

/** Teléfonos verificados del operador, para autorizarlos al abrir una captura. */
export async function telefonosVerificados(c: Consultor, op: Operador): Promise<string[]> {
  const r = await c.query(
    `SELECT telefono FROM assist_telefonos_reenvio WHERE usuario = $1 AND ambito = $2 AND estado = 'verificado' ORDER BY id`,
    [op.usuario, op.ambito],
  );
  return r.rows.map((f) => f.telefono);
}

/**
 * El mensaje de verificación tiene un prefijo inequívoco: «MOBILINK VERIFICAR
 * 123456». Un número de seis cifras suelto (un pedido, una referencia) no es
 * un código y sigue su camino como cualquier mensaje.
 */
export const PREFIJO_VERIFICACION = "MOBILINK VERIFICAR";
export const RE_PREFIJO_VERIFICACION = /^\s*MOBILINK\s+VERIFICAR\b/i;
const RE_CODIGO = /^\s*MOBILINK\s+VERIFICAR\s+(\d{6})\s*$/i;

/** El texto exacto que el operador manda desde su teléfono. */
export function textoVerificacion(codigo: string): string {
  return `${PREFIJO_VERIFICACION} ${codigo}`;
}

export type ResultadoVerificacion = "no_aplica" | "verificado" | "incorrecto" | "caducado" | "sin_codigo" | "reutilizado";

/**
 * Lo llama el webhook (firma ya comprobada) ANTES de la regla de capturas.
 *
 *   · no_aplica   → no empieza por «MOBILINK VERIFICAR»: sigue el camino normal.
 *   · verificado  → código bueno, vigente y de ESE teléfono: queda verificado
 *                   y el código se borra (un solo uso).
 *   · incorrecto  → código equivocado o mal escrito: cuenta un intento; al
 *                   quinto, el código se anula.
 *   · caducado    → pasaron los 15 minutos.
 *   · reutilizado → el teléfono ya estaba verificado: un código usado no vale
 *                   otra vez (también si alguien reenvía el mensaje antiguo).
 *   · sin_codigo  → nadie ha pedido un código para ese teléfono.
 *
 * En todos los casos menos «no_aplica» el mensaje se CONSUME: un intento de
 * verificación no acaba nunca dentro de una captura, un borrador ni la bandeja.
 */
export async function verificarPorMensaje(
  fromBruto: unknown, cuerpo: unknown, ahoraMs = Date.now(),
): Promise<ResultadoVerificacion> {
  const telefono = normalizarTelefono(fromBruto);
  const texto = String(cuerpo ?? "");
  if (!telefono || !RE_PREFIJO_VERIFICACION.test(texto)) return "no_aplica";
  const m = texto.match(RE_CODIGO);
  return enTransaccion(async (c) => {
    const r = await c.query<FilaTelefono>(
      `SELECT * FROM assist_telefonos_reenvio WHERE telefono = $1 AND estado <> 'revocado' FOR UPDATE`,
      [telefono],
    );
    const f = r.rows[0];
    if (!f) return "sin_codigo";
    if (f.estado === "verificado") {
      await apuntar(c, { usuario: f.usuario, ambito: f.ambito, accion: "telefono_codigo_reutilizado", recurso: "telefono", recursoId: f.id });
      return "reutilizado";
    }
    if (!f.codigoHash) return "sin_codigo";
    if (Number(f.codigoCaducaAtMs) < ahoraMs) {
      await c.query(`UPDATE assist_telefonos_reenvio SET "codigoHash" = NULL WHERE id = $1`, [f.id]);
      await apuntar(c, { usuario: f.usuario, ambito: f.ambito, accion: "telefono_codigo_caducado", recurso: "telefono", recursoId: f.id });
      return "caducado";
    }
    if (!m || resumen(telefono, m[1]) !== f.codigoHash) {
      const intentos = Number(f.codigoIntentos) + 1;
      await c.query(
        `UPDATE assist_telefonos_reenvio SET "codigoIntentos" = $2${intentos >= CODIGO_MAX_INTENTOS ? `, "codigoHash" = NULL` : ""} WHERE id = $1`,
        [f.id, intentos],
      );
      await apuntar(c, {
        usuario: f.usuario, ambito: f.ambito, accion: intentos >= CODIGO_MAX_INTENTOS ? "telefono_codigo_anulado" : "telefono_codigo_incorrecto",
        recurso: "telefono", recursoId: f.id, detalle: { intentos },
      });
      return "incorrecto";
    }
    await c.query(
      `UPDATE assist_telefonos_reenvio SET estado = 'verificado', "verificadoAtMs" = $2, "codigoHash" = NULL, "codigoCaducaAtMs" = NULL
        WHERE id = $1`,
      [f.id, ahoraMs],
    );
    await apuntar(c, { usuario: f.usuario, ambito: f.ambito, accion: "telefono_verificado", recurso: "telefono", recursoId: f.id });
    return "verificado";
  });
}

/** ¿Es un teléfono de reenvío verificado? Solo a esos les aplica la regla v2. */
export async function esTelefonoDeReenvio(c: Consultor, telefono: string): Promise<boolean> {
  const r = await c.query(
    `SELECT 1 FROM assist_telefonos_reenvio WHERE telefono = $1 AND estado = 'verificado'`,
    [telefono],
  );
  return (r.rowCount ?? 0) > 0;
}
