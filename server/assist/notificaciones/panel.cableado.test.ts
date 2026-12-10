import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * A3 en el panel: con `VITE_AVISOS_PANEL` sin definir, la ficha y el diario
 * enseñan exactamente lo de siempre. Se comprueba leyendo el fuente (aquí y
 * no en `src/`, que no tiene los tipos de Node).
 */
describe("A3 · apagado no cambia nada", () => {
  const vista = readFileSync(new URL("../../../src/components/RoadsideAssistanceView.tsx", import.meta.url).pathname, "utf8");
  const roadside = readFileSync(new URL("../../../src/modules/useRoadside.ts", import.meta.url).pathname, "utf8");
  const activo = readFileSync(new URL("../../../src/modules/avisosWhatsapp/activo.ts", import.meta.url).pathname, "utf8");

  it("el interruptor es VITE_AVISOS_PANEL=1 exacto", () => {
    expect(activo).toContain('import.meta.env.VITE_AVISOS_PANEL === "1"');
  });

  it("la ficha conserva el bloque de siempre en la rama apagada", () => {
    const i = vista.indexOf("{AVISOS_PANEL ? (");
    expect(i).toBeGreaterThan(-1);
    const rama = vista.slice(i, vista.indexOf(")}", vista.indexOf("renderWaStatus(assistance.waStatus", i)));
    expect(rama).toContain("<AvisosWhatsapp asistencia={assistance}");
    expect(rama).toContain("WhatsApp seguimiento:");
    expect(rama).toContain("`enviado ${formatTime(");
  });

  it("los mensajes del diario de siempre siguen en la rama apagada", () => {
    expect(roadside.match(/AVISOS_PANEL\s*\?\s*textoEnvioLegado\(/g)?.length).toBe(4);
    expect(roadside.match(/: `WhatsApp seguimiento enviado a/g)?.length).toBe(4);
  });
});
