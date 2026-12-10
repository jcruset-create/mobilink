/**
 * Fase 1 · F1-1 — Vínculo de cada vehículo de una asistencia con su empresa de
 * TyreControl, dentro del ámbito autorizado.
 *
 * Diseño: https://claude.ai/artifact/S1btypMA6UN8PP2t8kZKBG (revisión 10/12/2026).
 *
 * ── Tres conceptos, separados ───────────────────────────────────────────────
 *
 *   · Solicitante (`solicitanteClienteId`) y cliente de facturación
 *     (`clienteFacturacionId`): solo ABREN el ámbito. Pueden faltar; el alta de
 *     la asistencia no depende de ellos ni de TyreControl.
 *   · Empresa del vehículo en TyreControl (`tc_vehiculos.empresa_id`): sale de
 *     la matrícula y se guarda en el vínculo, por separado para la tractora
 *     (`plate`) y el remolque (`plateRemolque`).
 *
 * ── Ámbito autorizado de una asistencia ─────────────────────────────────────
 *
 * Empresas de TC enlazadas en `integration_mappings` con el solicitante o con
 * el de facturación: el enlace de siempre (`customer`, 1 a 1) y las flotas que
 * el cliente gestiona (`customer_fleet`, N a M, ver flotas.ts).
 *
 * ── Decisión por matrícula ──────────────────────────────────────────────────
 *
 *   ninguna coincidencia en TC              → NO_REGISTRADO (alta guiada, nunca sola)
 *   una, dentro del ámbito                  → VINCULADO_AUTO
 *   varias dentro del ámbito                → PENDIENTE_OFICINA · varias
 *   alguna fuera y ninguna dentro           → PENDIENTE_OFICINA · sin_permiso
 *   (una dentro y otras fuera               → VINCULADO_AUTO: el ámbito decide)
 *
 * Lo de fuera del ámbito NUNCA se guarda en el vínculo: ni id, ni empresa, ni
 * cuántas son. Se vuelve a buscar, con los permisos de quien mira, cuando
 * alguien con permiso sobre esa empresa en TyreControl valida (router).
 *
 * ── Todas las entradas ──────────────────────────────────────────────────────
 *
 * Un disparador apunta la asistencia en `asistencia_tc_vinculos_cola` cada vez
 * que cambia una matrícula, el remolque o un cliente, venga de donde venga:
 * alta del panel, captura de WhatsApp («aplicar»), OCR de la foto, corrección
 * del técnico en la APK, edición del panel o Central. Un proceso del servidor
 * vacía la cola. Ninguna de esas entradas espera a TyreControl.
 *
 * Llave: `TC_VINCULO_EMPRESA=1`. Apagada (por defecto, y en producción), la
 * cola se llena pero no se procesa y las rutas no existen.
 *
 * ── Piloto: `TC_VINCULO_CLIENTES` ───────────────────────────────────────────
 *
 * Opcional. Lista de ids de `connect_clients` (a los que apuntan
 * `solicitanteClienteId` y `clienteFacturacionId`) separados por comas. Vacía
 * o ausente: todas las asistencias, como siempre. Con lista: solo las que
 * tienen el solicitante O el de facturación en ella. Las demás:
 *   · el worker saca su entrada de la cola sin crear ni tocar vínculos;
 *   · si ya tenían vínculos de antes, se dejan como están (no se borran ni se
 *     recalculan): pueden llevar decisiones de la oficina y su auditoría, y
 *     borrarlos sería irreversible. Simplemente nadie los lee mientras la
 *     asistencia esté fuera del piloto (las rutas no los enseñan);
 *   · las rutas no enseñan nada de TC (`fueraDePiloto`) ni dejan cambiar nada.
 * Una asistencia que pasa a tener un cliente del piloto ya la apunta el
 * disparador al editarse, y entonces se procesa con normalidad.
 * Un valor mal formado (algo que no es un id entero positivo) NO abre el
 * filtro: falla cerrado, ninguna asistencia entra, y se avisa en el log. En
 * ese caso el worker ni siquiera vacía la cola: lo apuntado espera a que se
 * corrija la variable y entonces se procesa (o se descarta) con el filtro bueno.
 */

