import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { tallerAlCrear } from "./tallerAlCrear.ts";

describe("tallerAlCrear", () => {
  it("usuario con taller fijo → su taller", () => {
    expect(tallerAlCrear({ esAdmin: false, tallerId: 2 })).toBe(2);
  });
  it("administrador → sin taller (no se adivina)", () => {
    expect(tallerAlCrear({ esAdmin: true, tallerId: 2 })).toBeNull();
  });
  it("sin usuario del panel (token de administrador) → sin taller", () => {
    expect(tallerAlCrear(null)).toBeNull();
  });
  it("usuario sin taller ni admin → sin taller", () => {
    expect(tallerAlCrear({ esAdmin: false, tallerId: null })).toBeNull();
  });
  it("valores raros no se escriben", () => {
    expect(tallerAlCrear({ esAdmin: false, tallerId: 0 })).toBeNull();
    expect(tallerAlCrear({ esAdmin: false, tallerId: 1.5 })).toBeNull();
  });
});

describe("index.ts aplica la regla al crear, sin tocar lo que ya existe", () => {
  const src = readFileSync(path.resolve(__dirname, "../index.ts"), "utf8");
  const i = src.indexOf('app.post("/api/roadside-assistances", requireSupervisorRole');
  const cuerpo = src.slice(i, src.indexOf("\napp.", i + 10));
  it("usa tallerAlCrear con el usuario del panel", () => {
    expect(cuerpo).toContain("tallerAlCrear(await getAssistPanelUser(req))");
  });
  it("solo escribe si la recién creada no tiene taller", () => {
    expect(cuerpo).toMatch(/SET "tallerId" = \$2, "tallerOrigen" = 'alta_usuario' WHERE id = \$1 AND "tallerId" IS NULL/);
  });
});
