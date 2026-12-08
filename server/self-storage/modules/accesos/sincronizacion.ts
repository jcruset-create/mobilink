/**
 * Permisos de acceso y sincronización de teléfonos con los dispositivos.
 *
 * Todo es ESTADO DESEADO calculado, nunca altas/bajas sueltas:
 *   · permisos de contrato = puertas que le corresponden si está activo o
 *     suspendido (el bloqueo lo decide el motor en cada intento);
 *   · teléfonos de un dispositivo = los de las personas que, con el mismo
 *     motor (`evaluateAccess`), pueden abrir por llamada alguna de sus puertas
 *     AHORA. Un número compartido por dos contratos sigue mientras uno lo
 *     justifique.
 *
 * Flujo tras cualquier cambio (bloqueo, estado del contrato, teléfono,
 * persona autorizada, acceso temporal, puerta):
 *   marcarCambioAcceso (en la MISMA transacción que el cambio)
 *     → recalcular permisos → recalcular lista deseada (pending si cambia)
 *   → después del COMMIT: aplicar en el dispositivo (y el trabajo `accesos`
 *     reintenta lo que falle con espera creciente).
 *
 * La app no espera a la sincronización: abrir desde la app consulta el motor
 * en el momento, así que un bloqueo se nota al instante. La lista del RUT241
 * es la que puede ir por detrás, y por eso su estado está a la vista.
 */

import { createHash } from "node:crypto";
import type { Ejecutor } from "../../shared/db.ts";
import { enTx, pool } from "../../shared/db.ts";
import { ESTADOS_CON_PERMISOS, puertasDelContrato, telefonosDeseados, type CandidatoTelefono } from "../../domain/accesos.ts";
import { adapterDe, type DispositivoAcceso, type EstadoDispositivo } from "../../integrations/access-devices/index.ts";
import { cargarActor, dispositivoDeFila, puertasDeCentro, puertasDeDispositivo, type Quien } from "./contexto.ts";
import { anotarIncidencia, resolverIncidencias } from "./incidencias.ts";
import { ErrorSelfStorage } from "../../errors.ts";
import type { Diagnostico } from "../../integrations/access-devices/types.ts";
import type { ContractStatus } from "../../../../src/modules/self-storage/types/enums.ts";

// ── Permisos ────────────────────────────────────────────────────────────────

export async function recalcularPermisosContrato(c: Ejecutor, empresaId: string, contractId: string): Promise<void> {
  const { rows } = await c.query(
    `SELECT k.status, k.center_id, u.zone_id FROM self_storage_contracts k JOIN self_storage_units u ON u.id = k.storage_unit_id
      WHERE k.empresa_id = $1 AND k.id = $2`,
    [empresaId, contractId]
  );
  if (!rows.length) return;
  const k = rows[0];
  const deseadas = ESTADOS_CON_PERMISOS.includes(k.status as ContractStatus)
    ? puertasDelContrato(await puertasDeCentro(c, empresaId, k.center_id), { centerId: k.center_id, unitZoneId: k.zone_id })
    : [];
  // Revocar las de contrato que sobran (las manuales no se tocan).
  await c.query(
    `UPDATE self_storage_access_permissions SET status = 'revoked', revoked_at = now()
      WHERE contract_id = $1 AND source = 'contract' AND status = 'active' AND NOT (door_id = ANY($2::uuid[]))`,
    [contractId, deseadas]
  );
  for (const doorId of deseadas) {
    await c.query(
      `INSERT INTO self_storage_access_permissions (empresa_id, contract_id, door_id, source)
       VALUES ($1,$2,$3,'contract')
       ON CONFLICT (contract_id, door_id) WHERE status = 'active' DO NOTHING`,
      [empresaId, contractId, doorId]
    );
  }
}

// ── Lista deseada de teléfonos ──────────────────────────────────────────────

