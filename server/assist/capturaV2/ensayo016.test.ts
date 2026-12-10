import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// El ensayo de staging tiene que aplicar EXACTAMENTE lo que aplica la 016.
const raiz = path.resolve(__dirname, "../../..");
const migracion = readFileSync(path.join(raiz, "supabase/migraciones-preparadas/016_alta_movil_whatsapp_contencion.sql"), "utf8");
const ensayo = readFileSync(path.join(raiz, "scripts/alta-movil/ensayo-016-staging.sql"), "utf8");
const vuelta = readFileSync(path.join(raiz, "scripts/alta-movil/ensayo-016-staging-vuelta-atras.sql"), "utf8");

function sentencias(sql: string): string[] {
  const cambios = sql.slice(sql.indexOf("BEGIN;"), sql.lastIndexOf("COMMIT;"));
  return cambios
    .split("\n")
    .map((l) => l.replace(/--.*$/, "").trim().replace(/\s+/g, " "))
    .filter((l) => /^(ALTER TABLE|REVOKE|GRANT|EXECUTE format\('REVOKE)/.test(l));
}

describe("ensayo de la 016 en staging", () => {
  it("lleva las mismas sentencias que la migración", () => {
    const deLaMigracion = sentencias(migracion);
    expect(deLaMigracion.length).toBe(9);
    const delEnsayo = new Set(sentencias(ensayo));
    for (const s of deLaMigracion) expect(delEnsayo.has(s), s).toBe(true);
  });

  it("se niega fuera de la base marcada como de pruebas", () => {
    for (const sql of [ensayo, vuelta]) {
      expect(sql).toMatch(/mobilink_meta\.entorno/);
      expect(sql).toMatch(/RAISE EXCEPTION 'PARADO/);
      // La comprobación de identidad va antes que cualquier cambio.
      expect(sql.indexOf("PARADO")).toBeLessThan(sql.search(/ALTER TABLE|GRANT %s/));
    }
  });

  it("aplica dos veces y comprueba con lectura real como anon y authenticated", () => {
    expect(ensayo).toMatch(/FOR pasada IN 1\.\.2 LOOP/);
    expect(ensayo).toMatch(/SET LOCAL ROLE %I/);
    expect(ensayo).toMatch(/RAISE EXCEPTION 'ENSAYO 016/);
  });
});
