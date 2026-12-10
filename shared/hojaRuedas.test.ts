/**
 * F2-4 · Lógica pura de la hoja de ruedas: validación por tipo, procedencias
 * (D4), destinos (D5), km (D8), fotos obligatorias, errores en claro y lista.
 * Y que el vocabulario de la hoja es EXACTAMENTE el del servidor.
 */
import { describe, expect, it, vi } from "vitest";

import * as D from "../server/tyrecontrol/operacionesRuedas/dominio.ts";
import { RESULTADOS_REPARACION as RES_SRV, TIPOS_REPARACION as TIPOS_SRV, admiteEnSitio } from "../server/tyrecontrol/reparacion.ts";
import { CONDICIONES as COND_SRV, MOTIVOS_DESMONTAJE as MOT_SRV } from "../server/tyrecontrol/sustitucion.ts";
import { KINDS_EVIDENCIA } from "../server/tyrecontrol/evidenciasTc.ts";
import * as H from "./hojaRuedas.ts";

// evidenciasTc importa la base; aquí solo se leen sus constantes.
vi.mock("../server/db.ts", () => ({ default: {} }));

const op = (x: Partial<H.OperacionHoja> = {}): H.OperacionHoja => ({
  id: 1, clientOpId: "c", rol: "tractora", codigoPosicion: "E1_IZQ", tipo: "DESMONTAJE", secuencia: 1, estado: "BORRADOR",
  estadoSync: null, aviso: null, datos: {}, profundidadMm: null, km: null, observaciones: null, version: 1, montajeEsperado: "m", ...x,
});

describe("vocabulario: el mismo que el servidor", () => {
  it("tipos, resultados, motivos, condiciones, procedencias, destinos y orígenes de km", () => {
    expect([...H.TIPOS_REPARACION]).toEqual([...TIPOS_SRV]);
    expect([...H.RESULTADOS_REPARACION]).toEqual([...RES_SRV]);
    expect([...H.MOTIVOS_DESMONTAJE]).toEqual([...MOT_SRV]);
    expect([...H.CONDICIONES]).toEqual([...COND_SRV]);
    expect([...H.PROCEDENCIAS]).toEqual([...D.PROCEDENCIAS_ENTRANTE]);
    expect([...H.DESTINOS_RETIRADO]).toEqual([...D.DESTINOS_RETIRADO_F2]);
    expect([...H.ORIGENES_KM]).toEqual([...D.ORIGENES_KM]);
    expect(H.TIPOS_OPERACION).toEqual([...D.TIPOS_OPERACION]);
  });
  it("reparación en sitio = admiteEnSitio del servidor", () => {
    for (const t of H.TIPOS_REPARACION) expect(H.REPARACION_EN_SITIO.includes(t)).toBe(admiteEnSitio(t));
  });
  it("las fotos son clases de evidencia de la unidad 2 y el km nunca es obligatorio (D8)", () => {
    for (const t of H.TIPOS_OPERACION) {
      for (const k of [...H.FOTOS_OBLIGATORIAS[t], ...H.FOTOS_OPCIONALES[t]]) expect(KINDS_EVIDENCIA).toContain(k);
      expect(H.FOTOS_OBLIGATORIAS[t]).not.toContain("tc_km");
      expect(H.FOTOS_OBLIGATORIAS[t]).toContain("tc_antes");
    }
    expect(H.FOTOS_OBLIGATORIAS.SUSTITUCION).toEqual(["tc_antes", "tc_dot", "tc_serie", "tc_despues"]);
    expect(H.fotosQueFaltan("DESMONTAJE", ["tc_antes"])).toEqual(["tc_profundimetro"]);
  });
  it("kmParaEnvio es una sola función (el dominio la reexporta)", () => {
    expect(D.kmParaEnvio).toBe(H.kmParaEnvio);
  });
});

