/**
 * Avisos de WhatsApp de Assist · el worker que vacía la cola.
 *
 * En modo `legado` no hace nada (ni siquiera consulta la base). En `simulado`
 * marca cada aviso como simulado sin llamar a Twilio. En `real` envía, con la
 * lista de prueba, el tope por hora y la caducidad como frenos.
 */

import db from "../../db.ts";
import { caducidadMs, ESPERAS_REINTENTO_MS, listaDePrueba, MAX_INTENTOS, maximoPorHora, modoNotificaciones } from "./config.ts";
import { reencolarFallido } from "./avisos.ts";
import { decidirEnvio } from "./decidir.ts";
import { recuperarEncoladosFallidos } from "./recuperacion.ts";
import { enviar } from "./enviador.ts";
import { contentSidDe, telefonoE164 } from "./plantillas.ts";
import {
  caducarVencidos, cerrarEnvio, enviosUltimaHora, marcarPeticion, reclamar, recuperarAtascados,
  type FilaAviso,
} from "./repositorio.ts";

const POR_VUELTA = 5;

async function telefonoActualDe(asistenciaId: number): Promise<{ existe: boolean; telefono: string | null }> {
  const r = await db.query(`SELECT "customerPhone" FROM roadside_assistances WHERE id = $1`, [asistenciaId]);
  if (!r.rows[0]) return { existe: false, telefono: null };
  return { existe: true, telefono: telefonoE164(r.rows[0].customerPhone) || null };
}

/**
 * Las columnas de siempre de la asistencia, para que el panel actual y el
 * callback antiguo (`waStatus` por `trackingWhatsappSid`) sigan funcionando.
 * Solo se escriben cuando Twilio ha ACEPTADO un envío real.
 */
async function sincronizarColumnasAntiguas(a: FilaAviso, sid: string, ahoraMs: number): Promise<void> {
  if (a.tipo === "seguimiento") {
    await db.query(
      `UPDATE roadside_assistances SET "trackingWhatsappSentAtMs" = $2, "trackingWhatsappSid" = $3, "updatedAtMs" = $2 WHERE id = $1`,
      [a.asistenciaId, ahoraMs, sid],
    );
    await db.query(
      `INSERT INTO roadside_assistance_events ("assistanceId", status, note, "createdBy", "createdAtMs")
       SELECT id, status, 'Enlace de seguimiento enviado por WhatsApp (aceptado por Twilio)', $2, $3
         FROM roadside_assistances WHERE id = $1`,
      [a.asistenciaId, a.autorizadoPor ?? "oficina", ahoraMs],
    );
  } else if (a.tipo === "asignada") {
    await db.query(`UPDATE roadside_assistances SET "whatsappAsignadaSentAtMs" = COALESCE("whatsappAsignadaSentAtMs", $2) WHERE id = $1`, [a.asistenciaId, ahoraMs]);
  } else if (a.tipo === "en_camino") {
    await db.query(
      `UPDATE roadside_assistances SET "whatsappEnCaminoEnviado" = true, "whatsappEnCaminoAt" = COALESCE("whatsappEnCaminoAt", $2) WHERE id = $1`,
      [a.asistenciaId, ahoraMs],
    );
  } else if (a.tipo === "finalizada") {
    await db.query(`UPDATE roadside_assistances SET "whatsappFinalizadaSentAtMs" = COALESCE("whatsappFinalizadaSentAtMs", $2) WHERE id = $1`, [a.asistenciaId, ahoraMs]);
  }
}

async function decidir(a: FilaAviso, modo: "simulado" | "real") {
  const actual = await telefonoActualDe(a.asistenciaId);
  return decidirEnvio({
    telefonoAutorizado: a.telefonoE164,
    telefonoActual: actual.telefono,
    asistenciaExiste: actual.existe,
    // La plantilla puede haberse configurado después de encolar.
    contentSid: a.contentSid ?? contentSidDe(a.tipo),
    tieneVariables: Object.keys(a.variables ?? {}).length > 0,
    // La lista de prueba frena lo que SALE. En simulado no sale nada, así que
    // se simulan todos: es lo que deja ver qué habría pasado con cada aviso.
    lista: modo === "simulado" ? { todos: true } : listaDePrueba(process.env, telefonoE164),
  });
}

async function procesarSimulado(a: FilaAviso, ahoraMs: number): Promise<void> {
  const d = await decidir(a, "simulado");
  if ("motivo" in d) {
    await cerrarEnvio(a.id, { estado: "omitida", motivo: d.motivo }, ahoraMs);
    return;
  }
  await cerrarEnvio(a.id, { estado: "simulada", motivo: "modo simulado: no se ha llamado a Twilio" }, ahoraMs, {
    plantilla: a.plantillaVar, contentSid: d.contentSid, variables: a.variables,
  });
}

