/**
 * Persistencia del receptor.
 *
 * La regla que manda aquí: **el ACK sale después del COMMIT**. El paquete en
 * bruto, sus registros y el estado del equipo se guardan en UNA transacción;
 * `guardarPaqueteAvl` solo devuelve cuando la base la ha confirmado, y es
 * entonces cuando el servidor contesta al equipo. Si algo falla, lanza, no
 * hay ACK, y el equipo conserva los registros en su memoria y los reenvía.
 *
 * Los reenvíos no duplican: la clave primaria de `tel_registros` es
 * (equipo, hora del equipo, huella del contenido) y la inserción ignora los
 * que ya están. El ACK cuenta TODOS los registros del paquete, también los
 * repetidos; si no, el equipo los reenviaría sin fin.
 *
 * `Almacen` es una interfaz para poder probar el servidor con una base que
 * falla a propósito.
 */

import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { comprobarEsquema } from "../esquema.ts";
import type { RegistroAvl } from "../protocolo/tipos.ts";
import type { Configuracion } from "./config.ts";

export type Dispositivo = { id: string; estado: "alta" | "autorizado" | "bloqueado" | "baja" };

export type AperturaDeConexion = {
  id: string;
  dispositivoId: string | null;
  imei: string | null;
  ip: string | null;
  puerto: number | null;
  resultado: "aceptada" | "imei_no_autorizado" | "imei_bloqueado";
  /** Las rechazadas se guardan ya cerradas. */
  cerrada?: { motivo: string; bytes: number };
};

export type CierreDeConexion = {
  motivo: string;
  bytes: number;
  paquetes: number;
  registros: number;
  registrosNuevos: number;
};

export type PaqueteAvlParaGuardar = {
  dispositivoId: string;
  conexionId: string;
  codec: number;
  bruto: Buffer;
  registros: RegistroAvl[];
};

export type PaqueteSueltoParaGuardar = {
  dispositivoId: string;
  conexionId: string;
  codec: number;
  bruto: Buffer;
  resultado: "otro_codec" | "crc_invalido" | "malformado";
  ackRegistros: number | null;
};

/** Un comando de solo lectura que el receptor ha sacado de la cola para enviarlo. */
export type ComandoTomado = { id: string; comando: string };

export type EstadoDelAlmacen = { versionEsquema: number; mesesConParticion: number };

export interface Almacen {
  /** Comprueba esquema y permisos. Lanza si el receptor no debe arrancar. */
  preparar(): Promise<EstadoDelAlmacen>;
  buscarDispositivo(imei: string): Promise<Dispositivo | null>;
  abrirConexion(a: AperturaDeConexion): Promise<void>;
  cerrarConexion(id: string, c: CierreDeConexion): Promise<void>;
  /** Devuelve cuántos registros eran nuevos. Solo vuelve tras el COMMIT. */
  guardarPaqueteAvl(p: PaqueteAvlParaGuardar): Promise<{ nuevos: number }>;
  guardarPaqueteSuelto(p: PaqueteSueltoParaGuardar): Promise<void>;
  asegurarParticiones(meses: number): Promise<number>;
  /** Cierra las conexiones que una ejecución anterior de esta instancia dejó abiertas. */
  cerrarHuerfanas(instancia: string): Promise<number>;
  salud(): Promise<EstadoDelAlmacen>;
  terminar(): Promise<void>;
  /**
   * Cola de comandos (migración 0005). Opcionales: solo se usan con
   * TEL_COMANDOS=1, y un almacén sin ellos no manda nada.
   *
   * `tomarComando` saca el más antiguo pendiente del equipo y lo deja ya
   * marcado como 'enviado' en la misma sentencia, para que dos receptores no
   * puedan mandar el mismo.
   */
  tomarComando?(dispositivoId: string, conexionId: string): Promise<ComandoTomado | null>;
  anotarRespuesta?(comandoId: string, texto: string): Promise<void>;
  anotarSinRespuesta?(comandoId: string, motivo: string): Promise<void>;
}

/** Horas por encima de esta no pueden ser reales y no caben en la base. */
const MOMENTO_MAXIMO_MS = Date.UTC(2200, 0, 1);
/** Para el estado actual se ignoran los registros «del futuro»: congelarían la ficha. */
const ADELANTO_TOLERADO_MS = 24 * 3600 * 1000;