/**
 * Personas con teléfono que podrían abrir por llamada en el centro:
 *   · teléfonos del cliente marcados «abre puertas»;
 *   · personas autorizadas con llamada y teléfono;
 *   · accesos temporales con teléfono y SIN límite de usos. Uno de N usos no
 *     se pone en la lista: el RUT241 abre sin preguntar y no se podrían contar
 *     (se usan por la app o por el enlace).
 */
async function candidatos(c: Ejecutor, empresaId: string, centerId: string): Promise<{ phone: string; quien: Quien; origen: string }[]> {
  const { rows } = await c.query(
    `SELECT cp.phone_e164 AS phone, 'customer' AS tipo, cp.customer_id AS id
       FROM self_storage_customer_phones cp
      WHERE cp.empresa_id = $1 AND cp.allow_door_access
        AND EXISTS (SELECT 1 FROM self_storage_contracts k WHERE k.customer_id = cp.customer_id AND k.center_id = $2 AND k.status NOT IN ('draft','cancelled'))
     UNION ALL
     SELECT m.phone_e164, 'member', m.id
       FROM self_storage_contract_members m JOIN self_storage_contracts k ON k.id = m.contract_id
      WHERE m.empresa_id = $1 AND k.center_id = $2 AND m.allow_phone AND m.phone_e164 IS NOT NULL
     UNION ALL
     SELECT t.phone_e164, 'temporary', t.id
       FROM self_storage_temporary_accesses t
      WHERE t.empresa_id = $1 AND t.center_id = $2 AND t.phone_e164 IS NOT NULL AND t.status = 'active'
        AND t.max_uses IS NULL AND t.ends_at > now()`,
    [empresaId, centerId]
  );
  return rows.map((r) => ({
    phone: r.phone,
    origen: `${r.tipo}:${r.id}`,
    quien: r.tipo === "customer" ? { tipo: "customer", customerId: r.id } : r.tipo === "member" ? { tipo: "member", memberId: r.id } : { tipo: "temporary", temporaryAccessId: r.id },
  }));
}

export async function telefonosDeseadosDe(c: Ejecutor, empresaId: string, deviceId: string, at = new Date()): Promise<string[]> {
  const { rows } = await c.query(`SELECT center_id, phone_access_mode FROM self_storage_devices WHERE empresa_id = $1 AND id = $2`, [empresaId, deviceId]);
  if (!rows.length || rows[0].phone_access_mode === "none") return [];
  const puertas = await puertasDeDispositivo(c, empresaId, deviceId);
  if (!puertas.some((p) => p.allowPhone)) return [];
  const lista: CandidatoTelefono[] = [];
  for (const cand of await candidatos(c, empresaId, rows[0].center_id)) {
    // Hechos de esa persona en cada puerta del dispositivo (permiso y zona dependen de la puerta).
    const porPuerta = new Map<string, Awaited<ReturnType<typeof cargarActor>>>();
    for (const p of puertas) porPuerta.set(p.id, await cargarActor(c, empresaId, cand.quien, p));
    lista.push({ phone: cand.phone, origen: cand.origen, actor: (puertaId) => porPuerta.get(puertaId)?.actor ?? null });
  }
  return telefonosDeseados(puertas, lista, at);
}

/**
 * Huella de lo que se quiere en el router: los teléfonos calculados y los
 * registrados (protegidos e importados). Dar de alta un número administrativo
 * cambia la huella y pone el dispositivo en cola, igual que un contrato.
 */
export const huella = (phones: string[], registrados: string[] = []) =>
  createHash("sha256").update(JSON.stringify(phones) + (registrados.length ? `|${JSON.stringify([...registrados].sort())}` : "")).digest("hex");

