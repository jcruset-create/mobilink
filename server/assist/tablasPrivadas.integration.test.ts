/**
 * Alta móvil y WhatsApp (A1, A2, C3a) · las tablas nuevas NO son accesibles
 * con la clave pública de Supabase.
 *
 * En producción, `ALTER DEFAULT PRIVILEGES` de Supabase concede a `anon` y a
 * `authenticated` todo sobre cualquier tabla nueva de `public` (comprobado en
 * solo lectura el 10/12/2026). Esta prueba reproduce esa situación —concede
 * todo a los dos roles— y comprueba que, tras el `init` de cada módulo, no
 * queda ningún privilegio y que RLS está activo y sin políticas.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE (crea los
 * roles `anon` y `authenticated` si no existen, sin acceso de entrada).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

const TABLAS_A1 = ["assist_notificaciones", "assist_notificacion_eventos"];
const TABLAS_A2 = ["assist_altas_idempotentes"];

describe.skipIf(!RUN)("tablas nuevas de Alta móvil y WhatsApp · cerradas a anon y authenticated", () => {
  let db: typeof import("../db.ts").default;
  let todas: string[] = [];

  beforeAll(async () => {
    db = (await import("../db.ts")).default;
    for (const rol of ["anon", "authenticated"]) {
      await db.query(`DO $$ BEGIN CREATE ROLE ${rol} NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    }
    const { initNotificacionesAssist } = await import("./notificaciones/esquema.ts");
    const { initAltaIdempotente } = await import("./altaIdempotente/esquema.ts");
    const { initCapturaV2, TABLAS_V2 } = await import("./capturaV2/esquema.ts");
    todas = [...TABLAS_A1, ...TABLAS_A2, ...TABLAS_V2];
    // La primera vez crea las tablas; después se simulan los privilegios por
    // defecto de Supabase y se vuelve a arrancar, como en cada despliegue.
    await initNotificacionesAssist();
    await initAltaIdempotente();
    await initCapturaV2();
    for (const t of todas) await db.query(`GRANT ALL ON ${t} TO anon, authenticated`);
    await initNotificacionesAssist();
    await initAltaIdempotente();
    await initCapturaV2();
  });

  afterAll(async () => {
    await db?.query(`RESET ROLE`).catch(() => {});
  });

  it("sin ningún privilegio para anon ni authenticated", async () => {
    for (const t of todas) {
      for (const rol of ["anon", "authenticated"]) {
        const r = await db.query(
          `SELECT has_table_privilege($1, $2, 'SELECT') OR has_table_privilege($1, $2, 'INSERT')
               OR has_table_privilege($1, $2, 'UPDATE') OR has_table_privilege($1, $2, 'DELETE') AS alguno`,
          [rol, t],
        );
        expect(r.rows[0].alguno, `${rol} sobre ${t}`).toBe(false);
      }
    }
  });

  it("RLS activo y sin políticas (si un día se concede algo por error, no se ve ninguna fila)", async () => {
    const r = await db.query(
      `SELECT c.relname, c.relrowsecurity, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS politicas
         FROM pg_class c WHERE c.relname = ANY($1)`,
      [todas],
    );
    expect(r.rows).toHaveLength(todas.length);
    for (const f of r.rows) {
      expect(f.relrowsecurity, f.relname).toBe(true);
      expect(f.politicas, f.relname).toBe(0);
    }
  });

  it("con el rol anon, leer cualquiera de ellas falla", async () => {
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL ROLE anon");
      for (const t of todas) {
        await c.query("SAVEPOINT s");
        await expect(c.query(`SELECT 1 FROM ${t} LIMIT 1`), t).rejects.toThrow(/permission denied/);
        await c.query("ROLLBACK TO SAVEPOINT s");
      }
    } finally {
      await c.query("ROLLBACK").catch(() => {});
      c.release();
    }
  });
});
