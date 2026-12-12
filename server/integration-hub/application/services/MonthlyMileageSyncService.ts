/**
 * MonthlyMileageSyncService — cuántos kilómetros hizo cada vehículo cada mes.
 *
 * ── Qué hace ────────────────────────────────────────────────────────────────
 *
 * Por cada cuenta de telemática del cliente que sepa resumir viajes, y por
 * cada mes que toque, pregunta al proveedor la distancia de los vehículos
 * ENLAZADOS (por `integration_mappings`, nunca por matrícula) en lotes, y
 * guarda una fila por vehículo y mes. Idempotente: el mismo mes escrito dos
 * veces es una sola fila actualizada.
 *
 * ── Qué meses toca ──────────────────────────────────────────────────────────
 *
 *   · El mes en curso, siempre: está abierto y cambia cada día.
 *   · Un mes ya terminado, solo para los vehículos que NO lo tengan cerrado.
 *     «Cerrado» se marca cuando el resumen se pidió después de que el mes
 *     acabara (con margen), y a partir de ahí no se vuelve a pedir salvo que
 *     alguien lo fuerce a mano. Es lo que evita preguntar por agosto cada
 *     noche durante años.
 *   · Hacia atrás, `mesesHistorico` meses (12 por defecto) para que un
 *     vehículo recién enlazado importe su histórico solo, mes a mes.
 *
 * Cada mes es UNA ventana: Movertis pide rangos de un mes como mucho, y
 * enero-diciembre en una llamada no existe aquí ni por accidente.
 *
 * ── Qué pasa cuando algo falla ──────────────────────────────────────────────
 *
 * Un lote que falla no para la sincronización: se anota el error en cada
 * vehículo del lote (sin pisar el dato bueno que ya tuviera), se cuenta, y se
 * sigue con el siguiente. La excepción es un 401/403: con la credencial
 * rechazada, seguir pidiendo es quemar cupo para nada y acercarse al bloqueo
 * del token, así que esa cuenta se abandona entera y se dice por qué.
 *
 * El ritmo lo marca `LimitadorDeRitmo`, compartido por cuenta: el job de la
 * noche y una resincronización manual a la vez se reparten el mismo cupo.
 */

import type { OperationContext } from "../../domain/identifiers.ts";
import { IntegrationError } from "../../domain/errors.ts";
import { sabeResumirViajes, type TripSummary } from "../../domain/telematics.ts";
import {
  claveDeMes, limitesDelMes, mesAnterior, mesCerrado, mesDe, ZONA_HORARIA_POR_DEFECTO, type Mes,
} from "../../domain/meses.ts";
import {
  listMonthlyMileageAtrasados,
  mapFinalOdometersOfMonth,
  listVehicleMappings,
  listVehiclesWithClosedMonth,
  nextCorrelationId,
  upsertMonthlyMileage,
  upsertSyncState,
  type MappingRow,
} from "../../infrastructure/repositories.ts";
import { ErrorRitmo, limitadorDe, ritmoDeConfig } from "../../infrastructure/ritmo.ts";
import { resolveTelematicsConnectors } from "../../connectors/ConnectorRegistry.ts";
import { pedirPorPartes } from "../../domain/partesDelMes.ts";
import { elegirAtrasados, rangoAtrasados } from "../../domain/mesesAtrasados.ts";
import { kmPorOdometro } from "../../domain/kmPorOdometro.ts";

export const FUENTE = "summarytrips";
/** Mes cerrado pedido por partes porque el mes entero fallaba. Ver `partesDelMes.ts`. */
export const FUENTE_PARTES = "summarytrips_partes";
/** Igual, y con días que fallan solos rellenados con el odómetro de los vecinos. */
export const FUENTE_PARTES_ODOMETRO = "summarytrips_partes_odometro";
/** Mes pedido entero cuyos viajes se quedaban cortos: km del odómetro. Ver `kmPorOdometro.ts`. */
export const FUENTE_ODOMETRO = "summarytrips_odometro";
/**
 * Cuántas peticiones puede gastar UNA pasada en pedir meses por partes.
 * Se suma al trabajo normal y va por el mismo limitador: con 12 cada 5
 * minutos, 250 son unas dos horas, lo que cabe en la madrugada después de la
 * pasada normal. Lo que no quepa, la noche siguiente (el mes sigue sin cerrar).
 */
