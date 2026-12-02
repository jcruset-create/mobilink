/**
 * Guarda de los textos de permiso del Info.plist de las apps de iOS.
 *
 * Esto existe por un fallo que costó tres meses de TestFlight. Assist Lite
 * declaraba NSLocationWhenInUseUsageDescription y NO declaraba
 * NSLocationAlwaysAndWhenInUseUsageDescription, con un comentario que lo
 * justificaba así: «NO se pide el permiso siempre, así que no se declara».
 *
 * Es un razonamiento que suena bien y es falso. Apple no mira qué permiso
 * pides: mira a qué APIs enlaza el binario. geolocator trae las de «siempre»
 * aunque la app nunca las llame, y el 15/11/2026 App Store Connect devolvió:
 *
 *   ITMS-90683: Missing purpose string in Info.plist — The Info.plist file for
 *   the "Runner.app" bundle should contain a
 *   NSLocationAlwaysAndWhenInUseUsageDescription key.
 *
 * Lo peor fue cómo falló: Codemagic daba el build por bueno, el correo de
 * Apple decía «delivery was successful», y la build no llegaba a TestFlight.
 * Nadie miraba, y el iPhone se quedó en la 1.0.0 de septiembre mientras se
 * mergeaban doce entregas.
 *
 * La regla que se fija aquí: una app que pide ubicación —y se sabe porque
 * declara el modo de fondo «location» o la clave de «mientras se usa»— tiene
 * que declarar TAMBIÉN la de «siempre». Declararla no hace que la app la pida:
 * es un texto, no una petición.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const RAIZ = path.join(__dirname, "..");

/** Las apps Flutter con proyecto de iOS en el repositorio. */
const APPS = fs
  .readdirSync(RAIZ)
  .filter((d) => d.endsWith("_app"))
  .filter((d) => fs.existsSync(path.join(RAIZ, d, "ios/Runner/Info.plist")))
  .sort();

/**
 * Las claves declaradas de verdad, no las nombradas en un comentario. El
 * comentario que justificaba la omisión contenía el nombre de la clave que
 * faltaba, así que un `includes` sobre el fichero habría dado verde.
 */
function clavesDeclaradas(app: string): string[] {
  const txt = fs.readFileSync(path.join(RAIZ, app, "ios/Runner/Info.plist"), "utf8");
  const sinComentarios = txt.replace(/<!--[\s\S]*?-->/g, "");
  return [...sinComentarios.matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]);
}

/** El texto de una clave, para comprobar que no está vacío. */
function textoDe(app: string, clave: string): string | null {
  const txt = fs
    .readFileSync(path.join(RAIZ, app, "ios/Runner/Info.plist"), "utf8")
    .replace(/<!--[\s\S]*?-->/g, "");
  const m = txt.match(new RegExp(`<key>${clave}</key>\\s*<string>([^<]*)</string>`));
  return m ? m[1].trim() : null;
}

const CUANDO_SE_USA = "NSLocationWhenInUseUsageDescription";
const SIEMPRE = "NSLocationAlwaysAndWhenInUseUsageDescription";

describe("textos de permiso del Info.plist", () => {
  it("hay apps de iOS que revisar", () => {
    // Si un cambio de estructura dejara la lista vacía, el resto de pruebas
    // pasarían sin mirar nada.
    expect(APPS.length).toBeGreaterThan(0);
  });

  it.each(APPS)("%s: si pide ubicación, declara las DOS claves", (app) => {
    const claves = clavesDeclaradas(app);
    const enFondo = clavesDeclaradas(app).includes("UIBackgroundModes");
    const pideUbicacion = claves.includes(CUANDO_SE_USA) || (enFondo && modoDeFondoUbicacion(app));
    if (!pideUbicacion) return; // Taller no usa ubicación: nada que declarar.

    expect(claves, `${app} pide ubicación y le falta ${CUANDO_SE_USA}`).toContain(CUANDO_SE_USA);
    expect(claves, `${app} pide ubicación y le falta ${SIEMPRE} (ITMS-90683)`).toContain(SIEMPRE);
  });

  it.each(APPS)("%s: ningún texto de permiso está vacío", (app) => {
    // Un <string></string> pasa el validador de Apple y deja al usuario con un
    // diálogo del sistema sin explicación.
    for (const clave of clavesDeclaradas(app).filter((k) => /^NS.*UsageDescription$/.test(k))) {
      expect(textoDe(app, clave), `${app} · ${clave} sin texto`).toBeTruthy();
    }
  });
});

/** ¿El Info.plist declara el modo de fondo «location»? */
function modoDeFondoUbicacion(app: string): boolean {
  const txt = fs
    .readFileSync(path.join(RAIZ, app, "ios/Runner/Info.plist"), "utf8")
    .replace(/<!--[\s\S]*?-->/g, "");
  const m = txt.match(/<key>UIBackgroundModes<\/key>\s*<array>([\s\S]*?)<\/array>/);
  return !!m && /<string>location<\/string>/.test(m[1]);
}
