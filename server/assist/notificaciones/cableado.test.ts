import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Lo que `server/index.ts` tiene que seguir haciendo con los avisos de
 * WhatsApp de Assist (outbox).
 *
 * La regla de oro es que, con `ASSIST_WHATSAPP_MODO` sin definir (modo
 * «legado»), el servidor se comporte EXACTAMENTE como antes. Eso depende de
 * unas pocas líneas de `index.ts` que no se rompen con un error de tipos, sino
 * borrando o moviendo una condición. Este guarda lee el fuente y lo comprueba.
 */

const INDEX = readFileSync(new URL("../../index.ts", import.meta.url).pathname, "utf8");

function sinComentarios(texto: string): string {
  return texto.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const CODIGO = sinComentarios(INDEX);

/** El cuerpo de una función de `index.ts`, desde su declaración hasta la siguiente de primer nivel. */
function cuerpoDe(firma: string): string {
  const i = CODIGO.indexOf(firma);
  expect(i, `no encuentro ${firma}`).toBeGreaterThan(-1);
  const resto = CODIGO.slice(i + firma.length);
  const fin = resto.search(/\n(async function |function |app\.(get|post|put|patch|delete|use)\()/);
  return resto.slice(0, fin === -1 ? undefined : fin);
}

describe("cableado de los avisos de WhatsApp de Assist en index.ts", () => {
  it("el envío de estado solo encola con el outbox activo, y si no sigue por el camino de siempre", () => {
    const cuerpo = cuerpoDe("async function sendRoadsideStatusWhatsApp(");
    const guarda = cuerpo.indexOf("if (avisosOutboxActivo())");
    expect(guarda).toBeGreaterThan(-1);
    // La guarda va antes que cualquier llamada a Twilio.
    expect(guarda).toBeLessThan(cuerpo.indexOf("TWILIO_ACCOUNT_SID"));
    expect(cuerpo.slice(guarda, guarda + 200)).toContain("return encolarAvisoEstado(");
  });

  it("el alta pasa el INSERT por altaIdempotente (que, apagada y en legado, lo ejecuta tal cual)", () => {
    const i = CODIGO.indexOf('app.post("/api/roadside-assistances"');
    expect(i).toBeGreaterThan(-1);
    const alta = CODIGO.slice(i, i + 12_000);
    expect(alta).toMatch(/const alta = await altaIdempotente\(peticionIdem, \{/);
    expect(alta).toMatch(/quiereSeguimiento: body\.sendTrackingWhatsapp === true/);
    expect(alta).toMatch(/\(consultor\) => consultor\.query\(/);
    // Sin un `db.query` suelto para el INSERT: iría fuera de la transacción.
    expect(alta.slice(0, alta.indexOf("normalizeRoadsideAssistanceRow(result.rows[0])"))).not.toMatch(/INSERT INTO roadside_assistances[\s\S]*db\.query/);
  });

  it("reenviar seguimiento encola solo con el outbox activo", () => {
    const i = CODIGO.indexOf("send-tracking-whatsapp");
    expect(i).toBeGreaterThan(-1);
    const ruta = CODIGO.slice(i, i + 6_000);
    const guarda = ruta.indexOf("if (avisosOutboxActivo())");
    expect(guarda).toBeGreaterThan(-1);
    expect(guarda).toBeLessThan(ruta.indexOf("sendRoadsideTrackingWhatsApp("));
    expect(ruta.slice(guarda, guarda + 600)).toContain("encolarSeguimientoManual(");
  });

  it("el callback de estado pasa por el outbox solo si está activo, y sin cortar la ruta antigua", () => {
    const i = CODIGO.indexOf("WhatsApp status update:");
    expect(i).toBeGreaterThan(-1);
    const ruta = CODIGO.slice(i, i + 2_000);
    const guarda = ruta.indexOf("if (avisosOutboxActivo())");
    expect(guarda).toBeGreaterThan(-1);
    const bloque = ruta.slice(guarda, ruta.indexOf("procesarCallbackAviso(") + 400);
    expect(bloque).toContain('firma: req.headers["x-twilio-signature"]');
    // Un fallo del outbox no puede tumbar el resto de la ruta (citas, waStatus).
    expect(bloque).toContain("catch");
    expect(bloque).not.toMatch(/return res\./);
  });

  it("tablas y worker solo fuera del modo legado", () => {
    expect(CODIGO).toMatch(/avisosOutboxActivo\(\) \? prepararEsquema\("Avisos WhatsApp de Assist"/);
    expect(CODIGO).toContain("startAvisosAssist();");
  });

  it("la ruta de avisos va protegida por rol de supervisión", () => {
    expect(CODIGO).toMatch(/"\/api\/assist\/avisos-whatsapp",\s*createAvisosAssistRouter\(requireSupervisorRole,/);
  });

  it("toda llamada al envío de un estado nuevo va precedida de su UPDATE dentro de cambiarEstadoConAviso", () => {
    // Las rutas que CAMBIAN el estado y avisan: el UPDATE tiene que ir en la
    // transacción con el aviso. Solo «reenviar ETA» (que no cambia el estado)
    // llama al envío sin ella.
    const usos = CODIGO.split("cambiarEstadoConAviso((c) => c.query(").length - 1;
    expect(usos).toBe(4);
    const llamadas = [...CODIGO.matchAll(/sendRoadsideStatusWhatsApp\((\w+), "(\w+)"/g)].map((m) => `${m[1]}:${m[2]}`);
    expect(llamadas.sort()).toEqual(["a:en_camino", "updated:asignada", "updated:en_camino", "updated:en_camino", "updated:finalizada", "updated:finalizada"]);
    // Cada «updated» sale de una fila devuelta por cambiarEstadoConAviso: no
    // queda ningún UPDATE de estado a asignada/en_camino/finalizada con db.query.
    expect(CODIGO).not.toMatch(/await db\.query\(\s*`\s*UPDATE roadside_assistances\s+SET\s+status = 'en_camino'/);
  });
});