import type { PoolClient } from "pg";

import db from "../db.ts";
import { normalizarMatricula } from "./matricula.ts";

export type Rol = "tractora" | "remolque";
export const ROLES: Rol[] = ["tractora", "remolque"];
export type Estado = "VINCULADO_AUTO" | "VINCULADO_OFICINA" | "PENDIENTE_OFICINA" | "NO_REGISTRADO" | "DESCARTADO";
export type Motivo = "varias" | "sin_permiso" | null;
export type PermisoOrigen = "solicitante" | "facturacion" | "flota_solicitante" | "flota_facturacion" | "oficina";

export const TENANT_ASSIST = "assist";

export function vinculoEmpresaEncendido(env: Record<string, string | undefined> = process.env): boolean {
  return String(env.TC_VINCULO_EMPRESA ?? "").trim() === "1";
}

export type Piloto =
  | { activo: false }
  | { activo: true; valido: boolean; clientes: ReadonlySet<number> };

let avisadoMalFormado: string | null = null;

/** Lee y valida `TC_VINCULO_CLIENTES`. Se lee en cada llamada: no hace falta reiniciar los tests. */
export function pilotoVinculos(env: Record<string, string | undefined> = process.env): Piloto {
  const crudo = String(env.TC_VINCULO_CLIENTES ?? "").trim();
  if (!crudo) return { activo: false };
  const trozos = crudo.split(",").map((x) => x.trim()).filter((x) => x !== "");
  const buenos = trozos.filter((x) => /^[0-9]{1,9}$/.test(x) && Number(x) > 0);
  if (!trozos.length || buenos.length !== trozos.length) {
    // Falla cerrado: un error de tecleo nunca enciende la función para todos.
    if (avisadoMalFormado !== crudo) {
      avisadoMalFormado = crudo;
      console.error("[TC vínculos] TC_VINCULO_CLIENTES mal formada (se esperan ids enteros separados por comas):"
        + " no se procesa NINGUNA asistencia hasta corregirla.");
    }
    return { activo: true, valido: false, clientes: new Set() };
  }
  return { activo: true, valido: true, clientes: new Set(buenos.map(Number)) };
}

/** ¿Entra esta asistencia (por sus clientes) en el piloto? Sin piloto, todas. */
export function dentroDelPiloto(solicitante: Cliente, facturacion: Cliente, piloto: Piloto = pilotoVinculos()): boolean {
  if (!piloto.activo) return true;
  return [solicitante, facturacion].some((x) => x != null && piloto.clientes.has(Number(x)));
}

/* ── Esquema ─────────────────────────────────────────────────────────────── */

