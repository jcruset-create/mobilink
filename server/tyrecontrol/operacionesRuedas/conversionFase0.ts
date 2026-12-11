/**
 * Fase 2 · Unidad 1 — D7: convertir la «marca» de Fase 0 (columnas `tc*` de
 * `roadside_assistances`, ver `../schema.ts`) en operaciones BORRADOR.
 *
 * Reglas (decisiones D2, D3 y D5 del 10/12/2026):
 *   · No se cancela nada en masa. Las marcas pendientes —también las que
 *     están en la cola sin enviar— se convierten en BORRADOR. Su fila antigua
 *     de la cola (`integration_operations`, formato sin rol) se NEUTRALIZA en
 *     la misma transacción para que NUNCA salga sola al encender las
 *     escrituras: pasa a CANCELLED con el código `tc_fase0_a_borrador`, con su
 *     línea en `integration_operation_logs` y en `app_auditoria`. No se borra
 *     nada: la fila y su historia se quedan.
 *   · Lo que ya salió hacia TC (o puede haber salido) no se toca y se informa:
 *     sincronizada (`tcOperacionTcId`, cola COMPLETED o `tcSyncEstado`
 *     SINCRONIZADA), en curso (cola PROCESSING) o con resultado incierto (cola
 *     MANUAL_REVIEW o `tcSyncEstado` REVISION).
 *   · La rueda se comprueba contra el plano REAL del vehículo (código exacto,
 *     neumático montado) y el testigo se lee de TC, como al crear. Si no pasa,
 *     no se crea nada; la fila de la cola, si la había, también se neutraliza
 *     (y se informa) para que no salga sola.
 *   · D3: el destino original se conserva siempre (copia literal en `fase0`);
 *     `almacen` → almacén del cliente SIN confirmar; `reparacion` → pendiente;
 *     `descartado` → reciclaje o desecho PROPUESTO, con `destino_por_confirmar`
 *     que bloquea el envío a validar hasta que una persona lo confirme.
 *   · No se modifica `roadside_assistances` y no se escribe en TyreControl.
 *   · Idempotente: el `client_op_id` sale de la asistencia y la fila es única
 *     por él. Ejecutarla dos veces no crea nada nuevo.
 *   · D5: solo la ejecuta un usuario identificado con permiso (lo decide el
 *     router) y solo sobre las asistencias y empresas de TC a las que tiene
 *     acceso (`acceso`); el resto se omite como `sin_acceso`, sin más datos.
 *   · Por defecto SIMULA (dice qué haría); `ejecutar: true` para hacerlo.
 */

import type { PoolClient } from "pg";

import db from "../../db.ts";
import { auditar, type FilaVinculo } from "../vinculoEmpresa.ts";
import {
  choqueEnRueda, clientOpIdFase0, columnasDeDatos, convertirMarca, correlacionesAntiguas, correlacionOperacionAssist, esUuid,
  type MarcaFase0, type TipoOperacion,
} from "./dominio.ts";
import { ErrorOperacion, ruedaEnTc, type RuedaTc } from "./servicio.ts";

export type MotivoOmitida =
  | "sin_acceso" | "sin_marca" | "operacion_no_soportada" | "sin_posicion" | "sin_vinculo" | "posicion_inexistente"
  | "sin_neumatico_montado" | "tc_no_disponible" | "ya_sincronizada" | "en_curso" | "resultado_incierto" | "ya_hay_operacion";

export type InformeConversion = {
  ejecutada: boolean;
  revisadas: number;
  convertidas: { assistanceId: number; operacionId: number | null; tipo: string; codigoPosicion: string; destinoPorConfirmar: boolean; aviso: string | null }[];
  yaConvertidas: { assistanceId: number; operacionId: number }[];
  omitidas: { assistanceId: number; motivo: MotivoOmitida }[];
  /** Filas antiguas de la cola neutralizadas (o que se neutralizarían, al simular). */
  colaNeutralizada: { assistanceId: number; integrationOperationIds: number[] }[];
};

