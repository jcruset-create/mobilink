/**
 * Avisos de WhatsApp de Assist · recuperación de los encolados que fallan.
 *
 * Las rutas que cambian el estado encolan el aviso en la MISMA transacción que
 * el UPDATE (`cambiarEstadoConAviso`, en `avisos.ts`). Si encolar falla dentro
 * de ella, el fallo se anota en esa misma transacción como `encolado_fallido`
 * (`assist_notificacion_eventos`) con todo lo necesario para repetirlo, y el
 * worker lo reintenta. Si ni eso se puede escribir, la transacción entera
 * falla y el estado tampoco cambia. No hay ninguna copia solo en memoria: o
 * está en la base, o no ha pasado nada.
 *
 * El reintento es idempotente por la clave (`<tipo>:<asistencia>`).
 *
 * Límites, a propósito:
 *
 *   · Solo se reintenta dentro de la caducidad (15 min por defecto). Pasado
 *     ese tiempo el aviso ya no tiene sentido («ya va de camino» una hora
 *     tarde) y queda anotado como caducado, a la vista.
 *   · Solo con el MISMO modo con el que falló: un fallo en `simulado` nunca
 *     se convierte en un envío real al pasar a `real`.
 */

import db from "../../db.ts";
import { caducidadMs, modoNotificaciones } from "./config.ts";
import type { TipoAviso } from "./plantillas.ts";
import { anotar, type Consultor } from "./repositorio.ts";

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

/**
 * Guarda el fallo con el consultor que se le pase (el cliente de la
 * transacción del cambio de estado, o el pool). Si no puede, lanza: quien
 * llama decide (la transacción falla entera, o se devuelve `failed`).
 */
export async function guardarFalloDeEncolado(c: Consultor, f: FalloEncolado): Promise<void> {
  console.error(`[Avisos Assist] no se pudo encolar ${f.clave}: ${f.error}. Queda guardado y se reintentará.`);
  await anotar(c, { tipo: "encolado_fallido", aplicado: false, actor: "sistema", detalle: f, atMs: f.atMs });
}

/**
 * Una vuelta de recuperación. `reencolar` es `reencolarFallido` de
 * `avisos.ts`, inyectado para no crear una dependencia circular.
 */
export async function recuperarEncoladosFallidos(
  ahoraMs: number,
  reencolar: (f: FalloEncolado) => Promise<{ hecho: boolean; motivo: string }>,
): Promise<{ reencolados: number; caducados: number; descartados: number }> {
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
