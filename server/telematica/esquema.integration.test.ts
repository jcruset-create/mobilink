/**
 * Esquema de Telemática contra PostgreSQL real: migraciones, permisos del
 * receptor, particiones y la cola de proceso.
 *
 * Se ejecuta con la versión de PostgreSQL que tenga la base de pruebas. La CI
 * general usa la 16; `tests-telematica.yml` la repite con la 17, que es la de
 * producción.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { aplicarMigraciones, comprobarEsquema, directorioDeMigraciones, ErrorDeEsquema, ESQUEMA_REQUERIDO, ficherosDeMigracion, versionesAplicadas } from "./esquema.ts";
import { altaDeEquipo, configuracionDePruebas, crearPoolAdministrador, imeiDePrueba, prepararBase, RUN, urlDelReceptor } from "./pruebasBd.ts";
import { AlmacenPostgres } from "./receptor/almacen.ts";

let admin: pg.Pool;
let receptor: pg.Pool;

beforeAll(async () => {
  if (!RUN) return;
  admin = crearPoolAdministrador();
  await prepararBase(admin);
  receptor = new pg.Pool({ connectionString: urlDelReceptor(), ssl: false, max: 2 });
}, 60_000);

afterAll(async () => {
  if (!RUN) return;
  await receptor.end();
  await admin.end();
});

describe("migraciones de Telemática (sin base de datos)", () => {
  it("están numeradas de la 0001 en adelante, sin huecos ni repetidas", () => {
    const numeros = ficherosDeMigracion().map((f) => Number(f.slice(0, 4)));
    expect(numeros).toEqual(numeros.map((_, i) => i + 1));
    expect(numeros.at(-1)).toBe(ESQUEMA_REQUERIDO);
  });

  it("cada una exige la anterior y se registra con su propio número", () => {
    for (const f of ficherosDeMigracion()) {
      const n = Number(f.slice(0, 4));
      const sql = fs.readFileSync(path.join(directorioDeMigraciones(), f), "utf8");
      expect(sql, f).toContain(`select tel_registrar_migracion(${n},`);
      if (n > 1) expect(sql, f).toContain(`select tel_exigir_migracion(${n - 1});`);
    }
  });

  it("ninguna borra ni reescribe datos, ni toca tablas de otros módulos", () => {
    for (const f of ficherosDeMigracion()) {
      const sql = fs
        .readFileSync(path.join(directorioDeMigraciones(), f), "utf8")
        .replace(/--.*$/gm, "")
        .toLowerCase();
      expect(sql, f).not.toMatch(/\bdrop\s+(table|column|schema|database)\b/);
      expect(sql, f).not.toMatch(/\btruncate\b/);
      expect(sql, f).not.toMatch(/\balter\s+table\s+(?!tel_|%)/);
      // El único DELETE permitido es el que mueve filas de «resto» a su partición.
      expect((sql.match(/\bdelete\s+from\b/g) ?? []).length, f).toBe(f.startsWith("0003") ? 1 : 0);
    }
  });

  it("comprobarEsquema dice exactamente qué falta", async () => {
    const con = (versiones: number[] | null) => ({
      query: async (q: string) =>
        q.includes("to_regclass") ? { rows: [{ ok: versiones !== null }] } : { rows: (versiones ?? []).map((version) => ({ version })) },
    });
    await expect(comprobarEsquema(con(null), 4)).rejects.toThrow(/faltan las migraciones 1, 2, 3, 4/);
    await expect(comprobarEsquema(con([1, 2, 4]), 4)).rejects.toThrow(ErrorDeEsquema);
    await expect(comprobarEsquema(con([1, 2, 4]), 4)).rejects.toThrow(/faltan las migraciones 3 /);
    expect(await comprobarEsquema(con([1, 2, 3, 4]), 4)).toBe(4);
    // Un esquema más nuevo que el código no impide arrancar.
    expect(await comprobarEsquema(con([1, 2, 3, 4, 5]), 4)).toBe(5);
  });
});

describe.skipIf(!RUN)("migraciones de Telemática contra PostgreSQL", () => {
  it("aplicarlas otra vez no cambia nada y deja constancia", async () => {
    const antes = await admin.query("select version, aplicada_en, veces from tel_migraciones order by version");
    const tablasAntes = await admin.query("select count(*)::int as n from pg_class where relname like 'tel\\_%' escape '\\' and relkind in ('r','p','i','I')");
    expect(await aplicarMigraciones(admin)).toEqual(ficherosDeMigracion());
    const despues = await admin.query("select version, aplicada_en, veces from tel_migraciones order by version");
    expect(despues.rows.map((r) => r.version)).toEqual(Array.from({ length: ESQUEMA_REQUERIDO }, (_, i) => i + 1));
    for (const [i, fila] of despues.rows.entries()) {
      expect(fila.aplicada_en).toEqual(antes.rows[i].aplicada_en);
      expect(fila.veces).toBe(antes.rows[i].veces + 1);
    }
    const tablasDespues = await admin.query("select count(*)::int as n from pg_class where relname like 'tel\\_%' escape '\\' and relkind in ('r','p','i','I')");
    expect(tablasDespues.rows[0].n).toBe(tablasAntes.rows[0].n);
    expect(await versionesAplicadas(admin)).toHaveLength(ESQUEMA_REQUERIDO);
  });

  it("una migración que no tiene aplicada la anterior se niega, y no deja nada a medias", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tel-migraciones-"));
    try {
      fs.writeFileSync(
        path.join(dir, "0099_prueba.sql"),
        "create table tel_prueba_que_no_debe_existir (id int);\nselect tel_exigir_migracion(98);\n",
      );
      await expect(aplicarMigraciones(admin, dir)).rejects.toThrow(/falta la migración 98/);
      const { rows } = await admin.query("select to_regclass('public.tel_prueba_que_no_debe_existir') as t");
      expect(rows[0].t).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("todas las tablas tel_, particiones incluidas, tienen RLS y ningún permiso para PUBLIC", async () => {
    const { rows } = await admin.query(`
      select c.relname,
             c.relrowsecurity as rls,
             has_table_privilege('public', c.oid, 'select') as publico
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relname like 'tel\\_%' escape '\\'`);
    expect(rows.length).toBeGreaterThanOrEqual(15);
    expect(rows.filter((r) => !r.rls).map((r) => r.relname)).toEqual([]);
    expect(rows.filter((r) => r.publico).map((r) => r.relname)).toEqual([]);
  });

  it("hay partición para el mes actual y al menos tres meses por delante", async () => {
    const { rows } = await admin.query("select tel_meses_con_particion('tel_registros') as r, tel_meses_con_particion('tel_paquetes') as p");
    expect(rows[0].r).toBeGreaterThanOrEqual(3);
    expect(rows[0].p).toBeGreaterThanOrEqual(3);
    const actual = await admin.query(
      "select to_regclass('public.tel_registros_a' || to_char(now() at time zone 'UTC', 'YYYY') || 'm' || to_char(now() at time zone 'UTC', 'MM')) is not null as ok",
    );
    expect(actual.rows[0].ok).toBe(true);
  });
});

describe.skipIf(!RUN)("permisos del rol del receptor", () => {
  const denegado = /permission denied|permiso denegado/i;

  it("no es administrador ni se salta RLS, y el almacén se niega a arrancar con uno que sí", async () => {
    const { rows } = await receptor.query("select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb from pg_roles where rolname = current_user");
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false });

    const conAdmin = new AlmacenPostgres({ ...configuracionDePruebas(), urlBaseDeDatos: process.env.DATABASE_URL!, permitirRolAdministrador: false });
    try {
      await expect(conAdmin.preparar()).rejects.toThrow(/rol administrador/);
    } finally {
      await conAdmin.terminar();
    }
  });

  it("de la lista de equipos solo ve identificador, IMEI y estado", async () => {
    const imei = imeiDePrueba();
    await altaDeEquipo(admin, imei);
    expect((await receptor.query("select id, imei, estado from tel_dispositivos where imei = $1", [imei])).rowCount).toBe(1);
    await expect(receptor.query("select notas from tel_dispositivos")).rejects.toThrow(denegado);
    await expect(receptor.query("select empresa_id from tel_dispositivos")).rejects.toThrow(denegado);
    await expect(receptor.query("update tel_dispositivos set estado = 'autorizado'")).rejects.toThrow(denegado);
    await expect(receptor.query("insert into tel_dispositivos (imei) values ('000000000000001')")).rejects.toThrow(denegado);
  });

  it("no puede leer, corregir ni borrar el histórico", async () => {
    for (const tabla of ["tel_registros", "tel_paquetes"]) {
      await expect(receptor.query(`select * from ${tabla} limit 1`), tabla).rejects.toThrow(denegado);
      await expect(receptor.query(`update ${tabla} set dispositivo_id = dispositivo_id`), tabla).rejects.toThrow(denegado);
      await expect(receptor.query(`delete from ${tabla}`), tabla).rejects.toThrow(denegado);
      await expect(receptor.query(`truncate ${tabla}`), tabla).rejects.toThrow(denegado);
    }
    // Tampoco entrando directamente por una partición.
    await expect(receptor.query("select * from tel_registros_resto limit 1")).rejects.toThrow(denegado);
    await expect(receptor.query("delete from tel_conexiones")).rejects.toThrow(denegado);
    await expect(receptor.query("delete from tel_estado_actual")).rejects.toThrow(denegado);
  });

  it("las funciones tel_* no las puede ejecutar cualquiera (ni la API pública de Supabase)", async () => {
    // EXECUTE va a PUBLIC por defecto en toda función nueva; en Supabase eso
    // la expone en /rest/v1/rpc a quien tenga la clave pública.
    await admin.query(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'tel_prueba_ajeno') then
          create role tel_prueba_ajeno nologin;
        end if;
      end $$;
    `);
    const { rows } = await admin.query(`
      select p.proname as funcion,
             has_function_privilege('tel_prueba_ajeno', p.oid, 'EXECUTE') as ajeno,
             has_function_privilege('tel_receptor', p.oid, 'EXECUTE') as receptor
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname like 'tel\\_%' escape '\\'
       order by 1
    `);
    expect(rows.length).toBeGreaterThanOrEqual(6);
    expect(rows.filter((r) => r.ajeno).map((r) => r.funcion)).toEqual([]);
    expect(rows.filter((r) => r.receptor).map((r) => r.funcion)).toEqual(["tel_asegurar_particiones", "tel_meses_con_particion"]);
  });

  it("no puede crear ni borrar tablas, ni tocar el registro de migraciones", async () => {
    await expect(receptor.query("create table tel_intruso (id int)")).rejects.toThrow(denegado);
    await expect(receptor.query("drop table tel_registros")).rejects.toThrow(/must be owner|debe ser dueño/i);
    await expect(receptor.query("insert into tel_migraciones (version, nombre) values (999, 'x')")).rejects.toThrow(denegado);
    await expect(receptor.query("select tel_registrar_migracion(999, 'x')")).rejects.toThrow(denegado);
    await expect(receptor.query("select tel_crear_particion_mensual('tel_registros', '2099-01-01')")).rejects.toThrow(denegado);
  });

  it("no ve una tabla ajena a Telemática", async () => {
    await admin.query("create table if not exists tel_prueba_tabla_ajena_x (secreto text)");
    try {
      await admin.query("revoke all on tel_prueba_tabla_ajena_x from public");
      await expect(receptor.query("select * from tel_prueba_tabla_ajena_x")).rejects.toThrow(denegado);
    } finally {
      await admin.query("drop table tel_prueba_tabla_ajena_x");
    }
  });

  it("sí puede lo único de estructura que necesita: asegurar las particiones", async () => {
    const { rows } = await receptor.query("select tel_asegurar_particiones(3) as creadas, tel_meses_con_particion('tel_registros') as meses");
    expect(rows[0].creadas).toBe(0);
    expect(rows[0].meses).toBeGreaterThanOrEqual(3);
  });
});

describe.skipIf(!RUN)("cola de proceso sobre tel_paquetes", () => {
  // La Fase 1 no tiene procesador. Estas pruebas fijan el contrato que
  // encontrará: reclamar por estado con FOR UPDATE SKIP LOCKED, no avanzar un
  // cursor por fecha.
  const RECLAMAR = `
    update tel_paquetes p set estado_proceso = 'procesando', intentos = intentos + 1
     where (p.id, p.recibido_en) in (
             select id, recibido_en from tel_paquetes
              where estado_proceso = 'pendiente' and dispositivo_id = $1
              order by recibido_en limit $2
              for update skip locked)
    returning p.id`;

  async function meterPaquetes(dispositivoId: string, n: number, cliente: { query: pg.Pool["query"] } = admin) {
    for (let i = 0; i < n; i++) {
      await cliente.query(
        "insert into tel_paquetes (id, dispositivo_id, codec, resultado, bruto) values (gen_random_uuid(), $1, 8, 'aceptado', '\\x00')",
        [dispositivoId],
      );
    }
  }

  it("dos procesadores a la vez se reparten los paquetes sin repetir ninguno", async () => {
    const id = await altaDeEquipo(admin, imeiDePrueba());
    await meterPaquetes(id, 10);
    const a = await admin.connect();
    const b = await admin.connect();
    try {
      await a.query("begin");
      await b.query("begin");
      const deA = (await a.query(RECLAMAR, [id, 6])).rows.map((r) => r.id);
      const deB = (await b.query(RECLAMAR, [id, 6])).rows.map((r) => r.id);
      await a.query("commit");
      await b.query("commit");
      expect(deA).toHaveLength(6);
      expect(deB).toHaveLength(4);
      expect(new Set([...deA, ...deB]).size).toBe(10);
    } finally {
      a.release();
      b.release();
    }
  });

  it("un paquete cuya transacción termina tarde no se queda sin procesar", async () => {
    const id = await altaDeEquipo(admin, imeiDePrueba());
    const lento = await admin.connect();
    try {
      // Empieza antes, confirma después: con un cursor por fecha se perdería.
      await lento.query("begin");
      await meterPaquetes(id, 1, lento as unknown as { query: pg.Pool["query"] });
      await new Promise((r) => setTimeout(r, 30));
      await meterPaquetes(id, 2);
      expect((await admin.query(RECLAMAR, [id, 10])).rowCount).toBe(2);
      await lento.query("commit");
      expect((await admin.query(RECLAMAR, [id, 10])).rowCount).toBe(1);
      expect((await admin.query(RECLAMAR, [id, 10])).rowCount).toBe(0);
    } finally {
      lento.release();
    }
  });

  it("si el procesador muere a mitad, la transacción se deshace y el paquete vuelve a estar pendiente", async () => {
    const id = await altaDeEquipo(admin, imeiDePrueba());
    await meterPaquetes(id, 1);
    const c = await admin.connect();
    try {
      await c.query("begin");
      expect((await c.query(RECLAMAR, [id, 10])).rowCount).toBe(1);
      await c.query("rollback");
    } finally {
      c.release();
    }
    const { rows } = await admin.query("select estado_proceso, intentos from tel_paquetes where dispositivo_id = $1", [id]);
    expect(rows).toEqual([{ estado_proceso: "pendiente", intentos: 0 }]);
  });
});