export const PETICIONES_POR_PARTES_POR_PASADA = 250;
/** Tope por unidad y mes: un día roto se aísla con unas diez. */
const PETICIONES_POR_PARTES_POR_UNIDAD = 16;
export const MESES_HISTORICO_POR_DEFECTO = 12;
const UNIDADES_POR_PETICION_POR_DEFECTO = 25;
const UNIDADES_POR_PETICION_MAXIMO = 100;
/**
 * Cortacircuito: tantos lotes SEGUIDOS rechazados por el proveedor y se
 * abandona la cuenta en esta pasada.
 *
 * Visto en producción: Movertis empezó a contestar «Core Error: 4» a todo, y
 * sin esto el job habría lanzado las cuatrocientas peticiones restantes una
 * tras otra, fallando todas. Eso no es insistir, es martillear a un proveedor
 * que ya ha dicho que no, y es la forma más rápida de que bloquee el token.
 * La pasada siguiente lo vuelve a intentar desde donde se quedó (los meses
 * cerrados ya no se piden).
 */
const LOTES_SEGUIDOS_FALLIDOS_MAXIMO = 5;

/*
 * Un lote rechazado se PARTE para aislar al vehículo que lo tumba.
 *
 * Visto en producción (octubre y noviembre de 2026, Autocares Plana): Movertis
 * contesta «Cannot read properties of undefined (reading 'toString')» a todo
 * el lote cuando UNA de sus unidades le sienta mal. Con 25 por petición, siete
 * de cada nueve lotes caían enteros, el cortacircuito saltaba y el mes anterior
 * se quedaba sin cerrar para cientos de vehículos que no tenían nada.
 *
 * Así que un rechazo (no un 503 ni una credencial) se parte en dos mitades y
 * se vuelve a pedir cada una, y la que falle se vuelve a partir, hasta dejar
 * solo al culpable con su error. Si las DOS mitades fallan enteras no es una
 * unidad rara: es el proveedor diciendo que no a todo, y no se sigue partiendo
 * (eso sería martillear con más peticiones). Con un culpable en 25 son unas
 * diez peticiones más, todas por el limitador.
 */

/** Prefijo de la entrada en `integration_sync_state`; la cuenta va detrás. */
export const ENTIDAD_SYNC = "vehicle_monthly_mileage";
export const entidadSyncDe = (connectorKey: string, accountKey: string) =>
  `${ENTIDAD_SYNC}:${connectorKey}:${accountKey}`;

export interface OpcionesSyncMensual {
  tenantId: string;
  /** Acotar a un conector / cuenta. Sin ellos, todas las de telemática. */
  connectorKey?: string;
  accountKey?: string;
  /**
   * Meses concretos (resincronización manual). Sin esto, el criterio normal:
   * mes en curso + anterior + histórico que falte.
   */
  meses?: Mes[];
  /** Solo estos vehículos de TyreControl (prueba controlada). */
  mobilinkIds?: string[];
  /** Cuántos meses hacia atrás importar si faltan. */
  mesesHistorico?: number;
  /** Volver a pedir también los meses cerrados. Solo tiene sentido a mano. */
  forzar?: boolean;
  /**
   * Cuánto se puede esperar por el cupo del proveedor antes de rendirse.
   *
   * Lo pone quien tiene a alguien delante: una pantalla no puede quedarse
   * colgada cinco minutos esperando turno. El job no lo pone, porque él sí
   * puede esperar.
   */
  esperaMaximaMs?: number;
  /** Para pruebas. */
  ahora?: Date;
  /** Peticiones para pedir por partes los meses cerrados que fallan enteros. 0 = no. */
  presupuestoPartes?: number;
  /**
   * No guardar el informe de la pasada en `integration_sync_state`. Lo usan
   * los reintentos de meses atrasados: son pasadas de unos pocos vehículos y
   * taparían en el panel el informe de la pasada de la noche.
   */
  sinAuditoria?: boolean;
}

export interface ResumenCuentaMensual {
  connectorKey: string;
  accountKey: string;
  nombre: string | null;
  zonaHoraria: string;
  unidadesPorPeticion: number;
  /** El ritmo que se ha usado, para poder verlo sin abrir la config. */
  ritmo: { maximo: number; ventanaMs: number };
  inicioMs: number;
  finMs: number;
  meses: string[];
  vehiculosEnlazados: number;
  vehiculosProcesados: number;
  vehiculosConKm: number;
  vehiculosSinDatos: number;
  lotes: number;
  peticiones: number;
  errores: number;
  /** Los primeros mensajes de error, para leerlos sin abrir la base. */
  muestraErrores: string[];
  kmTotales: number;
  /** Si la cuenta se abandonó (credencial rechazada, sin capacidad…). */
  abandonada?: string;
  /** Se abandonó por no tener turno con el proveedor, sin llegar a preguntar. */
  sinCupo?: boolean;
  /** Meses cerrados que fallaban enteros y se han pedido por partes. */
  porPartes?: { intentados: number; cerrados: number; peticiones: number; conOdometro: number };
}

