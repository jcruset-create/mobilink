/**
 * Alta idempotente de Assist · la transacción del alta.
 *
 * Con una clave de idempotencia válida y el interruptor encendido:
 *
 *   BEGIN
 *     reservar (usuario, clave)        ← si otra petición con la misma clave
 *                                        está a mitad, ESPERA aquí a que acabe
 *     INSERT de la asistencia
 *     apuntar la asistencia en la reserva
 *     encolar el seguimiento (si el outbox está activo y se pidió)
 *   COMMIT
 *
 * Si la reserva ya existía:
 *
 *   · misma huella → `repetida`: se devuelve la asistencia ya creada y quien
 *     llama NO repite nada (ni diario, ni push, ni aviso, ni taller…).
 *   · otra huella  → `conflicto`: se cambiaron los datos después de un envío
 *     de resultado desconocido; se devuelve qué asistencia se creó.
 *
 * Sin clave, sin identidad o con el interruptor apagado: el alta de siempre
 * (`altaConSeguimiento`, que en modo legado es el INSERT tal cual).
 */

import type { PoolClient, QueryResult } from "pg";

import db from "../../db.ts";
import {
  altaConSeguimiento, altaLlevaSeguimiento, encolarSeguimientoDeAlta, procesarAhora,
  type OpcionesSeguimientoAlta, type ResumenAviso,
} from "../notificaciones/index.ts";
import { altaIdempotenteActiva, claveValida, INCOMPLETA_TRAS_MS } from "./config.ts";
import { huellaDelAlta } from "./huella.ts";
import type { Identidad } from "./identidad.ts";

type Consultor = Pick<PoolClient, "query">;

export type PeticionIdempotente = {
  clave: unknown;
  identidad: Identidad | null;
  cuerpo: unknown;
  /** Lo que necesita el final del alta; se guarda con la reserva para poder terminarla. */
  contexto?: unknown;
  /**
   * Lo que tiene que quedar escrito EN LA MISMA transacción que la asistencia
   * (C3a: el vínculo borrador–captura–asistencia). Si lanza, el alta entera
   * se deshace. Solo corre en el alta nueva, no al repetir la clave: lo que
   * hizo la primera vez ya quedó confirmado con ella.
   */
  enTransaccion?: (c: Consultor, fila: any) => Promise<void>;
};

export type CodigoConflicto = "ALTA_YA_CREADA_CON_OTROS_DATOS" | "ALTA_ANULADA" | "ALTA_SIN_ASISTENCIA";

export type ResultadoAlta =
  | { tipo: "nueva"; resultado: QueryResult & { avisoSeguimiento?: ResumenAviso } }
  | { tipo: "repetida"; fila: any; incompleta: boolean }
  | { tipo: "conflicto"; codigo: CodigoConflicto; asistenciaId: number | null; mensaje: string };

/** ¿Esta petición va por el camino idempotente? */
export function usaIdempotencia(p: PeticionIdempotente | null): p is PeticionIdempotente & { clave: string; identidad: Identidad } {
  return !!p && altaIdempotenteActiva() && claveValida(p.clave) && !!p.identidad;
}