describe("validación por tipo", () => {
  it("reparación: tipo y resultado al enviar; el borrador vacío se puede guardar", () => {
    const f = H.formVacio("REPARACION");
    expect(H.erroresHoja(f, false)).toEqual([]);
    expect(H.erroresHoja(f, true).map((e) => e.campo)).toEqual(["datos.tipoReparacion", "datos.resultado"]);
    const ok = { ...f, tipoReparacion: "pinchazo", resultado: "reparado" };
    expect(H.erroresHoja(ok, true)).toEqual([]);
    expect(D.validarDatos("REPARACION", H.datosDeForm(ok), true).ok).toBe(true);
  });

  it("desmontaje: motivo y destino; almacén del cliente exige confirmación (D5)", () => {
    const f = { ...H.formVacio("DESMONTAJE"), motivoDesmontaje: "desgaste", destinoRetirado: "almacen_cliente" as const };
    expect(H.erroresHoja(f, true)).toEqual([{ campo: "datos.confirmaAlmacenCliente", codigo: "confirmar_almacen" }]);
    // El servidor dice lo mismo con lo que manda la hoja.
    expect(D.validarDatos("DESMONTAJE", H.datosDeForm(f), true).errores).toEqual([{ campo: "datos.confirmaAlmacenCliente", codigo: "confirmar_almacen" }]);
    const ok = { ...f, confirmaAlmacenCliente: true };
    expect(H.erroresHoja(ok, true)).toEqual([]);
    expect(D.validarDatos("DESMONTAJE", H.datosDeForm(ok), true).ok).toBe(true);
    // La confirmación solo viaja con ese destino.
    expect(H.datosDeForm({ ...ok, destinoRetirado: "reciclaje_desecho" })).toEqual({ motivoDesmontaje: "desgaste", destinoRetirado: "reciclaje_desecho" });
  });

  it("destino propuesto desde Fase 0 («descartado» → reciclaje) pide confirmación y viaja como confirmarDestino", () => {
    const f = { ...H.formVacio("DESMONTAJE"), motivoDesmontaje: "rotura", destinoRetirado: "reciclaje_desecho" as const };
    expect(H.erroresHoja(f, true, { destinoPorConfirmar: true })).toEqual([{ campo: "datos.destinoRetirado", codigo: "confirmar_destino" }]);
    expect(H.erroresHoja({ ...f, confirmarDestino: true }, true, { destinoPorConfirmar: true })).toEqual([]);
    expect(H.cuerpoDeForm({ ...f, confirmarDestino: true }, { destinoPorConfirmar: true }).confirmarDestino).toBe(true);
    // Sin destino por confirmar, nunca se manda (el servidor solo admite true).
    expect("confirmarDestino" in H.cuerpoDeForm({ ...f, confirmarDestino: true })).toBe(false);
  });

  it("números: coma decimal, rangos y km entero con puntos de miles", () => {
    const f = { ...H.formVacio("REPARACION"), profundidadMm: "6,5", km: "812.400" };
    expect(H.cuerpoDeForm(f)).toMatchObject({ profundidadMm: 6.5, km: { valor: 812400, origen: "manual" } });
    expect(H.erroresHoja({ ...f, profundidadMm: "31" }, false)).toEqual([{ campo: "profundidadMm", codigo: "fuera_de_rango" }]);
    expect(H.erroresHoja({ ...f, km: "12a" }, false)).toEqual([{ campo: "km.valor", codigo: "fuera_de_rango" }]);
    // Sin km: null, nunca se rellena (D8).
    expect(H.cuerpoDeForm(H.formVacio("REPARACION")).km).toBeNull();
    expect(D.validarKm(H.cuerpoDeForm(f).km).ok).toBe(true);
  });

  it("fotos obligatorias al enviar", () => {
    const f = { ...H.formVacio("REPARACION"), tipoReparacion: "valvula", resultado: "reparado" };
    expect(H.erroresHoja(f, true, { fotos: ["tc_antes"] })).toEqual([{ campo: "fotos.tc_despues", codigo: "foto_obligatoria" }]);
    expect(H.erroresHoja(f, true, { fotos: ["tc_antes", "tc_despues"] })).toEqual([]);
  });
});

