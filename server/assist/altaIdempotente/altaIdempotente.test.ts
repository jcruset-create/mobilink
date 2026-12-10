import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { altaIdempotenteActiva, claveValida } from "./config.ts";
import { huellaDelAlta } from "./huella.ts";
import { identidadDelAlta } from "./identidad.ts";
import { usuarioDeToken } from "../../../src/modules/altaSegura.ts";

describe("alta idempotente · interruptor y clave", () => {
  it("apagada salvo con exactamente «1»", () => {
    expect(altaIdempotenteActiva({})).toBe(false);
    expect(altaIdempotenteActiva({ ASSIST_ALTA_IDEMPOTENTE: "true" })).toBe(false);
    expect(altaIdempotenteActiva({ ASSIST_ALTA_IDEMPOTENTE: "0" })).toBe(false);
    expect(altaIdempotenteActiva({ ASSIST_ALTA_IDEMPOTENTE: "1" })).toBe(true);
  });

  it("solo acepta claves largas y sin caracteres raros", () => {
    expect(claveValida("8f14e45f-ceea-467a-9d1b-123456789abc")).toBe(true);
    expect(claveValida("corta")).toBe(false);
    expect(claveValida("x".repeat(101))).toBe(false);
    expect(claveValida("clave con espacios 1234567")).toBe(false);
    expect(claveValida("../../etc/passwd/aaaaaaaa")).toBe(false);
    expect(claveValida(undefined)).toBe(false);
  });
});

describe("alta idempotente · huella", () => {
  it("el orden de los campos, los espacios y los vacíos no cuentan", () => {
    const a = huellaDelAlta({ plate: "1234ABC", customerName: "Ana  Pérez ", notes: "" });
    const b = huellaDelAlta({ customerName: "Ana Pérez", plate: "1234ABC" });
    expect(a).toBe(b);
  });

  it("un dato distinto da otra huella", () => {
    expect(huellaDelAlta({ plate: "1234ABC" })).not.toBe(huellaDelAlta({ plate: "1234ABD" }));
    expect(huellaDelAlta({ backoffice: { a: 1 } })).not.toBe(huellaDelAlta({ backoffice: { a: 2 } }));
  });
});

describe("alta idempotente · identidad", () => {
  it("con sesión: el usuario y su taller", async () => {
    expect(await identidadDelAlta({ adminToken: undefined }, async () => ({ userId: "u1", tallerId: 7 })))
      .toEqual({ usuario: "usuario:u1", ambito: "taller:7" });
    expect(await identidadDelAlta({ adminToken: undefined }, async () => ({ userId: "u1", tallerId: null })))
      .toEqual({ usuario: "usuario:u1", ambito: "sin_taller" });
  });

  it("con contraseña del panel: un resumen de la contraseña, nunca la contraseña", async () => {
    const i = await identidadDelAlta({ adminToken: encodeURIComponent("contraseña secreta") }, async () => null);
    expect(i?.usuario).toMatch(/^credencial:[0-9a-f]{32}$/);
    expect(i?.usuario).not.toContain("secreta");
  });

  it("sin nada: sin identidad (el alta sigue sin idempotencia)", async () => {
    expect(await identidadDelAlta({ adminToken: "" }, async () => null)).toBeNull();
    expect(await identidadDelAlta({ adminToken: undefined }, async () => { throw new Error("sin sesión"); })).toBeNull();
  });

  it("el navegador guarda los pendientes por usuario de la sesión", () => {
    const jwt = (sub: string) => `x.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.y`;
    expect(usuarioDeToken(jwt("8f14e45f-ceea"))).toBe("8f14e45f-ceea");
    expect(usuarioDeToken(null)).toBe("panel");
    expect(usuarioDeToken("no-es-un-jwt")).toBe("panel");
  });
});

/* ── Guardas sobre server/index.ts ─────────────────────────────────────── */

