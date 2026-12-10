/**
 * Fase 2 · Unidad 1 — Dominio puro de las operaciones de ruedas (sin base ni red).
 */
import { describe, expect, it } from "vitest";

import {
  comprobarTestigo, convertirMarca, correlacionesAntiguas, correlacionOperacion, correlacionOperacionAssist,
  descuentaStockTc, ESTADOS, estadoSyncDeCola, kmParaEnvio, leerCorrelacion, normalizarCodigoPosicion,
  rpcDelEntrante, transicion, transicionSyncPermitida, validarDatos, validarKm, clientOpIdFase0, identidadAssistPura,
  type Accion, type MarcaFase0,
} from "./dominio.ts";

const codigos = (r: ReturnType<typeof validarDatos>) => (r.ok ? [] : r.errores.map((e) => `${e.campo}:${e.codigo}`));

describe("validación de datos por tipo", () => {
  it("reparación: borrador admite vacío; completo exige tipo y resultado", () => {
    expect(validarDatos("REPARACION", {}, false).ok).toBe(true);
    expect(codigos(validarDatos("REPARACION", {}, true))).toEqual(["datos.tipoReparacion:obligatorio", "datos.resultado:obligatorio"]);
    expect(validarDatos("REPARACION", { tipoReparacion: "pinchazo", resultado: "reparado" }, true).ok).toBe(true);
    expect(codigos(validarDatos("REPARACION", { tipoReparacion: "soldadura" }, false))).toEqual(["datos.tipoReparacion:valor_no_admitido"]);
  });

  it("rechaza campos desconocidos y los de otro tipo", () => {
    expect(codigos(validarDatos("REPARACION", { entrante: {} }, false))).toEqual(["datos.entrante:campo_desconocido"]);
    expect(codigos(validarDatos("DESMONTAJE", { x: 1 }, false))).toEqual(["datos.x:campo_desconocido"]);
    expect(validarDatos("DESMONTAJE", [], false).ok).toBe(false);
  });

  it("D4: cada procedencia del entrante pide lo suyo y rechaza lo que no aplica", () => {
    const base = { motivoDesmontaje: "pinchazo", destinoRetirado: "reciclaje_desecho" };
    const sust = (entrante: unknown) => validarDatos("SUSTITUCION", { ...base, entrante }, true);
    expect(sust({ procedencia: "almacen_empresa_tc", productoAlmacenId: "p1", condicion: "nuevo" }).ok).toBe(true);
    expect(codigos(sust({ procedencia: "almacen_empresa_tc", condicion: "nuevo" }))).toEqual(["datos.entrante.productoAlmacenId:obligatorio"]);
    expect(sust({ procedencia: "stock_taller", marca: "Michelin", medida: "315/80R22.5", condicion: "nuevo" }).ok).toBe(true);
    expect(codigos(sust({ procedencia: "stock_taller", productoAlmacenId: "p1", marca: "M", medida: "x", condicion: "nuevo" })))
      .toEqual(["datos.entrante.productoAlmacenId:no_aplica_a_la_procedencia"]);
    expect(sust({ procedencia: "aportado_cliente", marca: "Conti", medida: "385/65R22.5", condicion: "usado" }).ok).toBe(true);
    expect(codigos(sust({ procedencia: "proveedor_externo", marca: "B", medida: "m", condicion: "nuevo" }))).toEqual(["datos.entrante.proveedor:obligatorio"]);
    expect(sust({ procedencia: "proveedor_externo", proveedor: "Neumáticos Sur", documento: "ALB-1", marca: "B", medida: "m", condicion: "nuevo",
      identidad: { numeroSerie: "S1", dot: "2324" }, profundidadInicialMm: "16,5" })).toMatchObject({ ok: true });
    expect(codigos(sust({ procedencia: "almacen" }))).toContain("datos.entrante.procedencia:valor_no_admitido");
    expect(codigos(validarDatos("SUSTITUCION", base, true))).toEqual(["datos.entrante:obligatorio"]);
  });

  it("D4: solo el almacén de la empresa descuenta stock de TC; el resto, fuera de almacén", () => {
    expect(descuentaStockTc("almacen_empresa_tc")).toBe(true);
    for (const p of ["stock_taller", "aportado_cliente", "proveedor_externo"] as const) {
      expect(descuentaStockTc(p)).toBe(false);
      expect(rpcDelEntrante(p)).toBe("tc_montar_fuera_almacen");
    }
    expect(rpcDelEntrante("almacen_empresa_tc")).toBe("tc_sustituir_neumatico");
  });

  it("D5: seis destinos; almacén del cliente solo con confirmación expresa", () => {
    for (const d of ["recogido_taller", "entregado_cliente", "reciclaje_desecho", "recauchutado", "pendiente"]) {
      expect(validarDatos("DESMONTAJE", { motivoDesmontaje: "desgaste", destinoRetirado: d }, true).ok).toBe(true);
    }
    expect(codigos(validarDatos("DESMONTAJE", { motivoDesmontaje: "desgaste", destinoRetirado: "almacen_cliente" }, true)))
      .toEqual(["datos.confirmaAlmacenCliente:confirmar_almacen"]);
    expect(validarDatos("DESMONTAJE", { motivoDesmontaje: "desgaste", destinoRetirado: "almacen_cliente", confirmaAlmacenCliente: true }, true).ok).toBe(true);
    // El destino de Fase 0 ya no vale.
    expect(codigos(validarDatos("DESMONTAJE", { destinoRetirado: "almacen" }, false))).toEqual(["datos.destinoRetirado:valor_no_admitido"]);
  });
});