export interface ResumenSyncMensual {
  correlationId: string;
  cuentas: ResumenCuentaMensual[];
}

/** Lo que devuelve el proveedor para un vehículo, o por qué no. */
type Resultado =
  | { tipo: "ok"; resumen: TripSummary; fuente?: string }
  | { tipo: "vacio" }
  | { tipo: "error"; mensaje: string; divisible?: boolean };

export async function syncMonthlyMileage(op: OpcionesSyncMensual): Promise<ResumenSyncMensual> {
  const ctx: OperationContext = { tenantId: op.tenantId, correlationId: await nextCorrelationId() };
  const ahora = op.ahora ?? new Date();

  let cuentas = await resolveTelematicsConnectors(op.tenantId);
  if (op.connectorKey) cuentas = cuentas.filter((c) => c.key === op.connectorKey);
  if (op.accountKey) cuentas = cuentas.filter((c) => c.accountKey === op.accountKey);

  const resultados: ResumenCuentaMensual[] = [];
  // Cuentas en serie: cada una ya va al ritmo de su limitador, y dos a la vez
  // solo duplican la carga en nuestra base, que es la que escribe 751 filas.
  for (const cuenta of cuentas) {
    resultados.push(await sincronizarCuenta(ctx, cuenta, op, ahora));
  }
  return { correlationId: ctx.correlationId, cuentas: resultados };
}

