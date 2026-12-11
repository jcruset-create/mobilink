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
vi.mock("./hojaApi", () => ({ hojaApi: {}, nuevoUuid: () => "00000000-0000-4000-8000-000000000000" }));

const { default: HojaRueda } = await import("./HojaRueda");
const { default: OperacionesRuedas } = await import("./OperacionesRuedas");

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