describe("D8 · kilometraje", () => {
  it("opcional, entero, con origen manual o foto del cuadro", () => {
    expect(validarKm(null)).toEqual({ ok: true, valor: null });
    expect(validarKm({ valor: 812345, origen: "manual" })).toEqual({ ok: true, valor: { valor: 812345, origen: "manual" } });
    expect(validarKm({ valor: 10, origen: "foto_cuadro" }).ok).toBe(true);
    expect(validarKm({ valor: 10 }).ok).toBe(false);
    expect(validarKm({ valor: 10, origen: "telematica" }).ok).toBe(false);
    expect(validarKm({ valor: -1, origen: "manual" }).ok).toBe(false);
  });
  it("nunca se inventa ni pisa un dato más reciente o mayor de TC", () => {
    expect(kmParaEnvio(null, { km: 1, atMs: 1 })).toEqual({ km: null, motivo: "sin_dato" });
    expect(kmParaEnvio({ km: 100, atMs: 10 }, { km: 90, atMs: 20 }).motivo).toBe("tc_mas_reciente");
    expect(kmParaEnvio({ km: 100, atMs: 30 }, { km: 120, atMs: 20 }).motivo).toBe("menor_que_tc");
    expect(kmParaEnvio({ km: 130, atMs: 30 }, { km: 120, atMs: 20 })).toEqual({ km: 130, motivo: "ok" });
  });
});