export async function altaIdempotente(
  peticion: PeticionIdempotente | null,
  seguimiento: OpcionesSeguimientoAlta,
  insertar: (c: Consultor) => Promise<QueryResult>,
): Promise<ResultadoAlta> {
  if (!usaIdempotencia(peticion)) {
    // Lo que tiene que ir en la misma transacción no se puede hacer por el
    // camino antiguo: antes que crear la asistencia sin ello, no se crea.
    if (peticion?.enTransaccion) throw new Error("enTransaccion exige el alta idempotente (interruptor, clave e identidad)");
    return { tipo: "nueva", resultado: await altaConSeguimiento(seguimiento, insertar) };
  }
  const { clave, identidad } = peticion;
  const huella = huellaDelAlta(peticion.cuerpo);
  const ahoraMs = Date.now();

  const cliente = await db.connect();
  let resultado: QueryResult & { avisoSeguimiento?: ResumenAviso };
  try {
    await cliente.query("BEGIN");
    const reserva = await cliente.query(
      `INSERT INTO assist_altas_idempotentes (usuario, clave, ambito, huella, "creadaAtMs", contexto)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (usuario, clave) DO NOTHING
       RETURNING usuario`,
      [identidad.usuario, clave, identidad.ambito, huella, ahoraMs, JSON.stringify(peticion.contexto ?? null)],
    );
    if (!reserva.rowCount) {
      const ya = await cliente.query(
        `SELECT r.estado AS "_estado", r.huella AS "_huella", r."asistenciaId" AS "_asistenciaId", r."completadaAtMs" AS "_completadaAtMs",
                r."creadaAtMs" AS "_reservadaAtMs", a.*
           FROM assist_altas_idempotentes r
           LEFT JOIN roadside_assistances a ON a.id = r."asistenciaId"
          WHERE r.usuario = $1 AND r.clave = $2`,
        [identidad.usuario, clave],
      );
      await cliente.query("ROLLBACK");
      const r = ya.rows[0];
      const asistenciaId = r?._asistenciaId != null ? Number(r._asistenciaId) : null;
      if (r?._estado === "anulada") {
        return {
          tipo: "conflicto", codigo: "ALTA_ANULADA", asistenciaId: null,
          mensaje: "Esta alta se descartó y no se ha creado. Tus datos siguen en el formulario: vuelve a pulsar «Crear asistencia» para crearla.",
        };
      }
      if (!r || asistenciaId == null || r.id == null) {
        return {
          tipo: "conflicto", codigo: "ALTA_SIN_ASISTENCIA", asistenciaId,
          mensaje: "La asistencia de esta clave ya no existe. Recarga y vuelve a crearla.",
        };
      }
      if (r._huella !== huella) {
        return {
          tipo: "conflicto", codigo: "ALTA_YA_CREADA_CON_OTROS_DATOS", asistenciaId,
          mensaje: `La asistencia ya se creó (#${asistenciaId}) con los datos que se enviaron primero. Para cambiarlos, edítala: no se crea otra.`,
        };
      }
      const { _estado, _huella, _asistenciaId, _completadaAtMs, _reservadaAtMs, ...fila } = r;
      /*
       * La primera petición hace después del COMMIT el resto del alta (taller,
       * país, diario, push…) y al acabar marca `completadaAtMs`. Si un reintento
       * la encuentra sin marcar pasados 2 minutos, el proceso murió a mitad: se
       * avisa para que alguien lo revise, sin repetir nada a ciegas.
       */
      const incompleta = _completadaAtMs == null && ahoraMs - Number(_reservadaAtMs) > INCOMPLETA_TRAS_MS;
      if (incompleta) {
        console.warn(`[Alta idempotente] la asistencia #${asistenciaId} quedó sin completar tras el alta: se termina ahora`);
        void recuperarAltasIncompletas().catch((e) => console.error("[Alta idempotente] recuperación:", e?.message ?? e));
      }
      return { tipo: "repetida", fila, incompleta };
    }

    resultado = await insertar(cliente);
    const filaAsistencia = resultado.rows[0];
    await cliente.query(
      `UPDATE assist_altas_idempotentes SET "asistenciaId" = $3 WHERE usuario = $1 AND clave = $2`,
      [identidad.usuario, clave, filaAsistencia.id],
    );
    if (peticion.enTransaccion) await peticion.enTransaccion(cliente, filaAsistencia);
    if (altaLlevaSeguimiento(seguimiento)) {
      resultado.avisoSeguimiento = await encolarSeguimientoDeAlta(cliente, filaAsistencia, seguimiento);
    }
    await cliente.query("COMMIT");
  } catch (e) {
    await cliente.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    cliente.release();
  }
  if (resultado.avisoSeguimiento) procesarAhora();
  return { tipo: "nueva", resultado };
}

/**
 * Recuperar la asistencia de una clave. Solo la ve QUIEN usó la clave y desde
 * el MISMO ámbito; en cualquier otro caso, `null` (la ruta responde 404, no
 * 403, para no confirmar que la clave existe).
 */
