/**
 * Apoyo común de las pruebas de integración de Telemática.
 *
 * Usan la base de `DATABASE_URL` (la misma que el resto de pruebas de
 * integración) pero con su PROPIO pool: no importan `server/db.ts`, igual que
 * el receptor. El esquema se aplica desde los ficheros reales de
 * `supabase/migrations/telematica/`.
 *
 * El receptor de las pruebas entra con un usuario creado aquí que hereda de
 * `tel_receptor`, igual que entrará en staging y en producción: así las
 * pruebas ejercitan también los permisos y las políticas RLS.
 */

import pg from "pg";
import { aplicarMigraciones } from "./esquema.ts";
import { leerConfiguracion, type Configuracion } from "./receptor/config.ts";

export const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

const USUARIO = "tel_receptor_pruebas";
const CLAVE = "solo_para_pruebas_locales";

export function urlDelReceptor(): string {
  const u = new URL(process.env.DATABASE_URL!);
  u.username = USUARIO;
  u.password = CLAVE;
  return u.toString();
}

export function crearPoolAdministrador(): pg.Pool {
  return new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: false, max: 4 });
}

/** Aplica las migraciones y deja listo el usuario del receptor. */
export async function prepararBase(admin: pg.Pool): Promise<void> {
  await aplicarMigraciones(admin);
  await admin.query(`
    do $$
    begin
      if not exists (select 1 from pg_roles where rolname = '${USUARIO}') then
        create role ${USUARIO} login password '${CLAVE}' in role tel_receptor;
      end if;
    end
    $$;
  `);
}

export function configuracionDePruebas(cambios: Record<string, string> = {}): Configuracion {
  return leerConfiguracion({
    TEL_ENTORNO: "pruebas",
    TEL_DATABASE_URL: urlDelReceptor(),
    TEL_BD_SSL: "desactivado",
    TEL_HOST: "127.0.0.1",
    TEL_PUERTO: "0",
    TEL_INSTANCIA: `pruebas-${process.pid}`,
    TEL_CACHE_IMEI_MS: "0",
    ...cambios,
  });
}

let contador = 0;
/** IMEI único por prueba. El prefijo 00 no corresponde a ningún fabricante. */
export function imeiDePrueba(): string {
  contador += 1;
  const cola = `${process.pid % 100000}`.padStart(5, "0") + `${Date.now() % 100000}`.padStart(5, "0") + `${contador % 1000}`.padStart(3, "0");
  return "00" + cola;
}

export async function altaDeEquipo(admin: pg.Pool, imei: string, estado = "autorizado"): Promise<string> {
  const { rows } = await admin.query(
    "insert into tel_dispositivos (imei, estado, simulado, notas) values ($1, $2, true, 'prueba automática') returning id",
    [imei, estado],
  );
  return rows[0].id;
}

export async function esperar(condicion: () => Promise<boolean> | boolean, esperaMs = 3_000): Promise<void> {
  const limite = Date.now() + esperaMs;
  for (;;) {
    if (await condicion()) return;
    if (Date.now() > limite) throw new Error("La condición esperada no llegó a cumplirse");
    await new Promise((r) => setTimeout(r, 20));
  }
}