describe("máquina de estados (validación)", () => {
  it("transiciones permitidas", () => {
    expect(transicion("BORRADOR", null, "editar", "tecnico")).toMatchObject({ ok: true, estado: "BORRADOR" });
    expect(transicion("BORRADOR", null, "enviar_validar", "tecnico")).toMatchObject({ ok: true, estado: "PENDIENTE_VALIDAR" });
    expect(transicion("PENDIENTE_VALIDAR", null, "editar", "oficina")).toMatchObject({ ok: true, estado: "PENDIENTE_VALIDAR" });
    expect(transicion("PENDIENTE_VALIDAR", null, "devolver", "oficina")).toMatchObject({ ok: true, estado: "BORRADOR" });
    expect(transicion("PENDIENTE_VALIDAR", null, "validar", "oficina")).toMatchObject({ ok: true, estado: "VALIDADA" });
    expect(transicion("PENDIENTE_VALIDAR", null, "rechazar", "oficina")).toMatchObject({ ok: true, estado: "RECHAZADA" });
    expect(transicion("BORRADOR", null, "anular", "tecnico")).toMatchObject({ ok: true, estado: "ANULADA" });
    expect(transicion("VALIDADA", "SIMULADA", "anular", "oficina")).toMatchObject({ ok: true, estado: "ANULADA" });
    expect(transicion("VALIDADA", "CONFLICTO", "revalidar", "oficina")).toEqual({ ok: true, estado: "PENDIENTE_VALIDAR", limpiaSync: true });
  });

  it("transiciones prohibidas", () => {
    expect(transicion("PENDIENTE_VALIDAR", null, "editar", "tecnico")).toEqual({ ok: false, motivo: "solo_oficina" });
    expect(transicion("VALIDADA", "SIMULADA", "editar", "oficina")).toEqual({ ok: false, motivo: "validada_inmutable" });
    expect(transicion("BORRADOR", null, "validar", "oficina")).toEqual({ ok: false, motivo: "no_pendiente" });
    expect(transicion("PENDIENTE_VALIDAR", null, "validar", "tecnico")).toEqual({ ok: false, motivo: "solo_oficina" });
    expect(transicion("PENDIENTE_VALIDAR", null, "enviar_validar", "oficina")).toEqual({ ok: false, motivo: "no_es_borrador" });
    expect(transicion("PENDIENTE_VALIDAR", null, "anular", "tecnico")).toEqual({ ok: false, motivo: "solo_oficina" });
    for (const s of ["PENDIENTE", "ENVIADA", "CONFIRMADA", "ERROR"] as const) {
      expect(transicion("VALIDADA", s, "anular", "oficina")).toEqual({ ok: false, motivo: "ya_enviada_a_tc" });
    }
    expect(transicion("VALIDADA", "SIMULADA", "revalidar", "oficina")).toEqual({ ok: false, motivo: "sin_conflicto" });
    const acciones: Accion[] = ["editar", "enviar_validar", "devolver", "validar", "rechazar", "anular", "revalidar"];
    for (const e of ["RECHAZADA", "ANULADA"] as const) for (const a of acciones) {
      expect(transicion(e, null, a, "oficina")).toEqual({ ok: false, motivo: "estado_terminal" });
    }
    expect(ESTADOS).toHaveLength(5);
  });

  it("sincronización: lo permitido y lo prohibido", () => {
    expect(transicionSyncPermitida(null, "SIMULADA")).toBe(true);
    expect(transicionSyncPermitida("SIMULADA", "PENDIENTE")).toBe(true);
    expect(transicionSyncPermitida("PENDIENTE", "ENVIADA")).toBe(true);
    expect(transicionSyncPermitida("ENVIADA", "CONFIRMADA")).toBe(true);
    expect(transicionSyncPermitida("ERROR", "PENDIENTE")).toBe(true);
    expect(transicionSyncPermitida(null, "ENVIADA")).toBe(false);
    expect(transicionSyncPermitida("SIMULADA", "ENVIADA")).toBe(false);
    expect(transicionSyncPermitida("PENDIENTE", "CONFIRMADA")).toBe(false); // enviada ≠ registrada
    expect(transicionSyncPermitida("CONFIRMADA", "ERROR")).toBe(false);
    expect(transicionSyncPermitida("CONFLICTO", "PENDIENTE")).toBe(false); // hay que volver a validar
  });
});

