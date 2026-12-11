/**
 * Fase 2 · Unidad 6 — Cola, sincronización, estados y trazabilidad, contra
 * PostgreSQL y con TyreControl SIMULADO:
 *   · las lecturas de TC (plano, montajes) van a tablas `tc_*` sintéticas por
 *     `../supabaseSobreSql.ts`;
 *   · las escrituras pasan por el conector REAL (`llamarRpc`, con su puerta)
 *     hasta un cliente falso (`../sesion.ts` simulado) que apunta cada RPC y,
 *     según el modo, imita lo que haría TC sobre las tablas sintéticas.
 * Ninguna prueba llama a TC ni a Supabase reales.
 *
 * Solo con RUN_DB_TESTS=1 y DATABASE_URL a una base DESECHABLE.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DDL_TC_SINTETICO } from "../supabaseSobreSql.ts";

vi.mock("../../supabase.ts", async () => (await import("../supabaseSobreSql.ts")).moduloSupabaseSobreSql());

/* ── TC simulado para las ESCRITURAS ─────────────────────────────────────── */
// Imita las RPC de la unidad 7 (atómicas e idempotentes por correlación) sobre
// las tablas sintéticas. Las RPC reales se prueban contra SQL de verdad en
// escriturasSeguras.integration.test.ts.
type Modo = "tc" | "ok_sin_cambios" | "fallo_red" | "rechaza_montaje";
let modo: Modo = "tc";
let rpcs: { rpc: string; args: Record<string, unknown> }[] = [];
let lecturas: string[] = [];
const aplicadas = new Map<string, Record<string, unknown>>();
vi.mock("../sesion.ts", () => ({
  olvidarSesionTc: () => {},
  clienteTyreControl: async () => ({
    rpc: async (rpc: string, args: Record<string, unknown>) => {
      const pg = (await import("../../db.ts")).default;
      if (rpc === "tc_assist_aplicacion") {
        lecturas.push(String(args.p_correlacion));
        if (modo === "fallo_red") return { data: null, error: { message: "fetch failed" } };
        return { data: modo === "ok_sin_cambios" ? null : aplicadas.get(String(args.p_correlacion)) ?? null, error: null };
      }
      rpcs.push({ rpc, args });
      if (modo === "fallo_red") return { data: null, error: { message: "fetch failed" } };
      if (modo === "ok_sin_cambios") return { data: null, error: null };
      if (["tc_assist_desmontar_neumatico", "tc_assist_sustituir_desde_almacen", "tc_sustituir_fuera_almacen_atomica"].includes(rpc)) {
        const corr = String(args.p_correlacion);
        if (aplicadas.has(corr)) return { data: { ...aplicadas.get(corr), ya_aplicada: true }, error: null };
        // Atómica: si TC la rechaza, no queda NADA aplicado.
        if (rpc === "tc_sustituir_fuera_almacen_atomica" && modo === "rechaza_montaje") {
          return { data: null, error: { message: "No tienes permiso para montar fuera de almacén" } };
        }
        const m = (await pg.query(`DELETE FROM tc_montajes_actuales WHERE id = $1 AND neumatico_id = $2 RETURNING vehiculo_id, posicion_id`,
          [args.p_montaje, args.p_neumatico])).rows[0];
        if (!m) return { data: null, error: { message: "MONTAJE_CAMBIADO: el montaje esperado ya no existe (Montaje no encontrado)" } };
        let entrante: string | null = null;
        if (rpc !== "tc_assist_desmontar_neumatico") {
          entrante = (await pg.query(`INSERT INTO tc_neumaticos (marca, estado) VALUES ($1, 'montado') RETURNING id`,
            [(args.p_entrante as { marca?: string })?.marca ?? "Nuevo"])).rows[0].id;
          await pg.query(`INSERT INTO tc_montajes_actuales (vehiculo_id, posicion_id, neumatico_id) VALUES ($1, $2, $3)`, [m.vehiculo_id, m.posicion_id, entrante]);
        }
        const a = { correlacion: corr, neumatico_saliente_id: args.p_neumatico, neumatico_entrante_id: entrante };
        aplicadas.set(corr, a);
        return { data: { ...a, ya_aplicada: false }, error: null };
      }
      return { data: null, error: { message: `rpc no simulado: ${rpc}` } };
    },
  }),
}));

const RUN = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;

let db: typeof import("../../db.ts").default;
let V: typeof import("../vinculoEmpresa.ts");
let S: typeof import("./servicio.ts");
let K: typeof import("./cola.ts");
let EC: typeof import("./esquemaCola.ts");
let servidor: Server;
let base = "";

const suf = String(process.hrtime.bigint()).slice(-7);
const E1 = randomUUID();
const USU_SUPER = randomUUID();
const TIPO_T = randomUUID();
const VT = randomUUID();
const POS = ["E1_IZQ", "E1_DER", "E2_IZQ_EXT", "E2_IZQ_INT", "E2_DER_INT", "E2_DER_EXT"];
const idPos: Record<string, string> = {};
const asis: number[] = [];
let C1 = 0;
let A = 0;