describe("sustitución: procedencias (D4)", () => {
  const base = { ...H.formVacio("SUSTITUCION"), motivoDesmontaje: "pinchazo", destinoRetirado: "recogido_taller" as const };
  const con = (e: Partial<H.Entrada>) => ({ ...base, entrante: { ...base.entrante, ...e } });

  it("sin procedencia no se envía", () => {
    expect(H.erroresHoja(base, true).map((e) => e.campo)).toEqual(["datos.entrante.procedencia"]);
  });

  it("almacén de la empresa: producto y condición; no viaja ni proveedor", () => {
    const f = con({ procedencia: "almacen_empresa_tc", proveedor: "Escrito antes", marca: "Goodyear", medida: "315/70R22.5" });
    expect(H.erroresHoja(f, true).map((e) => e.campo)).toEqual(["datos.entrante.productoAlmacenId", "datos.entrante.condicion"]);
    const ok = con({ procedencia: "almacen_empresa_tc", productoAlmacenId: "p-1", condicion: "nuevo", proveedor: "Escrito antes", dot: "2423" });
    const datos = H.datosDeForm(ok);
    expect(datos.entrante).toEqual({ procedencia: "almacen_empresa_tc", productoAlmacenId: "p-1", condicion: "nuevo", identidad: { dot: "2423" } });
    expect(D.validarDatos("SUSTITUCION", datos, true).ok).toBe(true);
  });

  it.each(["stock_taller", "aportado_cliente"] as const)("%s: marca, medida y condición; sin producto del almacén", (p) => {
    const f = con({ procedencia: p, productoAlmacenId: "quedó-de-antes" });
    expect(H.erroresHoja(f, true).map((e) => e.campo)).toEqual(["datos.entrante.marca", "datos.entrante.medida", "datos.entrante.condicion"]);
    const ok = con({ procedencia: p, productoAlmacenId: "quedó-de-antes", marca: "Michelin", modelo: "X Multi", medida: "385/65R22.5",
      condicion: "usado", dot: "1824", numeroSerie: "S-9" });
    const datos = H.datosDeForm(ok);
    expect(datos.entrante).not.toHaveProperty("productoAlmacenId");
    expect(D.validarDatos("SUSTITUCION", datos, true)).toMatchObject({ ok: true });
  });

  it("proveedor externo: además el proveedor", () => {
    const f = con({ procedencia: "proveedor_externo", marca: "Hankook", medida: "315/80R22.5", condicion: "nuevo" });
    expect(H.erroresHoja(f, true).map((e) => e.campo)).toEqual(["datos.entrante.proveedor"]);
    const ok = con({ procedencia: "proveedor_externo", proveedor: "Neumáticos Sur", marca: "Hankook", medida: "315/80R22.5", condicion: "nuevo", documento: "ALB-7" });
    expect(D.validarDatos("SUSTITUCION", H.datosDeForm(ok), true).ok).toBe(true);
  });

  it("ida y vuelta: formDeOperacion(datos) da el mismo cuerpo", () => {
    const f = con({ procedencia: "proveedor_externo", proveedor: "P", marca: "M", medida: "X", condicion: "nuevo", profundidadInicialMm: "16,5" });
    const cuerpo = H.cuerpoDeForm({ ...f, profundidadMm: "3", km: "100", kmOrigen: "foto_cuadro", observaciones: " nota " });
    const vuelta = H.formDeOperacion(op({ tipo: "SUSTITUCION", datos: cuerpo.datos as Record<string, unknown>, profundidadMm: 3, km: { valor: 100, origen: "foto_cuadro" }, observaciones: "nota" }));
    expect(H.cuerpoDeForm(vuelta)).toEqual(cuerpo);
  });
});

describe("km (D8)", () => {
  it("menor que el de TC: no se enviará; sin dato: nada", () => {
    expect(H.kmParaEnvio({ km: 100, atMs: Number.MAX_SAFE_INTEGER }, { km: 120, atMs: 5 }).motivo).toBe("menor_que_tc");
    expect(H.kmParaEnvio({ km: 130, atMs: Number.MAX_SAFE_INTEGER }, { km: 120, atMs: 5 })).toEqual({ km: 130, motivo: "ok" });
    expect(H.kmParaEnvio(null, { km: 1, atMs: 1 }).motivo).toBe("sin_dato");
  });
});

