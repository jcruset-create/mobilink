/**
 * Fase 2 · Unidad 1 — D7: convertir la «marca» de Fase 0 (columnas `tc*` de
 * `roadside_assistances`, ver `../schema.ts`) en operaciones BORRADOR.
 *
 * Reglas:
 *   · Solo se convierten las marcas que NO han salido hacia TC. Una con rastro
 *     de sincronización (id de operación de TC, fila en la cola con la
 *     correlación antigua, o `tcSyncEstado` distinto de NO_APLICA) se deja
 *     como está y se informa: lo enviado no se duplica ni se reescribe.
 *   · No se modifica `roadside_assistances`: las columnas, su estado y sus ids
 *     se conservan tal cual (histórico). La fila nueva guarda además una copia
 *     literal de la marca en `fase0`.
 *   · No escribe en TyreControl ni en `integration_operations`.
 *   · Idempotente: el `client_op_id` sale de la asistencia (siempre el mismo),
 *     y la fila es única por él. Ejecutarla dos veces no crea nada nuevo.
 *   · No se ejecuta sola: la llama el endpoint de administración, detrás de
 *     la llave, y por defecto solo SIMULA (dice qué haría).
 */

import db from "../../db.ts";
import { auditar, type FilaVinculo } from "../vinculoEmpresa.ts";
import { clientOpIdFase0, columnasDeDatos, convertirMarca, correlacionesAntiguas, correlacionOperacionAssist, esUuid, type MarcaFase0 } from "./dominio.ts";

export type MotivoOmitida =
  | "sin_marca" | "operacion_no_soportada" | "sin_posicion" | "sin_vinculo"
  | "ya_sincronizada" | "en_cola" | "con_rastro_sync" | "ya_hay_operacion";

export type InformeConversion = {
  ejecutada: boolean;
  revisadas: number;
  convertidas: { assistanceId: number; operacionId: number | null; tipo: string; codigoPosicion: string }[];
  yaConvertidas: { assistanceId: number; operacionId: number }[];
  omitidas: { assistanceId: number; motivo: MotivoOmitida }[];
};

const COLUMNAS_MARCA = [
  "tcOperacion", "tcTipoReparacion", "tcResultadoReparacion", "tcPosicionCodigo", "tcNeumaticoId", "tcProductoAlmacenId",
  "tcCondicion", "tcDestinoRetirado", "tcMotivoDesmontaje", "tcRfidEntrante", "tcSerieEntrante", "tcDotEntrante",
] as const;
const COLUMNAS_SYNC = ["tcSyncEstado", "tcSyncMotivo", "tcSyncAtMs", "tcOperacionTcId", "tcIncidenciaId"] as const;

const VINCULADO = ["VINCULADO_AUTO", "VINCULADO_OFICINA"];

