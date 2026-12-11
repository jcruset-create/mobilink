/**
 * SOLO PARA PRUEBAS. Sustituto del cliente de Supabase que traduce las
 * lecturas de TyreControl que hacen `planoTc`, `estadoDeVehiculo` y
 * `cargarVehiculo` a SQL sobre tablas `tc_*` SINTÉTICAS de la base de pruebas.
 * Así las pruebas de integración recorren el camino real (vínculo → vehículo →
 * plano → estado → fusión) sin red.
 *
 * Uso en una prueba (la ruta es relativa a la prueba):
 *   vi.mock("../supabase.ts", async () => (await import("./supabaseSobreSql.ts")).moduloSupabaseSobreSql());
 *
 * Solo lectura: no implementa insert/update/rpc, a propósito.
 */
/** Parte por comas de primer nivel (respeta los paréntesis de los embebidos). */
function columnas(sel: string): string[] {
  const out: string[] = []; let nivel = 0; let actual = "";
  for (const ch of sel) {
    if (ch === "(") nivel++;
    if (ch === ")") nivel--;
    if (ch === "," && nivel === 0) { out.push(actual.trim()); actual = ""; } else actual += ch;
  }
  if (actual.trim()) out.push(actual.trim());
  return out;
}
const SEGURO = /^[a-z_][a-z0-9_]*$/;
function traducir(sel: string): string {
  return columnas(sel).map((c) => {
    const emb = c.match(/^(\w+):(\w+)\((.*)\)$/);
    if (emb) {
      const [, alias, tabla, cols] = emb;
      const lista = columnas(cols).filter((x) => SEGURO.test(x)).join(", ");
      return `(SELECT row_to_json(s) FROM (SELECT ${lista} FROM ${tabla} WHERE id = t.${alias}_id) s) AS ${alias}`;
    }
    if (!SEGURO.test(c)) throw new Error(`columna no admitida en la prueba: ${c}`);
    return `t.${c}`;
  }).join(", ");
}

export function moduloSupabaseSobreSql() {
  const ident = (x: string) => { if (!SEGURO.test(x)) throw new Error(`identificador no admitido en la prueba: ${x}`); return x; };
  function from(tabla: string) {
    ident(tabla);
    let sel = "*"; const donde: string[] = []; const vals: unknown[] = []; let orden = ""; let limite = "";
    const correr = async () => {
      const pg = (await import("../db.ts")).default;
      const sql = `SELECT ${sel === "*" ? "t.*" : traducir(sel)} FROM ${tabla} t ${donde.length ? `WHERE ${donde.join(" AND ")}` : ""} ${orden} ${limite}`;
      try { return { data: (await pg.query(sql, vals)).rows, error: null }; } catch (e) { return { data: null, error: { message: (e as Error).message } }; }
    };
    const api = {
      select: (s: string) => { sel = s; return api; },
      eq: (c: string, v: unknown) => { ident(c); vals.push(String(v)); donde.push(`t.${c}::text = $${vals.length}`); return api; },
      in: (c: string, v: unknown[]) => { ident(c); vals.push(v.map(String)); donde.push(`t.${c}::text = ANY($${vals.length}::text[])`); return api; },
      order: (c: string, o?: { ascending?: boolean }) => { ident(c); orden = `ORDER BY t.${c} ${o?.ascending === false ? "DESC" : "ASC"}`; return api; },
      limit: (n: number) => { limite = `LIMIT ${Number(n)}`; return correr(); },
      maybeSingle: async () => { const r = await correr(); return { data: r.data?.[0] ?? null, error: r.error }; },
      then: (ok: (x: unknown) => unknown, ko?: (e: unknown) => unknown) => correr().then(ok, ko),
    };
    return api;
  }
  return { supabase: { from }, supabaseAnonAuth: {}, SUPABASE_STORAGE_BUCKET: "avatars", SUPABASE_ROADSIDE_BUCKET: "roadside" };
}

