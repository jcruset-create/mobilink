import { describe, expect, it } from "vitest";

import { enLinea, rutaPdf } from "./cola.ts";

describe("cola de impresión", () => {
  it("una impresora está en línea si ha dado señales hace menos de 45 s", () => {
    const ahora = Date.parse("2026-11-30T12:00:00Z");
    expect(enLinea("2026-11-30T11:59:30Z", ahora)).toBe(true);
    expect(enLinea("2026-11-30T11:59:00Z", ahora)).toBe(false);
    expect(enLinea(null, ahora)).toBe(false);
  });

  it("la ruta del PDF de cada trabajo", () => {
    const base = { id: "t", revision_id: null, tecnico_id: null, fecha: null, filtro_empresa_id: null, descripcion: null };
    expect(rutaPdf({ ...base, tipo: "revision", revision_id: "abc" })).toBe("/api/tyrecontrol/informes/revision/abc/pdf");
    expect(rutaPdf({ ...base, tipo: "dia", tecnico_id: "u1", fecha: "2026-11-30" }))
      .toBe("/api/tyrecontrol/informes/revisiones-dia/pdf?tecnico=u1&fecha=2026-11-30");
    expect(rutaPdf({ ...base, tipo: "dia", tecnico_id: "u1", fecha: "2026-11-30", filtro_empresa_id: "e9" }))
      .toBe("/api/tyrecontrol/informes/revisiones-dia/pdf?tecnico=u1&fecha=2026-11-30&empresa=e9");
    expect(rutaPdf({ ...base, tipo: "dia" })).toBeNull();
  });
});