/** Recalcula la lista deseada; si cambia, la sincronización pasa a `pending`. */
export async function recalcularDeseado(c: Ejecutor, empresaId: string, deviceId: string, at = new Date()): Promise<void> {
  const phones = await telefonosDeseadosDe(c, empresaId, deviceId, at);
  const reg = await telefonosRegistrados(c, deviceId);
  const h = huella(phones, [...reg.protegidos, ...reg.importados]);
  await c.query(
    `INSERT INTO self_storage_device_syncs (empresa_id, device_id, desired_state, desired_hash, status, next_attempt_at)
     VALUES ($1, $2, $3, $4, 'pending', now())
     ON CONFLICT (device_id, sync_type) DO UPDATE SET
       -- Sincronizado = lo deseado es lo aplicado Y no queda nada pedido para retirar.
       status = CASE WHEN self_storage_device_syncs.status = 'processing' THEN 'processing'
                     WHEN EXCLUDED.desired_hash = self_storage_device_syncs.actual_hash
                          AND self_storage_device_syncs.pending_removals = '[]'::jsonb THEN 'synced'
                     -- En revisión manual se queda ahí hasta que una persona la libere.
                     WHEN self_storage_device_syncs.status = 'manual_review' THEN 'manual_review'
                     WHEN EXCLUDED.desired_hash <> self_storage_device_syncs.desired_hash THEN 'pending'
                     WHEN self_storage_device_syncs.status = 'synced' THEN 'pending'
                     ELSE self_storage_device_syncs.status END,
       attempts = CASE WHEN EXCLUDED.desired_hash <> self_storage_device_syncs.desired_hash THEN 0 ELSE self_storage_device_syncs.attempts END,
       next_attempt_at = CASE WHEN EXCLUDED.desired_hash <> self_storage_device_syncs.desired_hash
                                OR self_storage_device_syncs.status = 'synced' THEN now()
                              ELSE self_storage_device_syncs.next_attempt_at END,
       error = CASE WHEN EXCLUDED.desired_hash = self_storage_device_syncs.actual_hash
                         AND self_storage_device_syncs.pending_removals = '[]'::jsonb THEN NULL
                    ELSE self_storage_device_syncs.error END,
       desired_state = EXCLUDED.desired_state,
       desired_hash = EXCLUDED.desired_hash,
       updated_at = now()`,
    [empresaId, deviceId, JSON.stringify(phones), h]
  );
}

// ── Cambios de acceso ───────────────────────────────────────────────────────

export type ObjetivoCambio = { contractIds?: string[]; customerId?: string; centerIds?: string[] };

/**
 * Llamar DENTRO de la transacción del cambio. Recalcula permisos y listas
 * deseadas de los dispositivos afectados y devuelve sus ids para aplicar
 * después del COMMIT (`programarAplicacion`).
 */
export async function marcarCambioAcceso(c: Ejecutor, empresaId: string, o: ObjetivoCambio): Promise<string[]> {
  const contratos = new Set(o.contractIds ?? []);
  const centros = new Set(o.centerIds ?? []);
  if (o.customerId) {
    const { rows } = await c.query(`SELECT id FROM self_storage_contracts WHERE empresa_id = $1 AND customer_id = $2`, [empresaId, o.customerId]);
    rows.forEach((r) => contratos.add(r.id));
  }
  for (const centro of o.centerIds ?? []) {
    const { rows } = await c.query(`SELECT id FROM self_storage_contracts WHERE empresa_id = $1 AND center_id = $2 AND status NOT IN ('draft','cancelled')`, [empresaId, centro]);
    rows.forEach((r) => contratos.add(r.id));
  }
  if (contratos.size) {
    const { rows } = await c.query(`SELECT DISTINCT center_id FROM self_storage_contracts WHERE id = ANY($1::uuid[])`, [[...contratos]]);
    rows.forEach((r) => centros.add(r.center_id));
  }
  for (const k of contratos) await recalcularPermisosContrato(c, empresaId, k);
  const { rows: dispositivos } = await c.query(
    `SELECT id FROM self_storage_devices WHERE empresa_id = $1 AND center_id = ANY($2::uuid[])`,
    [empresaId, [...centros]]
  );
  for (const d of dispositivos) await recalcularDeseado(c, empresaId, d.id);
  return dispositivos.map((d) => d.id as string);
}

/**
 * Aplica en los dispositivos después del COMMIT (no se habla con un equipo
 * con una transacción abierta). Si falla, el trabajo `accesos` reintenta.
 */
