/**
 * Quién puede llegar a los datos de TyreControl (Fase 0 · PR-0c).
 *
 * Comprobaciones del código fuente, porque las rutas viven dentro de
 * `server/index.ts` y no se pueden montar sueltas:
 *
 *  · La API de TC para Assist exige supervisor/admin y recibe el usuario del
 *    panel (taller fijo o admin) para decidir el alcance.
 *  · Toda ruta de `index.ts` que resuelve un vehículo de TC o lee su estado
 *    va detrás de `requireSupervisorRole`: el técnico de la APK (que entra con
 *    su propio token, no con rol de panel) no llega.
 *  · Central Pro (`server/connect`) no resuelve vehículos ni lee estados de
 *    neumáticos de TC. Lo único que lee de TC es la posición Webfleet de sus
 *    unidades móviles, y eso queda fijado aquí para que un cambio se note.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const raiz = new URL("..", import.meta.url).pathname;
const indexTs = readFileSync(join(raiz, "index.ts"), "utf8");

/** Las rutas de index.ts, una por trozo `app.<verbo>(…` hasta la siguiente. */
function rutas(): { cabecera: string; cuerpo: string }[] {
  const trozos = indexTs.split(/\napp\.(?=get|post|put|patch|delete|use)\b/);
  // La cabecera llega hasta el handler: ahí están la ruta y sus guardas.
  return trozos.slice(1).map((t) => ({ cabecera: t.slice(0, t.search(/async\s*\(/)), cuerpo: t }));
}

describe("API de TyreControl para Assist", () => {
  it("se monta con requireSupervisorRole y con el usuario del panel", () => {
    expect(indexTs).toContain(
      'app.use("/api/tyrecontrol", createTyreControlRouter(requireSupervisorRole, getAssistPanelUser));');
  });

  /*
   * Única excepción, y deliberada: la APK sube la foto de la matrícula de un
   * trabajo de OTF y el SERVIDOR resuelve el vehículo para guardarlo en el
   * trabajo. Al técnico no se le devuelve nada de TyreControl, y el montaje
   * posterior exige el mapeo del cliente.
   */
  const FOTO_OTF_APK = "/api/roadside-operator/otf/trabajos/:tid/files";

  it("toda ruta que resuelve un vehículo de TC exige supervisor/admin", () => {
    const usan = rutas().filter((r) => /resolverEnContexto|vehiculoParaOtf|estadoVehiculoTc\(/.test(r.cuerpo));
    expect(usan.length).toBeGreaterThan(0);
    for (const r of usan) {
      if (r.cabecera.includes(FOTO_OTF_APK)) continue;
      expect(r.cabecera, r.cabecera).toContain("requireSupervisorRole");
    }
  });

  it("la foto de matrícula de OTF desde la APK no devuelve datos de TC al técnico", () => {
    const r = rutas().find((x) => x.cabecera.includes(FOTO_OTF_APK));
    expect(r).toBeTruthy();
    const respuestas = r!.cuerpo.match(/res\.json\([^;]*\)/g) ?? [];
    expect(respuestas.length).toBeGreaterThan(0);
    for (const j of respuestas) expect(j).not.toMatch(/vehiculo|tcEmpresa|tcVehiculo|plano/i);
  });

  it("ninguna ruta de la APK del técnico (roadside-operator) consulta TC por matrícula", () => {
    const apk = rutas().filter((r) => r.cabecera.includes("/api/roadside-operator/assistances"));
    expect(apk.length).toBeGreaterThan(0);
    for (const r of apk) {
      expect(r.cuerpo, r.cabecera).not.toMatch(/resolverEnContexto|resolverVehiculo|estadoDeVehiculo|\/api\/tyrecontrol/);
    }
  });
});

describe("Central Pro", () => {
  function ficheros(dir: string): string[] {
    return readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? ficheros(p) : /\.ts$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : [];
    });
  }

  it("no importa la resolución de vehículos ni el estado de neumáticos de TC", () => {
    for (const f of ficheros(join(raiz, "connect"))) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(
        /tyrecontrol\/(vehiculos|estadoVehiculo|contextoVehiculo|router|outbox|reparacionServicio)\.ts/);
    }
  });

  it("solo lee de tablas tc_* la posición Webfleet de sus unidades móviles", () => {
    const conTc = ficheros(join(raiz, "connect"))
      .filter((f) => /from\(\s*["']tc_|FROM\s+tc_/i.test(readFileSync(f, "utf8")))
      .map((f) => f.slice(raiz.length));
    expect(conTc).toEqual(["connect/mobileunits.ts"]);
  });
});