async function sincronizarCuenta(
  ctx: OperationContext,
  cuenta: Awaited<ReturnType<typeof resolveTelematicsConnectors>>[number],
  op: OpcionesSyncMensual,
  ahora: Date,
): Promise<ResumenCuentaMensual> {
  const inicioMs = Date.now();
  const zona = String(cuenta.config.zonaHoraria ?? ZONA_HORARIA_POR_DEFECTO);
  const lote = tamanoDeLote(cuenta.config.unidadesPorPeticion);
  const ritmo = ritmoDeConfig(cuenta.config);

  const r: ResumenCuentaMensual = {
    connectorKey: cuenta.key,
    accountKey: cuenta.accountKey,
    nombre: cuenta.nombre,
    zonaHoraria: zona,
    unidadesPorPeticion: lote,
    ritmo,
    inicioMs,
    finMs: inicioMs,
    meses: [],
    vehiculosEnlazados: 0,
    vehiculosProcesados: 0,
    vehiculosConKm: 0,
    vehiculosSinDatos: 0,
    lotes: 0,
    peticiones: 0,
    errores: 0,
    muestraErrores: [],
    kmTotales: 0,
  };

  const anotarError = (mensaje: string) => {
    r.errores += 1;
    if (r.muestraErrores.length < 5) r.muestraErrores.push(mensaje);
  };

  try {
    const conector = cuenta.connector;
    if (!sabeResumirViajes(conector)) {
      r.abandonada = `${cuenta.key} no sabe resumir distancias (sin capacidad trip-summary)`;
      return r;
    }

    // Enlaces activos: el mapeo vehículo ↔ unidad es la única llave.
    let enlaces = (await listVehicleMappings({
      tenantId: op.tenantId, system: cuenta.key, accountKey: cuenta.accountKey,
    })).filter((e) => e.active !== false);
    if (op.mobilinkIds?.length) {
      const pedidos = new Set(op.mobilinkIds);
      enlaces = enlaces.filter((e) => pedidos.has(e.mobilink_id));
    }
    r.vehiculosEnlazados = enlaces.length;
    if (enlaces.length === 0) return r;

    // El histórico también sale de la config si no lo pide quien llama: con un
    // ritmo muy bajo, trece meses de flota entera son días de peticiones, y
    // poder decir «de momento solo el mes en curso» es media prueba.
    const historico = op.mesesHistorico ?? numeroDeConfig(cuenta.config.mesesHistorico);
    const meses = op.meses?.length ? op.meses : mesesQueTocan(ahora, zona, historico);
    r.meses = meses.map(claveDeMes);

    const limitador = limitadorDe(`${op.tenantId}/${cuenta.key}/${cuenta.accountKey}`, ritmo);
    const procesados = new Set<string>();
    const conKm = new Set<string>();
    const sinDatos = new Set<string>();
    let lotesSeguidosFallidos = 0;
    // Meses CERRADOS que el proveedor rechaza aunque la unidad se pida sola:
    // se intentan por partes al final de la pasada. Ver `partesDelMes.ts`.
    const porPartes: Array<{ enlace: MappingRow; mes: Mes; limites: { desde: Date; hasta: Date } }> = [];

    meses: for (const mes of meses) {
      const limites = limitesDelMes(mes, zona);
      const cerrado = mesCerrado(mes, zona, ahora);

      // Un mes terminado no se vuelve a pedir a quien ya lo tiene cerrado.
      let pendientes = enlaces;
      if (cerrado && !op.forzar) {
        const yaCerrados = await listVehiclesWithClosedMonth({
          tenantId: op.tenantId, system: cuenta.key, accountKey: cuenta.accountKey,
          year: mes.year, month: mes.month,
        });
        pendientes = enlaces.filter((e) => !yaCerrados.has(e.mobilink_id));
      }
      if (pendientes.length === 0) continue;

      // Dónde acabó cada vehículo el mes anterior: para fiarse del odómetro
      // cuando los viajes se quedan cortos. Ver `kmPorOdometro.ts`.
      const anterior = mesAnterior(mes);
      const finesAnterior = await mapFinalOdometersOfMonth({
        tenantId: op.tenantId, system: cuenta.key, accountKey: cuenta.accountKey,
        year: anterior.year, month: anterior.month,
      });
      const diasMes = new Date(Date.UTC(mes.year, mes.month, 0)).getUTCDate();

      for (let i = 0; i < pendientes.length; i += lote) {
        const tanda = pendientes.slice(i, i + lote);
        r.lotes += 1;

        try {
          await limitador.turno(op.esperaMaximaMs);
        } catch (e) {
          if (!(e instanceof ErrorRitmo)) throw e;
          // Nada que guardar: al proveedor no se le ha llegado a preguntar, y
          // escribir un error en las filas diría que Movertis falló cuando lo
          // que pasa es que aquí se ha decidido no molestarlo todavía.
          r.abandonada =
            `Cupo agotado con el proveedor: quedan ${Math.ceil(e.esperaMs / 1000)} s para el siguiente turno. ` +
            `Lo terminará la sincronización de fondo.`;
          r.sinCupo = true;
          r.vehiculosProcesados = procesados.size;
          r.vehiculosConKm = conKm.size;
          r.vehiculosSinDatos = [...sinDatos].filter((id) => !conKm.has(id)).length;
          await cerrarAuditoria(op, cuenta, r, r.errores > 0 ? "error" : "partial");
          return r;
        }
        r.peticiones += 1;
        const primera = await pedirLote(ctx, conector, tanda, limites);
        const porVehiculo = await partirSiHaceFalta(tanda, primera, async (parte) => {
          await limitador.turno(op.esperaMaximaMs);
          r.peticiones += 1;
          return pedirLote(ctx, conector, parte, limites);
        });

        // Un lote entero en error es una respuesta del proveedor, no un
        // vehículo raro: se cuentan seguidos y, pasado el tope, se para.
        const loteFallido = tanda.length > 0 && tanda.every((e) => porVehiculo.get(e.mobilink_id)?.tipo === "error");
        lotesSeguidosFallidos = loteFallido ? lotesSeguidosFallidos + 1 : 0;

        // ¿Estaba el proveedor contestando de verdad en esta petición?
        //
        // Importa para poder DAR POR CERRADO un mes sin datos. Un mes pasado
        // en el que un vehículo no se movió es un cero legítimo y no hay que
        // volver a preguntarlo nunca. Pero una respuesta vacía para los veinte
        // del lote se parece demasiado a un mal momento del proveedor, y
        // cerrar eso dejaría el mes en blanco para siempre sin que nadie lo
        // reintente. Si al menos uno trajo kilómetros, el vacío de los demás
        // es suyo; si no trajo ninguno, no se cierra nada y mañana se repite.
        const proveedorContesto = tanda.some((e) => porVehiculo.get(e.mobilink_id)?.tipo === "ok");

        for (const enlace of tanda) {
          let res: Resultado = porVehiculo.get(enlace.mobilink_id) ?? { tipo: "vacio" as const };
          procesados.add(enlace.mobilink_id);
          if (res.tipo === "ok") {
            const km = kmPorOdometro({
              km: res.resumen.distanceKm, odometroInicial: res.resumen.initialOdometerKm,
              odometroFinal: res.resumen.finalOdometerKm, dias: diasMes,
              finMesAnterior: finesAnterior.get(enlace.mobilink_id),
            });
            if (km != null) res = { tipo: "ok", fuente: FUENTE_ODOMETRO, resumen: { ...res.resumen, distanceKm: km } };
          }

          if (res.tipo === "error") {
            anotarError(`${claveDeMes(mes)} ${enlace.external_code}: ${res.mensaje}`);
            if (cerrado && res.divisible) porPartes.push({ enlace, mes, limites });
            // Con la credencial rechazada, cada petición más es cupo quemado.
            if (res.mensaje.startsWith("AUTH:")) {
              await guardarFila(op.tenantId, cuenta, enlace, mes, limites, zona, res, cerrado);
              r.abandonada = res.mensaje;
              await cerrarAuditoria(op, cuenta, r, "error");
              return r;
            }
          } else if (res.tipo === "ok") {
            conKm.add(enlace.mobilink_id);
            r.kmTotales += res.resumen.distanceKm;
          } else {
            sinDatos.add(enlace.mobilink_id);
          }
          await guardarFila(
            op.tenantId, cuenta, enlace, mes, limites, zona, res,
            // Un «sin datos» solo se cierra si el proveedor estaba contestando.
            cerrado && (res.tipo === "ok" || proveedorContesto),
          );
        }

        if (lotesSeguidosFallidos >= LOTES_SEGUIDOS_FALLIDOS_MAXIMO) {
          const ultimo = porVehiculo.get(tanda[0].mobilink_id);
          r.abandonada =
            `${LOTES_SEGUIDOS_FALLIDOS_MAXIMO} lotes seguidos rechazados por el proveedor; se deja para la ` +
            `siguiente pasada. Último error: ${ultimo?.tipo === "error" ? ultimo.mensaje : "?"}`;
          // No se devuelve aún: los meses cerrados que ya han fallado se
          // intentan por partes. Si los lotes caen porque juntan unidades con
          // un día roto (octubre de 2026: 150 así, cinco lotes seguidos
          // enteros), abandonar aquí impedía cerrarlos NUNCA. Si es el
          // proveedor diciendo que no a todo, la primera unidad por partes no
          // saca ni una parte buena y se para (ver abajo).
          break meses;
        }
      }
    }

    // Por partes, con lo que quede de presupuesto. También tras abandonar por
    // lotes rechazados: con el proveedor diciendo que no a todo, la primera
    // unidad no saca ni una parte buena y el bucle se corta solo.
    let presupuesto = op.presupuestoPartes ?? PETICIONES_POR_PARTES_POR_PASADA;
    if (porPartes.length && presupuesto > 0) {
      r.porPartes = { intentados: 0, cerrados: 0, peticiones: 0, conOdometro: 0 };
      for (const { enlace, mes, limites } of porPartes) {
        if (presupuesto < 4) break;
        r.porPartes.intentados += 1;
        const m = await pedirPorPartes(mes, zona, async (desde, hasta) => {
          try {
            await limitador.turno(op.esperaMaximaMs);
          } catch (e) {
            if (e instanceof ErrorRitmo) return null;
            throw e;
          }
          r.peticiones += 1;
          const [s] = await conector.getTripSummary(ctx, [enlace.external_code], { from: desde, to: hasta });
          if (!s) return "vacio";
          return { km: s.distanceKm, odometroInicial: s.initialOdometerKm ?? null, odometroFinal: s.finalOdometerKm ?? null, viajes: s.trips ?? null };
        }, { primeraFallida: true, maxPeticiones: Math.min(PETICIONES_POR_PARTES_POR_UNIDAD, presupuesto) });
        presupuesto -= m.peticiones;
        r.porPartes.peticiones += m.peticiones;
        // Ni una parte buena: no es un día roto, es el proveedor diciendo que
        // no a todo. Se deja el resto para otra pasada en vez de gastar cupo.
        if (!m.partes.some((p) => p.resultado.tipo === "ok")) break;
        if (m.km == null) {
          // Sigue en error: otra noche, o a mano. Se apunta el porqué y, de
          // paso, la hora: los reintentos de meses atrasados van del intento
          // más viejo al más nuevo, y un mes que no se tocara al fallar se
          // quedaría siempre el primero de la cola (ver mesesAtrasados.ts).
          await guardarFila(op.tenantId, cuenta, enlace, mes, limites, zona, {
            tipo: "error", mensaje: `Por partes: ${m.motivo ?? "no se ha podido completar el mes"}`,
          }, false);
          continue;
        }
        r.porPartes.cerrados += 1;
        if (m.kmPorOdometro > 0) r.porPartes.conOdometro += 1;
        conKm.add(enlace.mobilink_id);
        r.kmTotales += m.km;
        await guardarFila(op.tenantId, cuenta, enlace, mes, limites, zona, {
          tipo: "ok",
          fuente: m.kmPorOdometro > 0 ? FUENTE_PARTES_ODOMETRO : FUENTE_PARTES,
          resumen: {
            provider: cuenta.key, accountKey: cuenta.accountKey, providerVehicleId: enlace.external_code,
            window: { from: limites.desde, to: limites.hasta },
            distanceKm: m.km, initialOdometerKm: m.odometroInicial ?? undefined,
            finalOdometerKm: m.odometroFinal ?? undefined, trips: m.viajes,
          } as TripSummary,
        }, true);
      }
    }

    r.vehiculosProcesados = procesados.size;
    r.vehiculosConKm = conKm.size;
    r.vehiculosSinDatos = [...sinDatos].filter((id) => !conKm.has(id)).length;
    await cerrarAuditoria(op, cuenta, r, r.abandonada ? "error" : r.errores > 0 ? "partial" : "ok");
    return r;
  } catch (e: any) {
    anotarError(String(e?.message ?? e));
    r.abandonada = String(e?.message ?? e);
    await cerrarAuditoria(op, cuenta, r, "error");
    return r;
  }
}

