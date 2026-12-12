/**
 * Fase 2 · Unidad 6 — Qué se manda a TC por cada operación (puro, sin red).
 */
import { describe, expect, it } from "vitest";

import {
  colaRuedasEncendida, construirEnvio as construir, envioTipoActivo, resumenRespuesta, retiradaTc, tiposColaActivos,
  type LecturaParaEnvio, type OpParaEnvio, type PasoTc,
} from "./envio.ts";
import { DESTINOS_RETIRADO_F2, estadoSyncDeCola, transicionSyncPermitida } from "./dominio.ts";

const MONTAJE = "11111111-1111-4111-8111-111111111111";
const NEUMATICO = "22222222-2222-4222-8222-222222222222";
const POSICION = "33333333-3333-4333-8333-333333333333";
const op = (extra: Partial<OpParaEnvio> = {}): OpParaEnvio => ({
  id: 7, assistanceId: 1234, correlationId: "assist:1234:tc:remove:tractora:E2_IZQ_EXT:1", tipo: "DESMONTAJE", tcVehiculoId: "veh", tcEmpresaId: "emp", posicionId: POSICION, codigoPosicion: "E2_IZQ_EXT",
  montajeEsperado: MONTAJE, neumaticoEsperado: NEUMATICO, datos: { motivoDesmontaje: "desgaste", destinoRetirado: "reciclaje_desecho" },
  observaciones: null, destinoPorConfirmar: false, km: null, createdAtMs: 1000, ...extra,
});
/** El envío sin estrechar la unión: en la prueba se mira todo a la vez. */
const construirEnvio = (o: OpParaEnvio, l?: LecturaParaEnvio) =>
  construir(o, l) as { ok: boolean; via?: string; pasos?: PasoTc[]; plan?: unknown; codigo?: string };
const ENTRANTE = { procedencia: "stock_taller", marca: "Michelin", medida: "315/70R22.5", condicion: "nuevo", identidad: { numeroSerie: "S-1", dot: "2423" } };

describe("Llaves de la cola", () => {
  const todo = { TC_VINCULO_EMPRESA: "1", TC_RUEDAS_OPERACIONES: "1", TC_RUEDAS_COLA: "1", TYRE_CONTROL_WRITE_ENABLED: "true" };
  it("la cola exige sus tres llaves; enviar un tipo, además la escritura general y la del tipo", () => {
    expect(colaRuedasEncendida({})).toBe(false);
    expect(colaRuedasEncendida({ ...todo, TC_RUEDAS_COLA: "0" })).toBe(false);
    expect(colaRuedasEncendida(todo)).toBe(true);
    expect(envioTipoActivo("DESMONTAJE", todo)).toBe(false);
    expect(envioTipoActivo("DESMONTAJE", { ...todo, TYRE_CONTROL_REMOVAL_SYNC_ENABLED: "true" })).toBe(true);
    expect(envioTipoActivo("DESMONTAJE", { ...todo, TYRE_CONTROL_WRITE_ENABLED: "false", TYRE_CONTROL_REMOVAL_SYNC_ENABLED: "true" })).toBe(false);
    expect(tiposColaActivos({ ...todo, TYRE_CONTROL_REPAIR_SYNC_ENABLED: "true" })).toEqual(["TC_TYRE_REPAIR"]);
  });
});

