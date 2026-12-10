/**
 * El envío del seguimiento que falla DESPUÉS de tener permiso (una vez por
 * alta): se distingue «no salió» (4xx) de «no se sabe» (sin respuesta o 5xx).
 * En ninguno de los dos casos se reintenta solo.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubEnv("VITE_SUPABASE_URL", "https://dummy.supabase.co");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "dummy");
});

vi.mock("./workshopApi", () => ({
  API_BASE: "",
  getAdminHeaders: (h: Record<string, string>) => h,
  fetchWithTimeout: (...args: unknown[]) => (globalThis.fetch as (...a: unknown[]) => unknown)(...args),
}));

import { ErrorEnvioSeguimiento, sendRoadsideTrackingWhatsappInBackend } from "./roadsideAssistanceApi";

const respuesta = (status: number, cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status, headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("seguimiento que falla tras el permiso", () => {
  it("4xx → no salió seguro", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respuesta(400, { error: "Falta el teléfono" })));
    const e = await sendRoadsideTrackingWhatsappInBackend(1).catch((x) => x);
    expect(e).toBeInstanceOf(ErrorEnvioSeguimiento);
    expect(e.incierto).toBe(false);
    expect(e.message).toBe("Falta el teléfono");
  });

  it("5xx → no se sabe (pudo salir antes de fallar el servidor)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respuesta(502, {})));
    const e = await sendRoadsideTrackingWhatsappInBackend(1).catch((x) => x);
    expect(e.incierto).toBe(true);
  });

  it("sin respuesta (corte, tiempo agotado) → no se sabe", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const e = await sendRoadsideTrackingWhatsappInBackend(1).catch((x) => x);
    expect(e).toBeInstanceOf(ErrorEnvioSeguimiento);
    expect(e.incierto).toBe(true);
  });

  it("una sola llamada: nunca se reintenta solo", async () => {
    const f = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    vi.stubGlobal("fetch", f);
    await sendRoadsideTrackingWhatsappInBackend(1).catch(() => null);
    expect(f).toHaveBeenCalledTimes(1);
  });
});