export function programarAplicacion(deviceIds: string[], esperaMs = 250, manual = false): void {
  if (!deviceIds.length || process.env.SELF_STORAGE_JOBS === "0") return;
  setTimeout(() => {
    for (const id of deviceIds) void aplicarSync(id, { manual }).catch((e) => console.error("[Self Storage] sincronización de dispositivo:", e));
  }, esperaMs).unref?.();
}

/**
 * Para código que ya está dentro de una transacción ajena (bloqueos, impagos,
 * webhooks): recalcula en ella y programa el envío con margen para el COMMIT.
 * Si el envío llegara antes del COMMIT, no pasa nada: vería la lista anterior
 * (sin cambios que enviar) y el trabajo `accesos` lo enviaría en su vuelta.
 */
export async function cambioDeAccesoEnTx(c: Ejecutor, empresaId: string, o: ObjetivoCambio): Promise<void> {
  programarAplicacion(await marcarCambioAcceso(c, empresaId, o), 1500);
}

// ── Aplicar en el dispositivo ───────────────────────────────────────────────

const ESPERA_MAX_MIN = 60;
/** Tras tantos fallos seguidos deja de reintentar sola: lo revisa una persona. */
export const MAX_INTENTOS = 8;

/** Teléfonos protegidos (accesos administrativos, centralitas verificadas) e importados de un dispositivo. */
export async function telefonosRegistrados(c: Ejecutor, deviceId: string): Promise<{ protegidos: string[]; importados: string[] }> {
  const { rows } = await c.query(`SELECT phone, kind FROM self_storage_device_phones WHERE device_id = $1 AND active ORDER BY phone`, [deviceId]);
  return { protegidos: rows.filter((r) => r.kind === "protected").map((r) => r.phone), importados: rows.filter((r) => r.kind === "imported").map((r) => r.phone) };
}

/**
 * Bajas que se aplican sin que nadie confirme el plan. Con más (o si la
 * lista de Mobilink quedaría vacía), la sincronización se para en «revisión
 * manual» SIN tocar el router y espera a que una persona vea la vista previa
 * y confirme ese plan concreto (INC-06).
 */
export const MAX_BAJAS_SIN_CONFIRMAR = 5;

export type PlanApp = { deseados: string[]; quitar: string[]; registrados: string[]; protegidos: string[]; importados: string[]; anteriores: string[]; pedidos: string[] };

/** El plan que se mandaría al router. La MISMA función para la vista previa y para escribir. */
export function calcularPlanApp(s: { desired_state?: unknown; actual_state?: unknown; pending_removals?: unknown }, reg: { protegidos: string[]; importados: string[] }): PlanApp {
  const deseados: string[] = Array.isArray(s.desired_state) ? (s.desired_state as string[]) : [];
  const anteriores: string[] = Array.isArray(s.actual_state) ? (s.actual_state as string[]) : [];
  const pedidos: string[] = Array.isArray(s.pending_removals) ? (s.pending_removals as string[]) : [];
  const registrados = [...reg.protegidos, ...reg.importados];
  // Quitar: lo que Mobilink puso y ya no corresponde, y lo que una persona pidió retirar.
  // Nunca un protegido ni un importado (esos sólo los quita una persona dándolos de baja).
  const quitar = [...new Set([...anteriores, ...pedidos])].filter((n) => !deseados.includes(n) && !registrados.includes(n)).sort();
  return { deseados: [...deseados].sort(), quitar, registrados: [...registrados].sort(), protegidos: reg.protegidos, importados: reg.importados, anteriores, pedidos };
}

/** Huella del plan: lo que una persona confirma es ESTE plan, no «lo que haya cuando llegue». */
export function huellaPlan(p: Pick<PlanApp, "deseados" | "quitar" | "registrados">): string {
  return createHash("sha256").update(JSON.stringify({ e: p.deseados, q: p.quitar, p: p.registrados })).digest("hex").slice(0, 32);
}