export async function initVinculos(): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS asistencia_tc_vinculos (
      id BIGSERIAL PRIMARY KEY,
      assistance_id INTEGER NOT NULL REFERENCES roadside_assistances(id) ON DELETE CASCADE,
      rol TEXT NOT NULL CHECK (rol IN ('tractora','remolque')),
      matricula TEXT NOT NULL,
      estado TEXT NOT NULL CHECK (estado IN ('VINCULADO_AUTO','VINCULADO_OFICINA','PENDIENTE_OFICINA','NO_REGISTRADO','DESCARTADO')),
      motivo TEXT CHECK (motivo IN ('varias','sin_permiso')),
      tc_vehiculo_id UUID,
      tc_empresa_id UUID,
      permiso_origen TEXT,
      validado_por TEXT,
      validado_at_ms BIGINT,
      created_at_ms BIGINT NOT NULL,
      updated_at_ms BIGINT NOT NULL,
      UNIQUE (assistance_id, rol)
    );
    CREATE INDEX IF NOT EXISTS idx_tc_vinculos_pendientes ON asistencia_tc_vinculos (estado) WHERE estado = 'PENDIENTE_OFICINA';
    CREATE TABLE IF NOT EXISTS asistencia_tc_vinculos_cola (
      assistance_id INTEGER PRIMARY KEY,
      motivo TEXT,
      apuntada_at_ms BIGINT NOT NULL
    );
    ALTER TABLE asistencia_tc_vinculos_cola ADD COLUMN IF NOT EXISTS intentos INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE asistencia_tc_vinculos_cola ADD COLUMN IF NOT EXISTS proximo_ms BIGINT;
    ALTER TABLE asistencia_tc_vinculos_cola ADD COLUMN IF NOT EXISTS ultimo_error TEXT;
    CREATE INDEX IF NOT EXISTS idx_tc_vinculos_cola_turno ON asistencia_tc_vinculos_cola (COALESCE(proximo_ms, 0), apuntada_at_ms);
  `);
  // Solo el servidor: cerradas a la API pública de Supabase.
  for (const t of ["asistencia_tc_vinculos", "asistencia_tc_vinculos_cola"]) {
    await db.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
    await db.query(`DO $$ BEGIN REVOKE ALL ON ${t} FROM anon, authenticated; EXCEPTION WHEN undefined_object THEN NULL; END $$`);
  }
  await db.query(`
    CREATE OR REPLACE FUNCTION asistencia_tc_vinculos_apuntar() RETURNS TRIGGER AS $f$
    BEGIN
      IF TG_OP = 'INSERT'
         OR NEW.plate IS DISTINCT FROM OLD.plate
         OR NEW."plateRemolque" IS DISTINCT FROM OLD."plateRemolque"
         OR NEW."solicitanteClienteId" IS DISTINCT FROM OLD."solicitanteClienteId"
         OR NEW."clienteFacturacionId" IS DISTINCT FROM OLD."clienteFacturacionId" THEN
        BEGIN
          INSERT INTO asistencia_tc_vinculos_cola (assistance_id, motivo, apuntada_at_ms)
          VALUES (NEW.id, TG_OP, (extract(epoch from now()) * 1000)::bigint)
          ON CONFLICT (assistance_id) DO UPDATE SET motivo = EXCLUDED.motivo, apuntada_at_ms = EXCLUDED.apuntada_at_ms,
            intentos = 0, proximo_ms = NULL, ultimo_error = NULL;
        EXCEPTION WHEN OTHERS THEN NULL; -- apuntar nunca impide guardar la asistencia
        END;
      END IF;
      RETURN NULL;
    END
    $f$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS trg_asistencia_tc_vinculos_apuntar ON roadside_assistances;
    CREATE TRIGGER trg_asistencia_tc_vinculos_apuntar
      AFTER INSERT OR UPDATE OF plate, "plateRemolque", "solicitanteClienteId", "clienteFacturacionId"
      ON roadside_assistances FOR EACH ROW EXECUTE FUNCTION asistencia_tc_vinculos_apuntar();
  `);
  // Si cambia lo que un cliente abre en TC (su empresa, o una flota que se
  // recuerda o se revoca), sus asistencias ABIERTAS se recalculan. Las
  // cerradas no: lo que se decidió entonces se queda como estaba.
  await db.query(`
    CREATE OR REPLACE FUNCTION asistencia_tc_vinculos_por_cliente() RETURNS TRIGGER AS $f$
    DECLARE
      clientes TEXT[];
    BEGIN
      clientes := ARRAY[]::TEXT[];
      IF TG_OP <> 'INSERT' AND OLD.system = 'tyrecontrol' AND OLD.entity_type IN ('customer', 'customer_fleet') THEN
        clientes := clientes || OLD.mobilink_id;
      END IF;
      IF TG_OP <> 'DELETE' AND NEW.system = 'tyrecontrol' AND NEW.entity_type IN ('customer', 'customer_fleet') THEN
        clientes := clientes || NEW.mobilink_id;
      END IF;
      IF array_length(clientes, 1) IS NULL THEN RETURN NULL; END IF;
      BEGIN
        INSERT INTO asistencia_tc_vinculos_cola (assistance_id, motivo, apuntada_at_ms)
        SELECT a.id, 'cliente', (extract(epoch from now()) * 1000)::bigint
          FROM roadside_assistances a
         WHERE a.status NOT IN ('llegada_taller', 'cancelada')
           AND (a."solicitanteClienteId"::text = ANY(clientes) OR a."clienteFacturacionId"::text = ANY(clientes))
        ON CONFLICT (assistance_id) DO UPDATE SET motivo = EXCLUDED.motivo, apuntada_at_ms = EXCLUDED.apuntada_at_ms,
          intentos = 0, proximo_ms = NULL, ultimo_error = NULL;
      EXCEPTION WHEN OTHERS THEN NULL; -- nunca impide guardar el mapeo
      END;
      RETURN NULL;
    END
    $f$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS trg_asistencia_tc_vinculos_por_cliente ON integration_mappings;
    CREATE TRIGGER trg_asistencia_tc_vinculos_por_cliente
      AFTER INSERT OR UPDATE OR DELETE ON integration_mappings
      FOR EACH ROW EXECUTE FUNCTION asistencia_tc_vinculos_por_cliente();
  `);
}

/**
 * Llave apagada: ningún disparador de F1-1 queda vivo. Las tablas, si existen,
 * se conservan (con RLS y sin acceso público) pero nadie las llena ni las lee.
 */
export async function apagarVinculos(): Promise<void> {
  // Solo si existen: DROP TRIGGER bloquea la tabla en exclusiva aunque el
  // disparador no esté, y esto corre en cada arranque con la llave apagada.
  const vivos = (await db.query(
    `SELECT tgname, tgrelid::regclass::text AS tabla FROM pg_trigger
      WHERE tgname IN ('trg_asistencia_tc_vinculos_apuntar', 'trg_asistencia_tc_vinculos_por_cliente')`)).rows;
  for (const t of vivos) {
    await db.query(`DROP TRIGGER IF EXISTS ${t.tgname} ON ${t.tabla}`);
  }
}

/* ── Ámbito ──────────────────────────────────────────────────────────────── */

export type Ambito = Map<string, PermisoOrigen>;

type Cliente = number | null | undefined;

/** Empresas de TC que el solicitante y el de facturación abren, y por qué. */
export async function ambitoDeClientes(solicitante: Cliente, facturacion: Cliente, c: Pick<PoolClient, "query"> = db): Promise<Ambito> {
  const ambito: Ambito = new Map();
  const ids = [solicitante, facturacion].filter((x): x is number => x != null && Number.isInteger(Number(x))).map(String);
  if (!ids.length) return ambito;
  const r = await c.query(
    `SELECT entity_type, mobilink_id, COALESCE(NULLIF(external_id, ''), external_code) AS empresa
       FROM integration_mappings
      WHERE tenant_id = $1 AND system = 'tyrecontrol' AND entity_type IN ('customer', 'customer_fleet')
        AND mobilink_id = ANY($2::text[]) AND COALESCE(active, true)
        AND COALESCE((metadata->>'activo')::boolean, true)`,
    [TENANT_ASSIST, ids],
  );
  // Orden de preferencia del motivo cuando una empresa entra por dos sitios.
  const peso: Record<PermisoOrigen, number> = { solicitante: 1, facturacion: 2, flota_solicitante: 3, flota_facturacion: 4, oficina: 5 };
  for (const f of r.rows) {
    const esSol = String(f.mobilink_id) === String(solicitante);
    const origen: PermisoOrigen = f.entity_type === "customer"
      ? (esSol ? "solicitante" : "facturacion")
      : (esSol ? "flota_solicitante" : "flota_facturacion");
    const empresa = String(f.empresa);
    const antes = ambito.get(empresa);
    if (!antes || peso[origen] < peso[antes]) ambito.set(empresa, origen);
  }
  return ambito;
}

/* ── Coincidencias y decisión ────────────────────────────────────────────── */

export type Coincidencia = { vehiculoId: string; empresaId: string };

/** Todas las empresas de TC donde existe esa matrícula (permisos de sistema). */
export async function coincidencias(matricula: string, c: Pick<PoolClient, "query"> = db): Promise<Coincidencia[]> {
  const m = normalizarMatricula(matricula);
  if (m.length < 4) return [];
  const r = await c.query(
    `SELECT id, empresa_id FROM tc_vehiculos
      WHERE activo IS NOT FALSE AND upper(regexp_replace(matricula, '[^A-Za-z0-9]', '', 'g')) = $1`,
    [m],
  );
  return r.rows.map((x) => ({ vehiculoId: String(x.id), empresaId: String(x.empresa_id) }));
}

export type Decision =
  | { estado: "VINCULADO_AUTO"; vehiculoId: string; empresaId: string; permiso: PermisoOrigen }
  | { estado: "PENDIENTE_OFICINA"; motivo: "varias" | "sin_permiso" }
  | { estado: "NO_REGISTRADO" };

/** Pura: la regla de la tabla de arriba. */
export function decidir(cs: Coincidencia[], ambito: Ambito): Decision {
  if (!cs.length) return { estado: "NO_REGISTRADO" };
  const dentro = cs.filter((x) => ambito.has(x.empresaId));
  if (dentro.length === 1) {
    return { estado: "VINCULADO_AUTO", vehiculoId: dentro[0].vehiculoId, empresaId: dentro[0].empresaId, permiso: ambito.get(dentro[0].empresaId)! };
  }
  if (dentro.length > 1) return { estado: "PENDIENTE_OFICINA", motivo: "varias" };
  return { estado: "PENDIENTE_OFICINA", motivo: "sin_permiso" };
}

/* ── Recalcular una asistencia ───────────────────────────────────────────── */

export type FilaVinculo = {
  id: number; assistance_id: number; rol: Rol; matricula: string; estado: Estado; motivo: Motivo;
  tc_vehiculo_id: string | null; tc_empresa_id: string | null; permiso_origen: PermisoOrigen | null;
  validado_por: string | null; validado_at_ms: number | null; updated_at_ms: number;
};

/* ── Cambio de vehículo de un vínculo (gancho) ───────────────────────────── */

/**
 * Un vínculo ha cambiado de vehículo de TC (otro vehículo, o ninguno). Lo
 * avisan `recalcular` y las rutas de oficina (validar y descartar), DENTRO de
 * la transacción del cambio. Las operaciones de ruedas (Fase 2, D4) se
 * apuntan aquí para volver a revisión; sin oyentes (llave apagada) no pasa
 * nada y el vínculo se comporta exactamente igual que antes.
 */
export type CambioVehiculo = {
  assistanceId: number; rol: Rol; anterior: string | null; nuevo: string | null;
  porQuien: string; userId: string | null; motivo: "recalculo" | "quitado" | "validado_oficina" | "descartado";
};
export type OyenteCambioVehiculo = (c: Pick<PoolClient, "query">, cambio: CambioVehiculo) => Promise<void>;
const oyentesCambioVehiculo: OyenteCambioVehiculo[] = [];

/** Apunta un oyente (una sola vez aunque se llame más). Devuelve cómo quitarlo. */
export function alCambiarVehiculo(fn: OyenteCambioVehiculo): () => void {
  if (!oyentesCambioVehiculo.includes(fn)) oyentesCambioVehiculo.push(fn);
  return () => { const i = oyentesCambioVehiculo.indexOf(fn); if (i >= 0) oyentesCambioVehiculo.splice(i, 1); };
}

/** Avisa del cambio, si de verdad cambia el vehículo. Un oyente que falla tumba la transacción del vínculo. */
export async function notificarCambioVehiculo(c: Pick<PoolClient, "query">, cambio: CambioVehiculo): Promise<void> {
  if ((cambio.anterior ?? null) === (cambio.nuevo ?? null)) return;
  for (const fn of oyentesCambioVehiculo) await fn(c, cambio);
}

export async function leerVinculos(assistanceId: number, c: Pick<PoolClient, "query"> = db): Promise<FilaVinculo[]> {
  const r = await c.query(`SELECT * FROM asistencia_tc_vinculos WHERE assistance_id = $1 ORDER BY rol DESC`, [assistanceId]);
  return r.rows.map((x) => ({ ...x, id: Number(x.id), validado_at_ms: x.validado_at_ms == null ? null : Number(x.validado_at_ms), updated_at_ms: Number(x.updated_at_ms) }));
}

/**
 * Recalcula los vínculos de una asistencia.
 *
 * Un vínculo validado por la oficina (o descartado) se conserva mientras la
 * matrícula no cambie: lo decidió una persona. Si la matrícula cambia, ese
 * vínculo ya no es de este vehículo y se recalcula (queda en la auditoría).
 */
export async function recalcular(assistanceId: number, porQuien = "sistema",
  opts: { apuntadaMs?: number } = {}): Promise<FilaVinculo[]> {
  const cli = await db.connect();
  try {
    await cli.query("BEGIN");
    // El bloqueo de la fila hace de turno: una corrección de matrícula que
    // llegue mientras tanto espera a que esto termine y vuelve a apuntar la
    // asistencia, así que nunca se graba un vínculo de una matrícula vieja.
    const a = (await cli.query(
      `SELECT id, plate, "plateRemolque", "solicitanteClienteId", "clienteFacturacionId"
         FROM roadside_assistances WHERE id = $1 FOR UPDATE`, [assistanceId])).rows[0];
    // Sale de la cola en la MISMA transacción y solo si nadie la ha vuelto a
    // apuntar desde que se leyó: si se cae aquí, sigue en la cola.
    if (opts.apuntadaMs != null) {
      await cli.query(`DELETE FROM asistencia_tc_vinculos_cola WHERE assistance_id = $1 AND apuntada_at_ms = $2`,
        [assistanceId, opts.apuntadaMs]);
    }
    if (!a) { await cli.query("COMMIT"); return []; }
    // Fuera del piloto: la entrada ya ha salido de la cola (arriba) y los
    // vínculos que hubiera se quedan como estaban. No se crea ni se toca nada.
    if (!dentroDelPiloto(a.solicitanteClienteId, a.clienteFacturacionId)) { await cli.query("COMMIT"); return []; }
    const ambito = await ambitoDeClientes(a.solicitanteClienteId, a.clienteFacturacionId, cli);
    const previos = new Map((await leerVinculos(assistanceId, cli)).map((v) => [v.rol, v]));
    const ahora = Date.now();
    for (const rol of ROLES) {
      const matricula = normalizarMatricula(rol === "tractora" ? a.plate : a.plateRemolque);
      const previo = previos.get(rol);
      if (!matricula) {
        if (previo) {
          await notificarCambioVehiculo(cli, { assistanceId, rol, anterior: previo.tc_vehiculo_id, nuevo: null, porQuien, userId: null, motivo: "quitado" });
          await cli.query(`DELETE FROM asistencia_tc_vinculos WHERE id = $1`, [previo.id]);
          await auditar(cli, assistanceId, rol, "tc.vinculo.quitado", porQuien, { matriculaAnterior: previo.matricula });
        }
        continue;
      }
      const decidido = previo && previo.matricula === matricula
        && (previo.estado === "VINCULADO_OFICINA" || previo.estado === "DESCARTADO");
      if (decidido) continue;
      const d = decidir(await coincidencias(matricula, cli), ambito);
      const fila = {
        estado: d.estado,
        motivo: d.estado === "PENDIENTE_OFICINA" ? d.motivo : null,
        vehiculo: d.estado === "VINCULADO_AUTO" ? d.vehiculoId : null,
        empresa: d.estado === "VINCULADO_AUTO" ? d.empresaId : null,
        permiso: d.estado === "VINCULADO_AUTO" ? d.permiso : null,
      };
      const igual = previo && previo.matricula === matricula && previo.estado === fila.estado
        && previo.motivo === fila.motivo && previo.tc_vehiculo_id === fila.vehiculo && previo.permiso_origen === fila.permiso;
      if (igual) continue;
      await cli.query(
        `INSERT INTO asistencia_tc_vinculos
           (assistance_id, rol, matricula, estado, motivo, tc_vehiculo_id, tc_empresa_id, permiso_origen,
            validado_por, validado_at_ms, created_at_ms, updated_at_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,NULL,$9,$9)
         ON CONFLICT (assistance_id, rol) DO UPDATE SET
           matricula = EXCLUDED.matricula, estado = EXCLUDED.estado, motivo = EXCLUDED.motivo,
           tc_vehiculo_id = EXCLUDED.tc_vehiculo_id, tc_empresa_id = EXCLUDED.tc_empresa_id,
           permiso_origen = EXCLUDED.permiso_origen, validado_por = NULL, validado_at_ms = NULL,
           updated_at_ms = EXCLUDED.updated_at_ms`,
        [assistanceId, rol, matricula, fila.estado, fila.motivo, fila.vehiculo, fila.empresa, fila.permiso, ahora],
      );
      await notificarCambioVehiculo(cli, {
        assistanceId, rol, anterior: previo?.tc_vehiculo_id ?? null, nuevo: fila.vehiculo, porQuien, userId: null, motivo: "recalculo",
      });
      // La auditoría no lleva nada de empresas de fuera del ámbito.
      await auditar(cli, assistanceId, rol, "tc.vinculo.calculado", porQuien, {
        matricula, estado: fila.estado, motivo: fila.motivo, tcVehiculoId: fila.vehiculo, tcEmpresaId: fila.empresa,
        permiso: fila.permiso, matriculaAnterior: previo && previo.matricula !== matricula ? previo.matricula : undefined,
      });
    }
    await cli.query("COMMIT");
    return leerVinculos(assistanceId);
  } catch (e) {
    await cli.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    cli.release();
  }
}

/* ── Auditoría ───────────────────────────────────────────────────────────── */

const EMPRESA_AUDITORIA = () => process.env.DEFAULT_EMPRESA_ID || "00000000-0000-4000-a000-000000000001";

/**
 * Entidades propias de auditoría. Sin `entidad`, la de siempre: el vínculo
 * (`roadside_assistance_tc`) o la flota (`tc_flota`).
 *   · `roadside_assistance_tc_op`: una operación de rueda (Fase 2), id = id de la operación.
 */
export type EntidadAuditoria = { tipo: "roadside_assistance_tc_op"; id: string };

export async function auditar(c: Pick<PoolClient, "query">, assistanceId: number, rol: Rol | null, accion: string,
  porQuien: string, detalle: Record<string, unknown>, userId: string | null = null, entidad?: EntidadAuditoria): Promise<void> {
  // Las relaciones de flota no son de una asistencia: van con su propia entidad.
  const flota = assistanceId === 0 && detalle.relacionId != null;
  const tipo = entidad ? entidad.tipo : flota ? "tc_flota" : "roadside_assistance_tc";
  const id = entidad ? entidad.id : flota ? String(detalle.relacionId) : rol ? `${assistanceId}:${rol}` : String(assistanceId);
  await c.query(
    `INSERT INTO app_auditoria (empresa_id, user_id, accion, entidad, entidad_id, detalle)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [EMPRESA_AUDITORIA(), userId, accion, tipo, id,
     JSON.stringify(entidad ? { ...detalle, assistanceId, rol, porQuien } : { ...detalle, porQuien })],
  );
}

