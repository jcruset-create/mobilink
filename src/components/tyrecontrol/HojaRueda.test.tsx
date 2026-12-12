/**
 * F2-4 · Lo que pintan la hoja y la lista de operaciones, con
 * `renderToStaticMarkup` (sin navegador, como PlanoTc.test.tsx). La lógica se
 * prueba en shared/hojaRuedas.test.ts y el servidor en hoja.integration.test.ts.
 */
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { OperacionHoja } from "../../../shared/hojaRuedas";
import type { RuedaPanel } from "./ruedasLogica";

// Sin red ni sesión: la hoja no llega a llamar a nada al pintarse en estático.
// F2-8: el cliente sale del contexto; aquí, dos clientes de mentira (panel y técnico) con las capacidades reales.
vi.mock("./hojaApi", async () => {
  const { createContext, useContext } = await import("react");
  const logica = await vi.importActual<typeof import("./hojaApiLogica")>("./hojaApiLogica");
  const panel = { capacidades: logica.CAPACIDADES_PANEL };
  const Ctx = createContext<unknown>(panel);
  return { ...logica, hojaApi: panel, nuevoUuid: () => "00000000-0000-4000-8000-000000000000", HojaApiContexto: Ctx, useHojaApi: () => useContext(Ctx) };
});

const { default: HojaRueda } = await import("./HojaRueda");
const { default: OperacionesRuedas } = await import("./OperacionesRuedas");
const { HojaApiContexto, CAPACIDADES_TECNICO } = await import("./hojaApi");
/** Pinta como en la web del técnico (cliente del operario). */
const comoTecnico = (el: ReturnType<typeof h>) => renderToStaticMarkup(h(HojaApiContexto.Provider, { value: { capacidades: CAPACIDADES_TECNICO } as never }, el));

const rueda = (codigo: string, eje: number, lado: string): RuedaPanel => ({
  posicionId: `p-${codigo}`, codigo, nombre: codigo, eje, lado, interiorExterior: null, x: null, y: null, w: null, h: null,
  montajeActualId: `m-${codigo}`,
  neumatico: { marca: "Goodyear", modelo: "KMAX D", medida: "315/70R22.5", dot: "2423", serie: "S-1", rfid: null, estado: "montado", profActualMm: 6.5 },
  revision: { profMm: 6, presionBar: 8.5, fecha: "2026-12-02", alerta: false, neumaticoAusente: false, noAccesible: false },
});
const op = (x: Partial<OperacionHoja>): OperacionHoja => ({
  id: 9, clientOpId: "c", rol: "tractora", codigoPosicion: "E1_IZQ", tipo: "DESMONTAJE", secuencia: 1, estado: "BORRADOR",
  estadoSync: null, aviso: null, datos: {}, profundidadMm: null, km: null, observaciones: null, version: 1, montajeEsperado: "m", ...x,
});
const comun = { assistanceId: 1, rol: "tractora" as const, matricula: "1234-KLM", onCerrar: () => {}, onCambio: () => {} };

describe("HojaRueda", () => {
  it("varias ruedas: una pestaña por rueda; sustitución con «Sale», «Entra», procedencias y fotos obligatorias en rojo", () => {
    const html = renderToStaticMarkup(h(HojaRueda, { ...comun, tipo: "SUSTITUCION", ruedas: [rueda("E1_IZQ", 1, "izq"), rueda("E1_DER", 1, "der")] }));
    expect(html).toContain("Sustitución · 2 ruedas");
    expect(html.match(/role="tab"/g)).toHaveLength(2);
    for (const t of ["Montado según TyreControl", "Sale", "Entra", "Almacén de la empresa (TyreControl)", "Proveedor externo", "Evidencias"]) expect(html).toContain(t);
    expect(html.match(/obligatoria</g)).toHaveLength(4);
    expect(html).toContain("Enviar a validar (2)");
    expect(html).toContain("Copiar estos datos a la otra rueda");
  });

  it("operación con destino propuesto desde Fase 0: pide confirmarlo", () => {
    const existente = op({ datos: { motivoDesmontaje: "rotura", destinoRetirado: "reciclaje_desecho" }, destinoPorConfirmar: true, destinoOriginal: "descartado" });
    const html = renderToStaticMarkup(h(HojaRueda, { ...comun, tipo: "DESMONTAJE", ruedas: [], existente: { op: existente, rueda: rueda("E1_IZQ", 1, "izq") } }));
    expect(html).toContain("(«descartado»)");
    expect(html).toContain("Confirmo este destino");
    expect(html).toContain("Reciclaje o desecho");
  });

  it("validada: no se edita (sin botones activos)", () => {
    const html = renderToStaticMarkup(h(HojaRueda, { ...comun, tipo: "REPARACION", ruedas: [], existente: { op: op({ tipo: "REPARACION", estado: "VALIDADA", estadoSync: "SIMULADA" }), rueda: rueda("E1_IZQ", 1, "izq") } }));
    expect(html).toContain("Simulacro · no enviada");
    expect(html).toMatch(/<fieldset disabled=""/);
  });
});