const LLAVES: Record<string, string> = {
  TC_VINCULO_EMPRESA: "1", TC_RUEDAS_OPERACIONES: "1", TC_RUEDAS_COLA: "1",
  TYRE_CONTROL_WRITE_ENABLED: "true", TYRE_CONTROL_REPAIR_SYNC_ENABLED: "true",
  TYRE_CONTROL_REPLACEMENT_SYNC_ENABLED: "true", TYRE_CONTROL_REMOVAL_SYNC_ENABLED: "true",
};
const URL_PRUEBAS = "https://ficticio-staging.supabase.co";

async function montar(veh: string, posId: string, marca = "Goodyear") {
  await db.query(`DELETE FROM tc_montajes_actuales WHERE vehiculo_id = $1 AND posicion_id = $2`, [veh, posId]);
  const n = await db.query(`INSERT INTO tc_neumaticos (marca, modelo, medida, dot, numero_serie, estado, profundidad_actual_mm)
    VALUES ($1, 'KMAX', '315/70R22.5', '2423', $2, 'montado', 7.5) RETURNING id`, [marca, `SER-${randomUUID().slice(0, 8)}`]);
  await db.query(`INSERT INTO tc_montajes_actuales (vehiculo_id, posicion_id, neumatico_id) VALUES ($1, $2, $3)`, [veh, posId, n.rows[0].id]);
}
const montarTodas = async () => { for (const c of POS) await montar(VT, idPos[c]); };

const AUTOR = { nombre: "prueba", userId: null };
/** Crea la operación por el camino real (unidad 1) y la deja VALIDADA como lo haría la unidad 5. */
async function validada(codigo: string, tipo: "REPARACION" | "SUSTITUCION" | "DESMONTAJE", datos: Record<string, unknown>, sync: "PENDIENTE" | "SIMULADA" = "PENDIENTE") {
  const { operacion } = await S.crearOperacion({
    assistanceId: A, autor: AUTOR, origen: "panel", rolVisible: () => true,
    cuerpo: { clientOpId: randomUUID(), rol: "tractora", codigoPosicion: codigo, tipo, datos },
  });
  await db.query(`UPDATE asistencia_tc_operaciones SET estado = 'VALIDADA', estado_sync = $2, validado_por = 'oficina', validado_at_ms = $3 WHERE id = $1`,
    [operacion.id, sync, Date.now()]);
  return operacion.id;
}
const DESMONTAJE = { motivoDesmontaje: "desgaste", destinoRetirado: "reciclaje_desecho" };
const op = async (id: number) => (await db.query(`SELECT * FROM asistencia_tc_operaciones WHERE id = $1`, [id])).rows[0];
const colaDe = async (id: number) => (await db.query(
  `SELECT q.* FROM integration_operations q JOIN asistencia_tc_operaciones o ON o.correlation_id = q.correlation_id WHERE o.id = $1 ORDER BY q.id`, [id])).rows;
/** Deja la operación sin nada en la cola y la rueda limpia de vivas, para empezar de cero cada prueba. */
async function limpiar() {
  await db.query(`DELETE FROM integration_operations WHERE source_system = 'assist-ruedas' AND work_order_id = $1`, [String(A)]);
  await db.query(`UPDATE asistencia_tc_operaciones SET estado = 'ANULADA', estado_sync = NULL, anulado_at_ms = 1 WHERE assistance_id = $1 AND estado <> 'ANULADA'`, [A]);
}
/** Hace que lo pendiente de reintento esté ya vencido (sin esperar el backoff). */
const vencer = () => db.query(`UPDATE integration_operations SET updated_at_ms = 0 WHERE source_system = 'assist-ruedas' AND work_order_id = $1 AND status = 'RETRY_PENDING'`, [String(A)]);

