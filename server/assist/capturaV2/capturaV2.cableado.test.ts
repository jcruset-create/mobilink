/**
 * Captura v2 (C3a) · lo que se engancha en index.ts y en Central Pro, leído
 * del código: apagado por defecto, ganchos mínimos y en su sitio.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { capturaV2Activa, margenMs, caducidadBorradorMs, conservacionMs, normalizarTelefono, enmascararTelefono } from "./config.ts";

const index = readFileSync(new URL("../../index.ts", import.meta.url), "utf8");
const central = readFileSync(new URL("../../connect/backoffice.ts", import.meta.url), "utf8");

describe("captura v2 · interruptor y configuración", () => {
  it("apagada salvo con exactamente «1»", () => {
    expect(capturaV2Activa({})).toBe(false);
    expect(capturaV2Activa({ ASSIST_CAPTURA_V2: "true" })).toBe(false);
    expect(capturaV2Activa({ ASSIST_CAPTURA_V2: "1" })).toBe(true);
  });

  it("valores por defecto: 10 min de margen, 72 h de borrador, 30 días de conservación", () => {
    expect(margenMs({})).toBe(10 * 60_000);
    expect(margenMs({ ASSIST_CAPTURA_MARGEN_MIN: "0" })).toBe(0);
    expect(caducidadBorradorMs({})).toBe(72 * 3_600_000);
    expect(conservacionMs({})).toBe(30 * 86_400_000);
  });

  it("teléfonos: E.164 y enmascarados en lo que se enseña", () => {
    expect(normalizarTelefono("whatsapp:+34600111222")).toBe("+34600111222");
    expect(normalizarTelefono("0034 600 111 222")).toBe("+34600111222");
    expect(normalizarTelefono("600111222")).toBe("+34600111222");
    expect(normalizarTelefono("hola")).toBeNull();
    expect(enmascararTelefono("+34600111222")).not.toContain("600111");
  });
});

describe("captura v2 · cableado en index.ts", () => {
  it("el esquema solo se prepara con el interruptor, y la v2 solo se enciende si salió bien", () => {
    expect(index).toMatch(/capturaV2Activa\(\)\s*\?\s*prepararEsquema\("Captura WhatsApp v2", async \(\) => \{ await initCapturaV2\(\); marcarEsquemaListo\(true\); \}\)\s*:\s*undefined/);
  });

  it("el webhook pregunta a la v2 DESPUÉS de citas y recobros y ANTES de la captura tradicional", () => {
    const v2 = index.indexOf("if (await procesarEntradaV2({ payload: req.body, whatsappMessageId: msgId, recibidoMs: now }))");
    const citas = index.indexOf("intencionDeRespuesta({");
    const recobros = index.indexOf("[Recobros] respuesta WhatsApp registrada");
    const v1 = index.indexOf("SELECT id, job_id FROM whatsapp_capture_sessions WHERE status = 'ACTIVE' LIMIT 1");
    expect(v2).toBeGreaterThan(-1);
    expect(v2).toBeGreaterThan(citas);
    expect(v2).toBeGreaterThan(recobros);
    expect(v2).toBeLessThan(v1);
  });

  it("las cuatro rutas de la captura tradicional que cambian una sesión rechazan las v2", () => {
    for (const ruta of ["close", "reopen", "reanalyze", "apply"]) {
      const i = index.indexOf(`app.post("/api/whatsapp-capture/sessions/:id/${ruta}"`);
      expect(i, ruta).toBeGreaterThan(-1);
      expect(index.slice(i, i + 400), ruta).toContain("if (await esCapturaAssistV2(req.params.id)) return res.status(409).json(RESPUESTA_V2);");
    }
  });

  it("el alta desde un borrador va por A2 con el vínculo dentro de la transacción, o no se crea", () => {
    const i = index.indexOf("if (body.borradorCapturaId != null) {");
    const alta = index.indexOf("const alta = await altaIdempotente(peticionIdem", i);
    expect(i).toBeGreaterThan(-1);
    const bloque = index.slice(i, alta);
    expect(bloque).toContain("CAPTURA_V2_APAGADA");
    expect(bloque).toContain("ALTA_SIN_CLAVE");
    expect(bloque).toContain("peticionIdem!.enTransaccion = (c, fila) =>");
    expect(index).toContain("if (error instanceof ErrorVinculo) {");
  });

  it("las rutas v2 se montan con el rol de oficina y la sesión personal del panel", () => {
    expect(index).toContain('createCapturaV2Router({ proteger: requireSupervisorRole, usuarioDelPanel: (req) => getAssistPanelUser(req) })');
  });
});

describe("captura v2 · guarda mínima en Central Pro", () => {
  it("las cinco rutas por id de Central no ven las capturas de Assist v2; /start y /active no cambian", () => {
    for (const ruta of [
      'router.get("/whatsapp-capture/:id/workshops"',
      'router.get("/whatsapp-capture/:id",',
      'router.post("/whatsapp-capture/:id/close"',
      'router.post("/whatsapp-capture/:id/link"',
      'router.post("/whatsapp-capture/:id/analyze"',
    ]) {
      const i = central.indexOf(ruta);
      expect(i, ruta).toBeGreaterThan(-1);
      const cuerpo = central.slice(i, central.indexOf("\n", central.indexOf("\n", i) + 1));
      expect(cuerpo, ruta).toContain('if (await esCapturaAssistV2(req.params.id)) return err(res, 404, "not_found", "Sesión no encontrada");');
    }
    expect(central.match(/esCapturaAssistV2\(/g)).toHaveLength(5);
  });
});