/* ── La cola ─────────────────────────────────────────────────────────────── */

/** Espera antes de reintentar: 30 s, 1 min, 2 min… hasta 1 h. */
export function esperaReintento(intentos: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, intentos - 1), 3_600_000);
}
/** A partir de aquí se avisa en el log: algo la está rompiendo siempre. */
export const INTENTOS_AVISO = 8;

/**
 * Procesa hasta `lote` asistencias a las que les toca. Devuelve cuántas.
 *
 * La entrada NO se borra al cogerla: la borra `recalcular` al terminar, en su
 * transacción y solo si nadie la ha vuelto a apuntar. Un reinicio o un error a
 * mitad la deja en la cola. Un error suma un intento y la aparta con espera
 * creciente (tope 1 h): una asistencia que falla siempre no frena a las demás.
 */
export async function procesarCola(lote = 20, ahora = Date.now()): Promise<number> {
  // Piloto mal formado: no se procesa nada y la cola NO se toca. Así, al
  // corregir la variable, lo apuntado mientras tanto se procesa con el filtro
  // bueno en vez de haberse descartado por un error de tecleo.
  const piloto = pilotoVinculos();
  if (piloto.activo && !piloto.valido) return 0;
  const r = await db.query(
    `SELECT assistance_id, apuntada_at_ms, intentos FROM asistencia_tc_vinculos_cola
      WHERE COALESCE(proximo_ms, 0) <= $2
      ORDER BY COALESCE(proximo_ms, 0), apuntada_at_ms LIMIT $1`, [lote, ahora]);
  let n = 0;
  for (const f of r.rows) {
    const id = Number(f.assistance_id);
    try { await recalcular(id, "sistema", { apuntadaMs: Number(f.apuntada_at_ms) }); n++; }
    catch (e) {
      const intentos = Number(f.intentos) + 1;
      const msg = String((e as Error)?.message ?? e).slice(0, 300);
      if (intentos >= INTENTOS_AVISO) console.error(`[TC vínculos] asistencia ${id}: ${intentos} intentos fallidos:`, msg);
      else console.warn(`[TC vínculos] asistencia ${id}: reintento ${intentos}:`, msg);
      await db.query(
        `UPDATE asistencia_tc_vinculos_cola SET intentos = $3, proximo_ms = $4, ultimo_error = $5
          WHERE assistance_id = $1 AND apuntada_at_ms = $2`,
        [id, f.apuntada_at_ms, intentos, Date.now() + esperaReintento(intentos), msg]).catch(() => {});
    }
  }
  return n;
}

