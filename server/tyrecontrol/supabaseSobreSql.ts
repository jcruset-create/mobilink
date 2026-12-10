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