/** ¿Es un plan destructivo que exige confirmación? (bajas masivas o vaciar la lista de Mobilink). */
export function planSensible(p: PlanApp): { sensible: boolean; motivos: string[] } {
  const motivos: string[] = [];
  if (p.quitar.length >= MAX_BAJAS_SIN_CONFIRMAR) motivos.push("BAJAS_MASIVAS");
  const deMobilink = p.anteriores.filter((n) => !p.registrados.includes(n));
  if (p.deseados.length === 0 && deMobilink.length >= 2 && p.quitar.length >= deMobilink.length) motivos.push("LISTA_VACIA");
  return { sensible: motivos.length > 0, motivos };
}

const SELECT_SYNC = `
  SELECT s.desired_state, s.desired_hash, s.actual_state, s.actual_hash, s.status, s.attempts, s.pending_removals,
         v.id AS device_id, v.empresa_id, v.name AS device_name, v.manufacturer, v.model, v.connection_type, v.endpoint, v.gateway_key,
         v.credentials_secret_name, v.driver_options, v.simulation, v.enabled
    FROM self_storage_device_syncs s JOIN self_storage_devices v ON v.id = s.device_id
   WHERE s.device_id = $1 AND s.sync_type = 'phone_whitelist'`;

/**
 * Envía la lista deseada si no está al día. Devuelve el estado final.
 *
 * Con un adapter que admite plan (pasarela, simulador) no se reescribe la
 * lista entera: se ASEGURAN los deseados, se QUITAN sólo los que Mobilink
 * puso antes y ya no corresponden, y los protegidos e importados no se tocan.
 * Lo que el router tenga sin registrar se conserva y se enseña en el panel.
 */