/** ¿Puede quien convierte ver esta asistencia y, si se da, esta empresa de TC? */
export type AccesoConversion = (assistanceId: number, tcEmpresaId: string | null) => Promise<boolean>;

const COLUMNAS_MARCA = [
  "tcOperacion", "tcTipoReparacion", "tcResultadoReparacion", "tcPosicionCodigo", "tcNeumaticoId", "tcProductoAlmacenId",
  "tcCondicion", "tcDestinoRetirado", "tcMotivoDesmontaje", "tcRfidEntrante", "tcSerieEntrante", "tcDotEntrante",
] as const;
const COLUMNAS_SYNC = ["tcSyncEstado", "tcSyncMotivo", "tcSyncAtMs", "tcOperacionTcId", "tcIncidenciaId"] as const;

const VINCULADO = ["VINCULADO_AUTO", "VINCULADO_OFICINA"];
/** Estados de la cola que aún no han salido y se pueden neutralizar sin riesgo. */
const NEUTRALIZABLES = ["RECEIVED", "RETRY_PENDING", "FAILED"];
export const CODIGO_NEUTRALIZADA = "tc_fase0_a_borrador";

type Ejecutor = Pick<PoolClient, "query">;
type FilaCola = { id: number; status: string };

/** Correlaciones del formato antiguo con las que Fase 0 pudo encolar esta marca. */
function correlacionesDeMarca(assistanceId: number, marca: MarcaFase0, tipo: TipoOperacion | null): string[] {
  const identidad = `assist:${assistanceId}`;
  const antiguas = tipo
    ? correlacionesAntiguas({ identidad, tipo, rol: "tractora", codigo: marca.tcPosicionCodigo ?? "", neumaticoId: marca.tcNeumaticoId })
    : [];
  // Fase 0 también usaba el id del neumático o el código tal cual como referencia.
  const refs = [marca.tcPosicionCodigo, marca.tcNeumaticoId].filter(Boolean).map((r) => `${identidad}:tc:repair:${String(r).trim()}`);
  return [...new Set([...antiguas.map((x) => x.correlationId), ...refs, `${identidad}:tc:sustitucion`])];
}

async function filasDeCola(c: Ejecutor, correlaciones: string[], bloquear: boolean): Promise<FilaCola[]> {
  const r = await c.query(
    `SELECT id, status FROM integration_operations
      WHERE correlation_id = ANY($1::text[]) AND status <> 'CANCELLED' ORDER BY id ${bloquear ? "FOR UPDATE" : ""}`,
    [correlaciones]);
  return r.rows.map((x) => ({ id: Number(x.id), status: String(x.status) }));
}

/** Lo que ya salió o puede haber salido: no se toca. Null = se puede seguir. */
function motivoSalida(a: Record<string, unknown>, cola: FilaCola[]): MotivoOmitida | null {
  if (a.tcOperacionTcId || a.tcSyncEstado === "SINCRONIZADA" || cola.some((x) => x.status === "COMPLETED")) return "ya_sincronizada";
  if (cola.some((x) => x.status === "PROCESSING" || x.status === "VALIDATING")) return "en_curso";
  if (a.tcSyncEstado === "REVISION" || cola.some((x) => x.status === "MANUAL_REVIEW")) return "resultado_incierto";
  if (cola.some((x) => !NEUTRALIZABLES.includes(x.status))) return "resultado_incierto";
  return null;
}