export async function asistenciaDeClave(identidad: Identidad, clave: string): Promise<any | null> {
  const r = await db.query(
    `SELECT a.*
       FROM assist_altas_idempotentes r
       JOIN roadside_assistances a ON a.id = r."asistenciaId"
      WHERE r.usuario = $1 AND r.clave = $2 AND r.ambito = $3`,
    [identidad.usuario, clave, identidad.ambito],
  );
  return r.rows[0] ?? null;
}

/** Lo llama el alta al terminar todo lo que hace después del COMMIT. No lanza. */
export async function marcarAltaCompletada(p: PeticionIdempotente | null): Promise<void> {
  if (!usaIdempotencia(p)) return;
  await db.query(
    `UPDATE assist_altas_idempotentes SET "completadaAtMs" = $3 WHERE usuario = $1 AND clave = $2`,
    [p.identidad.usuario, p.clave, Date.now()],
  ).catch((e) => console.error("[Alta idempotente] marcar completada:", e?.message ?? e));
}

/**
 * Un paso del final del alta que solo puede hacerse una vez (el push al
 * operario): lo marca y devuelve `true` solo a quien lo marca primero. Sin
 * alta idempotente siempre `true` (lo de siempre). Si no se puede marcar, no
 * se hace: mejor un push de menos que uno repetido (el operario la ve igual
 * en su lista).
 */
export async function pasoDeAltaUnaVez(p: PeticionIdempotente | null, paso: string): Promise<boolean> {
  if (!usaIdempotencia(p)) return true;
  return marcarPaso(p.identidad.usuario, p.clave, paso);
}

async function marcarPaso(usuario: string, clave: string, paso: string): Promise<boolean> {
  try {
    const r = await db.query(
      `UPDATE assist_altas_idempotentes
          SET pasos = pasos || jsonb_build_object($3::text, $4::bigint)
        WHERE usuario = $1 AND clave = $2 AND NOT (pasos ? $3::text)
        RETURNING 1`,
      [usuario, clave, paso, Date.now()],
    );
    return (r.rowCount ?? 0) > 0;
  } catch (e: any) {
    console.error(`[Alta idempotente] marcar paso ${paso}:`, e?.message ?? e);
    return false;
  }
}

/* ── Envíos externos del final del alta (el push al operario) ─────────────
 *
 * Antes, el paso se marcaba ANTES de buscar el token y llamar a FCM: si el
 * proceso caía en medio, la recuperación veía la marca y el push no salía
 * nunca. Ahora el derecho a enviar se reclama JUSTO antes de llamar al
 * proveedor (`<paso>:enviando`) y el resultado se anota después
 * (`<paso>:resultado`):
 *
 *   · cae antes de reclamar → no salió seguro: la recuperación lo envía;
 *   · cae después de reclamar y sin resultado → no se sabe si llegó: NO se
 *     repite nunca (envío externo incierto) y queda anotado «incierto».
 */
export type ResultadoEnvio = "enviado" | "rechazado" | "incierto";
export type EnvioDeAlta = {
  /** `true` solo a quien llega primero, justo antes de llamar al proveedor. */
  reclamar: () => Promise<boolean>;
  anotar: (resultado: ResultadoEnvio) => Promise<void>;
};

export function envioDeAlta(p: PeticionIdempotente | null, paso: string): EnvioDeAlta {
  if (!usaIdempotencia(p)) return { reclamar: async () => true, anotar: async () => {} };
  return envioPorClave(p.identidad.usuario, p.clave, paso);
}