async function procesarReal(a: FilaAviso, ahoraMs: number): Promise<void> {
  const d = await decidir(a, "real");
  if ("motivo" in d) {
    await cerrarEnvio(a.id, { estado: "omitida", motivo: d.motivo }, ahoraMs);
    return;
  }
  // A partir de aquí, si el proceso muere, el aviso queda «incierto».
  await marcarPeticion(a.id, Date.now());
  const r = await enviar({ telefonoE164: a.telefonoE164!, contentSid: d.contentSid, variables: a.variables, urlEstado: a.urlEstado });
  const fin = Date.now();
  switch (r.tipo) {
    case "aceptado": {
      const hecho = await cerrarEnvio(a.id, { estado: "aceptada", sid: r.sid, enviadaAtMs: fin }, fin, { estadoTwilio: r.estadoTwilio });
      if (hecho) await sincronizarColumnasAntiguas(a, r.sid, fin).catch((e) => console.error("[Avisos Assist] columnas antiguas:", e?.message));
      return;
    }
    case "rechazado":
      await cerrarEnvio(a.id, { estado: "fallida", motivo: "Twilio ha rechazado el envío", errorCode: r.errorCode, errorTexto: r.errorTexto }, fin);
      return;
    case "bloqueado":
      await cerrarEnvio(a.id, { estado: "fallida", motivo: "salida bloqueada por el entorno de pruebas", errorTexto: r.errorTexto }, fin);
      return;
    case "reintentable":
      if (a.intentos >= MAX_INTENTOS) {
        await cerrarEnvio(a.id, { estado: "fallida", motivo: "reintentos agotados", errorTexto: r.errorTexto }, fin);
      } else {
        const espera = ESPERAS_REINTENTO_MS[Math.max(0, a.intentos - 1)] ?? ESPERAS_REINTENTO_MS[ESPERAS_REINTENTO_MS.length - 1];
        await cerrarEnvio(a.id, { estado: "pendiente", errorTexto: r.errorTexto, proximoIntentoAtMs: fin + espera }, fin);
      }
      return;
    case "incierto":
      await cerrarEnvio(a.id, {
        estado: "incierta",
        motivo: "no se sabe si Twilio aceptó el envío; no se reintenta sin revisión",
        errorTexto: r.errorTexto,
      }, fin);
      return;
  }
}

let ocupado = false;

/** Una vuelta del worker. Devuelve cuántos avisos ha tocado. */
export async function procesarCola(ahoraMs = Date.now()): Promise<number> {
  const modo = modoNotificaciones();
  if (modo === "legado" || ocupado) return 0;
  ocupado = true;
  try {
    await recuperarEncoladosFallidos(ahoraMs, reencolarFallido);
    await caducarVencidos(ahoraMs);
    await recuperarAtascados(ahoraMs);
    let n = POR_VUELTA;
    if (modo === "real") n = Math.min(n, Math.max(0, maximoPorHora() - (await enviosUltimaHora(ahoraMs))));
    const lote = await reclamar(modo, n, ahoraMs);
    for (const a of lote) {
      try {
        if (modo === "simulado") await procesarSimulado(a, Date.now());
        else await procesarReal(a, Date.now());
      } catch (e: any) {
        // Error nuestro (base de datos…): el aviso se queda «enviando» y la
        // recuperación decidirá según haya marca de petición o no.
        console.error(`[Avisos Assist] aviso #${a.id}:`, e?.message ?? e);
      }
    }
    return lote.length;
  } finally {
    ocupado = false;
  }
}

/** Dispara una vuelta sin esperar (tras encolar). Nunca lanza. */
export function procesarAhora(): void {
  setImmediate(() => {
    procesarCola().catch((e) => console.error("[Avisos Assist] cola:", e?.message ?? e));
  });
}

let temporizador: NodeJS.Timeout | null = null;

export function startAvisosAssist(cadaMs = 10_000): void {
  if (temporizador || modoNotificaciones() === "legado") return;
  console.log(`[Avisos Assist] worker en modo ${modoNotificaciones()} (caducidad ${caducidadMs() / 60_000} min, tope ${maximoPorHora()}/h)`);
  temporizador = setInterval(() => {
    procesarCola().catch((e) => console.error("[Avisos Assist] cola:", e?.message ?? e));
  }, cadaMs);
  temporizador.unref?.();
}
