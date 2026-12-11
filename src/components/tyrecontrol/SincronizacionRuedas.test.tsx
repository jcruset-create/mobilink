/**
 * F2-8 · Bloque de sincronización de la ficha y bloque «Ruedas» del técnico:
 * lógica pura y HTML con `renderToStaticMarkup` (sin navegador ni red, como
 * PlanoTc.test.tsx y HojaRueda.test.tsx).
 */
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { CAPACIDADES_TECNICO, accionesSegun, ruedasDeTecnico } from "./hojaApiLogica";
import { CAJA_REJILLA_MIN_PX, anchoCajaRejilla, maxPorLado } from "./ruedasLogica";
import {
  FRASE_SIMULACRO, accionesSync, claveEstado, estadoVisible, motivoEnClaro, todoSimulacro, type DatosSync, type OpSync,
} from "./sincronizacionLogica";

// El componente con red no se pinta aquí: solo la vista pura.
vi.mock("../../modules/apiFetch", () => ({ apiFetch: () => Promise.reject(new Error("sin red")) }));
vi.mock("../../modules/workshopApi", () => ({ API_BASE: "", getAdminHeaders: () => ({}) }));
const { PanelSincronizacion } = await import("./SincronizacionRuedas");

const op = (x: Partial<OpSync>): OpSync => ({
  id: 1, tipo: "DESMONTAJE", rol: "tractora", codigoPosicion: "E1_IZQ", secuencia: 1, estado: "VALIDADA", estadoSync: null, syncDetalle: null,
  requiereRectificacion: false, intentos: null, colaEstado: null, enviadoAtMs: null, confirmadoAtMs: null, ultimoEvento: null,
  updatedAtMs: Date.UTC(2026, 11, 10, 9, 30), errorCodigo: null, errorMensaje: null, escrituraActiva: false, ...x,
});
const TODOS = { encolar: true, reintentar: true, resolverRectificacion: true, recomprobar: true };
const NINGUNO = { encolar: false, reintentar: false, resolverRectificacion: false, recomprobar: true };

describe("estados de la ficha", () => {
  it("las nueve etiquetas, más simulada aparte", () => {
    const casos: [Partial<OpSync>, string][] = [
      [{ estado: "BORRADOR" }, "Borrador"], [{ estado: "PENDIENTE_VALIDAR" }, "Pendiente de validar"], [{}, "Validada"],
      [{ estadoSync: "PENDIENTE" }, "Pendiente de envío"], [{ estadoSync: "ENVIADA" }, "Enviada"], [{ estadoSync: "CONFIRMADA" }, "Confirmada"],
      [{ estadoSync: "CONFLICTO" }, "Conflicto"], [{ estadoSync: "ERROR" }, "Error"], [{ estado: "ANULADA", estadoSync: "SIMULADA" }, "Anulada"],
      [{ estadoSync: "SIMULADA" }, "Simulada"],
    ];
    for (const [x, t] of casos) expect(estadoVisible(op(x)).texto).toBe(t);
    expect(estadoVisible(op({ estadoSync: "PENDIENTE", syncDetalle: "ENVIANDO" })).texto).toBe("Pendiente de envío · enviando");
    expect(claveEstado(op({ estado: "RECHAZADA" }))).toBe("RECHAZADA");
  });

  it("simulacro y escritura real no se confunden: ni clave, ni color, ni marca", () => {
    const sim = estadoVisible(op({ estadoSync: "SIMULADA" }));
    const real = estadoVisible(op({ estadoSync: "ENVIADA" }));
    expect(sim).toMatchObject({ escritura: "simulacro", tono: "violet" });
    expect(real).toMatchObject({ escritura: "real", tono: "cyan" });
    expect(estadoVisible(op({ estadoSync: "CONFIRMADA" })).escritura).toBe("real");
    expect(estadoVisible(op({})).escritura).toBe("ninguna");
    expect(todoSimulacro(undefined)).toBe(true);
    expect(todoSimulacro({ REPARACION: false, SUSTITUCION: false })).toBe(true);
    expect(todoSimulacro({ REPARACION: true })).toBe(false);
  });

  it("motivo del error en claro", () => {
    expect(motivoEnClaro(op({ estadoSync: "ERROR", errorCodigo: "tc_max_reintentos", errorMensaje: "timeout" }))).toBe("Se agotaron los intentos automáticos · timeout");
    expect(motivoEnClaro(op({ syncDetalle: "BLOQUEADA:destino_sin_equivalente_tc" }))).toMatch(/^No se puede encolar: El destino/);
    expect(motivoEnClaro(op({ estadoSync: "CONFLICTO" }))).toMatch(/rueda cambió/);
    expect(motivoEnClaro(op({ estadoSync: "CONFIRMADA" }))).toBeNull();
  });

  it("acciones por estado y permisos", () => {
    const t = (x: Partial<OpSync>, p = TODOS, r: DatosSync["rectificaciones"] = []) => accionesSync(op(x), p, r).map((a) => `${a.accion}${a.habilitada ? "" : "(no)"}`);
    expect(t({ estado: "BORRADOR" })).toEqual(["recomprobar"]);
    expect(t({ estadoSync: "SIMULADA" })).toEqual(["encolar(no)"]);
    expect(t({ estadoSync: "SIMULADA", escrituraActiva: true })).toEqual(["encolar"]);
    expect(t({ estadoSync: "SIMULADA", escrituraActiva: true }, NINGUNO)).toEqual([]);
    expect(t({ estadoSync: "ERROR" })).toEqual(["reintentar"]);
    expect(t({ estadoSync: "ERROR" }, NINGUNO)).toEqual([]);
    expect(t({ estadoSync: "CONFIRMADA", requiereRectificacion: true }, TODOS,
      [{ id: 5, operacionId: 1, rol: "tractora", motivo: "vehiculo_cambiado", estado: "PENDIENTE", creadaAtMs: 1, resolucion: null, resueltaPor: null }])).toEqual(["resolver"]);
    expect(t({ estado: "ANULADA" })).toEqual([]);
  });
});