function envioPorClave(usuario: string, clave: string, paso: string): EnvioDeAlta {
  return {
    reclamar: async () => {
      try {
        const r = await db.query(
          `UPDATE assist_altas_idempotentes
              SET pasos = pasos || jsonb_build_object($3::text, $4::bigint)
            WHERE usuario = $1 AND clave = $2 AND NOT (pasos ? $3::text)
            RETURNING 1`,
          [usuario, clave, `${paso}:enviando`, Date.now()],
        );
        if ((r.rowCount ?? 0) > 0) return true;
        // Ya lo reclamó otro. Si nunca anotó resultado, el proceso cayó en
        // pleno envío: no se sabe si llegó y no se repite.
        await db.query(
          `UPDATE assist_altas_idempotentes
              SET pasos = pasos || jsonb_build_object($3::text, 'incierto')
            WHERE usuario = $1 AND clave = $2 AND NOT (pasos ? $3::text)`,
          [usuario, clave, `${paso}:resultado`],
        );
        return false;
      } catch (e: any) {
        // Sin poder reclamar no se envía: mejor un push de menos que uno repetido.
        console.error(`[Alta idempotente] reclamar ${paso}:`, e?.message ?? e);
        return false;
      }
    },
    anotar: async (resultado) => {
      await db.query(
        `UPDATE assist_altas_idempotentes
            SET pasos = pasos || jsonb_build_object($3::text, $4::text)
          WHERE usuario = $1 AND clave = $2`,
        [usuario, clave, `${paso}:resultado`, resultado],
      ).catch((e) => console.error(`[Alta idempotente] anotar ${paso}:`, e?.message ?? e));
    },
  };
}

/**
 * Descartar un alta de resultado incierto SIN riesgo de duplicado.
 *
 * No basta con preguntar «¿existe?» y borrar el borrador: la petición original
 * puede seguir en camino y llegar después. Por eso se RESERVA la clave como
 * anulada (misma clave primaria): si la petición original llega más tarde,
 * encuentra la clave anulada y no crea nada. Si la reserva ya existía:
 *
 *   · con asistencia → se creó: se devuelve para recuperarla, no se descarta;
 *   · anulada → ya estaba descartada;
 *   · a medias (la petición original está dentro de su transacción) → el
 *     INSERT espera a que termine y se ve el resultado final.
 */
export async function anularClave(
  identidad: Identidad, clave: string,
): Promise<{ estado: "anulada" } | { estado: "creada"; asistencia: any } | { estado: "ajena" }> {
  const ahoraMs = Date.now();
  const r = await db.query(
    `INSERT INTO assist_altas_idempotentes (usuario, clave, ambito, huella, "creadaAtMs", estado)
     VALUES ($1, $2, $3, '', $4, 'anulada')
     ON CONFLICT (usuario, clave) DO NOTHING
     RETURNING 1`,
    [identidad.usuario, clave, identidad.ambito, ahoraMs],
  );
  if (r.rowCount) return { estado: "anulada" };
  const ya = await db.query(
    `SELECT r.estado AS "_estado", r.ambito AS "_ambito", a.*
       FROM assist_altas_idempotentes r
       LEFT JOIN roadside_assistances a ON a.id = r."asistenciaId"
      WHERE r.usuario = $1 AND r.clave = $2`,
    [identidad.usuario, clave],
  );
  const f = ya.rows[0];
  // Desde otro ámbito no se confirma nada (ni se anula).
  if (!f || f._ambito !== identidad.ambito) return { estado: "ajena" };
  if (f._estado === "anulada") return { estado: "anulada" };
  if (f.id != null) {
    const { _estado, _ambito, ...asistencia } = f;
    return { estado: "creada", asistencia };
  }
  // Reservada sin asistencia: solo pasa si la asistencia se borró después.
  await db.query(
    `UPDATE assist_altas_idempotentes SET estado = 'anulada' WHERE usuario = $1 AND clave = $2 AND "asistenciaId" IS NULL`,
    [identidad.usuario, clave],
  );
  return { estado: "anulada" };
}

/**
 * Seguimiento por WhatsApp en modo legado (sin outbox): lo manda el panel
 * después del alta. Si la respuesta del alta se perdió y se recupera, o se
 * repite, el panel no sabe si ya lo mandó. Esta reserva lo decide: devuelve
 * `true` solo la primera vez para esa clave.
 */