const CODIGO = readFileSync(new URL("../../index.ts", import.meta.url).pathname, "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, " ")
  .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

function alta(): string {
  const i = CODIGO.indexOf('app.post("/api/roadside-assistances", requireSupervisorRole');
  expect(i).toBeGreaterThan(-1);
  const fin = CODIGO.indexOf('app.put("/api/roadside-assistances/:id"', i);
  return CODIGO.slice(i, fin);
}

function completar(): string {
  const i = CODIGO.indexOf("async function completarAltaAsistencia(");
  expect(i).toBeGreaterThan(-1);
  return CODIGO.slice(i, CODIGO.indexOf('app.post("/api/roadside-assistances"', i));
}

describe("cableado del alta idempotente en index.ts", () => {
  it("apagada no se lee la cabecera: la petición idempotente es null", () => {
    expect(alta()).toMatch(/const peticionIdem(?:: PeticionIdempotente \| null)? = altaIdempotenteActiva\(\)\s*\?[\s\S]*?:\s*null;/);
  });

  it("un reintento responde ANTES de cualquier efecto: taller, diario, push, eventos, ocupación", () => {
    const a = alta();
    const repetida = a.indexOf('if (alta.tipo === "repetida")');
    const conflicto = a.indexOf('if (alta.tipo === "conflicto")');
    expect(repetida).toBeGreaterThan(-1);
    expect(conflicto).toBeGreaterThan(-1);
    // Los efectos están todos en completarAltaAsistencia, que se llama después.
    const llamada = a.indexOf("await completarAltaAsistencia(assistance, contextoAlta");
    expect(llamada).toBeGreaterThan(repetida);
    expect(llamada).toBeGreaterThan(conflicto);
    for (const efecto of ['"tallerId" = $2', "registrarEventoAsistencia(", "sendFcmNotification(", "INSERT INTO roadside_assistance_events", "syncTechRoadsideOccupation(", "upsertBackoffice("]) {
      expect(a.includes(efecto) ? a.indexOf(efecto) : Infinity, `${efecto} fuera de completarAltaAsistencia`).toBeGreaterThan(llamada);
      expect(completar(), efecto).toContain(efecto);
    }
  });

  it("se conserva el taller de quien crea (cambio reciente de main) en el alta nueva", () => {
    expect(alta()).toContain("tallerDelCreador: tallerAlCrear(usuarioDelPanel)");
    expect(completar()).toMatch(/"tallerOrigen" = 'alta_usuario' WHERE id = \$1 AND "tallerId" IS NULL/);
  });

  it("al repetir el final (recuperación) nada se duplica: historial con NOT EXISTS, push una vez, Back Office solo si no hay", () => {
    const c = completar();
    expect(c).toMatch(/INSERT INTO roadside_assistance_events[\s\S]*?WHERE NOT EXISTS/);
    expect(c).toContain('await modo.pasoUnaVez("push")');
    // El push del alta reclama el envío justo antes de llamar a FCM.
    expect(c).toContain('modo.envio("push")');
    expect(CODIGO).toMatch(/if \(envio && !\(await envio\.reclamar\(\)\)\) return;\s*reclamado = true;\s*const projectId/);
    expect(c).toContain("SELECT 1 FROM roadside_backoffice");
    expect(CODIGO).toContain("registrarCompletarAlta(completarAltaAsistencia);");
  });

  it("la marca de alta completada va justo después del final del alta y antes de responder", () => {
    const a = alta();
    const marca = a.indexOf("await marcarAltaCompletada(peticionIdem);");
    expect(marca).toBeGreaterThan(a.indexOf("await completarAltaAsistencia(assistance, contextoAlta"));
    expect(marca).toBeLessThan(a.indexOf("res.json(assistance);"));
  });

  it("tabla y limpieza solo con el interruptor encendido", () => {
    expect(CODIGO).toMatch(/altaIdempotenteActiva\(\) \? prepararEsquema\("Alta idempotente de Assist", initAltaIdempotente\)/);
    expect(CODIGO).toContain("startAltaIdempotente();");
  });

  it("la recuperación por clave va protegida por rol y con la identidad de la sesión", () => {
    expect(CODIGO).toMatch(/"\/api\/assist\/alta-idempotente",\s*createAltaIdempotenteRouter\(\{\s*proteger: requireSupervisorRole,/);
  });
});
