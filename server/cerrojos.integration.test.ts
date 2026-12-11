/**
 * Cerrojos y arrendamientos detrás de un pooler en modo TRANSACCIÓN.
 *
 * Producción entra por el pooler de Supabase en modo transacción: fuera de un
 * BEGIN … COMMIT, cada sentencia puede ir a una conexión de servidor distinta.
 * Aquí se simula con `poolerEnModoTransaccion`: K conexiones reales y cada
 * sentencia va a la siguiente, para todos los «clientes» a la vez. Con eso:
 *
 *   · se demuestra que el cerrojo de SESIÓN de antes falla (otra instancia lo
 *     «coge» a la vez y el unlock lo deja huérfano);
 *   · y que el arrendamiento nuevo no (exclusión, error, caída a mitad,
 *     renovación, ejecuciones duplicadas);
 *   · el cerrojo de TRANSACCIÓN de los esquemas se prueba con dos Pools reales
 *     (dentro de una transacción el pooler no cambia de conexión);
 *   · arranques simultáneos de los esquemas de Self Storage y Connect;
 *   · el índice de TyreControl ya no toca la configuración de sesión.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import type { Ejecutor } from "./self-storage/jobs/arrendamiento.ts";

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sufijo = `${process.pid}-${Date.now()}`;

/** Un pooler en modo transacción de juguete: cada sentencia, a la siguiente conexión. */
async function poolerEnModoTransaccion(pool: pg.Pool, k: number) {
  const conexiones = await Promise.all(Array.from({ length: k }, () => pool.connect()));
  let siguiente = 0;
  return {
    conexiones,
    /** Un cliente de la aplicación: cada query cae en una conexión de servidor cualquiera. */
    cliente(): Ejecutor {
      return { query: (sql, v) => conexiones[siguiente++ % k].query(sql, v) };
    },
    soltar: () => conexiones.forEach((c) => c.release()),
  };
}