export async function aplicarSync(deviceId: string, o: { manual?: boolean; planConfirmado?: string | null } = {}): Promise<"synced" | "failed" | "skipped" | "manual_review"> {
  // En LABORATORIO sólo escribe en el router una acción del personal, nunca la cola automática.
  if (!o.manual) {
    const { rows: etapa } = await pool.query(`SELECT stage FROM self_storage_devices WHERE id = $1`, [deviceId]);
    if (etapa[0]?.stage !== "production") return "skipped";
  }
  // Se reserva el turno: dos procesos no aplican el mismo dispositivo a la vez.
  const { rows: tomado } = await pool.query(
    `UPDATE self_storage_device_syncs SET status = 'processing', last_attempt_at = now(), updated_at = now()
      WHERE device_id = $1 AND sync_type = 'phone_whitelist'
        AND (status = 'pending'
             OR (status = 'failed' AND (next_attempt_at IS NULL OR next_attempt_at <= now()))
             -- Un proceso que murió a mitad (reinicio del servidor) no deja el dispositivo bloqueado.
             OR (status = 'processing' AND last_attempt_at < now() - interval '5 minutes'))
      RETURNING id`,
    [deviceId]
  );
  if (!tomado.length) return "skipped";
  const { rows } = await pool.query(SELECT_SYNC, [deviceId]);
  const s = rows[0];
  const pedidos: string[] = Array.isArray(s?.pending_removals) ? s.pending_removals : [];
  if (!s || !s.enabled || (s.desired_hash === s.actual_hash && pedidos.length === 0)) {
    await pool.query(
      `UPDATE self_storage_device_syncs SET status = CASE WHEN desired_hash = actual_hash AND pending_removals = '[]'::jsonb THEN 'synced' ELSE 'pending' END, updated_at = now() WHERE device_id = $1`,
      [deviceId]
    );
    return "skipped";
  }
  const dispositivo: DispositivoAcceso = dispositivoDeFila(s);
  const adapter = adapterDe(dispositivo);
  const reg = await telefonosRegistrados(pool, deviceId);
  const plan = calcularPlanApp(s, reg);
  const { deseados, quitar, registrados } = plan;
  // Bajas masivas o vaciar la lista: no se escribe nada sin que una persona confirme ESTE plan.
  const sens = planSensible(plan);
  if (sens.sensible && o.planConfirmado !== huellaPlan(plan)) {
    await pool.query(
      `UPDATE self_storage_device_syncs SET status = 'manual_review', next_attempt_at = NULL, error = $2, updated_at = now() WHERE device_id = $1`,
      [deviceId, `${sens.motivos[0]}: el plan quitaría ${quitar.length} teléfono(s); no se ha tocado el router. Revisa la vista previa y confírmalo.`]
    );
    await anotarIncidencia({ deviceId, kind: "sync_manual_review", severity: "high", detail: `${sens.motivos.join(", ")}: ${quitar.length} baja(s) esperando confirmación`, code: sens.motivos[0] });
    return "manual_review";
  }

  // Una persona confirmó UN plan concreto: si al escribir ya no es ese (cambió entre
  // la vista previa y ahora), no se escribe nada y se vuelve a pedir que lo revise.
  if (o.planConfirmado && o.planConfirmado !== huellaPlan(plan)) {
    await pool.query(
      `UPDATE self_storage_device_syncs SET status = 'pending', updated_at = now() WHERE device_id = $1 AND status = 'processing'`,
      [deviceId]
    );
    throw new ErrorSelfStorage("PLAN_CAMBIADO", "El plan ha cambiado desde la vista previa: revísalo otra vez antes de confirmar.", 409);
  }

  let ok = false;
  let aplicados: string[] = deseados;
  let revisar = false;
  let detalle = "";
  let enEquipo: string[] | null = null;
  let desconocidos: string[] = [];
  let operacion: string | null = null;
  if (adapter.applyPhonePlan) {
    const r = await adapter.applyPhonePlan(dispositivo, { ensure: deseados, remove: quitar, protected: registrados });
    ok = r.ok;
    enEquipo = r.onDevice;
    desconocidos = r.unknown.filter((n) => !reg.protegidos.includes(n) && !reg.importados.includes(n));
    operacion = r.operationId ?? null;
    // A medias (guardado sin confirmar) o un grupo que no es el de la puerta: no se insiste a ciegas.
    revisar = r.state === "partial" || r.code === "GRUPO_NO_COINCIDE";
    detalle = `${r.code ?? "ERROR"}: ${r.message ?? "sin detalle"}`;
  } else {
    const r = await adapter.syncAuthorizedPhones(dispositivo, deseados);
    ok = r.ok;
    aplicados = r.ok ? r.applied : deseados;
    detalle = `${r.code ?? "ERROR"}: ${r.message ?? "sin detalle"}`;
  }

  if (ok) {
    // Sólo se da por buena si mientras tanto no ha cambiado lo deseado.
    const h = huella(aplicados, adapter.applyPhonePlan ? registrados : []);
    // Las retiradas leídas al empezar ya están resueltas (quitadas o justificadas
    // otra vez); una pedida MIENTRAS tanto se queda para la siguiente pasada.
    const restantes = `(SELECT coalesce(jsonb_agg(x), '[]'::jsonb) FROM jsonb_array_elements_text(pending_removals) x WHERE NOT (x = ANY($7::text[])))`;
    await pool.query(
      `UPDATE self_storage_device_syncs
          SET actual_state = $2, actual_hash = $3,
              status = CASE WHEN desired_hash = $3 AND ${restantes} = '[]'::jsonb THEN 'synced' ELSE 'pending' END,
              last_success_at = now(), error = NULL, attempts = 0,
              next_attempt_at = CASE WHEN desired_hash = $3 AND ${restantes} = '[]'::jsonb THEN NULL ELSE now() END,
              device_list = coalesce($4::jsonb, device_list), device_list_at = CASE WHEN $4::jsonb IS NULL THEN device_list_at ELSE now() END,
              unknown_on_device = $5::jsonb, pending_removals = ${restantes}, last_gateway_operation = $6, updated_at = now()
        WHERE device_id = $1`,
      [deviceId, JSON.stringify(aplicados), h, enEquipo ? JSON.stringify(enEquipo) : null, JSON.stringify(desconocidos), operacion, pedidos]
    );
    await registrarComunicacion(deviceId, true, null);
    await resolverIncidencias(deviceId, ["sync_failed", "sync_manual_review"]);
    return "synced";
  }
  const intentos = Number(s.attempts) + 1;
  const aRevision = revisar || intentos >= MAX_INTENTOS;
  const espera = Math.min(ESPERA_MAX_MIN, 2 ** Math.min(intentos, 6));
  await pool.query(
    `UPDATE self_storage_device_syncs
        SET status = $5, attempts = $2, next_attempt_at = CASE WHEN $5 = 'manual_review' THEN NULL ELSE now() + make_interval(mins => $3) END,
            error = $4, pending_removals = $6::jsonb,
            device_list = coalesce($7::jsonb, device_list), device_list_at = CASE WHEN $7::jsonb IS NULL THEN device_list_at ELSE now() END,
            last_gateway_operation = coalesce($8, last_gateway_operation), updated_at = now()
      WHERE device_id = $1`,
    [deviceId, intentos, espera, detalle.slice(0, 500), aRevision ? "manual_review" : "failed", JSON.stringify(quitar), enEquipo ? JSON.stringify(enEquipo) : null, operacion]
  );
  if (/^(OFFLINE|TIMEOUT)/.test(detalle)) await registrarComunicacion(deviceId, false, detalle);
  await anotarIncidencia({
    deviceId,
    kind: aRevision ? "sync_manual_review" : "sync_failed",
    severity: aRevision ? "high" : "medium",
    detail: detalle,
    code: /^([A-Z_]{3,40}):/.exec(detalle)?.[1] ?? null,
    correlationId: operacion,
  });
  return aRevision ? "manual_review" : "failed";
}

