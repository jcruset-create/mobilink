/**
 * Teléfonos de un dispositivo: lo que Mobilink quiere, lo que el router tiene
 * y la diferencia entre los dos.
 *
 *   · calculados   clientes, personas autorizadas y temporales que, según el
 *                  motor, pueden abrir por llamada AHORA (no se tocan a mano);
 *   · protegidos   accesos administrativos y centralitas verificadas: nunca
 *                  se retiran del router;
 *   · importados   estaban en el router y nadie los ha clasificado: se
 *                  conservan hasta que una persona decida.
 *
 * Diferencias que se enseñan:
 *   · en el router sin registrar  (hay que importarlos o retirarlos a mano)
 *   · faltan en el router         (pendientes de sincronizar)
 *   · retirados que siguen        INCIDENCIA DE SEGURIDAD: alguien a quien se
 *                                 le quitó el acceso aún puede abrir llamando
 *                                 hasta que el router se sincronice.
 */

import type { z } from "zod";
import { auditar, type Actor } from "../../shared/audit.ts";
import { enTx, pool } from "../../shared/db.ts";
import { ErrorSelfStorage, noExiste } from "../../errors.ts";
import { normalizarTelefono } from "../../domain/identidad.ts";
import { adapterDe, conTiempo } from "../../integrations/access-devices/index.ts";
import { dispositivoDeFila } from "./contexto.ts";
import { calcularPlanApp, huellaPlan, MAX_BAJAS_SIN_CONFIRMAR, planSensible, programarAplicacion, recalcularDeseado, registrarComunicacion, telefonosRegistrados } from "./sincronizacion.ts";
import type { bajaTelefonoDispositivo, importacionTelefonos, telefonoDispositivo } from "../../schemas.ts";

/** E.164, o las cifras de un número corto si un administrador lo ha verificado. */
export function telefonoRegistrable(entrada: string, cortoVerificado: boolean): string {
  const limpio = String(entrada).replace(/[\s.\-()/]/g, "");
  if (/^\d{3,8}$/.test(limpio)) {
    if (!cortoVerificado) throw new ErrorSelfStorage("CORTO_SIN_VERIFICAR", `«${entrada}» es un número corto: sólo se admite si un administrador lo ha verificado.`, 422);
    return limpio;
  }
  return normalizarTelefono(entrada);
}

async function fichaDispositivo(empresaId: string, deviceId: string) {
  const { rows } = await pool.query(
    `SELECT v.*, v.id AS device_id, v.name AS device_name, s.desired_state, s.actual_state, s.status AS sync_status, s.device_list, s.device_list_at,
            s.unknown_on_device, s.pending_removals, s.error AS sync_error, s.last_success_at, s.attempts, s.next_attempt_at
       FROM self_storage_devices v LEFT JOIN self_storage_device_syncs s ON s.device_id = v.id AND s.sync_type = 'phone_whitelist'
      WHERE v.empresa_id = $1 AND v.id = $2`,
    [empresaId, deviceId]
  );
  if (!rows.length) throw noExiste("El dispositivo");
  return rows[0];
}

/** Quién justifica cada teléfono calculado (para que el panel diga de quién es). */
async function titulares(empresaId: string, centerId: string, telefonos: string[]) {
  if (!telefonos.length) return new Map<string, { tipo: string; nombre: string; id: string }[]>();
  const { rows } = await pool.query(
    `SELECT cp.phone_e164 AS phone, 'customer' AS tipo, cu.id,
            CASE WHEN cu.customer_type = 'company' THEN cu.company_name ELSE btrim(coalesce(cu.first_name,'') || ' ' || coalesce(cu.last_name,'')) END AS nombre
       FROM self_storage_customer_phones cp JOIN self_storage_customers cu ON cu.id = cp.customer_id
      WHERE cp.empresa_id = $1 AND cp.phone_e164 = ANY($3::text[])
        AND EXISTS (SELECT 1 FROM self_storage_contracts k WHERE k.customer_id = cu.id AND k.center_id = $2)
     UNION ALL
     SELECT m.phone_e164, 'member', m.id, m.full_name
       FROM self_storage_contract_members m JOIN self_storage_contracts k ON k.id = m.contract_id
      WHERE m.empresa_id = $1 AND k.center_id = $2 AND m.phone_e164 = ANY($3::text[])
     UNION ALL
     SELECT t.phone_e164, 'temporary', t.id, t.full_name
       FROM self_storage_temporary_accesses t
      WHERE t.empresa_id = $1 AND t.center_id = $2 AND t.phone_e164 = ANY($3::text[]) AND t.status = 'active'`,
    [empresaId, centerId, telefonos]
  );
  const m = new Map<string, { tipo: string; nombre: string; id: string }[]>();
  for (const r of rows) m.set(r.phone, [...(m.get(r.phone) ?? []), { tipo: r.tipo, nombre: r.nombre, id: r.id }]);
  return m;
}

