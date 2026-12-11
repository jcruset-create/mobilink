/**
 * Antes del piloto: Salidas y el alta desde la bandeja de WhatsApp también van
 * con clave de idempotencia (A2). Con el alta segura apagada en el servidor la
 * cabecera se ignora y todo sigue como antes.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { claveValida } from "./config.ts";

const leer = (r: string) => readFileSync(new URL(r, import.meta.url), "utf8");
const SALIDAS = leer("../../../src/modules/workplanner/SalidasPage.tsx");
const BANDEJA = leer("../../../src/components/WhatsAppInboxView.tsx");
const APP = leer("../../../src/SeaTarragonaV1.tsx");

describe("Salidas con clave de idempotencia", () => {
  it("una clave por salida, la misma en los reintentos, y se olvida al crearse", () => {
    expect(SALIDAS).toContain("claveSalidaRef.current ??= crypto.randomUUID();");
    expect(SALIDAS).toContain("}, { claveIdempotencia: claveSalidaRef.current });");
    expect(SALIDAS).toMatch(/claveIdempotencia: claveSalidaRef\.current \}\);\s*claveSalidaRef\.current = null;/);
  });
  it("doble pulsación: la segunda no sale mientras la primera está en camino", () => {
    expect(SALIDAS).toMatch(/async function crear\(\) \{\s*if \(enviandoRef\.current\) return;/);
  });
  it("sin respuesta → «no sabemos», sin reintento automático", () => {
    expect(SALIDAS).toContain("No sabemos si la salida se ha creado");
  });
});

describe("Alta desde la bandeja con clave estable por borrador", () => {
  it("la clave sale del borrador (o del mensaje) y tiene un formato que el servidor acepta", () => {
    expect(BANDEJA).toContain("`bandeja-borrador-${msg.draft_id}`");
    expect(BANDEJA).toContain("`bandeja-mensaje-${msg.id}`");
    expect(claveValida("bandeja-borrador-1")).toBe(true);
    expect(claveValida("bandeja-mensaje-1")).toBe(true);
  });
  it("se pasa al alta y el error ya no se pierde en silencio", () => {
    expect(APP).toContain("roadside.createRoadsideAssistance(draft, { claveIdempotencia: claveAlta })");
    expect(APP).toContain("No se ha podido confirmar el alta desde la bandeja");
  });
});