describe("Construcción del envío", () => {
  const TESTIGO = { p_correlacion: "assist:1234:tc:remove:tractora:E2_IZQ_EXT:1", p_montaje: MONTAJE, p_vehiculo: "veh", p_posicion: POSICION, p_neumatico: NEUMATICO };

  it("desmontaje: UNA RPC idempotente con correlación, testigo completo y la retirada de D1", () => {
    const e = construirEnvio(op());
    expect(e.ok && e.via).toBe("rpc");
    expect(e.pasos).toEqual([{ operacion: "TC_TYRE_REMOVE", rpc: "tc_assist_desmontar_neumatico", argumentos: expect.objectContaining({
      ...TESTIGO, p_motivo: "desgaste", p_estado: "pendiente_reciclaje", p_ubicacion: "taller", p_destino_previsto: "reciclaje", p_km: null,
    }) }]);
  });

  it("D1: tabla exacta destino → estado + ubicación + destino previsto; solo el almacén confirmado toca stock", () => {
    const t = (destinoRetirado: string, extra: Record<string, unknown> = {}) => retiradaTc({ destinoRetirado, ...extra } as never);
    expect(t("almacen_cliente", { confirmaAlmacenCliente: true })).toEqual({ estado: "almacen", ubicacion: "almacen_empresa", destinoPrevisto: null, tocaStock: true });
    expect(t("almacen_cliente")).toEqual({ estado: "desmontado", ubicacion: "transito", destinoPrevisto: "almacen", tocaStock: false });
    expect(t("recauchutado")).toEqual({ estado: "pendiente_recauchutado", ubicacion: "taller", destinoPrevisto: "recauchutado", tocaStock: false });
    expect(t("recauchutado", { confirmaDestino: true })).toEqual({ estado: "en_recauchutado", ubicacion: "recauchutador", destinoPrevisto: "recauchutado", tocaStock: false });
    expect(t("recogido_taller")).toEqual({ estado: "desmontado", ubicacion: "taller", destinoPrevisto: null, tocaStock: false });
    expect(t("entregado_cliente")).toEqual({ estado: "desmontado", ubicacion: "cliente", destinoPrevisto: null, tocaStock: false });
    expect(t("reciclaje_desecho")).toEqual({ estado: "pendiente_reciclaje", ubicacion: "taller", destinoPrevisto: "reciclaje", tocaStock: false });
    expect(t("reciclaje_desecho", { confirmaDestino: true })).toEqual({ estado: "descartado", ubicacion: "gestor_residuos", destinoPrevisto: null, tocaStock: false });
    expect(t("pendiente")).toEqual({ estado: "desmontado", ubicacion: "sin_determinar", destinoPrevisto: null, tocaStock: false });
    expect(t("otro")).toBeNull();
  });

  it("D1: todos los destinos se envían (ninguno se queda sin equivalente)", () => {
    for (const d of DESTINOS_RETIRADO_F2) {
      const e = construirEnvio(op({ datos: { motivoDesmontaje: "desgaste", destinoRetirado: d } }));
      expect(e.ok, d).toBe(true);
      expect(e.pasos?.[0].argumentos.p_estado, d).toBe(retiradaTc({ destinoRetirado: d })!.estado);
    }
  });

  it("sin testigo, sin posición o con destino por confirmar, no hay envío", () => {
    expect(construirEnvio(op({ montajeEsperado: null }))).toMatchObject({ ok: false, codigo: "sin_testigo" });
    expect(construirEnvio(op({ posicionId: null }))).toMatchObject({ ok: false, codigo: "sin_posicion" });
    expect(construirEnvio(op({ destinoPorConfirmar: true }))).toMatchObject({ ok: false, codigo: "destino_por_confirmar" });
  });

  it("sustitución desde el almacén de la empresa: el envoltorio de tc_sustituir_neumatico (contrato de Fase 0 + testigo + D1)", () => {
    const e = construirEnvio(op({ tipo: "SUSTITUCION", datos: { motivoDesmontaje: "desgaste", destinoRetirado: "recogido_taller",
      entrante: { procedencia: "almacen_empresa_tc", productoAlmacenId: "prod-1", condicion: "usado", identidad: { rfidEpc: "E28" } } } }));
    expect(e.pasos).toHaveLength(1);
    expect(e.pasos?.[0]).toMatchObject({ operacion: "TC_TYRE_REPLACE", rpc: "tc_assist_sustituir_desde_almacen", argumentos: {
      ...TESTIGO, p_producto_almacen: "prod-1", p_condicion: "usado", p_forzar_medida: false,
      p_control_individual: true, p_datos: { rfid_epc: "E28" },
      p_estado_retirado: "desmontado", p_ubicacion_retirado: "taller", p_destino_previsto_retirado: null,
    } });
  });

  it("D3/D4: las otras tres procedencias van en UNA RPC atómica fuera de almacén (sin tocar el stock de TC)", () => {
    for (const procedencia of ["stock_taller", "aportado_cliente", "proveedor_externo"]) {
      const entrante = { ...ENTRANTE, procedencia, ...(procedencia === "proveedor_externo" ? { proveedor: "Neumáticos Sur", documento: "ALB-9" } : {}) };
      const e = construirEnvio(op({ tipo: "SUSTITUCION", datos: { motivoDesmontaje: "desgaste", destinoRetirado: "reciclaje_desecho", entrante } }));
      expect(e.pasos?.map((p) => p.rpc), procedencia).toEqual(["tc_sustituir_fuera_almacen_atomica"]);
      const m = e.pasos![0].argumentos;
      expect(m).toMatchObject({ ...TESTIGO, p_control_individual: true, p_motivo_desmontaje: "desgaste",
        p_estado_retirado: "pendiente_reciclaje", p_ubicacion_retirado: "taller", p_destino_previsto_retirado: "reciclaje",
        p_entrante: { marca: "Michelin", medida: "315/70R22.5", numero_serie: "S-1", dot: "2423" } });
      expect(m.p_producto_almacen).toBeUndefined();
      expect(m).not.toHaveProperty("p_fecha");
      expect(String(m.p_motivo)).toContain("Assist");
    }
  });

  it("reparación: el plan de Fase 0 con el testigo; la que exige desmontar no se sincroniza", () => {
    const e = construirEnvio(op({ tipo: "REPARACION", datos: { tipoReparacion: "pinchazo", resultado: "reparado" } }));
    expect(e).toMatchObject({ ok: true, via: "reparacion_fase0", plan: {
      tcVehicleId: "veh", tcEmpresaId: "emp", posicionCodigo: "E2_IZQ_EXT", tipo: "pinchazo", resultado: "reparado",
      montajeEsperado: MONTAJE, neumaticoEsperado: NEUMATICO,
    } });
    expect(construirEnvio(op({ tipo: "REPARACION", datos: { tipoReparacion: "llanta", resultado: "reparado" } })))
      .toMatchObject({ ok: false, codigo: "reparacion_exige_desmontar" });
  });

  it("D8: el km de Assist solo si TC no tiene uno más reciente o mayor", () => {
    const conKm = op({ km: { valor: 500_000, origen: "manual", registradoAtMs: 2000 } });
    expect(construirEnvio(conKm).pasos?.[0].argumentos.p_km).toBe(500_000);
    expect(construirEnvio(conKm, { kmTc: { km: 400_000, atMs: 3000 } }).pasos?.[0].argumentos.p_km).toBeNull();
    expect(construirEnvio(conKm, { kmTc: { km: 600_000, atMs: 1000 } }).pasos?.[0].argumentos.p_km).toBeNull();
  });
});