/** 16 primeros bytes del SHA-256 del registro, con forma de uuid. */
export function huellaDeRegistro(bruto: Buffer): string {
  const h = createHash("sha256").update(bruto).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

function tienePosicion(r: RegistroAvl): boolean {
  return r.satelites > 0 && !(r.latitud === 0 && r.longitud === 0);
}

export type FilasDeRegistros = {
  ms: string[];
  huella: string[];
  prioridad: number[];
  latitud: number[];
  longitud: number[];
  altitud: number[];
  rumbo: number[];
  satelites: number[];
  velocidad: number[];
  evento: number[];
  io: string[];
  avisos: (string | null)[];
};

/** Convierte los registros en columnas para insertarlos de una vez. */
export function aColumnas(registros: RegistroAvl[]): FilasDeRegistros {
  const f: FilasDeRegistros = {
    ms: [], huella: [], prioridad: [], latitud: [], longitud: [], altitud: [],
    rumbo: [], satelites: [], velocidad: [], evento: [], io: [], avisos: [],
  };
  for (const r of registros) {
    const avisos = [...r.avisos];
    let ms = r.momentoMs;
    if (ms > MOMENTO_MAXIMO_MS) {
      // No se puede guardar esa hora, y tampoco se puede dejar de confirmar el
      // registro para siempre. Va a 1970 con el valor original anotado: la
      // huella sigue distinguiéndolo y un reenvío sigue sin duplicarlo.
      avisos.push(`hora_fuera_de_rango=${ms}`);
      ms = 0;
    }
    f.ms.push(String(ms));
    f.huella.push(huellaDeRegistro(r.bruto));
    f.prioridad.push(r.prioridad);
    f.latitud.push(r.latitud);
    f.longitud.push(r.longitud);
    f.altitud.push(r.altitud);
    f.rumbo.push(r.rumbo);
    f.satelites.push(r.satelites);
    f.velocidad.push(r.velocidad);
    f.evento.push(r.eventoIoId);
    f.io.push(JSON.stringify(r.io));
    f.avisos.push(avisos.length ? avisos.join("\n") : null);
  }
  return f;
}

const SQL_REGISTROS = `
  insert into tel_registros
    (dispositivo_id, momento, huella, paquete_id, prioridad, latitud, longitud,
     altitud, rumbo, satelites, velocidad, evento_io_id, io, avisos)
  select $1::uuid, 'epoch'::timestamptz + t.ms * interval '1 millisecond', t.huella, $2::uuid,
         t.prioridad, t.latitud, t.longitud, t.altitud, t.rumbo, t.satelites, t.velocidad,
         t.evento, t.io::jsonb, string_to_array(t.avisos, E'\\n')
    from unnest($3::bigint[], $4::uuid[], $5::smallint[], $6::float8[], $7::float8[], $8::int[],
                $9::int[], $10::smallint[], $11::int[], $12::int[], $13::text[], $14::text[])
         as t(ms, huella, prioridad, latitud, longitud, altitud, rumbo, satelites, velocidad, evento, io, avisos)
  on conflict do nothing`;

const SQL_PAQUETE = `
  insert into tel_paquetes
    (id, dispositivo_id, conexion_id, codec, resultado, registros, registros_nuevos, ack_registros, bruto, estado_proceso)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`;

// El estado solo avanza: un registro viejo que llega tarde suma a los
// contadores pero no pisa la última posición ni los últimos valores.
const SQL_ESTADO = `
  insert into tel_estado_actual as e
    (dispositivo_id, ultimo_contacto_en, ultima_conexion_id, ultimo_momento, prioridad, velocidad,
     satelites, io, posicion_momento, latitud, longitud, altitud, rumbo, paquetes_total, registros_total)
  values ($1, now(), $2,
          'epoch'::timestamptz + $3::bigint * interval '1 millisecond', $4, $5, $6, $7::jsonb,
          'epoch'::timestamptz + $8::bigint * interval '1 millisecond', $9, $10, $11, $12, 1, $13)
  on conflict (dispositivo_id) do update set
    ultimo_contacto_en = excluded.ultimo_contacto_en,
    ultima_conexion_id = excluded.ultima_conexion_id,
    paquetes_total     = e.paquetes_total + 1,
    registros_total    = e.registros_total + excluded.registros_total,
    actualizado_en     = now(),
    ultimo_momento     = case when excluded.ultimo_momento > coalesce(e.ultimo_momento, '-infinity') then excluded.ultimo_momento else e.ultimo_momento end,
    prioridad          = case when excluded.ultimo_momento > coalesce(e.ultimo_momento, '-infinity') then excluded.prioridad else e.prioridad end,
    velocidad          = case when excluded.ultimo_momento > coalesce(e.ultimo_momento, '-infinity') then excluded.velocidad else e.velocidad end,
    satelites          = case when excluded.ultimo_momento > coalesce(e.ultimo_momento, '-infinity') then excluded.satelites else e.satelites end,
    io                 = case when excluded.ultimo_momento > coalesce(e.ultimo_momento, '-infinity') then excluded.io else e.io end,
    posicion_momento   = case when excluded.posicion_momento > coalesce(e.posicion_momento, '-infinity') then excluded.posicion_momento else e.posicion_momento end,
    latitud            = case when excluded.posicion_momento > coalesce(e.posicion_momento, '-infinity') then excluded.latitud else e.latitud end,
    longitud           = case when excluded.posicion_momento > coalesce(e.posicion_momento, '-infinity') then excluded.longitud else e.longitud end,
    altitud            = case when excluded.posicion_momento > coalesce(e.posicion_momento, '-infinity') then excluded.altitud else e.altitud end,
    rumbo              = case when excluded.posicion_momento > coalesce(e.posicion_momento, '-infinity') then excluded.rumbo else e.rumbo end`;

export class AlmacenPostgres implements Almacen {
  readonly pool: pg.Pool;

  constructor(
    private readonly config: Pick<
      Configuracion,
      "urlBaseDeDatos" | "sslBaseDeDatos" | "caBaseDeDatos" | "conexionesBaseDeDatos" | "permitirRolAdministrador" | "instancia"
    >,
  ) {
    const ssl =
      config.sslBaseDeDatos === "desactivado"
        ? false
        : config.sslBaseDeDatos === "verificar"
          ? { rejectUnauthorized: true, ca: config.caBaseDeDatos ?? undefined }
          : { rejectUnauthorized: false };
    this.pool = new pg.Pool({
      connectionString: config.urlBaseDeDatos,
      ssl,
      max: config.conexionesBaseDeDatos,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      // Una consulta colgada no puede retener una conexión del equipo sin fin.
      statement_timeout: 15_000,
      application_name: `tel-receptor:${config.instancia}`.slice(0, 63),
    });
    // Sin esto, un corte de red con la conexión en reposo tumba el proceso.
    this.pool.on("error", () => {});
  }

  async preparar(): Promise<EstadoDelAlmacen> {
    const { rows } = await this.pool.query(
      "select rolsuper, rolbypassrls from pg_roles where rolname = current_user",
    );
    const rol = rows[0];
    if ((rol?.rolsuper || rol?.rolbypassrls) && !this.config.permitirRolAdministrador) {
      throw new Error(
        "El receptor se ha conectado con un rol administrador o que se salta RLS. " +
          "Debe usar un usuario propio que herede de tel_receptor (docs/telematica/SEGURIDAD.md).",
      );
    }
    return this.salud();
  }

  async salud(): Promise<EstadoDelAlmacen> {
    const versionEsquema = await comprobarEsquema(this.pool);
    const { rows } = await this.pool.query("select tel_meses_con_particion('tel_registros') as meses");
    return { versionEsquema, mesesConParticion: Number(rows[0].meses) };
  }

  async buscarDispositivo(imei: string): Promise<Dispositivo | null> {
    const { rows } = await this.pool.query("select id, estado from tel_dispositivos where imei = $1", [imei]);
    return rows[0] ? { id: rows[0].id, estado: rows[0].estado } : null;
  }

  async abrirConexion(a: AperturaDeConexion): Promise<void> {
    await this.pool.query(
      `insert into tel_conexiones
         (id, dispositivo_id, imei_recibido, ip_remota, puerto_remoto, instancia, resultado, cerrada_en, motivo_cierre, bytes_recibidos)
       values ($1, $2, $3, $4, $5, $6, $7, case when $8::text is null then null else now() end, $8, $9)`,
      [a.id, a.dispositivoId, a.imei, a.ip, a.puerto, this.config.instancia, a.resultado, a.cerrada?.motivo ?? null, a.cerrada?.bytes ?? 0],
    );
  }

  async cerrarConexion(id: string, c: CierreDeConexion): Promise<void> {
    await this.pool.query(
      `update tel_conexiones
          set cerrada_en = now(), motivo_cierre = $2, bytes_recibidos = $3, paquetes = $4,
              registros = $5, registros_nuevos = $6
        where id = $1 and cerrada_en is null`,
      [id, c.motivo.slice(0, 80), c.bytes, c.paquetes, c.registros, c.registrosNuevos],
    );
  }

  async guardarPaqueteAvl(p: PaqueteAvlParaGuardar): Promise<{ nuevos: number }> {
    const paqueteId = randomUUID();
    const f = aColumnas(p.registros);
    const ahora = Date.now();

    let ultimo: RegistroAvl | null = null;
    let conPosicion: RegistroAvl | null = null;
    for (const r of p.registros) {
      if (r.momentoMs > ahora + ADELANTO_TOLERADO_MS) continue;
      if (!ultimo || r.momentoMs > ultimo.momentoMs) ultimo = r;
      if (tienePosicion(r) && (!conPosicion || r.momentoMs > conPosicion.momentoMs)) conPosicion = r;
    }

    const c = await this.pool.connect();
    try {
      await c.query("begin");
      const insercion = await c.query(SQL_REGISTROS, [
        p.dispositivoId, paqueteId, f.ms, f.huella, f.prioridad, f.latitud, f.longitud, f.altitud,
        f.rumbo, f.satelites, f.velocidad, f.evento, f.io, f.avisos,
      ]);
      const nuevos = insercion.rowCount ?? 0;
      await c.query(SQL_PAQUETE, [
        paqueteId, p.dispositivoId, p.conexionId, p.codec, "aceptado", p.registros.length, nuevos,
        p.registros.length, p.bruto, "pendiente",
      ]);
      await c.query(SQL_ESTADO, [
        p.dispositivoId, p.conexionId,
        ultimo ? String(ultimo.momentoMs) : null, ultimo?.prioridad ?? null, ultimo?.velocidad ?? null,
        ultimo?.satelites ?? null, ultimo ? JSON.stringify(ultimo.io) : null,
        conPosicion ? String(conPosicion.momentoMs) : null, conPosicion?.latitud ?? null,
        conPosicion?.longitud ?? null, conPosicion?.altitud ?? null, conPosicion?.rumbo ?? null,
        nuevos,
      ]);
      await c.query("commit");
      return { nuevos };
    } catch (e) {
      await c.query("rollback").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  async guardarPaqueteSuelto(p: PaqueteSueltoParaGuardar): Promise<void> {
    await this.pool.query(SQL_PAQUETE, [
      randomUUID(), p.dispositivoId, p.conexionId, p.codec, p.resultado, 0, 0, p.ackRegistros, p.bruto,
      // Nada que procesar: no lleva registros o no se ha podido leer.
      "no_aplica",
    ]);
  }

  async asegurarParticiones(meses: number): Promise<number> {
    const { rows } = await this.pool.query("select tel_asegurar_particiones($1) as creadas", [meses]);
    return Number(rows[0].creadas);
  }

  async cerrarHuerfanas(instancia: string): Promise<number> {
    const r = await this.pool.query(
      `update tel_conexiones set cerrada_en = now(), motivo_cierre = 'reinicio_del_receptor'
        where instancia = $1 and cerrada_en is null`,
      [instancia],
    );
    return r.rowCount ?? 0;
  }

  async tomarComando(dispositivoId: string, conexionId: string): Promise<ComandoTomado | null> {
    // Los que nadie recogió a tiempo se dan por caducados, no se mandan tarde.
    await this.pool.query(
      `update tel_comandos set estado = 'caducado'
        where dispositivo_id = $1 and estado = 'pendiente' and caduca_en <= now()`,
      [dispositivoId],
    );
    const { rows } = await this.pool.query(
      `update tel_comandos set estado = 'enviado', enviado_en = now(), conexion_id = $2
        where id = (select id from tel_comandos
                     where dispositivo_id = $1 and estado = 'pendiente' and caduca_en > now()
                     order by solicitado_en limit 1
                     for update skip locked)
        returning id, comando`,
      [dispositivoId, conexionId],
    );
    return rows[0] ? { id: rows[0].id, comando: rows[0].comando } : null;
  }

  async anotarRespuesta(comandoId: string, texto: string): Promise<void> {
    await this.pool.query(
      `update tel_comandos set estado = 'respondido', respuesta = $2, respondido_en = now()
        where id = $1 and estado = 'enviado'`,
      [comandoId, texto],
    );
  }

  async anotarSinRespuesta(comandoId: string, motivo: string): Promise<void> {
    await this.pool.query(
      `update tel_comandos set estado = 'sin_respuesta', ultimo_error = $2
        where id = $1 and estado = 'enviado'`,
      [comandoId, motivo.slice(0, 200)],
    );
  }

  async terminar(): Promise<void> {
    await this.pool.end();
  }
}