export async function vistaTelefonos(empresaId: string, deviceId: string) {
  const v = await fichaDispositivo(empresaId, deviceId);
  const { rows: reg } = await pool.query(
    `SELECT id, phone, kind, label, short_verified AS "shortVerified", customer_id AS "customerId", notes, created_at AS "createdAt"
       FROM self_storage_device_phones WHERE device_id = $1 AND active ORDER BY kind, phone`,
    [deviceId]
  );
  const calculados: string[] = v.desired_state ?? [];
  const enEquipo: string[] | null = Array.isArray(v.device_list) ? v.device_list : null;
  const registrados = new Set(reg.map((r) => r.phone as string));
  const quien = await titulares(empresaId, v.center_id, calculados);
  const pendientesDeQuitar: string[] = Array.isArray(v.pending_removals) ? v.pending_removals : [];
  const enRouter = new Set(enEquipo ?? []);
  return {
    deviceId,
    connectionType: v.connection_type,
    sync: {
      status: v.sync_status ?? "pending",
      error: v.sync_error ?? null,
      lastSuccessAt: v.last_success_at ?? null,
      attempts: v.attempts ?? 0,
      nextAttemptAt: v.next_attempt_at ?? null,
      deviceListAt: v.device_list_at ?? null,
    },
    registered: reg,
    calculated: calculados.map((n) => ({ phone: n, holders: quien.get(n) ?? [] })),
    onDevice: enEquipo,
    differences:
      enEquipo === null
        ? null
        : {
            unregisteredOnDevice: enEquipo.filter((n) => !calculados.includes(n) && !registrados.has(n)),
            missingOnDevice: [...calculados, ...registrados].filter((n) => !enRouter.has(n)),
            // Retirados en Mobilink que el router aún tiene: pueden abrir llamando.
            revokedStillOnDevice: pendientesDeQuitar.filter((n) => enRouter.has(n)),
          },
    securityIncident: pendientesDeQuitar.length > 0 && v.sync_status !== "synced",
  };
}

/** Una lectura del router más vieja que esto se avisa como antigua en la vista previa. */
const LECTURA_ANTIGUA_MS = 24 * 3600_000;

/**
 * VISTA PREVIA de la sincronización (INC-06). No escribe en el router.
 * Enseña, con el MISMO cálculo que la escritura:
 *   actual (última lectura del router), protegidos, a añadir, a quitar, se
 *   quedan, desconocidos (en el router y sin registrar: se conservan) y avisos.
 * `planHash` es lo que la persona confirma: si el plan cambia entre la vista
 * y la confirmación, la escritura se rechaza (409 PLAN_CAMBIADO).
 */