/** Peticiones por partes, en total, para los meses atrasados de una noche. */
export const PETICIONES_POR_PARTES_ATRASADOS = 64;

export interface ResumenAtrasados {
  /** Vehículos-mes pendientes en el rango (antes de elegir). */
  pendientes: number;
  intentados: number;
  conKm: number;
  peticiones: number;
  /** Si se ha parado antes de acabar, por qué. */
  parada?: string;
}

/**
 * Reintenta, a gotas, los meses atrasados que siguen sin cerrar (más viejos
 * que el anterior, que ya lo pide la pasada normal). Pocos por noche, del
 * intento más viejo al más nuevo. Ver `domain/mesesAtrasados.ts`.
 */
export async function reintentarMesesAtrasados(
  tenantId: string, ahora = new Date(), max?: number,
): Promise<ResumenAtrasados> {
  const r: ResumenAtrasados = { pendientes: 0, intentados: 0, conKm: 0, peticiones: 0 };
  const { desde, hasta } = rangoAtrasados(mesDe(ahora, ZONA_HORARIA_POR_DEFECTO));
  const filas = await listMonthlyMileageAtrasados({ tenantId, desde, hasta });
  r.pendientes = filas.length;
  let presupuesto = PETICIONES_POR_PARTES_ATRASADOS;
  for (const g of elegirAtrasados(filas, max)) {
    const res = await syncMonthlyMileage({
      tenantId, ahora, connectorKey: g.connectorKey, accountKey: g.accountKey,
      meses: [g.mes], mobilinkIds: g.mobilinkIds, presupuestoPartes: presupuesto, sinAuditoria: true,
    });
    const c = res.cuentas[0];
    r.intentados += g.mobilinkIds.length;
    r.conKm += c?.vehiculosConKm ?? 0;
    r.peticiones += c?.peticiones ?? 0;
    presupuesto = Math.max(0, presupuesto - (c?.porPartes?.peticiones ?? 0));
    // Sin cupo, credencial rechazada o el proveedor diciendo que no a todo:
    // lo que quede, otra noche.
    if (!c || c.abandonada) {
      r.parada = c?.abandonada ?? "sin cuenta de telemática";
      break;
    }
  }
  return r;
}