type Como = { userId?: string | null; esAdmin?: boolean } | null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON de respuesta en una prueba
async function api(ruta: string, como: Como, opts: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}${ruta}`, {
    method: opts.method ?? "GET", headers: { "Content-Type": "application/json", "x-como": JSON.stringify(como) },
    body: opts.body != null ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const ADMIN: Como = { userId: null, esAdmin: true };
const SUPER: Como = { userId: USU_SUPER, esAdmin: true };

describe.skipIf(!RUN)("F2 · unidad 6 · cola, estados y trazabilidad", () => {
  beforeAll(async () => {
    Object.assign(process.env, LLAVES, { SUPABASE_URL: URL_PRUEBAS, TYRE_CONTROL_SYNC_COMPANIES: E1 });
    delete process.env.TC_ESCRITURA_EMPRESAS;
    db = (await import("../../db.ts")).default;
    const { initDb } = await import("../../db.ts");
    const { initAuditoria } = await import("../../core/auditoriaSchema.ts");
    const { initConnect } = await import("../../connect/schema.ts");
    const { initIntegrationHub } = await import("../../integration-hub/index.ts");
    const { initTyreControlAssist } = await import("../schema.ts");
    await initDb(); await initAuditoria(); await initConnect(); await initIntegrationHub(); await initTyreControlAssist();
    await db.query(DDL_TC_SINTETICO);
    await db.query(`CREATE TABLE IF NOT EXISTS app_usuario_modulos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
      modulo text NOT NULL, rol text, pantallas text[], empresa_id uuid, centro_id uuid, UNIQUE (user_id, modulo))`);
    V = await import("../vinculoEmpresa.ts");
    S = await import("./servicio.ts");
    K = await import("./cola.ts");
    EC = await import("./esquemaCola.ts");
    await V.initVinculos();
    await (await import("./esquema.ts")).initRuedas();
    await EC.initColaRuedas();

    await db.query(`INSERT INTO tc_empresas (id, nombre) VALUES ($1, 'MOBILINK TEST COLA')`, [E1]);
    await db.query(`INSERT INTO tc_tipos_vehiculo (id, nombre) VALUES ($1, 'Tractora')`, [TIPO_T]);
    for (const [i, c] of POS.entries()) {
      idPos[c] = String((await db.query(`INSERT INTO tc_posiciones_vehiculo (tipo_vehiculo_id, codigo_posicion, nombre, eje, lado, orden_visual)
        VALUES ($1, $2, $2, $3, $4, $5) RETURNING id`, [TIPO_T, c, Number(c.match(/\d+/)![0]), c.includes("IZQ") ? "izq" : "der", i + 1])).rows[0].id);
    }
    await db.query(`INSERT INTO tc_vehiculos (id, empresa_id, matricula, marca, modelo, tipo_vehiculo_id) VALUES ($1, $2, $3, 'MAN', 'TGX', $4)`,
      [VT, E1, `CO${suf}`, TIPO_T]);
    await montarTodas();
    await db.query(`INSERT INTO tc_usuarios (id, rol, es_superadmin) VALUES ($1, 'administrador', true)`, [USU_SUPER]);
    const now = Date.now();
    C1 = Number((await db.query(`INSERT INTO connect_clients (uuid, name, "createdAtMs", "updatedAtMs") VALUES ($1, $2, $3, $3) RETURNING id`,
      [randomUUID(), `Cliente cola ${suf}`, now])).rows[0].id);
    await db.query(`INSERT INTO integration_mappings (tenant_id, entity_type, system, external_code, mobilink_id, metadata, created_at_ms, updated_at_ms)
                    VALUES ('assist', 'customer', 'tyrecontrol', $1, $2, '{}', $3, $3)`, [E1, String(C1), now]);
    const r = await db.query(`INSERT INTO roadside_assistances (status, priority, "customerName", "customerPhone", address, "trackingToken",
      "createdAtMs", "updatedAtMs", plate, "solicitanteClienteId") VALUES ('pendiente','normal','Cola','000','Calle',$1,$2,$2,$3,$4) RETURNING id`,
      [`cola-${suf}`, now, `CO${suf}`, C1]);
    A = Number(r.rows[0].id); asis.push(A);
    await V.recalcular(A);
    expect((await db.query(`SELECT estado, tc_vehiculo_id FROM asistencia_tc_vinculos WHERE assistance_id = $1 AND rol = 'tractora'`, [A])).rows[0])
      .toMatchObject({ estado: "VINCULADO_AUTO", tc_vehiculo_id: VT });

    const { montarOperacionesRuedas } = await import("./router.ts");
    const app = express();
    expect(montarOperacionesRuedas(app, {
      guarda: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
      usuario: async (req: express.Request) => {
        const c = JSON.parse(String(req.headers["x-como"] ?? "null"));
        return c ? { userId: c.userId ?? null, username: "prueba", esAdmin: c.esAdmin === true, tallerId: null } : null;
      },
    })).toBe(true);
    servidor = app.listen(0);
    await new Promise<void>((ok) => servidor.once("listening", () => ok()));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  }, 90_000);

  afterAll(async () => {
    if (!RUN) return;
    servidor?.close();
    await db.query(`DELETE FROM integration_operations WHERE work_order_id = ANY($1) AND source_system = 'assist-ruedas'`, [asis.map(String)]).catch(() => {});
    await db.query(`DELETE FROM roadside_assistances WHERE id = ANY($1)`, [asis]).catch(() => {});
    await db.query(`DELETE FROM integration_mappings WHERE mobilink_id = $1`, [String(C1)]).catch(() => {});
    await db.query(`DELETE FROM tc_montajes_actuales WHERE vehiculo_id = $1`, [VT]).catch(() => {});
    await db.query(`DELETE FROM tc_vehiculos WHERE id = $1`, [VT]).catch(() => {});
    await db.query(`DELETE FROM tc_posiciones_vehiculo WHERE tipo_vehiculo_id = $1`, [TIPO_T]).catch(() => {});
    for (const k of Object.keys(LLAVES)) delete process.env[k];
    delete process.env.TYRE_CONTROL_SYNC_COMPANIES;
  });

  beforeEach(async () => {
    Object.assign(process.env, LLAVES, { SUPABASE_URL: URL_PRUEBAS, TYRE_CONTROL_SYNC_COMPANIES: E1 });
    delete process.env.TC_ESCRITURA_EMPRESAS;
    modo = "tc"; rpcs = []; lecturas = [];
    await limpiar();
    await montarTodas();
  });

  it("esquema: la migración lleva el DDL del servidor, es idempotente y las tablas nuevas están cerradas (RLS)", async () => {
    const sql = readFileSync(new URL("../../../supabase/migrations/assist_tc_ruedas_f2_6.sql", import.meta.url), "utf8");
    expect(sql).toContain(EC.DDL_COLA);
    await db.query(sql); await db.query(sql);
    for (const t of ["asistencia_tc_op_sync", "asistencia_tc_op_eventos", "asistencia_tc_rectificaciones"]) {
      expect((await db.query(`SELECT relrowsecurity FROM pg_class WHERE relname = $1`, [t])).rows[0]?.relrowsecurity, t).toBe(true);
    }
    // La tabla de la unidad 1 no se toca.
    const cols = (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'asistencia_tc_operaciones'`)).rows.map((x) => x.column_name);
    expect(cols).not.toContain("enviado_at_ms");
  });

  it("llave TC_RUEDAS_COLA apagada: no encola, el ciclo no hace nada y las rutas no existen", async () => {
    const id = await validada("E1_IZQ", "DESMONTAJE", DESMONTAJE);
    process.env.TC_RUEDAS_COLA = "0";
    expect(await K.encolarOperacion({ opId: id })).toMatchObject({ encolada: false, motivo: "cola_apagada" });
    expect(await K.cicloRuedas()).toEqual({ encoladas: 0, procesadas: 0, confirmadas: 0 });
    const { createOperacionesRuedasRouter } = await import("./router.ts");
    const app = express();
    app.use("/api/tyrecontrol", createOperacionesRuedasRouter({ guarda: (_q, _s, n) => n(), usuario: async () => ({ userId: null, username: "x", esAdmin: true }) as never }));
    const s = app.listen(0); await new Promise<void>((ok) => s.once("listening", () => ok()));
    const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/tyrecontrol/asistencias/${A}/ruedas/operaciones/${id}/historial`);
    s.close();
    expect(r.status).toBe(404);
    expect(await colaDe(id)).toHaveLength(0);
    expect(rpcs).toEqual([]);
  });

  it("escrituras apagadas: la validación queda SIMULADA, no se encola nada y no sale sola al encender", async () => {
    process.env.TYRE_CONTROL_WRITE_ENABLED = "false";
    expect(K.estadoSyncAlValidar({ tipo: "DESMONTAJE", tcEmpresaId: E1 })).toBe("SIMULADA");
    const id = await validada("E1_IZQ", "DESMONTAJE", DESMONTAJE, "SIMULADA");
    expect(await K.encolarOperacion({ opId: id })).toMatchObject({ encolada: false, motivo: "escrituras_apagadas" });
    process.env.TYRE_CONTROL_WRITE_ENABLED = "true";
    await K.cicloRuedas();
    expect(await colaDe(id)).toHaveLength(0);
    expect((await op(id)).estado_sync).toBe("SIMULADA");
    expect(rpcs).toEqual([]);
  });

  it("idempotencia: dos validaciones / encolados (también a la vez) dejan UNA fila en la cola", async () => {
    expect(K.estadoSyncAlValidar({ tipo: "DESMONTAJE", tcEmpresaId: E1 })).toBe("PENDIENTE");
    const id = await validada("E1_IZQ", "DESMONTAJE", DESMONTAJE);
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => K.encolarOperacion({ opId: id })));
    expect(rs.filter((r) => r.encolada)).toHaveLength(1);
    expect(rs.filter((r) => !r.encolada).every((r) => r.motivo === "ya_en_cola")).toBe(true);
    expect(await K.encolarOperacion({ opId: id })).toMatchObject({ encolada: false, motivo: "ya_en_cola" });
    expect(await K.encolarValidadasPendientes()).toBe(0);
    const filas = await colaDe(id);
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ source_system: "assist-ruedas", operation_type: "TC_TYRE_REMOVE", status: "RECEIVED" });
    expect(await op(id)).toMatchObject({ estado_sync: "PENDIENTE", sync_detalle: "EN_COLA", integration_operation_id: filas[0].id });
    // El índice único de la cola también lo impide si alguien se salta el código.
    await expect(db.query(`INSERT INTO integration_operations (tenant_id, operation_type, source_system, target_system, correlation_id, status, retry_count, created_at_ms, updated_at_ms)
      VALUES ('assist','TC_TYRE_REMOVE','assist-ruedas','tyrecontrol',$1,'RECEIVED',0,1,1)`, [filas[0].correlation_id])).rejects.toMatchObject({ code: "23505" });
  });

  it("idempotencia con Fase 0: si la correlación ANTIGUA (sin rol) ya está en la cola, no se encola otra", async () => {
    const id = await validada("E2_IZQ_EXT", "REPARACION", { tipoReparacion: "pinchazo", resultado: "reparado" });
    await db.query(`INSERT INTO integration_operations (tenant_id, operation_type, source_system, target_system, correlation_id, work_order_id, status, retry_count, created_at_ms, updated_at_ms)
      VALUES ('assist','TC_TYRE_REPAIR','assist-ruedas','tyrecontrol',$1,$2,'COMPLETED',0,1,1)`, [`assist:${A}:tc:repair:E2_IZQ_EXT`, String(A)]);
    expect(await K.encolarOperacion({ opId: id })).toMatchObject({ encolada: false, motivo: "ya_en_cola_fase0" });
    expect(await colaDe(id)).toHaveLength(0);
  });

  it("doble worker a la vez: UN solo envío; ENVIADA y, tras la relectura, CONFIRMADA", async () => {
    const id = await validada("E1_IZQ", "DESMONTAJE", DESMONTAJE);
    await Promise.all([K.cicloRuedas(), K.cicloRuedas(), K.cicloRuedas()]);
    expect(rpcs.map((x) => x.rpc)).toEqual(["tc_assist_desmontar_neumatico"]);
    expect(rpcs[0].args).toMatchObject({ p_estado: "pendiente_reciclaje", p_ubicacion: "taller", p_destino_previsto: "reciclaje", p_motivo: "desgaste" });
    expect(rpcs[0].args.p_correlacion).toBe((await op(id)).correlation_id);
    const o = await op(id);
    expect(o.estado_sync).toBe("CONFIRMADA");
    expect((await colaDe(id))[0].status).toBe("COMPLETED");
    const s = (await db.query(`SELECT * FROM asistencia_tc_op_sync WHERE operacion_id = $1`, [id])).rows[0];
    expect(Number(s.enviado_at_ms)).toBeGreaterThan(0);
    expect(Number(s.confirmado_at_ms)).toBeGreaterThan(0);
    const ev = (await K.historialOperacion(id)).filter((x) => x.origen === "sincronizacion").map((x) => x.evento);
    expect(ev).toEqual(["cola.encolada", "cola.enviada", "relectura.confirmada"]);
  });

  it("operación que vuelve a BORRADOR (cambio de vehículo) después de encolar: no se envía y la fila se neutraliza", async () => {
    const id = await validada("E1_IZQ", "DESMONTAJE", DESMONTAJE);
    await K.encolarOperacion({ opId: id });
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await S.revisarPorCambioDeVehiculo(c, { assistanceId: A, rol: "tractora", anterior: VT, nuevo: randomUUID(), porQuien: "prueba", userId: null, motivo: "recalculo" });
      await c.query("COMMIT");
    } finally { c.release(); }
    expect(await op(id)).toMatchObject({ estado: "BORRADOR", estado_sync: null });
    await K.cicloRuedas();
    expect(rpcs).toEqual([]);
    expect((await colaDe(id))[0]).toMatchObject({ status: "CANCELLED", error_code: "tc_op_neutralizada", error_message: "no_validada:BORRADOR" });
    expect((await K.historialOperacion(id)).some((x) => x.evento === "cola.neutralizada")).toBe(true);
  });

  it("montaje cambiado en TC entre la validación y el envío (D9): CONFLICTO y no se envía", async () => {
    const id = await validada("E1_IZQ", "DESMONTAJE", DESMONTAJE);
    await K.encolarOperacion({ opId: id });
    await montar(VT, idPos.E1_IZQ, "Otro");   // alguien cambió la rueda desde TC
    await K.cicloRuedas();
    expect(rpcs).toEqual([]);
    expect(await op(id)).toMatchObject({ estado_sync: "CONFLICTO", sync_detalle: "MONTAJE_CAMBIADO" });
    expect((await colaDe(id))[0]).toMatchObject({ status: "FAILED", error_code: "tc_montaje_cambiado" });
  });

  it("empresa fuera de TC_ESCRITURA_EMPRESAS: el conector no escribe y queda ERROR empresa_no_autorizada", async () => {
    process.env.TC_ESCRITURA_EMPRESAS = randomUUID();
    const id = await validada("E1_IZQ", "DESMONTAJE", DESMONTAJE);
    await K.cicloRuedas();
    expect(rpcs).toEqual([]);
    expect(await op(id)).toMatchObject({ estado_sync: "ERROR", sync_detalle: "EMPRESA_NO_AUTORIZADA" });
    expect((await colaDe(id))[0]).toMatchObject({ status: "FAILED", error_code: "empresa_no_autorizada" });
    // Con la empresa en la lista, sí.
    process.env.TC_ESCRITURA_EMPRESAS = `${randomUUID()},${E1}`;
    const id2 = await validada("E1_DER", "DESMONTAJE", DESMONTAJE);
    await K.cicloRuedas();
    expect(rpcs).toHaveLength(1);
    expect((await op(id2)).estado_sync).toBe("CONFIRMADA");
  });

  it("reparación con la empresa fuera de la lista: ni se abre la incidencia (el ejecutor de Fase 0 no llega a llamarse)", async () => {
    process.env.TC_ESCRITURA_EMPRESAS = randomUUID();
    const reparar = vi.fn();
    const id = await validada("E2_IZQ_EXT", "REPARACION", { tipoReparacion: "pinchazo", resultado: "reparado" });
    await K.cicloRuedas(5, { reparar });
    expect(reparar).not.toHaveBeenCalled();
    expect(await op(id)).toMatchObject({ estado_sync: "ERROR", sync_detalle: "EMPRESA_NO_AUTORIZADA" });
  });

  it("reparación autorizada: va por el ejecutor de Fase 0 con el testigo y el cliente del conector; CONFIRMADA por la incidencia", async () => {
    const reparar = vi.fn(async (_plan: unknown, o: { alCrearIncidencia?: (id: string) => Promise<void>; clienteEscritura?: unknown }) => {
      await o.alCrearIncidencia?.("inc-1");
      return { estado: "COMPLETED" as const, operacionTcId: "op-tc-1", incidenciaId: "inc-1", camino: "en_sitio" as const };
    });
    const evidenciaReparacion = vi.fn(async (inc: string) => (inc === "inc-1" ? "op-tc-1" : null));
    const id = await validada("E2_IZQ_EXT", "REPARACION", { tipoReparacion: "pinchazo", resultado: "reparado" });
    await K.cicloRuedas(5, { reparar, evidenciaReparacion });
    expect(reparar).toHaveBeenCalledTimes(1);
    expect(reparar.mock.calls[0][0]).toMatchObject({ posicionCodigo: "E2_IZQ_EXT", montajeEsperado: (await op(id)).montaje_esperado });
    expect(typeof reparar.mock.calls[0][1].clienteEscritura).toBe("function");
    expect((await colaDe(id))[0].response_payload).toMatchObject({ incidenciaId: "inc-1", operacionTcId: "op-tc-1" });
    expect((await op(id)).estado_sync).toBe("CONFIRMADA");
  });

  it("URL de producción: no escribe (falla cerrado)", async () => {
    process.env.SUPABASE_URL = "https://qhbtpebfkckzmtdcutvv.supabase.co";
    const id = await validada("E1_IZQ", "DESMONTAJE", DESMONTAJE);
    await K.cicloRuedas();
    expect(rpcs).toEqual([]);
    expect(await op(id)).toMatchObject({ estado_sync: "ERROR", sync_detalle: "ENTORNO_NO_PERMITIDO" });
    expect((await colaDe(id))[0].error_code).toBe("tc_entorno_produccion");
  });

  it("relectura: TC aceptó pero no lo registró → ERROR NO_REGISTRADA (enviada ≠ registrada)", async () => {
    modo = "ok_sin_cambios";
    const id = await validada("E1_IZQ", "DESMONTAJE", DESMONTAJE);
    await K.cicloRuedas();
    expect(rpcs).toHaveLength(1);
    expect(await op(id)).toMatchObject({ estado_sync: "ERROR", sync_detalle: "NO_REGISTRADA" });
    expect((await colaDe(id))[0].status).toBe("COMPLETED");
  });

  it("sustitución fuera de almacén: UNA RPC atómica; si TC la rechaza no queda nada a medias ni se confirma", async () => {
    modo = "rechaza_montaje";
    const antes = (await db.query(`SELECT id, neumatico_id FROM tc_montajes_actuales WHERE vehiculo_id = $1 AND posicion_id = $2`, [VT, idPos.E1_IZQ])).rows[0];
    const id = await validada("E1_IZQ", "SUSTITUCION", { ...DESMONTAJE,
      entrante: { procedencia: "stock_taller", marca: "Michelin", medida: "315/70R22.5", condicion: "nuevo" } });
    await K.cicloRuedas();
    expect(rpcs.map((x) => x.rpc)).toEqual(["tc_sustituir_fuera_almacen_atomica"]);
    expect(await op(id)).toMatchObject({ estado_sync: "ERROR", sync_detalle: "RECHAZADA_TC" });
    expect((await colaDe(id))[0]).toMatchObject({ status: "FAILED" });
    expect((await db.query(`SELECT id, neumatico_id FROM tc_montajes_actuales WHERE vehiculo_id = $1 AND posicion_id = $2`, [VT, idPos.E1_IZQ])).rows[0]).toEqual(antes);
    rpcs = [];
    await vencer(); await K.cicloRuedas();
    expect(rpcs).toEqual([]);
    // Con TC bien, la misma operación (reintento manual) se aplica entera y se confirma.
    modo = "tc";
    await K.reintentarOperacion({ opId: id, assistanceId: A, autor: AUTOR });
    await K.cicloRuedas();
    expect(rpcs.map((x) => x.rpc)).toEqual(["tc_sustituir_fuera_almacen_atomica"]);
    expect((await op(id)).estado_sync).toBe("CONFIRMADA");
  });

  it("sustitución desde almacén: un RPC; la relectura ve el neumático nuevo y la CONFIRMA", async () => {
    const id = await validada("E1_DER", "SUSTITUCION", { ...DESMONTAJE,
      entrante: { procedencia: "almacen_empresa_tc", productoAlmacenId: "prod-1", condicion: "nuevo" } });
    await K.cicloRuedas();
    expect(rpcs.map((x) => x.rpc)).toEqual(["tc_assist_sustituir_desde_almacen"]);
    expect((await op(id)).estado_sync).toBe("CONFIRMADA");
  });

  it("reintentos con backoff y tope: error de red → ERROR REINTENTO; al tope, ERROR definitivo; reintento manual", async () => {
    modo = "fallo_red";
    const id = await validada("E1_IZQ", "DESMONTAJE", DESMONTAJE);
    await K.cicloRuedas();
    expect((await colaDe(id))[0]).toMatchObject({ status: "RETRY_PENDING", retry_count: 1 });
    expect(await op(id)).toMatchObject({ estado_sync: "ERROR", sync_detalle: "REINTENTO" });
    // Backoff: sin vencer, no se vuelve a intentar.
    await K.cicloRuedas();
    expect(rpcs).toHaveLength(1);
    const { MAX_INTENTOS } = await import("../outbox.ts");
    await db.query(`UPDATE integration_operations SET retry_count = $2 WHERE id = $1`, [(await colaDe(id))[0].id, MAX_INTENTOS - 1]);
    await vencer(); await K.cicloRuedas();
    expect((await colaDe(id))[0]).toMatchObject({ status: "FAILED", error_code: "tc_max_reintentos" });
    expect((await op(id)).estado_sync).toBe("ERROR");
    // Reintento manual (superadmin de TC): vuelve a la cola y, con TC bien, se envía.
    modo = "tc";
    expect((await api(`/api/tyrecontrol/asistencias/${A}/ruedas/operaciones/${id}/reintentar`, ADMIN, { method: "POST" })).status).toBe(403);
    expect((await api(`/api/tyrecontrol/asistencias/${A}/ruedas/operaciones/${id}/reintentar`, SUPER, { method: "POST" })).body).toEqual({ ok: true });
    expect((await op(id)).estado_sync).toBe("PENDIENTE");
    await K.cicloRuedas();
    expect((await op(id)).estado_sync).toBe("CONFIRMADA");
  });

  it("una sola en vuelo por rueda: la posterior espera a la anterior de la misma rueda sin gastar intento", async () => {
    const rep = await validada("E2_IZQ_EXT", "REPARACION", { tipoReparacion: "pinchazo", resultado: "reparado" });
    const des = await validada("E2_IZQ_EXT", "DESMONTAJE", DESMONTAJE);
    await K.encolarOperacion({ opId: rep }); await K.encolarOperacion({ opId: des });
    // La anterior está aparcada; se reclama la posterior a mano.
    await db.query(`UPDATE integration_operations SET status = 'RETRY_PENDING', updated_at_ms = $2 WHERE id = $1`, [(await colaDe(rep))[0].id, Date.now() + 3_600_000]);
    const q = (await db.query(`UPDATE integration_operations SET status = 'PROCESSING', updated_at_ms = $2 WHERE id = $1 RETURNING *`, [(await colaDe(des))[0].id, Date.now()])).rows[0];
    expect(await K.procesarOperacionCola(q)).toBe("RETRY_PENDING");
    expect(rpcs).toEqual([]);
    expect((await colaDe(des))[0]).toMatchObject({ error_code: "tc_rueda_ocupada", retry_count: 0 });
    expect((await op(des)).estado_sync).toBe("PENDIENTE");
  });

  it("rectificación: lo ya enviado no se toca; queda una rectificación pendiente para la oficina, sin enviar nada", async () => {
    const id = await validada("E1_IZQ", "DESMONTAJE", DESMONTAJE);
    await K.cicloRuedas();
    expect((await op(id)).estado_sync).toBe("CONFIRMADA");
    const colaAntes = (await colaDe(id))[0];
    rpcs = [];
    const nuevo = randomUUID();
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const cambio = { assistanceId: A, rol: "tractora" as const, anterior: VT, nuevo, porQuien: "oficina", userId: null, motivo: "validado_oficina" as const };
      await S.revisarPorCambioDeVehiculo(c, cambio);
      await K.rectificarPorCambioDeVehiculo(c, cambio);
      await K.rectificarPorCambioDeVehiculo(c, cambio);   // dos avisos: una rectificación
      await c.query("COMMIT");
    } finally { c.release(); }
    const o = await op(id);
    expect(o).toMatchObject({ estado: "VALIDADA", estado_sync: "CONFIRMADA", requiere_rectificacion: true, tc_vehiculo_id: VT });
    expect((await colaDe(id))[0]).toMatchObject({ status: colaAntes.status, updated_at_ms: colaAntes.updated_at_ms });
    expect(await K.crearRectificacionesPendientes()).toBe(0);
    const rect = await K.listarRectificaciones(A);
    expect(rect.filter((x) => x.operacionId === id)).toHaveLength(1);
    expect(rect.find((x) => x.operacionId === id)).toMatchObject({
      estado: "PENDIENTE", motivo: "vehiculo_cambiado",
      enviado: { tcVehiculoId: VT, codigoPosicion: "E1_IZQ", estadoSync: "CONFIRMADA", integrationOperationId: Number(colaAntes.id) },
      contexto: { tcVehiculoNuevo: nuevo },
    });
    await K.cicloRuedas();
    expect(rpcs).toEqual([]);
    // La oficina decide (solo anota).
    const rid = rect.find((x) => x.operacionId === id)!.id;
    const sinNota = await api(`/api/tyrecontrol/asistencias/${A}/ruedas/rectificaciones/${rid}/resolver`, ADMIN, { method: "POST", body: { decision: "RESUELTA" } });
    expect(sinNota.status).toBe(422);
    const ok = await api(`/api/tyrecontrol/asistencias/${A}/ruedas/rectificaciones/${rid}/resolver`, ADMIN, { method: "POST", body: { decision: "RESUELTA", nota: "Corregido a mano en TC" } });
    expect(ok.body.rectificacion).toMatchObject({ estado: "RESUELTA", resolucion: "Corregido a mano en TC" });
    expect(rpcs).toEqual([]);
    // Vuelve el vínculo al vehículo de las operaciones para las pruebas siguientes.
    await db.query(`UPDATE asistencia_tc_operaciones SET requiere_rectificacion = false WHERE id = $1`, [id]);
  });

  it("historial y resumen por HTTP; encolar a mano solo el superadmin de TC", async () => {
    const id = await validada("E1_IZQ", "DESMONTAJE", DESMONTAJE, "SIMULADA");
    expect((await api(`/api/tyrecontrol/asistencias/${A}/ruedas/operaciones/${id}/encolar`, ADMIN, { method: "POST" })).status).toBe(403);
    const enc = await api(`/api/tyrecontrol/asistencias/${A}/ruedas/operaciones/${id}/encolar`, SUPER, { method: "POST" });
    expect(enc.status).toBe(201);
    expect((await api(`/api/tyrecontrol/asistencias/${A}/ruedas/operaciones/${id}/encolar`, SUPER, { method: "POST" })).body).toMatchObject({ encolada: false, motivo: "ya_en_cola" });
    await K.cicloRuedas();
    const h = await api(`/api/tyrecontrol/asistencias/${A}/ruedas/operaciones/${id}/historial`, ADMIN);
    expect(h.status).toBe(200);
    const eventos = h.body.historial.map((x: { evento: string }) => x.evento);
    expect(eventos).toEqual(expect.arrayContaining(["tc.rueda.creada", "cola.encolada", "cola.enviada", "relectura.confirmada"]));
    const enviada = h.body.historial.find((x: { evento: string }) => x.evento === "cola.enviada");
    expect(enviada).toMatchObject({ quien: expect.any(String), intento: 1, estadoSyncAntes: "PENDIENTE", estadoSyncDespues: "ENVIADA" });
    expect(JSON.stringify(h.body)).not.toMatch(/p_montaje|numero_serie|SER-/);
    const r = await api(`/api/tyrecontrol/asistencias/${A}/ruedas/sincronizacion`, ADMIN);
    expect(r.status).toBe(200);
    expect(r.body.operaciones.find((x: { id: number }) => x.id === id)).toMatchObject({ estadoSync: "CONFIRMADA", colaEstado: "COMPLETED", intentos: 0 });
    expect(r.body.porEstadoSync.CONFIRMADA).toBeGreaterThanOrEqual(1);
    // F2-8: fecha del último cambio, error de la cola, si escribe de verdad, permisos y llaves.
    const fila = r.body.operaciones.find((x: { id: number }) => x.id === id);
    expect(fila).toMatchObject({ updatedAtMs: expect.any(Number), errorCodigo: null, errorMensaje: null, escrituraActiva: true });
    expect(r.body.permisos).toEqual({ encolar: false, reintentar: false, resolverRectificacion: true, recomprobar: true });
    expect(r.body.escrituras).toMatchObject({ DESMONTAJE: true });
    const rs = await api(`/api/tyrecontrol/asistencias/${A}/ruedas/sincronizacion`, SUPER);
    expect(rs.body.permisos).toMatchObject({ encolar: true, reintentar: true });
    expect(JSON.stringify(r.body.operaciones)).not.toMatch(/tcEmpresaId|tc_empresa_id|SER-/);
    expect((await api(`/api/tyrecontrol/asistencias/999999999/ruedas/operaciones/${id}/historial`, ADMIN)).status).toBe(404);
  });

  it("D1: «recogido por el taller» ya se envía, como desmontado y bajo custodia del taller", async () => {
    const id = await validada("E1_IZQ", "DESMONTAJE", { motivoDesmontaje: "desgaste", destinoRetirado: "recogido_taller" });
    expect(await K.encolarOperacion({ opId: id })).toMatchObject({ encolada: true });
    await K.cicloRuedas();
    expect(rpcs.map((x) => x.rpc)).toEqual(["tc_assist_desmontar_neumatico"]);
    expect(rpcs[0].args).toMatchObject({ p_estado: "desmontado", p_ubicacion: "taller", p_destino_previsto: null });
    expect((await op(id)).estado_sync).toBe("CONFIRMADA");
  });

  it("respuesta perdida tras aplicar: el reintento ve la aplicación en TC y NO vuelve a escribir", async () => {
    const id = await validada("E1_DER", "DESMONTAJE", DESMONTAJE);
    await K.encolarOperacion({ opId: id });
    // TC lo aplica… y la respuesta no llega (red caída a la vuelta).
    const o = await op(id);
    aplicadas.set(o.correlation_id, { correlacion: o.correlation_id, neumatico_saliente_id: o.neumatico_esperado });
    await db.query(`DELETE FROM tc_montajes_actuales WHERE id = $1`, [o.montaje_esperado]);
    await db.query(`UPDATE integration_operations SET status = 'RETRY_PENDING', retry_count = 1, error_code = 'tc_network', updated_at_ms = 0 WHERE id = $1`,
      [(await colaDe(id))[0].id]);
    await K.cicloRuedas();
    expect(rpcs).toEqual([]);
    expect(lecturas).toContain(o.correlation_id);
    expect((await colaDe(id))[0]).toMatchObject({ status: "COMPLETED" });
    expect((await op(id)).estado_sync).toBe("CONFIRMADA");
    expect((await K.historialOperacion(id)).some((x) => x.evento === "cola.ya_aplicada")).toBe(true);
  });
});
