/**
 * Botón «Abrir» del panel: INC-01 (el modo es el de la operación), INC-09
 * (mensajes por fase, nunca «puerta abierta») e INC-07 (doble clic).
 *
 * OJO (INC-07): esto prueba la GUARDA SÍNCRONA en aislamiento. La prueba de
 * doble clic en el navegador real sigue pendiente de verificación
 * independiente; no se da por superada con esto.
 */
import { describe, expect, it } from "vitest";
import { EnvioUnico, mensajeAperturaPanel, modoDeLaOperacion } from "./aperturaPanel";

const etiquetas = { etiquetaResultado: "Orden enviada" };
const enviada = { outcome: "sent", decision: "granted", phase: "impulse_confirmed", executionStatus: "succeeded", message: "x" } as const;

describe("INC-01 · modo de la operación", () => {
  it("usa el modo que devuelve la operación; sin él, «desconocido» (nunca el de la página)", () => {
    expect(modoDeLaOperacion({ decision: "granted", executionMode: "real" })).toBe("real");
    expect(modoDeLaOperacion({ decision: "granted", executionMode: "simulacion" })).toBe("simulacion");
    expect(modoDeLaOperacion({ decision: "granted", executionMode: null })).toBe("desconocido");
    expect(modoDeLaOperacion({ decision: "granted" })).toBe("desconocido");
    expect(modoDeLaOperacion({ decision: "denied", executionMode: "real" })).toBeNull();
  });

  it("SIMULACIÓN dice que no hubo impulso real; REAL dice «confirmada por el dispositivo» y «apertura física no verificada»", () => {
    const sim = mensajeAperturaPanel("Puerta principal", { ...enviada, executionMode: "simulacion" }, etiquetas);
    expect(sim.bien).toBe(true);
    expect(sim.texto).toMatch(/\[SIMULACIÓN\]/);
    expect(sim.texto).toMatch(/No se ha generado ningún impulso eléctrico real/);
    const real = mensajeAperturaPanel("Puerta principal", { ...enviada, executionMode: "real" }, etiquetas);
    expect(real.texto).toMatch(/\[REAL\]/);
    expect(real.texto).toMatch(/Orden de apertura confirmada por el dispositivo/);
    expect(real.texto).toMatch(/Impulso confirmado\. Apertura física no verificada/);
    const nose = mensajeAperturaPanel("Puerta principal", { ...enviada, executionMode: null }, etiquetas);
    expect(nose.texto).toMatch(/\[MODO DESCONOCIDO\]/);
    for (const m of [sim, real, nose]) expect(m.texto).not.toMatch(/puerta abierta/i);
  });

  it("una repetición dice que es la misma pulsación y conserva el modo de entonces", () => {
    const rep = mensajeAperturaPanel("P", { ...enviada, executionMode: "simulacion", repeated: true }, etiquetas);
    expect(rep.texto).toMatch(/\[SIMULACIÓN\]/);
    expect(rep.texto).toMatch(/misma pulsación/);
  });

  it("aviso de LABORATORIO cuando el equipo lo está", () => {
    expect(mensajeAperturaPanel("P", { ...enviada, executionMode: "simulacion" }, { ...etiquetas, etapa: "lab" }).texto).toMatch(/LABORATORIO/);
  });
});

describe("INC-09 · mensajes por fase", () => {
  const fallo = (phase: string, executionStatus: string) =>
    mensajeAperturaPanel("P", { outcome: "error", decision: "granted", executionMode: "real", phase: phase as never, executionStatus: executionStatus as never, message: "m" }, { etiquetaResultado: "Error" });

  it("no enviada, sin confirmar, interrumpida y desconocida se distinguen; las inciertas piden comprobar antes de repetir", () => {
    expect(fallo("not_sent", "failed").texto).toMatch(/NO ha salido/);
    expect(fallo("impulse_not_confirmed", "timeout").texto).toMatch(/NO confirmó el impulso/);
    expect(fallo("interrupted", "timeout").texto).toMatch(/interrumpió/);
    expect(fallo("unknown", "timeout").texto).toMatch(/puede haber llegado o no/);
    expect(fallo("unknown", "timeout").texto).toMatch(/Comprueba el equipo antes de volver a pulsar/);
    expect(fallo("not_sent", "failed").texto).not.toMatch(/Comprueba el equipo/);
    for (const f of ["not_sent", "impulse_not_confirmed", "interrupted", "unknown", "rejected"]) expect(fallo(f, "failed").bien).toBe(false);
  });

  it("denegada: sin modo, con su motivo", () => {
    const m = mensajeAperturaPanel("P", { outcome: "denied", decision: "denied", executionMode: null, phase: "denied", executionStatus: "not_attempted", message: "Otra orden en curso." }, { etiquetaResultado: "Denegada", etiquetaMotivo: "Otra orden en curso en la puerta" });
    expect(m.bien).toBe(false);
    expect(m.texto).not.toMatch(/SIMULACIÓN|REAL/);
    expect(m.texto).toMatch(/Otra orden en curso en la puerta/);
  });
});

describe("INC-07 · doble clic (guarda síncrona)", () => {
  it("dos clics en el mismo instante: UNA sola llamada; el segundo recibe null sin llamar a nada", async () => {
    const guarda = new EnvioUnico();
    let llamadas = 0;
    let soltar!: () => void;
    const fn = () => {
      llamadas++;
      return new Promise<string>((r) => (soltar = () => r("hecho")));
    };
    const a = guarda.ejecutar(fn);
    const b = guarda.ejecutar(fn);
    expect(guarda.ocupado).toBe(true);
    expect(await b).toBeNull();
    soltar();
    expect(await a).toBe("hecho");
    expect(llamadas).toBe(1);
    expect(guarda.ocupado).toBe(false);
  });

  it("tras un error la guarda se libera (no se queda bloqueada), y nunca reintenta sola", async () => {
    const guarda = new EnvioUnico();
    let llamadas = 0;
    await expect(guarda.ejecutar(async () => { llamadas++; throw new Error("red"); })).rejects.toThrow("red");
    expect(guarda.ocupado).toBe(false);
    expect(llamadas).toBe(1);
    expect(await guarda.ejecutar(async () => ++llamadas)).toBe(2);
  });
});