/**
 * Los meses que toca sincronizar hoy: el en curso, el anterior y el histórico
 * hacia atrás. En ese orden: lo que se mira primero se actualiza primero.
 */
export function mesesQueTocan(ahora: Date, zona: string, mesesHistorico = MESES_HISTORICO_POR_DEFECTO): Mes[] {
  const actual = mesDe(ahora, zona);
  const lista: Mes[] = [actual];
  let m = actual;
  const total = Math.max(0, Math.min(120, Math.floor(mesesHistorico)));
  for (let i = 0; i < total; i++) {
    m = mesAnterior(m);
    lista.push(m);
  }
  // CERRAR el anterior va antes que actualizar el en curso: si la pasada se
  // queda a medias, que lo que falte sea lo que mañana se vuelve a pedir de
  // todos modos, no el cierre del mes. Antes solo los primeros 7 días; el 27
  // de noviembre la pasada seguía abandonándose en noviembre sin llegar a los
  // 101 de octubre que quedaban por cerrar. Con el anterior ya cerrado no
  // cuesta nada: los cerrados no se vuelven a pedir.
  if (total > 0) [lista[0], lista[1]] = [lista[1], lista[0]];
  return lista;
}

/** Un entero de la config, o `undefined` si no lo hay. */
function numeroDeConfig(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}