export async function convertirMarcasFase0(p: {
  ejecutar: boolean; porQuien: string; userId?: string | null; asistencias?: number[]; limite?: number;
}): Promise<InformeConversion> {
  const limite = Math.min(Math.max(Number(p.limite) || 500, 1), 5000);
  const filtro = p.asistencias?.length ? `AND id = ANY($2::int[])` : "";
  const cols = [...COLUMNAS_MARCA, ...COLUMNAS_SYNC].map((c) => `"${c}"`).join(", ");
  const marcas = (await db.query(
    `SELECT id, ${cols} FROM roadside_assistances WHERE "tcOperacion" IS NOT NULL ${filtro} ORDER BY id LIMIT $1`,
    p.asistencias?.length ? [limite, p.asistencias] : [limite])).rows;

  const informe: InformeConversion = { ejecutada: p.ejecutar, revisadas: marcas.length, convertidas: [], yaConvertidas: [], omitidas: [] };

  for (const a of marcas) {
    const assistanceId = Number(a.id);
    const omitir = (motivo: MotivoOmitida) => informe.omitidas.push({ assistanceId, motivo });
    const clientOpId = clientOpIdFase0(assistanceId);

    const ya = (await db.query(`SELECT id FROM asistencia_tc_operaciones WHERE client_op_id = $1`, [clientOpId])).rows[0];
    if (ya) { informe.yaConvertidas.push({ assistanceId, operacionId: Number(ya.id) }); continue; }

    const marca = Object.fromEntries(COLUMNAS_MARCA.map((c) => [c, a[c] == null ? null : String(a[c])])) as MarcaFase0;
    const conv = convertirMarca(marca);
    if (!conv.convertible) { omitir(conv.motivo); continue; }

    // Lo que ya salió (o está en camino) hacia TC no se toca.
    if (a.tcOperacionTcId) { omitir("ya_sincronizada"); continue; }
    const identidad = `assist:${assistanceId}`;
    const antiguas = correlacionesAntiguas({ identidad, tipo: conv.tipo, rol: "tractora", codigo: conv.codigo, neumaticoId: marca.tcNeumaticoId });
    // Fase 0 también usaba el id del neumático o el código tal cual como referencia.
    const refs = [marca.tcPosicionCodigo, marca.tcNeumaticoId].filter(Boolean).map((r) => `${identidad}:tc:repair:${String(r).trim()}`);
    const correlaciones = [...new Set([...antiguas.map((x) => x.correlationId), ...refs, `${identidad}:tc:sustitucion`])];
    const cola = (await db.query(
      `SELECT status FROM integration_operations WHERE correlation_id = ANY($1::text[]) AND status <> 'CANCELLED' ORDER BY id DESC LIMIT 1`,
      [correlaciones])).rows[0];
    if (cola) { omitir(cola.status === "COMPLETED" ? "ya_sincronizada" : "en_cola"); continue; }
    if (a.tcSyncEstado && a.tcSyncEstado !== "NO_APLICA") { omitir("con_rastro_sync"); continue; }

    // Fase 0 solo marcaba la tractora: hace falta su vínculo con vehículo y empresa.
    const vin = (await db.query(`SELECT * FROM asistencia_tc_vinculos WHERE assistance_id = $1 AND rol = 'tractora'`, [assistanceId])).rows[0] as FilaVinculo | undefined;
    if (!vin || !VINCULADO.includes(vin.estado) || !vin.tc_vehiculo_id || !vin.tc_empresa_id) { omitir("sin_vinculo"); continue; }

    const viva = (await db.query(
      `SELECT id FROM asistencia_tc_operaciones WHERE assistance_id = $1 AND rol = 'tractora' AND codigo_posicion = $2 AND tipo = $3
         AND estado NOT IN ('RECHAZADA','ANULADA')`, [assistanceId, conv.codigo, conv.tipo])).rows[0];
    if (viva) { omitir("ya_hay_operacion"); continue; }

    if (!p.ejecutar) {
      informe.convertidas.push({ assistanceId, operacionId: null, tipo: conv.tipo, codigoPosicion: conv.codigo });
      continue;
    }

    const copia = Object.fromEntries([...COLUMNAS_MARCA, ...COLUMNAS_SYNC].map((c) => [c, a[c] ?? null]));
    const { procedencia, destino } = columnasDeDatos(conv.tipo, conv.datos);
    const cli = await db.connect();
    try {
      await cli.query("BEGIN");
      const ahora = Date.now();
      const ins = await cli.query(
        `INSERT INTO asistencia_tc_operaciones
           (assistance_id, vinculo_id, rol, tc_vehiculo_id, tc_empresa_id, codigo_posicion, tipo, neumatico_esperado,
            datos, procedencia_entrante, destino_retirado, correlation_id, client_op_id, origen, fase0, creado_por,
            created_at_ms, updated_at_ms)
         VALUES ($1,$2,'tractora',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'fase0',$13,$14,$15,$15)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [assistanceId, vin.id, vin.tc_vehiculo_id, vin.tc_empresa_id, conv.codigo, conv.tipo, conv.neumaticoEsperado,
         JSON.stringify(conv.datos), procedencia, destino, correlacionOperacionAssist(assistanceId, conv.tipo, "tractora", conv.codigo),
         clientOpId, JSON.stringify(copia), p.porQuien, ahora]);
      if (!ins.rows.length) {
        await cli.query("ROLLBACK");
        const otra = (await db.query(`SELECT id FROM asistencia_tc_operaciones WHERE client_op_id = $1`, [clientOpId])).rows[0];
        if (otra) informe.yaConvertidas.push({ assistanceId, operacionId: Number(otra.id) });
        else omitir("ya_hay_operacion");
        continue;
      }
      const opId = Number(ins.rows[0].id);
      await auditar(cli, assistanceId, "tractora", "tc.rueda.convertida_fase0", p.porQuien,
        { clientOpId, tipo: conv.tipo, codigoPosicion: conv.codigo, marca: copia }, esUuid(p.userId) ? p.userId : null,
        { tipo: "roadside_assistance_tc_op", id: String(opId) });
      await cli.query("COMMIT");
      informe.convertidas.push({ assistanceId, operacionId: opId, tipo: conv.tipo, codigoPosicion: conv.codigo });
    } catch (e) {
      await cli.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      cli.release();
    }
  }
  return informe;
}