/**
 * Tablas `tc_*` sintéticas con las columnas que leen el plano y el estado del
 * vehículo. Otras pruebas crean versiones más simples de algunas: aquí se
 * completan con ADD COLUMN IF NOT EXISTS. En la base real ya existen.
 */
export const DDL_TC_SINTETICO = `
      CREATE TABLE IF NOT EXISTS tc_empresas (id uuid PRIMARY KEY);
      ALTER TABLE tc_empresas ADD COLUMN IF NOT EXISTS nombre text;
      CREATE TABLE IF NOT EXISTS tc_vehiculos (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      ALTER TABLE tc_vehiculos ADD COLUMN IF NOT EXISTS empresa_id uuid, ADD COLUMN IF NOT EXISTS matricula text,
        ADD COLUMN IF NOT EXISTS marca text, ADD COLUMN IF NOT EXISTS modelo text, ADD COLUMN IF NOT EXISTS tipo_vehiculo_id uuid,
        ADD COLUMN IF NOT EXISTS activo boolean DEFAULT true, ADD COLUMN IF NOT EXISTS km_actual double precision,
        ADD COLUMN IF NOT EXISTS origen_km text, ADD COLUMN IF NOT EXISTS updated_at timestamptz, ADD COLUMN IF NOT EXISTS config_ejes_id uuid;
      CREATE TABLE IF NOT EXISTS tc_usuarios (id uuid PRIMARY KEY);
      ALTER TABLE tc_usuarios ADD COLUMN IF NOT EXISTS empresa_id uuid, ADD COLUMN IF NOT EXISTS rol text,
        ADD COLUMN IF NOT EXISTS activo boolean DEFAULT true, ADD COLUMN IF NOT EXISTS es_superadmin boolean DEFAULT false;
      CREATE TABLE IF NOT EXISTS tc_operador_empresas (usuario_id uuid, empresa_id uuid);
      CREATE TABLE IF NOT EXISTS tc_tipos_vehiculo (id uuid PRIMARY KEY, nombre text, configuracion_ejes text, imagen_chasis_url text, activo boolean DEFAULT true);
      CREATE TABLE IF NOT EXISTS tc_config_ejes (id uuid PRIMARY KEY, imagen_chasis_url text);
      CREATE TABLE IF NOT EXISTS tc_posiciones_vehiculo (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tipo_vehiculo_id uuid,
        codigo_posicion text, nombre text, eje int, lado text, interior_exterior text, orden_visual int, activo boolean DEFAULT true,
        pos_x double precision, pos_y double precision, pos_w double precision, pos_h double precision);
      CREATE TABLE IF NOT EXISTS tc_neumaticos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), marca text, modelo text, medida text,
        dot text, numero_serie text, rfid_epc text, estado text, profundidad_actual_mm double precision, reesculturado boolean, girado_en_llanta boolean);
      CREATE TABLE IF NOT EXISTS tc_montajes_actuales (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vehiculo_id uuid, posicion_id uuid,
        neumatico_id uuid, fecha_montaje text, km_montaje double precision);
      CREATE TABLE IF NOT EXISTS tc_vehiculo_ejes (vehiculo_id uuid, eje int, ruedas int, medida_id uuid, tipo_llanta_id uuid);
      CREATE TABLE IF NOT EXISTS tc_cat_medidas_neumatico (id uuid PRIMARY KEY, nombre text);
      CREATE TABLE IF NOT EXISTS revisiones_vehiculo (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vehiculo_id uuid, fecha_revision text,
        km_vehiculo double precision, estado_revision text);
      CREATE TABLE IF NOT EXISTS revisiones_neumaticos_detalle (revision_id uuid, posicion_id uuid, profundidad_mm double precision,
        presion_bar double precision, estado_visual text, alerta_generada boolean, no_accesible boolean, neumatico_ausente boolean, foto_url text);
`;