/** Una persona da por revisado un dispositivo en revisión manual: vuelve a la cola. */
export async function reintentarSync(deviceId: string): Promise<void> {
  await pool.query(
    `UPDATE self_storage_device_syncs SET status = 'pending', attempts = 0, next_attempt_at = now(), updated_at = now()
      WHERE device_id = $1 AND status IN ('manual_review','failed')`,
    [deviceId]
  );
}

/**
 * Último contacto con el dispositivo: online/offline y último error. Devuelve el estado que tenía antes.
 *
 * `last_error` es HISTÓRICO: no se borra al recuperarse (el panel lo enseña
 * como «último error, resuelto» si `last_seen_at` es posterior). Lo ACTUAL es
 * `status` y la incidencia abierta, que se resuelve aquí al volver (INC-04).
 */
export async function registrarComunicacion(
  deviceId: string,
  ok: boolean,
  error: string | null,
  firmware?: string | null,
  latenciaMs?: number | null,
  diagnostico?: Diagnostico | null
): Promise<string | null> {
  const latencia = ok && typeof latenciaMs === "number" && Number.isFinite(latenciaMs) ? Math.min(Math.max(Math.round(latenciaMs), 0), 600_000) : null;
  const { rows } = await pool.query(
    ok
      ? `UPDATE self_storage_devices v SET status = 'online', last_seen_at = now(), firmware = coalesce($2, v.firmware),
                last_latency_ms = coalesce($3, v.last_latency_ms)
           FROM (SELECT id, status AS antes FROM self_storage_devices WHERE id = $1) a WHERE v.id = a.id RETURNING a.antes, v.stage`
      : `UPDATE self_storage_devices v SET status = 'offline', last_error = $2, last_error_at = now()
           FROM (SELECT id, status AS antes FROM self_storage_devices WHERE id = $1) a WHERE v.id = a.id RETURNING a.antes, v.stage`,
    ok ? [deviceId, firmware ?? null, latencia] : [deviceId, (error ?? "sin respuesta").slice(0, 500)]
  );
  if (rows[0]) {
    if (ok) await resolverIncidencias(deviceId, ["device_offline"]);
    else {
      const texto = (error ?? "sin respuesta").slice(0, 500);
      await anotarIncidencia({
        deviceId,
        kind: "device_offline",
        severity: rows[0].stage === "production" ? "high" : "low",
        detail: texto,
        code: diagnostico?.codigo ?? (/^([A-Z_]{3,30}):/.exec(texto)?.[1] ?? null),
        diagnosis: diagnostico ?? null,
      });
    }
  }
  return rows[0]?.antes ?? null;
}