/** Para la pantalla de administración y para vigilar: cuántas, cuáles fallan, la más antigua. */
export async function estadoCola(): Promise<{ pendientes: number; conError: number; atascadas: number; masAntiguaMs: number | null }> {
  const r = (await db.query(
    `SELECT count(*)::int AS pendientes, count(*) FILTER (WHERE intentos > 0)::int AS con_error,
            count(*) FILTER (WHERE intentos >= $1)::int AS atascadas, min(apuntada_at_ms) AS antigua
       FROM asistencia_tc_vinculos_cola`, [INTENTOS_AVISO])).rows[0];
  return { pendientes: r.pendientes, conError: r.con_error, atascadas: r.atascadas, masAntiguaMs: r.antigua == null ? null : Number(r.antigua) };
}

/** Para la misma pantalla: si hay piloto, si la variable es válida y cuántos clientes (sin ids ni nombres). */
export function estadoPiloto(p: Piloto = pilotoVinculos()): { activo: boolean; valido: boolean; clientes: number } {
  return p.activo ? { activo: true, valido: p.valido, clientes: p.clientes.size } : { activo: false, valido: true, clientes: 0 };
}

let temporizador: ReturnType<typeof setInterval> | null = null;
export function arrancarColaVinculos(cadaMs = 10_000): void {
  if (temporizador || !vinculoEmpresaEncendido()) return;
  let ocupado = false;
  temporizador = setInterval(() => {
    if (ocupado) return;
    ocupado = true;
    void procesarCola().catch((e) => console.error("[TC vínculos] cola:", e?.message)).finally(() => { ocupado = false; });
  }, cadaMs);
  temporizador.unref?.();
  const p = pilotoVinculos();
  const alcance = !p.activo ? "todas las asistencias" : p.valido ? `piloto de ${p.clientes.size} cliente(s)` : "NINGUNA asistencia (TC_VINCULO_CLIENTES mal formada)";
  console.log(`TyreControl: vínculo por empresa del vehículo activo (cola cada ${Math.round(cadaMs / 1000)} s; ${alcance})`);
}