describe.skipIf(!RUN)("cerrojos con pooler en modo transacción", () => {
  let poolA: pg.Pool; // «instancia» A
  let poolB: pg.Pool; // «instancia» B
  let lease: typeof import("./self-storage/jobs/arrendamiento.ts");
  let cerrojos: typeof import("./cerrojos.ts");
  const nuevaPool = () => {
    const p = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 6 });
    p.on("error", () => {}); // la conexión que se «mata» a propósito avisa por aquí
    return p;
  };

  beforeAll(async () => {
    poolA = nuevaPool();
    poolB = nuevaPool();
    lease = await import("./self-storage/jobs/arrendamiento.ts");
    cerrojos = await import("./cerrojos.ts");
  });

  afterAll(async () => {
    if (!RUN) return;
    await poolA.query(`DELETE FROM self_storage_job_leases WHERE job LIKE $1`, [`%${sufijo}`]).catch(() => {});
    await poolA.end();
    await poolB.end();
  });

  // ── Lo de antes: cerrojo de sesión ──────────────────────────────────────────

  it("ANTES: el cerrojo de sesión no excluye y el unlock lo deja huérfano", async () => {
    const clave = 727_009_001;
    const pooler = await poolerEnModoTransaccion(poolA, 3);
    try {
      const a = pooler.cliente();
      const b = pooler.cliente();
      // A lo coge (conexión 0)…
      expect((await a.query("SELECT pg_try_advisory_lock($1) AS ok", [clave])).rows[0].ok).toBe(true);
      // …y B, intentándolo en la siguiente vuelta del pooler, también lo «coge»
      // en cuanto le toca la conexión 0: no hay exclusión.
      const intentosB = [];
      for (let i = 0; i < 3; i++) intentosB.push((await b.query("SELECT pg_try_advisory_lock($1) AS ok", [clave])).rows[0].ok);
      expect(intentosB).toContain(true);
      // El unlock de A cae en otra conexión: no suelta nada.
      const unlock = await a.query("SELECT pg_advisory_unlock($1) AS ok", [clave]);
      expect(unlock.rows[0].ok).toBe(false);
      const huerfano = await poolB.query(
        `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = $1 AND granted`, [clave]);
      expect(huerfano.rows[0].n).toBeGreaterThan(0); // retenido por una conexión del pooler
    } finally {
      await pooler.conexiones[0].query("SELECT pg_advisory_unlock_all()");
      pooler.soltar();
    }
  });

  // ── Lo de ahora: arrendamiento ──────────────────────────────────────────────

  it("arrendamiento: con el pooler en modo transacción sólo una instancia lo tiene", async () => {
    const trabajo = `excl-${sufijo}`;
    const pooler = await poolerEnModoTransaccion(poolA, 3);
    try {
      const a = pooler.cliente();
      const b = pooler.cliente();
      expect(await lease.tomarArrendamiento(a, trabajo, "A", 60_000)).toBe(true);
      for (let i = 0; i < 6; i++) expect(await lease.tomarArrendamiento(b, trabajo, "B", 60_000)).toBe(false);
      await lease.soltarArrendamiento(a, trabajo, "A"); // cae en cualquier conexión: da igual
      expect(await lease.tomarArrendamiento(b, trabajo, "B", 60_000)).toBe(true);
      // Soltar el de otro no hace nada.
      await lease.soltarArrendamiento(a, trabajo, "A");
      expect(await lease.tomarArrendamiento(a, trabajo, "A", 60_000)).toBe(false);
    } finally {
      pooler.soltar();
    }
  });

  it("arrendamiento: dos instancias a la vez ejecutando el mismo trabajo → lo ejecuta una", async () => {
    const trabajo = `dos-${sufijo}`;
    let ejecuciones = 0;
    const cuerpo = async () => {
      ejecuciones++;
      await esperar(300);
      return "hecho";
    };
    const rs = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        lease.conArrendamiento(i % 2 ? poolA : poolB, trabajo, cuerpo, { titular: `inst-${i}` }))
    );
    expect(rs.filter((r) => r.ejecutado)).toHaveLength(1);
    expect(ejecuciones).toBe(1); // ejecución duplicada de workers: un solo efecto
    // Terminado, la siguiente vuelta lo vuelve a ejecutar.
    expect((await lease.conArrendamiento(poolB, trabajo, cuerpo)).ejecutado).toBe(true);
    expect(ejecuciones).toBe(2);
  });

  it("arrendamiento: un trabajo que lanza error lo suelta", async () => {
    const trabajo = `error-${sufijo}`;
    await expect(lease.conArrendamiento(poolA, trabajo, async () => {
      throw new Error("boom");
    })).rejects.toThrow("boom");
    const r = await lease.conArrendamiento(poolB, trabajo, async () => 1);
    expect(r).toEqual({ ejecutado: true, resultado: 1 });
  });

  it("arrendamiento: un reinicio a mitad (pool cerrado sin soltar) no lo deja bloqueado para siempre", async () => {
    const trabajo = `caida-${sufijo}`;
    const muerta = nuevaPool();
    expect(await lease.tomarArrendamiento(muerta, trabajo, "muerta", 800)).toBe(true);
    await muerta.end(); // el proceso «muere»: nadie lo suelta
    expect((await lease.conArrendamiento(poolB, trabajo, async () => 1)).ejecutado).toBe(false);
    await esperar(1_000);
    expect((await lease.conArrendamiento(poolB, trabajo, async () => 1)).ejecutado).toBe(true);
  });

  it("arrendamiento: un trabajo más largo que la duración lo conserva renovándolo", async () => {
    const trabajo = `largo-${sufijo}`;
    const largo = lease.conArrendamiento(poolA, trabajo, () => esperar(1_500), { duracionMs: 500, renovarCadaMs: 120 });
    await esperar(1_000); // ya habría caducado sin renovar
    expect((await lease.conArrendamiento(poolB, trabajo, async () => 1)).ejecutado).toBe(false);
    expect((await largo).ejecutado).toBe(true);
    expect((await lease.conArrendamiento(poolB, trabajo, async () => 1)).ejecutado).toBe(true);
  });

  // ── Cerrojo de transacción (esquemas) ───────────────────────────────────────

  it("cerrojo de transacción: dos instancias a la vez → una lo coge y la otra se rinde", async () => {
    const clave = 727_009_002;
    const rs = await Promise.all([poolA, poolB].map((p) =>
      cerrojos.conCerrojoTransaccional(p, clave, () => esperar(800), { esperaMaximaMs: 200, pausaMs: 50 })));
    expect(rs.filter((r) => r.cogido)).toHaveLength(1);
    // Al acabar no queda nada retenido.
    const n = await poolA.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = $1`, [clave]);
    expect(n.rows[0].n).toBe(0);
  });

  it("cerrojo de transacción: si espera lo bastante, lo coge cuando el otro termina", async () => {
    const clave = 727_009_003;
    const orden: string[] = [];
    await Promise.all([
      cerrojos.conCerrojoTransaccional(poolA, clave, async () => { orden.push("A+"); await esperar(300); orden.push("A-"); }, { pausaMs: 50 }),
      esperar(50).then(() =>
        cerrojos.conCerrojoTransaccional(poolB, clave, async () => { orden.push("B+"); orden.push("B-"); }, { pausaMs: 50 })),
    ]);
    expect(orden).toEqual(["A+", "A-", "B+", "B-"]);
  });

  it("cerrojo de transacción: un error lo suelta y deshace lo hecho dentro", async () => {
    const clave = 727_009_004;
    await expect(cerrojos.conCerrojoTransaccional(poolA, clave, async (c) => {
      await c.query(`CREATE TABLE cerrojo_prueba_${process.pid} (x int)`);
      throw new Error("boom");
    })).rejects.toThrow("boom");
    const t = await poolA.query(`SELECT to_regclass($1) AS t`, [`cerrojo_prueba_${process.pid}`]);
    expect(t.rows[0].t).toBeNull();
    expect((await cerrojos.conCerrojoTransaccional(poolB, clave, async () => 1, { esperaMaximaMs: 0 })).cogido).toBe(true);
  });

  it("cerrojo de transacción: si la conexión muere a mitad, la clave queda libre", async () => {
    const clave = 727_009_005;
    await expect(cerrojos.conCerrojoTransaccional(poolA, clave, async (c) => {
      // El proceso «muere»: la conexión se corta sin COMMIT ni ROLLBACK.
      (c as unknown as { connection: { stream: { destroy: () => void } } }).connection.stream.destroy();
      await esperar(100);
      throw new Error("caída");
    })).rejects.toThrow();
    const r = await cerrojos.conCerrojoTransaccional(poolB, clave, async () => 1, { esperaMaximaMs: 5_000, pausaMs: 100 });
    expect(r.cogido).toBe(true);
  });

  // ── Arranques ───────────────────────────────────────────────────────────────

  it("arranques simultáneos del esquema de Self Storage y de Connect no fallan", async () => {
    const { initSelfStorage } = await import("./self-storage/schema.ts");
    const { initConnect } = await import("./connect/schema.ts");
    await expect(Promise.all([initSelfStorage(), initSelfStorage(), initConnect(), initConnect()])).resolves.toBeDefined();
    const n = await poolA.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid IN (727001001, 815243119)`);
    expect(n.rows[0].n).toBe(0);
  }, 180_000);

  it("el índice de TyreControl se crea sin SET/RESET de sesión", async () => {
    const db = (await import("./db.ts")).default;
    const schema = await import("./tyrecontrol/schema.ts");
    await db.query(`DROP INDEX IF EXISTS ${schema.INDICE_UNICO_COLA}`);
    const espia = vi.spyOn(db, "query");
    try {
      expect(await schema.asegurarIndiceUnicoCola()).toBe("creado");
      const sentencias = espia.mock.calls.map((a) => String(a[0]));
      expect(sentencias.some((s) => /^\s*(SET|RESET)\b/i.test(s))).toBe(false);
      expect(await schema.asegurarIndiceUnicoCola()).toBe("ya_estaba");
    } finally {
      espia.mockRestore();
    }
  }, 60_000);
});