/**
 * Trabajo programado `accesos`: latido de cada dispositivo (con aviso al
 * personal cuando uno se desconecta), recálculo de las listas (los accesos
 * temporales y los horarios cambian con la hora) y aplicación de lo
 * pendiente o fallido cuyo reintento ya toca.
 */
export async function trabajoAccesos(): Promise<{ dispositivos: number; aplicados: number; fallidos: number; desconectados: number; interrumpidas: number }> {
  // Órdenes de apertura que un reinicio dejó «pendientes»: se cierran como interrumpidas (nunca se reenvían).
  const { recuperarInterrumpidas } = await import("./apertura.ts");
  const interrumpidas = await recuperarInterrumpidas();
  const { rows } = await pool.query(
    `SELECT v.id, v.empresa_id, v.name AS device_name, v.id AS device_id, v.manufacturer, v.model, v.connection_type, v.endpoint, v.gateway_key,
            v.credentials_secret_name, v.driver_options, v.simulation, v.stage, ce.name AS center_name
       FROM self_storage_devices v JOIN self_storage_centers ce ON ce.id = v.center_id WHERE v.enabled`
  );
  let aplicados = 0;
  let fallidos = 0;
  let desconectados = 0;
  for (const v of rows) {
    const d = dispositivoDeFila(v);
    const estado: EstadoDispositivo = await adapterDe(d).getStatus(d).catch(() => ({ online: false, latencyMs: 0, code: "ERROR" as const, message: "error" }));
    const antes = await registrarComunicacion(v.id, estado.online, estado.online ? null : `${estado.code ?? "OFFLINE"}: ${estado.message ?? ""}`, estado.firmware ?? null, estado.latencyMs, estado.diagnosis ?? null);
    if (!estado.online && antes === "online") {
      desconectados++;
      await avisarDesconexion(v.empresa_id, v.id, v.device_name, v.center_name, `${estado.code ?? "OFFLINE"}: ${estado.message ?? ""}`);
    }
    await enTx((c) => recalcularDeseado(c, v.empresa_id, v.id));
    // En LABORATORIO la cola automática no escribe en el router: sólo el personal, a mano.
    if (v.stage !== "production") continue;
    const r = await aplicarSync(v.id);
    if (r === "synced") aplicados++;
    if (r === "failed" || r === "manual_review") fallidos++;
  }
  return { dispositivos: rows.length, aplicados, fallidos, desconectados, interrumpidas };
}

/**
 * El equipo no contesta (detectado fuera del latido, p. ej. al abrir): se
 * marca desconectado y, si estaba conectado, se avisa al personal igual que
 * desde el trabajo `accesos`.
 */
export async function marcarSinConexion(deviceId: string, error: string, diagnostico: Diagnostico | null = null): Promise<void> {
  const antes = await registrarComunicacion(deviceId, false, error, null, null, diagnostico);
  if (antes !== "online") return;
  const { rows } = await pool.query(
    `SELECT v.empresa_id, v.name, ce.name AS center_name FROM self_storage_devices v JOIN self_storage_centers ce ON ce.id = v.center_id WHERE v.id = $1`,
    [deviceId]
  );
  if (rows[0]) await avisarDesconexion(rows[0].empresa_id, deviceId, rows[0].name, rows[0].center_name, error);
}

async function avisarDesconexion(empresaId: string, deviceId: string, nombre: string, centro: string, motivo: string): Promise<void> {
  const { encolar } = await import("../notificaciones/service.ts");
  const { leerAjuste } = await import("../../shared/settings.ts");
  const emisor = await leerAjuste(pool, empresaId, null, "billing.issuer").catch(() => null);
  const hora = new Date().toISOString().slice(0, 13);
  await encolar(pool, {
    empresaId,
    plantilla: "staff.device_offline",
    dedupeKey: `${deviceId}:${hora}`,
    destinatario: emisor?.email ?? null,
    datos: { trastero: nombre, empresa: centro, motivo: motivo.slice(0, 200) },
  });
}