describe("OperacionesRuedas", () => {
  it("estado, secuencia, rueda, tipo, avisos y acciones por estado", () => {
    const html = renderToStaticMarkup(h(OperacionesRuedas, {
      assistanceId: 1, posiciones: [rueda("E1_IZQ", 1, "izq")], onEditar: () => {}, onCambio: () => {},
      operaciones: [
        op({ id: 1, aviso: "vehiculo_cambiado", secuencia: 2 }),
        op({ id: 2, tipo: "SUSTITUCION", codigoPosicion: "E1_DER", estado: "PENDIENTE_VALIDAR", destinoPorConfirmar: true, montajeEsperado: null }),
        op({ id: 3, estado: "ANULADA", motivoAnulacion: "duplicada" }),
      ],
    }));
    expect(html).toContain("E1 IZQ");
    expect(html).toContain("#2");
    expect(html).toContain('data-aviso="vehiculo_cambiado"');
    expect(html).toContain('data-aviso="destino_por_confirmar"');
    expect(html).toContain('data-aviso="sin_testigo"');
    expect(html).toContain("Pendiente de validar");
    expect(html).toContain("Anulada: duplicada");
    expect(html).toContain("Recomprobar");
    // Con el vehículo cambiado no se edita ni se envía hasta recomprobar.
    const filas = html.split("<li").slice(1);
    const cambiada = filas.find((f) => f.includes('data-aviso="vehiculo_cambiado"'))!;
    expect(cambiada).not.toContain(">Editar<");
    expect(cambiada).not.toContain("Enviar a validar");
    expect(cambiada).toContain(">Recomprobar<");
    // La pendiente de validar sí se edita (oficina), pero ya no se envía.
    const pendiente = filas.find((f) => f.includes("Pendiente de validar"))!;
    expect(pendiente).toContain(">Editar<");
    expect(pendiente).not.toContain("Enviar a validar");
    // La anulada, sin acciones.
    expect(filas.find((f) => f.includes("Anulada:"))).not.toContain("<button");
  });
});

describe("F2-8 · web del técnico", () => {
  it("hoja: aviso de las fotos que faltan, cámara del móvil y sin almacén de la empresa", () => {
    const html = comoTecnico(h(HojaRueda, { ...comun, tipo: "SUSTITUCION", ruedas: [], existente: {
      op: op({ tipo: "SUSTITUCION", datos: { entrante: { procedencia: "almacen_empresa_tc" } } }), rueda: rueda("E1_IZQ", 1, "izq"),
    } }));
    expect(html).toContain("data-fotos-faltan");
    expect(html).toMatch(/Faltan 4 fotos obligatorias: /);
    expect(html).toContain('accept="image/*"');
    expect(html).toContain('capture="environment"');
    expect(html).toContain("El almacén de la empresa solo se consulta desde la oficina");
    expect(html).not.toMatch(/<fieldset disabled=""/);
  });

  it("hoja: lo que está pendiente de validar ya no lo edita el técnico", () => {
    const html = comoTecnico(h(HojaRueda, { ...comun, tipo: "REPARACION", ruedas: [], existente: { op: op({ tipo: "REPARACION", estado: "PENDIENTE_VALIDAR" }), rueda: rueda("E1_IZQ", 1, "izq") } }));
    expect(html).toMatch(/<fieldset disabled=""/);
    expect(html).not.toContain("data-fotos-faltan");
    // En el panel (oficina) sí se edita.
    const panel = renderToStaticMarkup(h(HojaRueda, { ...comun, tipo: "REPARACION", ruedas: [], existente: { op: op({ tipo: "REPARACION", estado: "PENDIENTE_VALIDAR" }), rueda: rueda("E1_IZQ", 1, "izq") } }));
    expect(panel).not.toMatch(/<fieldset disabled=""/);
  });

  it("lista: solo editar y enviar su borrador; sin recomprobar, anular ni «sin testigo»", () => {
    const html = comoTecnico(h(OperacionesRuedas, {
      assistanceId: 1, posiciones: [rueda("E1_IZQ", 1, "izq")], onEditar: () => {}, onCambio: () => {},
      operaciones: [op({ id: 1, montajeEsperado: undefined }), op({ id: 2, codigoPosicion: "E1_DER", estado: "PENDIENTE_VALIDAR", montajeEsperado: undefined })],
    }));
    const filas = html.split("<li").slice(1);
    const borrador = filas.find((f) => f.includes(">Borrador<"))!;
    expect(borrador).toContain(">Editar<");
    expect(borrador).toContain("Enviar a validar");
    expect(html).not.toContain("Recomprobar");
    expect(html).not.toContain(">Anular<");
    expect(html).not.toContain('data-aviso="sin_testigo"');
    expect(filas.find((f) => f.includes("Pendiente de validar"))).not.toContain("<button");
  });
});