/** Neutraliza (CANCELLED con código propio) las filas antiguas, solo si siguen en el estado leído. */
async function neutralizar(c: Ejecutor, assistanceId: number, filas: FilaCola[], p: { porQuien: string; userId: string | null },
  operacionId: number | null, motivo: string): Promise<boolean> {
  const ahora = Date.now();
  for (const f of filas) {
    const u = await c.query(
      `UPDATE integration_operations SET status = 'CANCELLED', error_code = $3, error_message = $4,
              updated_at_ms = $5, completed_at_ms = $5
        WHERE id = $1 AND status = $2 RETURNING correlation_id, tenant_id`,
      [f.id, f.status, CODIGO_NEUTRALIZADA,
       operacionId != null
         ? `Marca de Fase 0 convertida en borrador (operación ${operacionId}); no se envía sola`
         : `Marca de Fase 0 sin convertir (${motivo}); no se envía sola`, ahora]);
    if (!u.rows.length) return false; // el worker la ha cogido: se deja para la siguiente pasada
    await c.query(
      `INSERT INTO integration_operation_logs (operation_id, tenant_id, correlation_id, level, status, message, data, created_at_ms)
       VALUES ($1, $2, $3, 'warn', 'CANCELLED', $4, $5, $6)`,
      [f.id, u.rows[0].tenant_id, u.rows[0].correlation_id, "Neutralizada al convertir la marca de Fase 0 (D2)",
       JSON.stringify({ statusAnterior: f.status, operacionId, motivo, porQuien: p.porQuien }), ahora]);
  }
  await auditar(c, assistanceId, "tractora", "tc.rueda.cola_fase0_neutralizada", p.porQuien,
    { assistanceId, integrationOperationIds: filas.map((f) => f.id), statusAnterior: filas.map((f) => f.status), operacionId, motivo },
    esUuid(p.userId) ? p.userId : null);
  return true;
}