export async function vistaPreviaSync(empresaId: string, deviceId: string) {
  await fichaDispositivo(empresaId, deviceId);
  await enTx((c) => recalcularDeseado(c, empresaId, deviceId));
  const v = await fichaDispositivo(empresaId, deviceId);
  const reg = await telefonosRegistrados(pool, deviceId);
  const plan = calcularPlanApp(v, reg);
  const actual: string[] | null = Array.isArray(v.device_list) ? v.device_list : null;
  const enRouter = new Set(actual ?? []);
  const conocidos = new Set([...plan.deseados, ...plan.registrados]);
  const aAnadir = plan.deseados.filter((n) => !enRouter.has(n) || actual === null);
  const aQuitar = actual === null ? plan.quitar : plan.quitar.filter((n) => enRouter.has(n));
  const seQuedan = actual === null ? [] : actual.filter((n) => conocidos.has(n));
  const desconocidos = actual === null ? [] : actual.filter((n) => !conocidos.has(n) && !plan.quitar.includes(n));
  const sens = planSensible(plan);
  const avisos: { code: string; message: string }[] = [];
  if (actual === null) avisos.push({ code: "LISTA_NO_LEIDA", message: "No se ha leído la lista del router: «a añadir» y «a quitar» son lo que se pediría, no la diferencia real. Lee el router antes." });
  else if (!v.device_list_at || Date.now() - new Date(v.device_list_at).getTime() > LECTURA_ANTIGUA_MS) avisos.push({ code: "LECTURA_ANTIGUA", message: "La última lectura del router tiene más de 24 h." });
  if (sens.motivos.includes("BAJAS_MASIVAS")) avisos.push({ code: "BAJAS_MASIVAS", message: `Se quitarían ${plan.quitar.length} teléfonos (más de ${MAX_BAJAS_SIN_CONFIRMAR - 1} sin confirmar).` });
  if (sens.motivos.includes("LISTA_VACIA")) avisos.push({ code: "LISTA_VACIA", message: "La lista calculada por Mobilink está vacía: se quitarían todos los teléfonos que puso Mobilink." });
  if (desconocidos.length) avisos.push({ code: "DESCONOCIDOS", message: `${desconocidos.length} número(s) del router no están registrados en Mobilink: se CONSERVAN; decide tú si importarlos o retirarlos.` });
  if (v.stage !== "production") avisos.push({ code: "LABORATORIO", message: "Dispositivo en LABORATORIO: sólo se aplica si lo confirmas aquí; la cola automática no le escribe." });
  return {
    deviceId,
    stage: v.stage,
    readAt: v.device_list_at ?? null,
    current: actual,
    protected: plan.protegidos,
    imported: plan.importados,
    toAdd: aAnadir,
    toRemove: aQuitar,
    staying: seQuedan,
    unknown: desconocidos,
    warnings: avisos,
    sensitive: sens.sensible,
    requiresConfirmation: true,
    planHash: huellaPlan(plan),
  };
}

/** Lee la lista del router ahora (botón «Leer del router»). No cambia nada en él. */
export async function leerDelEquipo(actor: Actor, deviceId: string) {
  const v = await fichaDispositivo(actor.empresaId, deviceId);
  const d = dispositivoDeFila(v);
  let lista: string[];
  try {
    lista = await conTiempo(adapterDe(d).getAuthorizedPhones(d), 20_000);
  } catch (e) {
    await registrarComunicacion(deviceId, false, `LECTURA: ${(e as Error).message}`);
    throw new ErrorSelfStorage("ROUTER_NO_LEIDO", `No se ha podido leer la lista del router: ${(e as Error).message}`, 502);
  }
  await registrarComunicacion(deviceId, true, null);
  const { rows: reg } = await pool.query(`SELECT phone FROM self_storage_device_phones WHERE device_id = $1 AND active`, [deviceId]);
  const conocidos = new Set([...(v.desired_state ?? []), ...reg.map((r) => r.phone)]);
  const sinRegistrar = lista.filter((n) => !conocidos.has(n));
  await pool.query(
    `UPDATE self_storage_device_syncs SET device_list = $2, device_list_at = now(), unknown_on_device = $3, updated_at = now() WHERE device_id = $1`,
    [deviceId, JSON.stringify(lista), JSON.stringify(sinRegistrar)]
  );
  await auditar(pool, actor, { action: "device.phones_read", entityType: "device", entityId: deviceId, after: { total: lista.length, unregistered: sinRegistrar.length } });
  return vistaTelefonos(actor.empresaId, deviceId);
}

/** Tras un cambio en los registrados: recalcula y manda al router (en segundo plano). */
async function recalcularYAplicar(empresaId: string, deviceId: string) {
  await enTx((c) => recalcularDeseado(c, empresaId, deviceId));
  // En PRODUCCIÓN se aplica en segundo plano (con el freno de bajas masivas de
  // aplicarSync). En LABORATORIO no se escribe en el router hasta que una
  // persona vea la vista previa y confirme «Sincronizar» (INC-06).
  const { rows } = await pool.query(`SELECT stage FROM self_storage_devices WHERE id = $1`, [deviceId]);
  if (rows[0]?.stage === "production") programarAplicacion([deviceId], 250, true);
}

