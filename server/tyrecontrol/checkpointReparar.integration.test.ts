/**
 * La reparación de las mediciones del arco sin neumático, contra PostgreSQL
 * de verdad.
 *
 * Es un UPDATE sobre el histórico de producción: lo que importa probar es lo
 * que NO toca. Colgar una medición de la goma equivocada es peor que dejarla
 * sin goma, porque la primera parece correcta.
 *
 * Sin `RUN_DB_TESTS=1` no hace nada.
 */

import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CORRE = process.env.RUN_DB_TESTS === "1" && Boolean(process.env.DATABASE_URL);
const describeSiHayBase = CORRE ? describe : describe.skip;

const RAIZ = new URL("../../", import.meta.url).pathname;
const REPARAR = `${RAIZ}supabase/migrations/tyrecontrol_checkpoint_reparar_neumaticos.sql`;
const REGISTRO = `${RAIZ}supabase/migrations/tyrecontrol_checkpoint_registro_matriculas.sql`;
const ESQUEMA = "pruebas_checkpoint_reparar";

const u = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const VEH = u(1);
const [P1, P2, P3, P4] = [u(11), u(12), u(13), u(14)];
const [N1, N2, N3] = [u(21), u(22), u(23)];

describeSiHayBase("reparar las mediciones del arco sin neumático", () => {
  let db: Client;
  let n = 100;

  /** Una medición suelta, en su propia revisión. Devuelve su id. */
  async function medicion(o: {
    posicion: string; fecha: string; neumatico?: string | null; profundidad?: string | null; presion?: string | null;
  }) {
    const rev = u(++n); const det = u(++n);
    await db.query(`insert into revisiones_vehiculo (id, vehiculo_id, fecha_revision) values ($1, $2, $3)`, [rev, VEH, o.fecha]);
    await db.query(
      `insert into revisiones_neumaticos_detalle (id, revision_id, vehiculo_id, posicion_id, neumatico_id, metodo_profundidad, metodo_presion)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [det, rev, VEH, o.posicion, o.neumatico ?? null,
       o.profundidad === undefined ? "checkpoint" : o.profundidad, o.presion === undefined ? "checkpoint" : o.presion],
    );
    return det;
  }
  const neumaticoDe = async (det: string) =>
    (await db.query(`select neumatico_id from revisiones_neumaticos_detalle where id = $1`, [det])).rows[0].neumatico_id;
  const aplicar = () => db.query(readFileSync(REPARAR, "utf8"));

  const ids: Record<string, string> = {};

  beforeAll(async () => {
    db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await db.query(`drop schema if exists ${ESQUEMA} cascade`);
    await db.query(`create schema ${ESQUEMA}`);
    await db.query(`set search_path = ${ESQUEMA}, public`);
    await db.query(`
      create table revisiones_vehiculo (id uuid primary key, vehiculo_id uuid not null, fecha_revision date not null);
      create table revisiones_neumaticos_detalle (
        id uuid primary key, revision_id uuid not null references revisiones_vehiculo(id),
        vehiculo_id uuid not null, posicion_id uuid not null, neumatico_id uuid,
        metodo_profundidad text, metodo_presion text);
      create table tc_montajes_actuales (
        id uuid primary key default gen_random_uuid(), vehiculo_id uuid not null, posicion_id uuid not null,
        neumatico_id uuid, fecha_montaje timestamptz);
      create table tc_checkpoint_ejecuciones (id uuid primary key default gen_random_uuid(), sin_medir int);
    `);
    // P1: montado en agosto. P2: se cambió el 2 de noviembre. P3: sin fecha
    // de montaje. P4: no hay nada montado.
    await db.query(
      `insert into tc_montajes_actuales (vehiculo_id, posicion_id, neumatico_id, fecha_montaje) values
         ($1, $2, $5, '2026-08-10 09:00+00'), ($1, $3, $6, '2026-11-02 16:30+00'), ($1, $4, $7, null)`,
      [VEH, P1, P2, P3, N1, N2, N3],
    );

    ids.posterior      = await medicion({ posicion: P1, fecha: "2026-11-20" });
    ids.mismoDia       = await medicion({ posicion: P2, fecha: "2026-11-02" });
    ids.soloPresion    = await medicion({ posicion: P1, fecha: "2026-10-01", profundidad: null });
    ids.antesDelCambio = await medicion({ posicion: P2, fecha: "2026-10-14" });
    ids.antesDeAgosto  = await medicion({ posicion: P1, fecha: "2026-07-01" });
    ids.sinFecha       = await medicion({ posicion: P3, fecha: "2026-11-20" });
    ids.sinMontaje     = await medicion({ posicion: P4, fecha: "2026-11-20" });
    ids.deTecnico      = await medicion({ posicion: P1, fecha: "2026-11-20", profundidad: "sonda", presion: "manual" });
    ids.yaTenia        = await medicion({ posicion: P1, fecha: "2026-11-21", neumatico: N3 });

    await aplicar();
  }, 60_000);

  afterAll(async () => {
    if (db) { await db.query(`drop schema if exists ${ESQUEMA} cascade`); await db.end(); }
  });

  it("la medición posterior al montaje se cuelga del neumático montado", async () => {
    expect(await neumaticoDe(ids.posterior)).toBe(N1);
  });

  it("el mismo día del montaje cuenta, aunque el montaje tenga hora", async () => {
    expect(await neumaticoDe(ids.mismoDia)).toBe(N2);
  });

  it("vale con que el arco leyera solo la presión", async () => {
    expect(await neumaticoDe(ids.soloPresion)).toBe(N1);
  });

  it("LA QUE IMPORTA: una medición ANTERIOR al montaje se queda sin neumático", async () => {
    // La goma se cambió el 2/11; lo medido el 14/10 era de la anterior.
    expect(await neumaticoDe(ids.antesDelCambio)).toBeNull();
    expect(await neumaticoDe(ids.antesDeAgosto)).toBeNull();
  });

  it("sin fecha de montaje no se afirma nada", async () => {
    expect(await neumaticoDe(ids.sinFecha)).toBeNull();
  });

  it("sin nada montado no hay de qué colgarla", async () => {
    expect(await neumaticoDe(ids.sinMontaje)).toBeNull();
  });

  it("las revisiones de técnico no se tocan", async () => {
    expect(await neumaticoDe(ids.deTecnico)).toBeNull();
  });

  it("la que ya tenía neumático conserva el suyo", async () => {
    expect(await neumaticoDe(ids.yaTenia)).toBe(N3);
  });

  it("deja apuntado lo que ha tocado, y solo eso", async () => {
    const { rows } = await db.query(`select detalle_id, neumatico_id from tc_checkpoint_reparacion_neumaticos order by 1`);
    expect(rows.map((r) => r.detalle_id).sort()).toEqual([ids.posterior, ids.mismoDia, ids.soloPresion].sort());
    expect(rows.find((r) => r.detalle_id === ids.mismoDia).neumatico_id).toBe(N2);
  });

  it("se puede aplicar dos veces: la segunda no cambia nada", async () => {
    await aplicar();
    expect((await db.query(`select count(*)::int as n from tc_checkpoint_reparacion_neumaticos`)).rows[0].n).toBe(3);
    expect(await neumaticoDe(ids.antesDelCambio)).toBeNull();
  });

  it("y se puede deshacer con lo apuntado", async () => {
    await db.query(`
      update revisiones_neumaticos_detalle d set neumatico_id = null
        from tc_checkpoint_reparacion_neumaticos x
       where x.detalle_id = d.id and d.neumatico_id = x.neumatico_id`);
    expect(await neumaticoDe(ids.posterior)).toBeNull();
    expect(await neumaticoDe(ids.yaTenia)).toBe(N3);   // la que no era de la reparación, intacta
  });

  it("la migración del registro añade las dos columnas, y se puede repetir", async () => {
    await db.query(readFileSync(REGISTRO, "utf8"));
    await db.query(readFileSync(REGISTRO, "utf8"));
    await db.query(
      `insert into tc_checkpoint_ejecuciones (sin_medir, sin_medir_matriculas, de_baja)
       values (2, '["5871NMK","5872NMK"]', '[{"matricula":"0570FSW","medido":"2025-09-21"}]')`);
    const { rows } = await db.query(`select sin_medir_matriculas, de_baja from tc_checkpoint_ejecuciones`);
    expect(rows[0].sin_medir_matriculas).toEqual(["5871NMK", "5872NMK"]);
    expect(rows[0].de_baja[0].matricula).toBe("0570FSW");
  });
});