export async function convertirMarcasFase0(p: {
  ejecutar: boolean; porQuien: string; userId?: string | null; asistencias?: number[]; limite?: number;
  acceso: AccesoConversion;
}): Promise<InformeConversion> {
  const limite = Math.min(Math.max(Number(p.limite) || 500, 1), 5000);
  const filtro = p.asistencias?.length ? `AND id = ANY($2::int[])` : "";
  const cols = [...COLUMNAS_MARCA, ...COLUMNAS_SYNC].map((c) => `"${c}"`).join(", ");
  const marcas = (await db.query(
    `SELECT id, ${cols} FROM roadside_assistances WHERE "tcOperacion" IS NOT NULL ${filtro} ORDER BY id LIMIT $1`,
    p.asistencias?.length ? [limite, p.asistencias] : [limite])).rows;

  const informe: InformeConversion = {
    ejecutada: p.ejecutar, revisadas: marcas.length, convertidas: [], yaConvertidas: [], omitidas: [], colaNeutralizada: [],
  };
  const quien = { porQuien: p.porQuien, userId: p.userId ?? null };

  for (const a of marcas) {
    const assistanceId = Number(a.id);
    const omitir = (motivo: MotivoOmitida) => informe.omitidas.push({ assistanceId, motivo });
    // D5: sin acceso a la asistencia no se dice nada más de ella.
    if (!(await p.acceso(assistanceId, null))) { omitir("sin_acceso"); continue; }

    const clientOpId = clientOpIdFase0(assistanceId);
    const ya = (await db.query(`SELECT id FROM asistencia_tc_operaciones WHERE client_op_id = $1`, [clientOpId])).rows[0];
    if (ya) { informe.yaConvertidas.push({ assistanceId, operacionId: Number(ya.id) }); continue; }

    const marca = Object.fromEntries(COLUMNAS_MARCA.map((c) => [c, a[c] == null ? null : String(a[c])])) as MarcaFase0;
    const conv = convertirMarca(marca);
    const correlaciones = correlacionesDeMarca(assistanceId, marca, conv.convertible ? conv.tipo : null);

    // Fase 0 solo marcaba la tractora: su vínculo da vehículo y empresa.
    const vinLeido = (await db.query(`SELECT * FROM asistencia_tc_vinculos WHERE assistance_id = $1 AND rol = 'tractora'`,
      [assistanceId])).rows[0] as FilaVinculo | undefined;
    // D5: de una empresa de TC a la que no tiene acceso, tampoco.
    if (vinLeido?.tc_empresa_id && !(await p.acceso(assistanceId, vinLeido.tc_empresa_id))) { omitir("sin_acceso"); continue; }

    const colaLeida = await filasDeCola(db, correlaciones, false);
    const salida = motivoSalida(a, colaLeida);
    if (salida) { omitir(salida); continue; }

    // ¿Por qué no se podría convertir? (sin escribir nada todavía)
    let motivo: MotivoOmitida | null = conv.convertible ? null : conv.motivo;
    if (!motivo && (!vinLeido || !VINCULADO.includes(vinLeido.estado) || !vinLeido.tc_vehiculo_id || !vinLeido.tc_empresa_id)) motivo = "sin_vinculo";

    if (!p.ejecutar) {
      // Simulación: la rueda también se mira en TC (solo lectura) para no prometer lo que luego no se hará.
      if (!motivo && conv.convertible) {
        try {
          const r = await ruedaEnTc(vinLeido!.tc_vehiculo_id!, conv.codigo);
          if (!r.montajeActualId || !r.neumaticoId) motivo = "sin_neumatico_montado";
        } catch (e) { motivo = motivoDeError(e); }
      }
      if (colaLeida.length && motivo !== "tc_no_disponible") {
        informe.colaNeutralizada.push({ assistanceId, integrationOperationIds: colaLeida.map((x) => x.id) });
      }
      if (motivo) omitir(motivo);
      else informe.convertidas.push({ assistanceId, operacionId: null, tipo: conv.tipo!, codigoPosicion: conv.codigo!,
        destinoPorConfirmar: conv.destinoPorConfirmar!, aviso: null });
      continue;
    }

    const cli = await db.connect();
    try {
      await cli.query("BEGIN");
      // Mismo orden de bloqueo que crear: primero el vínculo.
      const vin = (await cli.query(`SELECT * FROM asistencia_tc_vinculos WHERE assistance_id = $1 AND rol = 'tractora' FOR UPDATE`,
        [assistanceId])).rows[0] as FilaVinculo | undefined;
      const cola = await filasDeCola(cli, correlaciones, true);
      const salidaAhora = motivoSalida(a, cola);
      if (salidaAhora) { await cli.query("ROLLBACK"); omitir(salidaAhora); continue; }
      if (!motivo && (!vin || vin.tc_vehiculo_id !== vinLeido?.tc_vehiculo_id || !VINCULADO.includes(vin.estado))) motivo = "sin_vinculo";

      let rueda: RuedaTc | null = null;
      if (!motivo && conv.convertible) {
        try {
          rueda = await ruedaEnTc(vin!.tc_vehiculo_id!, conv.codigo);
          if (!rueda.montajeActualId || !rueda.neumaticoId) motivo = "sin_neumatico_montado";
        } catch (e) { motivo = motivoDeError(e); }
      }
      let secuencia = 1;
      if (!motivo && conv.convertible && rueda) {
        const r = await cli.query(
          `SELECT id, tipo, estado, estado_sync, secuencia FROM asistencia_tc_operaciones
            WHERE assistance_id = $1 AND rol = 'tractora' AND codigo_posicion = $2`, [assistanceId, rueda.codigo]);
        const vivas = r.rows.filter((x) => !["RECHAZADA", "ANULADA"].includes(x.estado) && !["ENVIADA", "CONFIRMADA"].includes(x.estado_sync))
          .map((x) => ({ id: Number(x.id), tipo: x.tipo as TipoOperacion }));
        if (choqueEnRueda(conv.tipo, vivas)) motivo = "ya_hay_operacion";
        secuencia = r.rows.reduce((m, x) => Math.max(m, Number(x.secuencia) || 0), 0) + 1;
      }

      if (motivo) {
        // No se convierte; si estaba en la cola, que no salga sola (D2). TC caído: se reintenta otro día.
        if (cola.length && motivo !== "tc_no_disponible") {
          if (!(await neutralizar(cli, assistanceId, cola, quien, null, motivo))) { await cli.query("ROLLBACK"); omitir("en_curso"); continue; }
          informe.colaNeutralizada.push({ assistanceId, integrationOperationIds: cola.map((x) => x.id) });
        }
        await cli.query("COMMIT");
        omitir(motivo);
        continue;
      }

      const ok = conv as Extract<typeof conv, { convertible: true }>;
      const copia = Object.fromEntries([...COLUMNAS_MARCA, ...COLUMNAS_SYNC].map((c) => [c, a[c] ?? null]));
      const { procedencia, destino } = columnasDeDatos(ok.tipo, ok.datos);
      // El neumático que vio Fase 0 ya no es el montado: se avisa (el testigo es el de AHORA).
      const aviso = ok.neumaticoEsperado && ok.neumaticoEsperado !== rueda!.neumaticoId ? "montaje_cambiado_desde_fase0" : null;
      const ahora = Date.now();
      const ins = await cli.query(
        `INSERT INTO asistencia_tc_operaciones
           (assistance_id, vinculo_id, rol, tc_vehiculo_id, tc_empresa_id, posicion_id, codigo_posicion, tipo, montaje_esperado,
            neumatico_esperado, saliente, datos, procedencia_entrante, destino_retirado, correlation_id, client_op_id, origen, fase0,
            creado_por, created_at_ms, updated_at_ms, secuencia, destino_por_confirmar, aviso)
         VALUES ($1,$2,'tractora',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'fase0',$16,$17,$18,$18,$19,$20,$21)
         ON CONFLICT (client_op_id) DO NOTHING
         RETURNING id`,
        [assistanceId, vin!.id, vin!.tc_vehiculo_id, vin!.tc_empresa_id, rueda!.posicionId, rueda!.codigo, ok.tipo,
         rueda!.montajeActualId, rueda!.neumaticoId, rueda!.saliente ? JSON.stringify(rueda!.saliente) : null,
         JSON.stringify(ok.datos), procedencia, destino,
         correlacionOperacionAssist(assistanceId, ok.tipo, "tractora", rueda!.codigo, secuencia),
         clientOpId, JSON.stringify(copia), p.porQuien, ahora, secuencia, ok.destinoPorConfirmar, aviso]);
      if (!ins.rows.length) {
        await cli.query("ROLLBACK");
        const otra = (await db.query(`SELECT id FROM asistencia_tc_operaciones WHERE client_op_id = $1`, [clientOpId])).rows[0];
        if (otra) informe.yaConvertidas.push({ assistanceId, operacionId: Number(otra.id) });
        else omitir("ya_hay_operacion");
        continue;
      }
      const opId = Number(ins.rows[0].id);
      if (cola.length && !(await neutralizar(cli, assistanceId, cola, quien, opId, "convertida"))) {
        await cli.query("ROLLBACK"); omitir("en_curso"); continue;
      }
      await auditar(cli, assistanceId, "tractora", "tc.rueda.convertida_fase0", p.porQuien,
        { clientOpId, tipo: ok.tipo, codigoPosicion: rueda!.codigo, secuencia, marca: copia, destinoOriginal: ok.destinoOriginal,
          destinoPorConfirmar: ok.destinoPorConfirmar, colaNeutralizada: cola.map((x) => x.id) },
        esUuid(p.userId) ? p.userId : null, { tipo: "roadside_assistance_tc_op", id: String(opId) });
      await cli.query("COMMIT");
      if (cola.length) informe.colaNeutralizada.push({ assistanceId, integrationOperationIds: cola.map((x) => x.id) });
      informe.convertidas.push({ assistanceId, operacionId: opId, tipo: ok.tipo, codigoPosicion: rueda!.codigo,
        destinoPorConfirmar: ok.destinoPorConfirmar, aviso });
    } catch (e) {
      await cli.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      cli.release();
    }
  }
  return informe;
}

function motivoDeError(e: unknown): MotivoOmitida {
  if (e instanceof ErrorOperacion) {
    if (e.codigo === "posicion_inexistente") return "posicion_inexistente";
    if (e.codigo === "vehiculo_no_encontrado_en_tc") return "sin_vinculo";
    if (e.codigo === "tc_no_disponible") return "tc_no_disponible";
  }
  throw e;
}