describe("errores del servidor en claro", () => {
  it("posición inexistente, montaje cambiado, operación viva, versión obsoleta", () => {
    expect(H.errorEnClaro(422, { error: "posicion_inexistente", codigoPosicion: "E1IZQ" }).texto).toContain("E1IZQ no existe");
    expect(H.errorEnClaro(409, { error: "montaje_cambiado" })).toMatchObject({ recomprobar: true });
    expect(H.errorEnClaro(409, { error: "operacion_viva_en_rueda", operacionId: 7 }).texto).toContain("nº 7");
    expect(H.errorEnClaro(409, { error: "operacion_incompatible_en_rueda" }).texto).toContain("excluyentes");
    expect(H.errorEnClaro(409, { error: "version_obsoleta" })).toMatchObject({ recargar: true });
    expect(H.errorEnClaro(409, { error: "vehiculo_cambiado" })).toMatchObject({ recomprobar: true });
  });
  it("incompleta: lista los campos con su rótulo, también las fotos", () => {
    const e = H.errorEnClaro(422, { error: "incompleta", errores: [{ campo: "datos.motivoDesmontaje", codigo: "obligatorio" }, { campo: "fotos.tc_profundimetro", codigo: "foto_obligatoria" }] });
    expect(e.texto).toBe("Falta información para enviar a validar: Motivo: falta · Foto «Profundímetro»: falta la foto");
    expect(e.campos).toHaveLength(2);
  });
  it("desconocido: con su código, sin inventar", () => {
    expect(H.errorEnClaro(400, { error: "raro" }).texto).toContain("raro");
    expect(H.errorEnClaro(503, {}).texto).toMatch(/No se ha podido/);
  });
});

describe("lista de operaciones", () => {
  it("chips de estado (nunca «sincronizada» en simulacro)", () => {
    expect(H.chipEstado({ estado: "BORRADOR", estadoSync: null }).texto).toBe("Borrador");
    expect(H.chipEstado({ estado: "PENDIENTE_VALIDAR", estadoSync: null }).tono).toBe("amber");
    expect(H.chipEstado({ estado: "VALIDADA", estadoSync: "SIMULADA" }).texto).toBe("Simulacro · no enviada");
    expect(H.chipEstado({ estado: "ANULADA", estadoSync: null }).tachado).toBe(true);
  });
  it("avisos: vehículo cambiado, destino por confirmar, sin testigo, rectificación", () => {
    const a = H.avisosOperacion(op({ aviso: "vehiculo_cambiado", destinoPorConfirmar: true, destinoOriginal: "descartado", montajeEsperado: null }));
    expect(a.map((x) => x.codigo)).toEqual(["vehiculo_cambiado", "destino_por_confirmar", "sin_testigo"]);
    expect(a[1].texto).toContain("descartado");
    expect(H.avisosOperacion(op({ estado: "ANULADA", destinoPorConfirmar: true, montajeEsperado: null }))).toEqual([]);
    expect(H.avisosOperacion(op({ requiereRectificacion: true, estado: "VALIDADA", estadoSync: "ENVIADA" })).map((x) => x.codigo)).toEqual(["requiere_rectificacion"]);
  });
  it("acciones según estado (como la máquina de la unidad 1 para la oficina)", () => {
    expect(H.accionesOperacion(op())).toEqual({ editar: true, enviar: true, recomprobar: true, anular: true });
    expect(H.accionesOperacion(op({ aviso: "vehiculo_cambiado" }))).toEqual({ editar: false, enviar: false, recomprobar: true, anular: true });
    expect(H.accionesOperacion(op({ montajeEsperado: null })).enviar).toBe(false);
    expect(H.accionesOperacion(op({ estado: "PENDIENTE_VALIDAR" }))).toEqual({ editar: true, enviar: false, recomprobar: false, anular: true });
    expect(H.accionesOperacion(op({ estado: "VALIDADA", estadoSync: "PENDIENTE" })).anular).toBe(false);
    expect(H.accionesOperacion(op({ estado: "VALIDADA", estadoSync: "SIMULADA" })).anular).toBe(true);
    // Coincide con la transición del servidor para la oficina.
    for (const e of ["BORRADOR", "PENDIENTE_VALIDAR", "VALIDADA", "ANULADA"] as const) {
      for (const sync of [null, "SIMULADA", "PENDIENTE"] as const) {
        const a = H.accionesOperacion(op({ estado: e, estadoSync: sync }));
        expect(a.anular).toBe(D.transicion(e, sync, "anular", "oficina").ok);
        expect(a.enviar).toBe(D.transicion(e, sync, "enviar_validar", "oficina").ok);
        expect(a.editar).toBe(D.transicion(e, sync, "editar", "oficina").ok);
      }
    }
  });
});
