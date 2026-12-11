/**
 * F2-2 · D3 — La vista del técnico es una lista blanca: posición, marca,
 * medida, modelo, DOT, identificación y última profundidad. Nada más.
 */
import { describe, expect, it } from "vitest";

import type { EstadoVehiculoTc, PosicionTc } from "./types.ts";
import { vistaTecnicoVehiculo } from "./vistaTecnico.ts";

const SECRETOS = ["EMPRESA-SECRETA", "1234ABC", "simulacro", "precio", "coste", "km", "https://foto"];

function posicion(over: Partial<PosicionTc> = {}): PosicionTc {
  return {
    posicionId: "p-1", codigoPosicion: "E1_IZQ", nombre: "Eje 1 izquierda", eje: 1, lado: "IZQ", interiorExterior: null,
    ordenVisual: 2, montajeActualId: "montaje-secreto", fechaMontaje: "2026-01-01", kmMontaje: 123456,
    neumatico: {
      neumaticoId: "neu-secreto", marca: "Michelin", modelo: "X Line", medida: "315/70R22.5", dot: "2324",
      numeroSerie: "SN1", rfid: "RF1", estado: "montado", profundidadActualMm: 12.5, reesculturado: true, giradoEnLlanta: false,
    },
    ultimaRevision: {
      fecha: "2026-11-01", profundidadMm: 11, ultimaPresionBar: 8.5, estadoVisual: "ok", alertaGenerada: true,
      noAccesible: false, neumaticoAusente: false, fotoUrl: "https://foto/secreta.jpg",
    },
    ...over,
  };
}

/** Un estado completo de TC, con todo lo que NO debe llegar al técnico. */
function estado(posiciones: PosicionTc[]): EstadoVehiculoTc & Record<string, unknown> {
  return {
    vehiculo: { id: "veh", matricula: "1234ABC", empresaId: "EMPRESA-SECRETA", empresaNombre: "EMPRESA-SECRETA" } as never,
    ejes: [],
    posiciones,
    resumen: { posiciones: 1, montados: 1, alertas: 1, profundidadMinimaMm: 3, ultimaRevisionFecha: "2026-11-01" },
    simulacro: { precio: 100, coste: 50 },
  };
}

/** Todas las claves (con su ruta) de un objeto, en profundidad. */
function claves(o: unknown, pre = ""): string[] {
  if (o == null || typeof o !== "object") return [];
  if (Array.isArray(o)) return o.flatMap((x) => claves(x, `${pre.replace(/\.$/, "")}[]`));
  return Object.entries(o).flatMap(([k, v]) => [`${pre}${k}`, ...claves(v, `${pre}${k}.`)]);
}

describe("D3 · vista del técnico (lista blanca)", () => {
  it("solo salen los campos permitidos, con los valores de TC", () => {
    const v = vistaTecnicoVehiculo(estado([posicion()]));
    expect(v).toEqual({
      posiciones: [{
        posicionId: "p-1", codigo: "E1_IZQ", eje: 1, lado: "IZQ", interiorExterior: null,
        neumatico: {
          marca: "Michelin", modelo: "X Line", medida: "315/70R22.5", dot: "2324",
          identificacion: { numeroSerie: "SN1", rfid: "RF1" },
        },
        ultimaProfundidad: { mm: 12.5, origen: "actual", fecha: null },
      }],
    });
  });

  it("ninguna clave fuera de la lista blanca, ni valores de empresa, vehículo, económicos o simulacro", () => {
    const v = vistaTecnicoVehiculo(estado([posicion(), posicion({ posicionId: "p-2", codigoPosicion: "E2_DER_EXT", neumatico: null })]));
    const permitidas = new Set([
      "posiciones", "posiciones[]posicionId", "posiciones[]codigo", "posiciones[]eje", "posiciones[]lado", "posiciones[]interiorExterior",
      "posiciones[]neumatico", "posiciones[]neumatico.marca", "posiciones[]neumatico.modelo", "posiciones[]neumatico.medida",
      "posiciones[]neumatico.dot", "posiciones[]neumatico.identificacion", "posiciones[]neumatico.identificacion.numeroSerie",
      "posiciones[]neumatico.identificacion.rfid", "posiciones[]ultimaProfundidad", "posiciones[]ultimaProfundidad.mm",
      "posiciones[]ultimaProfundidad.origen", "posiciones[]ultimaProfundidad.fecha",
    ]);
    for (const k of claves(v)) expect(permitidas.has(k), `clave no permitida: ${k}`).toBe(true);
    const texto = JSON.stringify(v);
    for (const s of [...SECRETOS, "montaje-secreto", "neu-secreto", "123456", "8.5"]) expect(texto).not.toContain(s);
  });

  it("un campo nuevo en el estado de TC no llega solo", () => {
    const p = posicion() as PosicionTc & Record<string, unknown>;
    p.empresaId = "EMPRESA-SECRETA";
    (p.neumatico as unknown as Record<string, unknown>).precioCompra = 999;
    const texto = JSON.stringify(vistaTecnicoVehiculo(estado([p])));
    expect(texto).not.toContain("EMPRESA-SECRETA");
    expect(texto).not.toContain("999");
  });

  it("última profundidad: la actual de TC; si no hay, la de la última revisión con su fecha; si no, null", () => {
    const sinActual = posicion();
    sinActual.neumatico!.profundidadActualMm = null;
    expect(vistaTecnicoVehiculo(estado([sinActual])).posiciones[0].ultimaProfundidad).toEqual({ mm: 11, origen: "revision", fecha: "2026-11-01" });

    const ausente = posicion();
    ausente.neumatico!.profundidadActualMm = null;
    ausente.ultimaRevision!.neumaticoAusente = true;
    expect(vistaTecnicoVehiculo(estado([ausente])).posiciones[0].ultimaProfundidad).toBeNull();

    const vacia = posicion({ neumatico: null });
    expect(vistaTecnicoVehiculo(estado([vacia])).posiciones[0]).toMatchObject({ neumatico: null, ultimaProfundidad: null });
  });

  it("ordena por el orden visual de TC y aguanta un estado vacío", () => {
    const v = vistaTecnicoVehiculo(estado([posicion({ posicionId: "b", ordenVisual: 5 }), posicion({ posicionId: "a", ordenVisual: 1 })]));
    expect(v.posiciones.map((p) => p.posicionId)).toEqual(["a", "b"]);
    expect(vistaTecnicoVehiculo(null)).toEqual({ posiciones: [] });
  });
});
