/**
 * `tc_checkpoint_frecuencia` contra PostgreSQL de verdad.
 *
 * La función contesta a «¿qué vehículos pasan habitualmente por el arco?», y
 * las tres cosas que la harían mentir no se ven leyendo el SQL:
 *
 *   · contar PASADAS en vez de semanas (el informe del arco es una foto: dos
 *     descargas en la misma semana no son dos semanas);
 *   · contar como del arco una revisión que repasó un técnico;
 *   · que las pasadas de OTRA empresa inflen el denominador de esta.
 *
 * Sin `RUN_DB_TESTS=1` no hace nada.
 */

import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CORRE = process.env.RUN_DB_TESTS === "1" && Boolean(process.env.DATABASE_URL);
const describeSiHayBase = CORRE ? describe : describe.skip;

const RAIZ = new URL("../../", import.meta.url).pathname;
const MIGRACION = `${RAIZ}supabase/migrations/tyrecontrol_checkpoint_frecuencia.sql`;
const ESQUEMA = "pruebas_checkpoint_frecuencia";

const EMPRESA = "00000000-0000-4000-c000-0000000000a1";
const OTRA    = "00000000-0000-4000-c000-0000000000b2";
const SIN_ARCO = "00000000-0000-4000-c000-0000000000c3";

describeSiHayBase("tc_checkpoint_frecuencia", () => {
  let db: Client;
  const ids = new Map<string, string>();

  /** El lunes de la semana de hace `k` semanas, más `dias`. */
  const dia = (k: number, dias = 0) =>
    `(date_trunc('week', current_date)::date - ${k * 7} + ${dias})`;

  async function vehiculo(matricula: string, empresa = EMPRESA) {
    const { rows } = await db.query(
      `insert into ${ESQUEMA}.tc_vehiculos (empresa_id, matricula) values ($1, $2) returning id`,
      [empresa, matricula],
    );
    ids.set(matricula, rows[0].id as string);
    return rows[0].id as string;
  }

  /**
   * Una revisión con sus ruedas. `metodos` es una rueda por elemento:
   * [profundidad, presión].
   */
  async function revision(
    matricula: string, fechaSql: string,
    metodos: Array<[string | null, string | null]>,
    opciones: { estado?: string; hora?: string | null } = {},
  ) {
    const veh = ids.get(matricula)!;
    const { rows } = await db.query(
      `insert into ${ESQUEMA}.revisiones_vehiculo (empresa_id, vehiculo_id, fecha_revision, estado_revision, medido_at)
       select v.empresa_id, v.id, ${fechaSql}, $2,
              case when $3::text is null then null else (${fechaSql}::text || ' ' || $3)::timestamptz end
         from ${ESQUEMA}.tc_vehiculos v where v.id = $1
       returning id`,
      [veh, opciones.estado ?? "completada", opciones.hora === undefined ? "10:00:00+00" : opciones.hora],
    );
    for (const [prof, pres] of metodos) {
      await db.query(
        `insert into ${ESQUEMA}.revisiones_neumaticos_detalle (revision_id, metodo_profundidad, metodo_presion)
         values ($1, $2, $3)`, [rows[0].id, prof, pres],
      );
    }
  }

  const ARCO: Array<[string | null, string | null]> = [["checkpoint", "checkpoint"], ["checkpoint", "checkpoint"]];

  const frecuencia = async (empresa = EMPRESA, semanas: number | null = 12) => {
    const { rows } = await db.query(
      `select v.matricula, f.semanas, f.pasadas, f.ultima, f.semanas_informe
         from ${ESQUEMA}.tc_checkpoint_frecuencia($1, $2) f
         join ${ESQUEMA}.tc_vehiculos v on v.id = f.vehiculo_id`, [empresa, semanas],
    );
    return new Map(rows.map((r) => [r.matricula as string, r]));
  };

  beforeAll(async () => {
    db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await db.query(`drop schema if exists ${ESQUEMA} cascade`);
    await db.query(`create schema ${ESQUEMA}`);
    await db.query(`set search_path = ${ESQUEMA}, public`);
    await db.query(`
      create table tc_empresas (id uuid primary key);
      create table tc_vehiculos (
        id uuid primary key default gen_random_uuid(),
        empresa_id uuid not null references tc_empresas(id), matricula text not null);
      create table revisiones_vehiculo (
        id uuid primary key default gen_random_uuid(),
        empresa_id uuid not null, vehiculo_id uuid not null references tc_vehiculos(id),
        fecha_revision date not null, estado_revision text not null, medido_at timestamptz);
      create table revisiones_neumaticos_detalle (
        id uuid primary key default gen_random_uuid(),
        revision_id uuid not null references revisiones_vehiculo(id),
        metodo_profundidad text, metodo_presion text);
    `);
    await db.query(`insert into tc_empresas (id) values ($1), ($2), ($3)`, [EMPRESA, OTRA, SIN_ARCO]);

    const cargado = readFileSync(MIGRACION, "utf8")
      .replace(/public\.tc_checkpoint_frecuencia/g, `${ESQUEMA}.tc_checkpoint_frecuencia`)
      .replace(/set search_path = public/g, `set search_path = ${ESQUEMA}, public`);
    await db.query(cargado);

    // HABITUAL: una pasada en cada una de las seis últimas semanas.
    await vehiculo("HABITUAL");
    for (let k = 0; k < 6; k++) await revision("HABITUAL", dia(k), ARCO);
    // …y una con fecha de la semana que viene, que no puede contar.
    await revision("HABITUAL", dia(-1), ARCO);

    // DOSVECES: dos pasadas en la MISMA semana (lunes y martes de hace dos).
    await vehiculo("DOSVECES");
    await revision("DOSVECES", dia(2), ARCO);
    await revision("DOSVECES", dia(2, 1), ARCO);

    // MIXTA: el arco midió, pero un técnico repasó una rueda con la sonda.
    await vehiculo("MIXTA");
    await revision("MIXTA", dia(1), [["checkpoint", "checkpoint"], ["sonda", "manual"]]);

    // VIEJA: pasó, pero hace doce semanas: fuera de una ventana de doce.
    await vehiculo("VIEJA");
    await revision("VIEJA", dia(12), ARCO);

    // BORRADOR y ANULADA: revisiones del arco que no están completadas.
    await vehiculo("BORRADOR");
    await revision("BORRADOR", dia(1), ARCO, { estado: "borrador" });
    await revision("BORRADOR", dia(3), ARCO, { estado: "anulada" });

    // SOLOPRESION: el arco leyó la presión y no la profundidad. Sin hora.
    await vehiculo("SOLOPRESION");
    await revision("SOLOPRESION", dia(7), [[null, "checkpoint"], [null, "checkpoint"]], { hora: null });

    // VACIA: una revisión sin ninguna rueda no es de nadie.
    await vehiculo("VACIA");
    await revision("VACIA", dia(1), []);

    // TECNICO: revisado a mano todas las semanas. No es del arco.
    await vehiculo("TECNICO");
    for (let k = 0; k < 4; k++) await revision("TECNICO", dia(k), [["sonda", "manual"]]);

    // La OTRA empresa pasa en una semana (hace nueve) en la que esta no pasó.
    await vehiculo("AJENO", OTRA);
    await revision("AJENO", dia(9), ARCO);
  }, 60_000);

  afterAll(async () => {
    if (db) { await db.query(`drop schema if exists ${ESQUEMA} cascade`); await db.end(); }
  });

  it("cuenta SEMANAS: seis semanas seguidas son seis, y la fecha futura no cuenta", async () => {
    const f = (await frecuencia()).get("HABITUAL");
    expect(f.semanas).toBe(6);
    expect(f.pasadas).toBe(6);
  });

  it("dos pasadas en la misma semana son UNA semana", async () => {
    const f = (await frecuencia()).get("DOSVECES");
    expect(f.semanas).toBe(1);
    expect(f.pasadas).toBe(2);
  });

  it("una revisión que repasó un técnico no es una pasada por el arco", async () => {
    const f = await frecuencia();
    expect(f.has("MIXTA")).toBe(false);
    expect(f.has("TECNICO")).toBe(false);
    expect(f.has("VACIA")).toBe(false);
  });

  it("solo cuentan las completadas", async () => {
    expect((await frecuencia()).has("BORRADOR")).toBe(false);
  });

  it("vale con que el arco leyera solo la presión, y sin hora da la fecha", async () => {
    const f = (await frecuencia()).get("SOLOPRESION");
    expect(f.semanas).toBe(1);
    expect(f.ultima).not.toBeNull();
  });

  it("la última pasada es la más reciente, con la hora del arco", async () => {
    const f = (await frecuencia()).get("HABITUAL");
    const { rows } = await db.query(`select (${dia(0)}::text || ' 10:00:00+00')::timestamptz as t`);
    expect(new Date(f.ultima).getTime()).toBe(new Date(rows[0].t).getTime());
  });

  it("la ventana corta: lo de hace doce semanas no entra en doce, y sí en trece", async () => {
    expect((await frecuencia(EMPRESA, 12)).has("VIEJA")).toBe(false);
    expect((await frecuencia(EMPRESA, 13)).get("VIEJA").semanas).toBe(1);
  });

  it("el denominador son las semanas en que el arco midió a alguien DE ESTA empresa", async () => {
    const f = await frecuencia();
    // HABITUAL: semanas 0 a 5. DOSVECES: la 2, que ya está. SOLOPRESION: la 7.
    // La 9 es de la OTRA empresa y no puede contar aquí.
    for (const fila of f.values()) expect(fila.semanas_informe).toBe(7);
    expect(f.has("AJENO")).toBe(false);
  });

  it("cada empresa ve lo suyo", async () => {
    const f = await frecuencia(OTRA);
    expect([...f.keys()]).toEqual(["AJENO"]);
    expect(f.get("AJENO").semanas_informe).toBe(1);
  });

  it("una empresa sin arco no devuelve ninguna fila", async () => {
    expect((await frecuencia(SIN_ARCO)).size).toBe(0);
  });

  it("una ventana absurda no rompe: se acota", async () => {
    expect((await frecuencia(EMPRESA, null)).get("HABITUAL").semanas).toBe(6);
    expect((await frecuencia(EMPRESA, 0)).get("HABITUAL").semanas).toBe(1);   // solo la semana en curso
    expect((await frecuencia(EMPRESA, 9999)).has("VIEJA")).toBe(true);
  });
});