describe("PanelSincronizacion", () => {
  const datos = (x: Partial<DatosSync> = {}): DatosSync => ({
    porEstadoSync: {}, rectificacionesPendientes: 0, rectificaciones: [], permisos: TODOS,
    escrituras: { REPARACION: false, SUSTITUCION: false, DESMONTAJE: false },
    operaciones: [
      op({ id: 1, estadoSync: "SIMULADA" }),
      op({ id: 2, estadoSync: "ERROR", errorCodigo: "tc_error", errorMensaje: "HTTP 502", intentos: 3, codigoPosicion: "E2_DER_EXT" }),
      op({ id: 3, estado: "BORRADOR" }),
    ],
    ...x,
  });

  it("simulacro: banda, etiqueta, frase y color propios; acciones del superadmin", () => {
    const html = renderToStaticMarkup(h(PanelSincronizacion, { datos: datos() }));
    expect(html).toContain('data-modo="simulacro"');
    expect(html).not.toContain('data-modo="real"');
    expect(html.split(FRASE_SIMULACRO).length - 1).toBe(2); // la banda y la operación simulada
    expect(html).toContain('data-estado="SIMULADA"');
    expect(html).toContain("border-dashed border-violet-400/80");
    expect(html).toContain("Motivo: TyreControl devolvió un error; se reintentará sola · HTTP 502");
    expect(html).toContain(">Reintentar<");
    expect(html).toContain(">Recomprobar<");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*title="Escrituras apagadas[^"]*"[^>]*>Encolar</);
    expect(html).toContain("Último cambio");
    expect(html).toContain("Intentos");
  });

  it("escritura real: otra banda y la marca en lo enviado; sin permisos no hay reintentar ni encolar", () => {
    const html = renderToStaticMarkup(h(PanelSincronizacion, { datos: datos({
      permisos: NINGUNO, escrituras: { REPARACION: true, SUSTITUCION: false, DESMONTAJE: true },
      operaciones: [op({ id: 7, estadoSync: "CONFIRMADA", confirmadoAtMs: Date.UTC(2026, 11, 10, 10) }), op({ id: 8, estadoSync: "ERROR" }), op({ id: 9, estadoSync: "SIMULADA", escrituraActiva: true })],
    }) }));
    expect(html).toContain('data-modo="real"');
    expect(html).toContain("Lo validado se envía de verdad a TyreControl para: Reparación, Desmontaje");
    expect(html).toContain(">Escritura real</span>");
    expect(html).toContain('data-estado="CONFIRMADA"');
    expect(html).not.toContain(">Reintentar<");
    expect(html).not.toContain(">Encolar<");
    expect(html).toContain(">Historial<");
  });

  it("historial abierto", () => {
    const html = renderToStaticMarkup(h(PanelSincronizacion, { datos: datos(), historiales: { 2: [
      { momentoMs: Date.UTC(2026, 11, 10, 9), origen: "sincronizacion", evento: "cola.fallida", quien: "sistema (cola de ruedas)", estadoSyncAntes: "PENDIENTE", estadoSyncDespues: "ERROR", intento: 3 },
    ] } }));
    expect(html).toContain("Error al enviar");
    expect(html).toContain("PENDIENTE → ERROR");
    expect(html).toContain("intento 3");
    expect(html).toContain("Ocultar historial");
  });
});