function tamanoDeLote(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1) return UNIDADES_POR_PETICION_POR_DEFECTO;
  return Math.min(UNIDADES_POR_PETICION_MAXIMO, Math.floor(n));
}

/** ¿Todo el lote en error? */
const todoError = (tanda: MappingRow[], res: Map<string, Resultado>) =>
  tanda.length > 0 && tanda.every((e) => res.get(e.mobilink_id)?.tipo === "error");

/**
 * Si el lote entero vino rechazado, lo parte en mitades hasta aislar a quien
 * lo tumba (ver la cabecera). `pedir` pasa por el limitador y cuenta la
 * petición. Si el limitador no da turno a tiempo, se deja de partir y lo que
 * falte queda con el error del lote: se reintentará en la siguiente pasada.
 * Exportada para probarla sin proveedor.
 */
export async function partirSiHaceFalta(
  tanda: MappingRow[],
  res: Map<string, Resultado>,
  pedir: (parte: MappingRow[]) => Promise<Map<string, Resultado>>,
): Promise<Map<string, Resultado>> {
  if (tanda.length < 2 || !todoError(tanda, res)) return res;
  const primero = res.get(tanda[0].mobilink_id);
  if (primero?.tipo !== "error" || !primero.divisible) return res;

  const mitad = Math.ceil(tanda.length / 2);
  const a = tanda.slice(0, mitad);
  const b = tanda.slice(mitad);
  // Sin turno a tiempo se deja de partir: lo que no se ha podido volver a
  // pedir se queda con el error del lote.
  const pedirSinTurno = async (parte: MappingRow[]) => {
    try { return await pedir(parte); } catch (e) { if (e instanceof ErrorRitmo) return null; throw e; }
  };
  const ra = await pedirSinTurno(a);
  if (!ra) return res;
  const rb = await pedirSinTurno(b);
  if (!rb) return new Map([...res, ...ra]);
  // Las dos mitades rechazadas enteras: es el proveedor, no una unidad.
  if (todoError(a, ra) && todoError(b, rb)) return new Map([...ra, ...rb]);
  const [fa, fb] = [await partirSiHaceFalta(a, ra, pedir), await partirSiHaceFalta(b, rb, pedir)];
  return new Map([...fa, ...fb]);
}

/** Una petición al proveedor por un lote, con el resultado repartido por vehículo. */
async function pedirLote(
  ctx: OperationContext,
  conector: { getTripSummary: (c: OperationContext, ids: string[], w: { from: Date; to: Date }) => Promise<TripSummary[]> },
  tanda: MappingRow[],
  limites: { desde: Date; hasta: Date },
): Promise<Map<string, Resultado>> {
  const salida = new Map<string, Resultado>();
  try {
    const resumenes = await conector.getTripSummary(
      ctx,
      tanda.map((e) => e.external_code),
      { from: limites.desde, to: limites.hasta },
    );
    const porUnidad = new Map(resumenes.map((s) => [String(s.providerVehicleId), s]));
    for (const e of tanda) {
      const s = porUnidad.get(String(e.external_code));
      salida.set(e.mobilink_id, s ? { tipo: "ok", resumen: s } : { tipo: "vacio" });
    }
  } catch (e) {
    const err = e as IntegrationError;
    const mensaje = err instanceof IntegrationError && err.kind === "AUTH"
      ? `AUTH: ${err.message}`
      : String(err?.message ?? e);
    // Solo un rechazo de la petición se puede aislar partiendo el lote; un
    // fallo pasajero (503, red) o de credencial no lo arregla partir.
    const divisible = err instanceof IntegrationError && err.kind === "PERMANENT";
    for (const en of tanda) salida.set(en.mobilink_id, { tipo: "error", mensaje, divisible });
  }
  return salida;
}