export async function reclamarSeguimiento(identidad: Identidad, clave: string): Promise<boolean> {
  const r = await db.query(
    `UPDATE assist_altas_idempotentes SET "seguimientoClienteAtMs" = $4
      WHERE usuario = $1 AND clave = $2 AND ambito = $3
        AND "asistenciaId" IS NOT NULL AND "seguimientoClienteAtMs" IS NULL
      RETURNING 1`,
    [identidad.usuario, clave, identidad.ambito, Date.now()],
  );
  return (r.rowCount ?? 0) > 0;
}

/* ── Recuperación de altas incompletas ─────────────────────────────────── */

export type CompletarAlta = (
  asistencia: any,
  contexto: any,
  modo: { recuperacion: true; pasoUnaVez: (paso: string) => Promise<boolean>; envio: (paso: string) => EnvioDeAlta },
) => Promise<void>;

let completar: CompletarAlta | null = null;

/** `index.ts` registra aquí su `completarAltaAsistencia` (lo que va tras el COMMIT). */
export function registrarCompletarAlta(fn: CompletarAlta | null): void {
  completar = fn;
}

let recuperando = false;

/**
 * Termina las altas cuyo proceso cayó entre el COMMIT y el final (taller,
 * país, diario, Back Office, historial, push, ocupación). Cada paso es
 * repetible sin duplicar (ver `completarAltaAsistencia`). Se toman con una
 * marca para que dos procesos no hagan la misma a la vez; si una recuperación
 * se queda colgada, otra la retoma a los 5 minutos.
 */
export async function recuperarAltasIncompletas(ahoraMs = Date.now()): Promise<number> {
  if (!completar || recuperando) return 0;
  recuperando = true;
  let hechas = 0;
  try {
    const r = await db.query(
      `UPDATE assist_altas_idempotentes r SET "recuperandoAtMs" = $1
        WHERE (usuario, clave) IN (
          SELECT usuario, clave FROM assist_altas_idempotentes
           WHERE "completadaAtMs" IS NULL AND "asistenciaId" IS NOT NULL AND estado = 'reservada'
             AND "creadaAtMs" < $2
             AND ("recuperandoAtMs" IS NULL OR "recuperandoAtMs" < $3)
           ORDER BY "creadaAtMs" LIMIT 20
           FOR UPDATE SKIP LOCKED)
        RETURNING usuario, clave, contexto, "asistenciaId"`,
      [ahoraMs, ahoraMs - INCOMPLETA_TRAS_MS, ahoraMs - 5 * 60_000],
    );
    for (const f of r.rows) {
      const a = await db.query(`SELECT * FROM roadside_assistances WHERE id = $1`, [f.asistenciaId]);
      try {
        if (a.rows[0]) {
          const contexto = typeof f.contexto === "string" ? JSON.parse(f.contexto) : f.contexto;
          if (contexto) {
            await completar(a.rows[0], contexto, {
              recuperacion: true,
              pasoUnaVez: (paso) => marcarPaso(f.usuario, f.clave, paso),
              envio: (paso) => envioPorClave(f.usuario, f.clave, paso),
            });
          }
        }
        await db.query(
          `UPDATE assist_altas_idempotentes SET "completadaAtMs" = $3, "recuperadaAtMs" = $3 WHERE usuario = $1 AND clave = $2`,
          [f.usuario, f.clave, Date.now()],
        );
        console.warn(`[Alta idempotente] asistencia #${f.asistenciaId}: alta interrumpida terminada por la recuperación`);
        hechas++;
      } catch (e: any) {
        // Se reintentará en la vuelta siguiente (pasados 5 min).
        console.error(`[Alta idempotente] no se pudo terminar el alta #${f.asistenciaId}:`, e?.message ?? e);
      }
    }
  } finally {
    recuperando = false;
  }
  return hechas;
}

/** Borra las claves de más de `retencionMs`. */
export async function limpiarClaves(ahoraMs: number, retencionMs: number): Promise<number> {
  const r = await db.query(`DELETE FROM assist_altas_idempotentes WHERE "creadaAtMs" < $1`, [ahoraMs - retencionMs]);
  return r.rowCount ?? 0;
}