describe("F2-8 · técnico: plano con la forma del panel", () => {
  it("adapta la lista blanca de D3 sin inventar ids de TC", () => {
    const r = ruedasDeTecnico({ hoja: true, vehiculos: [{ rol: "tractora", matricula: "1234-KLM", plano: { imagenUrl: null, calibrado: false, cuadra: true, posiciones: [
      { codigo: "E1_IZQ", eje: 1, lado: "izq", interiorExterior: null, x: null, y: null, w: null, h: null,
        neumatico: { marca: "Michelin", modelo: "X", medida: "315/80R22.5", dot: "1024", identificacion: { serie: "S1", rfid: null } },
        ultimaProfundidad: { mm: 7.5, origen: "tc", fecha: null } },
      { codigo: "E1_DER", eje: 1, lado: "der", interiorExterior: null, x: null, y: null, w: null, h: null,
        neumatico: { marca: "Michelin", modelo: "X", medida: "315/80R22.5", dot: null }, ultimaProfundidad: { mm: 4, origen: "revision", fecha: "2026-12-01" } },
    ] } }] });
    expect(r.hoja).toBe(true);
    const [a, b] = r.vehiculos[0].plano!.posiciones;
    expect(a).toMatchObject({ posicionId: null, montajeActualId: null, neumatico: { serie: "S1", profActualMm: 7.5 }, revision: null });
    expect(b).toMatchObject({ neumatico: { profActualMm: null }, revision: { profMm: 4, fecha: "2026-12-01" } });
    expect(r.vehiculos[0].vinculo.restringido).toBe(false);
  });

  it("acciones del técnico: solo su borrador", () => {
    const base = { editar: true, enviar: true, recomprobar: true, anular: true };
    expect(accionesSegun(CAPACIDADES_TECNICO, base, { estado: "BORRADOR", aviso: null })).toEqual({ editar: true, enviar: true, recomprobar: false, anular: false });
    expect(accionesSegun(CAPACIDADES_TECNICO, base, { estado: "PENDIENTE_VALIDAR", aviso: null })).toEqual({ editar: false, enviar: false, recomprobar: false, anular: false });
    expect(accionesSegun(CAPACIDADES_TECNICO, base, { estado: "BORRADOR", aviso: "vehiculo_cambiado" }).enviar).toBe(false);
  });

  it("rejilla en 390 px: las gemelas caben", () => {
    const pos = ["E2_IZQ_EXT", "E2_IZQ_INT", "E2_DER_INT", "E2_DER_EXT", "E1_IZQ", "E1_DER"].map((c) => ({ codigo: c, eje: Number(c[1]), lado: c.includes("DER") ? "der" : "izq", interiorExterior: null }));
    expect(maxPorLado(pos)).toBe(2);
    // 390 px de pantalla − márgenes de la ficha (≈ 64 px): el bloque mide ~326 px; en la web del técnico, ~334.
    for (const ancho of [326, 334, 300]) {
      const w = anchoCajaRejilla(ancho, 2);
      expect(w).toBeGreaterThanOrEqual(44);
      expect(18 + 8 + 12 + 16 + 4 * w + 2 * 4).toBeLessThanOrEqual(ancho);
    }
    expect(anchoCajaRejilla(326, 2)).toBe(64);
    expect(anchoCajaRejilla(470, 1)).toBe(64);
    // Un plano con todo a un lado (códigos sin lado): nunca menos de 44; el resto lo absorbe el scroll de la rejilla.
    expect(anchoCajaRejilla(326, 4)).toBe(CAJA_REJILLA_MIN_PX);
  });
});