async function guardarFila(
  tenantId: string,
  cuenta: { key: string; accountKey: string },
  enlace: MappingRow,
  mes: Mes,
  limites: { desde: Date; hasta: Date },
  zona: string,
  res: Resultado,
  cerrado: boolean,
): Promise<void> {
  const base = {
    tenantId, system: cuenta.key, accountKey: cuenta.accountKey,
    mobilinkId: enlace.mobilink_id, externalCode: enlace.external_code,
    year: mes.year, month: mes.month,
    periodStartMs: limites.desde.getTime(), periodEndMs: limites.hasta.getTime(),
    timezone: zona, source: res.tipo === "ok" && res.fuente ? res.fuente : FUENTE,
  };
  if (res.tipo === "ok") {
    await upsertMonthlyMileage({
      ...base,
      distanceKm: redondear(res.resumen.distanceKm),
      initialOdometerKm: res.resumen.initialOdometerKm != null ? redondear(res.resumen.initialOdometerKm) : null,
      finalOdometerKm: res.resumen.finalOdometerKm != null ? redondear(res.resumen.finalOdometerKm) : null,
      trips: res.resumen.trips ?? null,
      syncStatus: "ok", closed: cerrado, lastError: null,
    });
  } else if (res.tipo === "vacio") {
    // Sin datos NO es cero: puede ser un equipo apagado. Se deja en blanco y
    // se marca; la ficha lo enseña como «sin datos», no como «0 km».
    await upsertMonthlyMileage({
      ...base, distanceKm: null, syncStatus: "empty", closed: cerrado, lastError: null,
    });
  } else {
    // El error no pisa lo que hubiera: lo resuelve el UPSERT.
    await upsertMonthlyMileage({
      ...base, distanceKm: null, syncStatus: "error", closed: false, lastError: res.mensaje.slice(0, 500),
    });
  }
}

/** Auditoría en `integration_sync_state`, una entrada por cuenta. Sin tokens. */
async function cerrarAuditoria(
  op: Pick<OpcionesSyncMensual, "tenantId" | "sinAuditoria">,
  cuenta: { key: string; accountKey: string },
  r: ResumenCuentaMensual,
  status: "ok" | "partial" | "error",
): Promise<void> {
  r.finMs = Date.now();

  // Una pasada que no llegó a preguntar NADA no tiene nada que informar, y
  // guardarla borraría el informe de la que sí hizo algo. Pasó en la primera
  // prueba de Autocares Plana: dos clics seguidos, y el segundo —sin turno—
  // dejó la tarjeta en ceros tapando los veinte vehículos del primero.
  if (r.sinCupo && r.peticiones === 0) return;
  // Las pasadas pequeñas de los meses atrasados no tapan el informe de la grande.
  if (op.sinAuditoria) return;
  const tenantId = op.tenantId;

  try {
    await upsertSyncState({
      tenantId,
      entity: entidadSyncDe(cuenta.key, cuenta.accountKey),
      lastSyncMs: r.inicioMs,
      status,
      detail: JSON.stringify({
        inicioMs: r.inicioMs, finMs: r.finMs, meses: r.meses,
        vehiculosEnlazados: r.vehiculosEnlazados, vehiculosProcesados: r.vehiculosProcesados,
        vehiculosConKm: r.vehiculosConKm, vehiculosSinDatos: r.vehiculosSinDatos,
        lotes: r.lotes, peticiones: r.peticiones, errores: r.errores, ritmo: r.ritmo,
        muestraErrores: r.muestraErrores, kmTotales: redondear(r.kmTotales),
        unidadesPorPeticion: r.unidadesPorPeticion, zonaHoraria: r.zonaHoraria,
        abandonada: r.abandonada ?? null,
        porPartes: r.porPartes ?? null,
      }),
    });
  } catch (e: any) {
    // La auditoría no puede tumbar la sincronización que audita.
    console.warn("[km-mensual] no se pudo guardar la auditoría:", e?.message ?? e);
  }
}

function redondear(km: number): number {
  return Math.round(km * 1000) / 1000;
}
