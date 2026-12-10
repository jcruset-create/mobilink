/**
 * Avisos de WhatsApp de Assist · recuperación de los encolados que fallan.
 *
 * Un aviso de cambio de estado se encola DESPUÉS de guardar el estado, en otra
 * consulta (el UPDATE del estado está repartido por seis rutas de `index.ts`;
 * meterlas todas en una transacción con el aviso es un cambio grande que queda
 * propuesto en el plan). Si encolar falla, el estado ya está guardado y el
 * aviso se perdería.
 *
 * Para que no se pierda en un log:
 *
 *   1. El intento se guarda en `assist_notificacion_eventos` como
 *      `encolado_fallido`, con todo lo necesario para repetirlo.
 *   2. Si ni eso se puede escribir (la base no responde), se guarda en memoria
 *      y el worker intenta escribirlo en cada vuelta.
 *   3. El worker repite el encolado. Es idempotente por la clave
 *      (`<tipo>:<asistencia>`): repetirlo dos veces no crea dos avisos.
 *
 * Límites, a propósito:
 *
 *   · Solo se reintenta dentro de la caducidad (15 min por defecto). Pasado
 *     ese tiempo el aviso ya no tiene sentido («ya va de camino» una hora
 *     tarde) y queda anotado como caducado.
 *   · Solo con el MISMO modo con el que falló: un fallo en `simulado` nunca
 *     se convierte en un envío real al pasar a `real`.
 *   · Lo guardado solo en memoria se pierde si el proceso muere mientras la
 *     base sigue caída. Es el único hueco, y en ese caso lo normal es que el
 *     propio cambio de estado tampoco se hubiera guardado.
 */

import db from "../../db.ts";
import { caducidadMs, modoNotificaciones } from "./config.ts";
import type { TipoAviso } from "./plantillas.ts";
import { anotar } from "./repositorio.ts";

export type FalloEncolado = {
  asistenciaId: number;
  tipo: TipoAviso;
  clave: string;
  urls: { seguimiento: string | null; informe: string | null };
  urlEstado: string | null;
  modo: "simulado" | "real";
  error: string;
  atMs: number;
};

/** Los que no se pudieron ni guardar en la base. Se vacía al escribirlos. */
const enMemoria: FalloEncolado[] = [];
const MAX_EN_MEMORIA = 500;

export function pendientesEnMemoria(): number {
  return enMemoria.length;
}

/** Solo para pruebas. */
export function olvidarPendientesEnMemoria(): void {
  enMemoria.length = 0;
}

async function escribir(f: FalloEncolado): Promise<void> {
  await anotar(db, {
    tipo: "encolado_fallido", aplicado: false, actor: "sistema",
    detalle: f, atMs: f.atMs,
  });
}

export async function guardarFalloDeEncolado(f: FalloEncolado): Promise<void> {
  console.error(`[Avisos Assist] no se pudo encolar ${f.clave}: ${f.error}. Se reintentará.`);
  try {
    await escribir(f);
  } catch (e: any) {
    console.error(`[Avisos Assist] tampoco se pudo guardar el fallo de ${f.clave}; queda en memoria:`, e?.message ?? e);
    if (enMemoria.length >= MAX_EN_MEMORIA) enMemoria.shift();
    enMemoria.push(f);
  }
}

/**
 * Una vuelta de recuperación. `reencolar` es `reencolarFallido` de
 * `avisos.ts`, inyectado para no crear una dependencia circular.
 */
export async function recuperarEncoladosFallidos(
  ahoraMs: number,
  reencolar: (f: FalloEncolado) => Promise<{ hecho: boolean; motivo: string }>,
): Promise<{ reencolados: number; caducados: number; descartados: number }> {
  // 1. Lo que quedó en memoria, a la base.
  while (enMemoria.length) {
    try {
      await escribir(enMemoria[0]);
      enMemoria.shift();
    } catch {
      break;
    }
  }

  const modo = modoNotificaciones();
  const limite = ahoraMs - caducidadMs();
  const r = await db.query(
    `SELECT id, detalle, "atMs" FROM assist_notificacion_eventos
      WHERE tipo = 'encolado_fallido' AND aplicado = false
      ORDER BY id LIMIT 50`,
  );
  const out = { reencolados: 0, caducados: 0, descartados: 0 };
  for (const fila of r.rows) {
    const f = (typeof fila.detalle === "string" ? JSON.parse(fila.detalle) : fila.detalle) as FalloEncolado;
    let resultado: string;
    let estado: string;
    if (Number(fila.atMs) < limite) {
      estado = "caducada";
      resultado = "caducado sin poder encolarse";
      out.caducados++;
    } else if (f.modo !== modo) {
      estado = "descartada";
      resultado = `falló en modo ${f.modo} y ahora el modo es ${modo}: no se reintenta`;
      out.descartados++;
    } else {
      try {
        const x = await reencolar(f);
        estado = "reencolada";
        resultado = x.motivo;
        out.reencolados++;
      } catch (e: any) {
        // Sigue fallando: se queda pendiente para la vuelta siguiente.
        console.error(`[Avisos Assist] reintento de ${f.clave}:`, e?.message ?? e);
        continue;
      }
    }
    await db.query(
      `UPDATE assist_notificacion_eventos
          SET aplicado = true, "estadoDespues" = $2,
              detalle = detalle || jsonb_build_object('resultado', $3::text, 'resueltoAtMs', $4::bigint)
        WHERE id = $1`,
      [fila.id, estado, resultado, ahoraMs],
    );
  }
  return out;
}