describe("cola → estado de sincronización", () => {
  it("mapea cada estado de integration_operations", () => {
    expect(estadoSyncDeCola("RECEIVED", 0)).toEqual({ estado: "PENDIENTE", detalle: "EN_COLA" });
    expect(estadoSyncDeCola("PROCESSING", 0)).toEqual({ estado: "PENDIENTE", detalle: "ENVIANDO" });
    expect(estadoSyncDeCola("RETRY_PENDING", 0, "tc_write_disabled")).toEqual({ estado: "PENDIENTE", detalle: "EN_COLA" });
    expect(estadoSyncDeCola("RETRY_PENDING", 3, "tc_unavailable")).toEqual({ estado: "ERROR", detalle: "REINTENTO" });
    expect(estadoSyncDeCola("COMPLETED", 0)).toEqual({ estado: "ENVIADA", detalle: null });
    expect(estadoSyncDeCola("MANUAL_REVIEW", 1)).toEqual({ estado: "ERROR", detalle: "REVISION_MANUAL" });
    expect(estadoSyncDeCola("FAILED", 1, "tc_conflict")).toEqual({ estado: "CONFLICTO", detalle: "MONTAJE_CAMBIADO" });
    expect(estadoSyncDeCola("FAILED", 10, "tc_max_reintentos")).toEqual({ estado: "ERROR", detalle: "RECHAZADA_TC" });
    expect(estadoSyncDeCola("CANCELLED", 0)).toEqual({ estado: null, detalle: "CANCELADA" });
  });
});

describe("D9 · testigo de cambio", () => {
  it("igual → ok; distinto o sin testigo → conflicto", () => {
    expect(comprobarTestigo("a", "a")).toEqual({ ok: true });
    expect(comprobarTestigo("a", "b")).toEqual({ ok: false, motivo: "montaje_cambiado" });
    expect(comprobarTestigo("a", null)).toEqual({ ok: false, motivo: "montaje_cambiado" });
    expect(comprobarTestigo(null, "a")).toEqual({ ok: false, motivo: "sin_testigo" });
  });
});

describe("D1 · correlación con rol", () => {
  it("formato nuevo, distinto entre tractora y remolque", () => {
    expect(correlacionOperacionAssist(1234, "SUSTITUCION", "remolque", "e2 izq ext")).toBe("assist:1234:tc:replace:remolque:E2_IZQ_EXT");
    expect(correlacionOperacionAssist(1234, "REPARACION", "tractora", "E1_IZQ"))
      .not.toBe(correlacionOperacionAssist(1234, "REPARACION", "remolque", "E1_IZQ"));
    expect(correlacionOperacion("central:AS-9", "DESMONTAJE", "tractora", "E3_DER")).toBe("central:AS-9:tc:remove:tractora:E3_DER");
    expect(() => correlacionOperacion("assist:1", "REPARACION", "tractora", "E1:IZQ")).toThrow();
    expect(() => correlacionOperacion("otra:1", "REPARACION", "tractora", "E1")).toThrow();
    expect(normalizarCodigoPosicion("e2-izq ext")).toBe("E2_IZQ_EXT");
    expect(normalizarCodigoPosicion("")).toBeNull();
  });

  it("la identidad pura coincide con la de identidadIntervencion.ts", async () => {
    // identidadIntervencion.ts importa la base (sin conectar): basta una URL cualquiera.
    process.env.DATABASE_URL ??= "postgresql://nadie@127.0.0.1:1/nada";
    const { identidadAssist } = await import("../identidadIntervencion.ts");
    for (const id of [1, "42", " 7 "]) expect(identidadAssistPura(id)).toBe(identidadAssist(id));
    expect(() => identidadAssistPura("x1")).toThrow();
  });

  it("formato antiguo: solo tractora, reparación y sustitución", () => {
    expect(correlacionesAntiguas({ identidad: "assist:7", tipo: "REPARACION", rol: "tractora", codigo: "E1_IZQ", neumaticoId: "n-1" }))
      .toEqual([
        { operationType: "TC_TYRE_REPAIR", correlationId: "assist:7:tc:repair:E1_IZQ" },
        { operationType: "TC_TYRE_REPAIR", correlationId: "assist:7:tc:repair:n-1" },
      ]);
    expect(correlacionesAntiguas({ identidad: "assist:7", tipo: "SUSTITUCION", rol: "tractora", codigo: "E1_IZQ" })
      .map((x) => x.correlationId)).toEqual(["assist:7:tc:sustitucion", "assist:7:tc:sustitucion"]);
    expect(correlacionesAntiguas({ identidad: "assist:7", tipo: "REPARACION", rol: "remolque", codigo: "E1_IZQ" })).toEqual([]);
    expect(correlacionesAntiguas({ identidad: "assist:7", tipo: "DESMONTAJE", rol: "tractora", codigo: "E1_IZQ" })).toEqual([]);
  });

  it("distingue el formato al leerla", () => {
    expect(leerCorrelacion("assist:7:tc:repair:tractora:E1_IZQ")).toEqual({ formato: "nuevo", identidad: "assist:7", tipo: "REPARACION", rol: "tractora", codigo: "E1_IZQ" });
    expect(leerCorrelacion("assist:7:tc:repair:E1_IZQ")).toEqual({ formato: "antiguo", identidad: "assist:7", sufijo: "repair", ref: "E1_IZQ" });
    expect(leerCorrelacion("assist:7:tc:sustitucion")).toEqual({ formato: "antiguo", identidad: "assist:7", sufijo: "sustitucion", ref: null });
    expect(leerCorrelacion("otf:1:tc:trabajo:2")).toBeNull();
  });
});