describe("Estados y respuesta resumida", () => {
  it("la puerta del conector se ve en el detalle; la relectura puede pasar de ENVIADA a ERROR", () => {
    expect(estadoSyncDeCola("FAILED", 0, "empresa_no_autorizada")).toEqual({ estado: "ERROR", detalle: "EMPRESA_NO_AUTORIZADA" });
    expect(estadoSyncDeCola("FAILED", 0, "tc_entorno_produccion")).toEqual({ estado: "ERROR", detalle: "ENTORNO_NO_PERMITIDO" });
    expect(estadoSyncDeCola("FAILED", 0, "tc_montaje_cambiado")).toEqual({ estado: "CONFLICTO", detalle: "MONTAJE_CAMBIADO" });
    expect(estadoSyncDeCola("FAILED", 0, "tc_identidad_revision")).toEqual({ estado: "CONFLICTO", detalle: "REVISION_IDENTIDAD" });
    expect(transicionSyncPermitida("ENVIADA", "ERROR")).toBe(true);
    expect(transicionSyncPermitida("CONFIRMADA", "ERROR")).toBe(false);
  });

  it("la respuesta resumida no lleva argumentos ni datos del neumático", () => {
    expect(resumenRespuesta({ ok: true, datos: "44444444-4444-4444-8444-444444444444" })).toEqual({ ok: true, idTc: "44444444-4444-4444-8444-444444444444" });
    expect(resumenRespuesta({ ok: true, datos: { numero_serie: "S-1" } })).toEqual({ ok: true, yaAplicada: false });
    const apl = resumenRespuesta({ ok: true, datos: { neumatico_entrante_id: "44444444-4444-4444-8444-444444444444", ya_aplicada: true,
      entrante_reutilizado: true, correlacion: "assist:1:tc:replace", numero_serie: "S-1" } });
    expect(apl).toEqual({ ok: true, idTc: "44444444-4444-4444-8444-444444444444", yaAplicada: true, entranteReutilizado: true });
    const r = resumenRespuesta({ ok: false, codigo: "tc_error", mensaje: "x".repeat(500) });
    expect(String(r?.mensaje).length).toBe(160);
  });
});
