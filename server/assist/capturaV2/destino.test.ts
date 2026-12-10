import { describe, expect, it } from "vitest";

import { decidirDestino, type Autorizacion } from "./destino.ts";

const M = 10 * 60_000;
const activa = (ids: number[]) => (id: number) => ids.includes(id);
const d = (t: number, autorizaciones: Autorizacion[], act = [1, 2, 3]) =>
  decidirDestino({ recibidoMs: t, autorizaciones, margenMs: M, activa: activa(act) });

describe("C3a · a qué captura va un mensaje", () => {
  it("sin ninguna autorización en ventana: no es de la v2", () => {
    expect(d(1_000, [])).toEqual({ tipo: "ninguno" });
    // Cerrada hace más del margen
    expect(d(100 * 60_000, [{ sesionId: 1, desdeMs: 0, hastaMs: 60_000 }])).toEqual({ tipo: "ninguno" });
    // Abierta DESPUÉS de que llegara el mensaje
    expect(d(1_000, [{ sesionId: 1, desdeMs: 5_000, hastaMs: null }])).toEqual({ tipo: "ninguno" });
  });

  it("una captura abierta, sin cambios cerca: automático", () => {
    expect(d(5_000, [{ sesionId: 1, desdeMs: 0, hastaMs: null }])).toEqual({ tipo: "captura", sesionId: 1 });
  });

  it("después de cerrar o pausar, dentro del margen: sin asignar con esa candidata", () => {
    expect(d(65_000, [{ sesionId: 1, desdeMs: 0, hastaMs: 60_000 }])).toEqual({ tipo: "sin_asignar", motivo: "tras_cierre", candidatas: [1] });
    // Justo en el instante del cierre ya no está cubierto
    expect(d(60_000, [{ sesionId: 1, desdeMs: 0, hastaMs: 60_000 }]).tipo).toBe("sin_asignar");
  });

  it("cambio de captura dentro del margen: ambiguo aunque la hora caiga en la nueva", () => {
    const a = [{ sesionId: 1, desdeMs: 0, hastaMs: 60_000 }, { sesionId: 2, desdeMs: 60_000, hastaMs: null }];
    expect(d(90_000, a)).toEqual({ tipo: "sin_asignar", motivo: "ambiguo", candidatas: [1, 2] });
    // Pasado el margen del cierre de la 1, ya es solo la 2
    expect(d(60_000 + M + 1, a)).toEqual({ tipo: "captura", sesionId: 2 });
  });

  it("pausar y reanudar la MISMA captura no la vuelve ambigua", () => {
    const a = [{ sesionId: 1, desdeMs: 0, hastaMs: 60_000 }, { sesionId: 1, desdeMs: 120_000, hastaMs: null }];
    expect(d(130_000, a)).toEqual({ tipo: "captura", sesionId: 1 });
    // En el hueco de la pausa: sin asignar
    expect(d(90_000, a)).toEqual({ tipo: "sin_asignar", motivo: "tras_cierre", candidatas: [1] });
  });

  it("cubierto pero la captura ya no está activa (se cerró después): sin asignar", () => {
    expect(d(5_000, [{ sesionId: 1, desdeMs: 0, hastaMs: 60_000 }], [])).toEqual({ tipo: "sin_asignar", motivo: "captura_no_activa", candidatas: [1] });
  });

  it("mensajes fuera de orden: cada uno se decide por su hora y da lo mismo al reprocesar", () => {
    const a = [{ sesionId: 1, desdeMs: 0, hastaMs: 60_000 }, { sesionId: 2, desdeMs: 60_000 + 2 * M, hastaMs: null }];
    const tardes = [70_000, 10_000, 60_000 + 3 * M, 30_000];
    const r1 = tardes.map((t) => d(t, a, [2]));
    const r2 = [...tardes].reverse().map((t) => d(t, a, [2])).reverse();
    expect(r1).toEqual(r2);
    expect(r1.map((x) => x.tipo)).toEqual(["sin_asignar", "sin_asignar", "captura", "sin_asignar"]);
  });

  it("con margen 0, el cierre es exacto", () => {
    const r = decidirDestino({ recibidoMs: 60_001, autorizaciones: [{ sesionId: 1, desdeMs: 0, hastaMs: 60_000 }], margenMs: 0, activa: () => true });
    expect(r).toEqual({ tipo: "ninguno" });
  });
});