export async function registrarTelefono(actor: Actor, deviceId: string, d: z.infer<typeof telefonoDispositivo>) {
  await fichaDispositivo(actor.empresaId, deviceId);
  const phone = telefonoRegistrable(d.phone, d.shortVerified);
  const { rows } = await pool
    .query(
      `INSERT INTO self_storage_device_phones (empresa_id, device_id, phone, kind, label, short_verified, customer_id, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [actor.empresaId, deviceId, phone, d.kind, d.label ?? null, !phone.startsWith("+"), d.customerId ?? null, d.notes ?? null, actor.userId || null]
    )
    .catch((e) => {
      if (e.code === "23505") throw new ErrorSelfStorage("TELEFONO_YA_REGISTRADO", "Ese teléfono ya está registrado en este dispositivo.", 409);
      throw e;
    });
  await auditar(pool, actor, { action: "device.phone_registered", entityType: "device", entityId: deviceId, after: { phoneId: rows[0].id, kind: d.kind, last3: phone.slice(-3), label: d.label ?? null } });
  await recalcularYAplicar(actor.empresaId, deviceId);
  return vistaTelefonos(actor.empresaId, deviceId);
}

/**
 * Deja de registrar un teléfono. Por defecto se queda en el router (nadie
 * pierde el acceso por un clic); con `removeFromDevice` se retira también,
 * salvo que algún contrato o acceso vigente lo siga justificando.
 */
export async function bajaTelefono(actor: Actor, deviceId: string, phoneId: string, d: z.infer<typeof bajaTelefonoDispositivo>) {
  const v = await fichaDispositivo(actor.empresaId, deviceId);
  const { rows } = await pool.query(
    `UPDATE self_storage_device_phones SET active = false, notes = coalesce(notes || ' · ', '') || $3 WHERE device_id = $1 AND id = $2 AND active RETURNING phone, kind`,
    [deviceId, phoneId, `Baja: ${d.reason}`]
  );
  if (!rows.length) throw noExiste("El teléfono registrado");
  const phone = rows[0].phone as string;
  const sigueJustificado = (v.desired_state ?? []).includes(phone);
  if (d.removeFromDevice && !sigueJustificado) {
    await pool.query(
      `UPDATE self_storage_device_syncs SET pending_removals = (SELECT to_jsonb(array(SELECT DISTINCT x FROM jsonb_array_elements_text(pending_removals || to_jsonb($2::text)) x))), updated_at = now()
        WHERE device_id = $1`,
      [deviceId, phone]
    );
  }
  await auditar(pool, actor, {
    action: "device.phone_unregistered",
    entityType: "device",
    entityId: deviceId,
    after: { phoneId, kind: rows[0].kind, last3: phone.slice(-3), removeFromDevice: d.removeFromDevice, keptBecauseStillAllowed: d.removeFromDevice && sigueJustificado, reason: d.reason },
  });
  await recalcularYAplicar(actor.empresaId, deviceId);
  return vistaTelefonos(actor.empresaId, deviceId);
}

/** Importa números que ya están en el router (los administrativos, típicamente) como protegidos o importados. */
export async function importarTelefonos(actor: Actor, deviceId: string, d: z.infer<typeof importacionTelefonos>) {
  await fichaDispositivo(actor.empresaId, deviceId);
  const telefonos = [...new Set(d.phones.map((p) => telefonoRegistrable(p, d.shortVerified)))];
  let nuevos = 0;
  for (const phone of telefonos) {
    const r = await pool.query(
      `INSERT INTO self_storage_device_phones (empresa_id, device_id, phone, kind, label, short_verified, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (device_id, phone) WHERE active DO NOTHING`,
      [actor.empresaId, deviceId, phone, d.kind, d.label ?? null, !phone.startsWith("+"), actor.userId || null]
    );
    nuevos += r.rowCount ?? 0;
  }
  await auditar(pool, actor, { action: "device.phones_imported", entityType: "device", entityId: deviceId, after: { kind: d.kind, requested: telefonos.length, added: nuevos } });
  await recalcularYAplicar(actor.empresaId, deviceId);
  return vistaTelefonos(actor.empresaId, deviceId);
}
