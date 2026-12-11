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

  it("no guarda copias de filas: solo metadatos y una huella en memoria", () => {
    expect(ensayo).not.toMatch(/AS TABLE public\./i);
    expect(ensayo).not.toMatch(/datos_whatsapp|datos_assistance/);
    expect(ensayo).toMatch(/CREATE TEMP TABLE ensayo_huellas[^;]*ON COMMIT DROP/);
    for (const t of ["whatsapp_messages", "whatsapp_capture_messages", "whatsapp_capture_sessions", "assistance_drafts"]) {
      expect(ensayo).toContain(`'${t}'`);
    }
  });

  it("comprueba permisos efectivos, secuencias, el servidor y el resto de roles", () => {
    expect(ensayo).toMatch(/has_table_privilege\(un_rol/);
    expect(ensayo).toMatch(/has_any_column_privilege\(un_rol/);
    expect(ensayo).toMatch(/has_sequence_privilege\(rr\.rol/);
    expect(ensayo).toMatch(/has_table_privilege\(servidor/);
    expect(ensayo).toMatch(/has_sequence_privilege\(servidor/);
    expect(ensayo).toMatch(/is_grantable/);
    expect(ensayo).toMatch(/REVOKE ALL ON SCHEMA ensayo_016 FROM PUBLIC, anon, authenticated/);
  });

  it("bloquea las cuatro tablas con tiempo límite antes de cambiar nada", () => {
    for (const sql of [ensayo, vuelta]) {
      const bloqueo = sql.search(/LOCK TABLE public\.whatsapp_messages/);
      expect(bloqueo).toBeGreaterThan(0);
      expect(sql.indexOf("lock_timeout")).toBeLessThan(bloqueo);
      expect(bloqueo).toBeLessThan(sql.search(/ALTER TABLE public\.|GRANT %s/));
    }
  });

  it("la vuelta atrás nunca quita permisos y respeta los cambios posteriores", () => {
    const cambios = vuelta.slice(vuelta.indexOf("BEGIN;"), vuelta.lastIndexOf("COMMIT;"));
    // El único REVOKE es el que cierra ensayo_016 a la API.
    const revokes = cambios.split("\n").filter((l) => /^\s*REVOKE/.test(l));
    expect(revokes).toEqual(["REVOKE ALL ON ALL TABLES IN SCHEMA ensayo_016 FROM PUBLIC, anon, authenticated;"]);
    expect(vuelta).toMatch(/CAMBIADO DESPUÉS: no se toca/);
    expect(vuelta).toMatch(/WITH GRANT OPTION/);
    expect(vuelta).toMatch(/p\.rol IN \('anon','authenticated'\)/);
  });
});