describe("D7 · conversión pura de la marca de Fase 0", () => {
  const vacia: MarcaFase0 = {
    tcOperacion: null, tcTipoReparacion: null, tcResultadoReparacion: null, tcPosicionCodigo: null, tcNeumaticoId: null,
    tcProductoAlmacenId: null, tcCondicion: null, tcDestinoRetirado: null, tcMotivoDesmontaje: null,
    tcRfidEntrante: null, tcSerieEntrante: null, tcDotEntrante: null,
  };
  it("lo que no encaja no se adivina", () => {
    expect(convertirMarca(vacia)).toEqual({ convertible: false, motivo: "sin_marca" });
    expect(convertirMarca({ ...vacia, tcOperacion: "montaje_neumatico", tcPosicionCodigo: "E1" })).toEqual({ convertible: false, motivo: "operacion_no_soportada" });
    expect(convertirMarca({ ...vacia, tcOperacion: "reparacion_neumatico" })).toEqual({ convertible: false, motivo: "sin_posicion" });
  });
  it("reparación y sustitución con destino traducido (D5) sin confirmar almacén", () => {
    expect(convertirMarca({ ...vacia, tcOperacion: "reparacion_neumatico", tcPosicionCodigo: "E2_IZQ_EXT", tcTipoReparacion: "pinchazo", tcResultadoReparacion: "reparado" }))
      .toMatchObject({ convertible: true, tipo: "REPARACION", codigo: "E2_IZQ_EXT", datos: { tipoReparacion: "pinchazo", resultado: "reparado" } });
    const s = convertirMarca({ ...vacia, tcOperacion: "sustitucion_neumatico", tcPosicionCodigo: "E1_DER", tcProductoAlmacenId: "prod-9",
      tcCondicion: "nuevo", tcDestinoRetirado: "almacen", tcMotivoDesmontaje: "rotura", tcSerieEntrante: "SER1" });
    expect(s).toMatchObject({ convertible: true, tipo: "SUSTITUCION", datos: {
      motivoDesmontaje: "rotura", destinoRetirado: "almacen_cliente",
      entrante: { procedencia: "almacen_empresa_tc", productoAlmacenId: "prod-9", condicion: "nuevo", identidad: { numeroSerie: "SER1" } },
    } });
    expect((s.datos as { confirmaAlmacenCliente?: boolean }).confirmaAlmacenCliente).toBeUndefined();
    expect(convertirMarca({ ...vacia, tcOperacion: "desmontaje_neumatico", tcPosicionCodigo: "E1", tcDestinoRetirado: "descartado" }).datos)
      .toEqual({ destinoRetirado: "reciclaje_desecho" });
  });
  it("client_op_id determinista y con forma de UUID", () => {
    expect(clientOpIdFase0(5)).toBe(clientOpIdFase0(5));
    expect(clientOpIdFase0(5)).not.toBe(clientOpIdFase0(6));
    expect(clientOpIdFase0(5)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
