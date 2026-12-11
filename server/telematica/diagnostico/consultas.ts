/**
 * Consultas de diagnóstico de Telemática.
 *
 * Las usan el panel de integraciones (por la API del Hub, solo super-admin)
 * y pueden usarlas los scripts. TODAS son de lectura.
 *
 * ── Aislamiento entre empresas ─────────────────────────────────────────────
 *
 * Todas reciben un `Ambito`. Con `empresaId`, solo se ve lo de los equipos
 * de esa empresa; los equipos sin empresa asignada y los intentos de IMEI
 * desconocidos solo aparecen con `{ todas: true }`, que es lo que pide el
 * panel cuando el super-admin elige «Todas las empresas». No hay una tercera
 * forma: o se dice la empresa o se dice explícitamente «todas».
 *
 * ── Datos originales ───────────────────────────────────────────────────────
 *
 * Cada paquete se devuelve con su hex tal cual llegó, y cada elemento AVL con
 * su valor crudo además del convertido. La conversión sale del catálogo, que
 * dice si está revisada; ninguna está validada todavía con el equipo real.
 */

import { interpretarElementos, type ValorInterpretado } from "../catalogo/catalogo.ts";
import { decodificarPaqueteAvl, esCodecAvl } from "../protocolo/codec8.ts";
import { decodificarCodec12 } from "../protocolo/codec12.ts";
import { Tramador } from "../protocolo/trama.ts";
import { CODEC_12, type ElementosIo } from "../protocolo/tipos.ts";

export type Consultable = {
  query(texto: string, valores?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
};

export type Ambito = { todas: true } | { empresaId: string };

/** Minutos sin contacto a partir de los cuales un equipo se da por desconectado. */
export const MINUTOS_PARA_OFFLINE = 20;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Traduce el tenant del Hub a un ámbito. Un tenant que no es una empresa no ve nada. */
export function ambitoDesde(tenantId: string | undefined, todas: boolean): Ambito | null {
  if (todas) return { todas: true };
  if (tenantId && UUID.test(tenantId)) return { empresaId: tenantId.toLowerCase() };
  return null;
}

/** Condición SQL sobre `d.empresa_id` y su parámetro. */
function filtro(a: Ambito, siguiente: number): { sql: string; valores: unknown[] } {
  if ("todas" in a) return { sql: "true", valores: [] };
  return { sql: `d.empresa_id = $${siguiente}::uuid`, valores: [a.empresaId] };
}

/** ¿Están instaladas las tablas? Sin migraciones, el panel lo dice en vez de fallar. */
export async function esquemaInstalado(db: Consultable): Promise<number | null> {
  const { rows } = await db.query(`select to_regclass('public.tel_migraciones') is not null as hay`);
  if (!rows[0]?.hay) return null;
  const v = await db.query(`select coalesce(max(version), 0)::int as v from tel_migraciones`);
  return Number(v.rows[0].v);
}

export type EquipoResumen = {
  id: string;
  imei: string;
  modelo: string;
  firmware: string | null;
  estado: string;
  empresaId: string | null;
  simulado: boolean;
  enLinea: boolean;
  conexionAbierta: boolean;
  ultimoContactoEn: Date | null;
  ultimoMomento: Date | null;
  posicion: { lat: number; lng: number; en: Date } | null;
  velocidad: number | null;
  satelites: number | null;
  registrosTotal: number;
  paquetesTotal: number;
  ipUltima: string | null;
};

export async function listarEquipos(db: Consultable, a: Ambito, soloImei?: string): Promise<EquipoResumen[]> {
  const f = filtro(a, 2);
  const { rows } = await db.query(
    `select d.id, d.imei, d.modelo, d.firmware, d.estado, d.empresa_id, d.simulado,
            e.ultimo_contacto_en, e.ultimo_momento, e.posicion_momento, e.latitud, e.longitud,
            e.velocidad, e.satelites, coalesce(e.registros_total, 0) as registros_total,
            coalesce(e.paquetes_total, 0) as paquetes_total,
            c.abierta, host(c.ip_remota) as ip
       from tel_dispositivos d
       left join tel_estado_actual e on e.dispositivo_id = d.id
       left join lateral (
         select x.cerrada_en is null as abierta, x.ip_remota
           from tel_conexiones x
          where x.dispositivo_id = d.id and x.resultado = 'aceptada'
          order by x.abierta_en desc limit 1
       ) c on true
      where ${f.sql} and ($1::text is null or d.imei = $1)
      order by e.ultimo_contacto_en desc nulls last, d.imei
      limit 500`,
    [soloImei ?? null, ...f.valores],
  );
  const limite = Date.now() - MINUTOS_PARA_OFFLINE * 60_000;
  return rows.map((r) => {
    const contacto = (r.ultimo_contacto_en as Date | null) ?? null;
    return {
      id: String(r.id),
      imei: String(r.imei),
      modelo: String(r.modelo),
      firmware: (r.firmware as string | null) ?? null,
      estado: String(r.estado),
      empresaId: (r.empresa_id as string | null) ?? null,
      simulado: Boolean(r.simulado),
      conexionAbierta: Boolean(r.abierta),
      enLinea: Boolean(r.abierta) || (!!contacto && contacto.getTime() > limite),
      ultimoContactoEn: contacto,
      ultimoMomento: (r.ultimo_momento as Date | null) ?? null,
      posicion:
        r.posicion_momento && r.latitud !== null
          ? { lat: Number(r.latitud), lng: Number(r.longitud), en: r.posicion_momento as Date }
          : null,
      velocidad: r.velocidad === null || r.velocidad === undefined ? null : Number(r.velocidad),
      satelites: r.satelites === null || r.satelites === undefined ? null : Number(r.satelites),
      registrosTotal: Number(r.registros_total),
      paquetesTotal: Number(r.paquetes_total),
      ipUltima: (r.ip as string | null) ?? null,
    };
  });
}

/** El equipo, solo si cae dentro del ámbito. `null` si no existe o no se puede ver. */
export async function buscarEquipo(db: Consultable, a: Ambito, imei: string): Promise<EquipoResumen | null> {
  if (!/^\d{15}$/.test(imei)) return null;
  const [equipo] = await listarEquipos(db, a, imei);
  return equipo ?? null;
}

export type DetalleEquipo = {
  equipo: EquipoResumen;
  ultimoRegistro: {
    momento: Date | null;
    prioridad: number | null;
    elementos: ValorInterpretado[];
  } | null;
  conexiones: Record<string, unknown>[];
  paquetesPorResultado: Record<string, unknown>[];
  comandos: Record<string, unknown>[];
};

export async function detalleEquipo(db: Consultable, a: Ambito, imei: string): Promise<DetalleEquipo | null> {
  const equipo = await buscarEquipo(db, a, imei);
  if (!equipo) return null;
  const est = await db.query(`select ultimo_momento, prioridad, io from tel_estado_actual where dispositivo_id = $1`, [equipo.id]);
  const conexiones = await db.query(
    `select id, abierta_en, cerrada_en, resultado, motivo_cierre, host(ip_remota) as ip, puerto_remoto,
            instancia, paquetes, registros, registros_nuevos, bytes_recibidos
       from tel_conexiones where dispositivo_id = $1
      order by abierta_en desc limit 30`,
    [equipo.id],
  );
  const paquetes = await db.query(
    `select resultado, codec, count(*)::int as n, coalesce(sum(registros), 0)::int as registros, max(recibido_en) as ultimo
       from tel_paquetes where dispositivo_id = $1 and recibido_en > now() - interval '30 days'
      group by 1, 2 order by ultimo desc`,
    [equipo.id],
  );
  const hayComandos = await db.query(`select to_regclass('public.tel_comandos') is not null as hay`);
  const comandos = hayComandos.rows[0]?.hay
    ? (
        await db.query(
          `select id, comando, estado, solicitado_por, solicitado_en, enviado_en, respondido_en, respuesta, ultimo_error, caduca_en
             from tel_comandos where dispositivo_id = $1 order by solicitado_en desc limit 30`,
          [equipo.id],
        )
      ).rows
    : [];
  const e = est.rows[0];
  return {
    equipo,
    ultimoRegistro: e
      ? {
          momento: (e.ultimo_momento as Date | null) ?? null,
          prioridad: e.prioridad === null ? null : Number(e.prioridad),
          elementos: e.io ? interpretarElementos(e.io as ElementosIo) : [],
        }
      : null,
    conexiones: conexiones.rows,
    paquetesPorResultado: paquetes.rows,
    comandos,
  };
}

export type PaqueteDiagnostico = {
  id: string;
  recibidoEn: Date;
  codec: number;
  resultado: string;
  registros: number;
  registrosNuevos: number;
  ackRegistros: number | null;
  estadoProceso: string;
  conexionId: string | null;
  bytes: number;
  hex: string;
  /** Lo que se ha podido leer del hex, con el mismo decodificador que el receptor. */
  decodificado:
    | { tipo: "avl"; registros: RegistroDiagnostico[] }
    | { tipo: "codec12"; mensaje: string; tipoMensaje: string; avisos: string[] }
    | { tipo: "ilegible"; motivo: string }
    | { tipo: "sin_interpretar" };
};

export type RegistroDiagnostico = {
  momento: string;
  prioridad: number;
  latitud: number;
  longitud: number;
  altitud: number;
  rumbo: number;
  satelites: number;
  velocidad: number;
  eventoIoId: number;
  avisos: string[];
  elementos: ValorInterpretado[];
};

function decodificar(bruto: Buffer, codec: number): PaqueteDiagnostico["decodificado"] {
  try {
    const [t] = new Tramador(1 << 20).alimentar(bruto);
    if (!t || t.tipo !== "paquete") return { tipo: "ilegible", motivo: "no es un paquete completo" };
    if (!t.crcCorrecto) return { tipo: "ilegible", motivo: "crc_incorrecto" };
    if (esCodecAvl(codec)) {
      const p = decodificarPaqueteAvl(t.datos);
      return {
        tipo: "avl",
        registros: p.registros.map((r) => ({
          momento: new Date(r.momentoMs).toISOString(),
          prioridad: r.prioridad,
          latitud: r.latitud,
          longitud: r.longitud,
          altitud: r.altitud,
          rumbo: r.rumbo,
          satelites: r.satelites,
          velocidad: r.velocidad,
          eventoIoId: r.eventoIoId,
          avisos: r.avisos,
          elementos: interpretarElementos(r.io),
        })),
      };
    }
    if (codec === CODEC_12) {
      const m = decodificarCodec12(t.datos);
      return { tipo: "codec12", mensaje: m.texto, tipoMensaje: m.tipo, avisos: m.avisos };
    }
    return { tipo: "sin_interpretar" };
  } catch (e) {
    return { tipo: "ilegible", motivo: e instanceof Error ? e.message : String(e) };
  }
}

/** Últimos paquetes de un equipo, con el hex original y lo que se lee de él. */
export async function paquetesDeEquipo(
  db: Consultable,
  a: Ambito,
  imei: string,
  opciones: { limite?: number; soloErrores?: boolean } = {},
): Promise<PaqueteDiagnostico[] | null> {
  const equipo = await buscarEquipo(db, a, imei);
  if (!equipo) return null;
  const limite = Math.min(Math.max(opciones.limite ?? 20, 1), 100);
  const { rows } = await db.query(
    `select id, recibido_en, codec, resultado, registros, registros_nuevos, ack_registros, estado_proceso, conexion_id, bruto
       from tel_paquetes
      where dispositivo_id = $1 ${opciones.soloErrores ? "and resultado in ('crc_invalido', 'malformado')" : ""}
      order by recibido_en desc limit $2`,
    [equipo.id, limite],
  );
  return rows.map((r) => {
    const bruto = r.bruto as Buffer;
    const codec = Number(r.codec);
    return {
      id: String(r.id),
      recibidoEn: r.recibido_en as Date,
      codec,
      resultado: String(r.resultado),
      registros: Number(r.registros),
      registrosNuevos: Number(r.registros_nuevos),
      ackRegistros: r.ack_registros === null ? null : Number(r.ack_registros),
      estadoProceso: String(r.estado_proceso),
      conexionId: (r.conexion_id as string | null) ?? null,
      bytes: bruto.length,
      hex: bruto.toString("hex").toUpperCase(),
      decodificado: decodificar(bruto, codec),
    };
  });
}

export type IdentificadorVisto = {
  id: number;
  enCatalogo: boolean;
  nombre: string | null;
  veces: number;
  ultimoCrudo: number | string;
  ultimoValor: number | null;
  unidad: string | null;
  revisado: boolean;
  avisos: string[];
};

/**
 * Qué identificadores AVL manda de verdad este equipo, en sus últimos
 * registros, y cuáles no están en el catálogo. Sirve para ver qué hay que
 * revisar sin perder nada: el valor crudo está siempre en `tel_registros.io`.
 */
export async function identificadoresVistos(db: Consultable, a: Ambito, imei: string, ultimos = 500): Promise<IdentificadorVisto[] | null> {
  const equipo = await buscarEquipo(db, a, imei);
  if (!equipo) return null;
  const { rows } = await db.query(
    `select io from tel_registros where dispositivo_id = $1 order by momento desc limit $2`,
    [equipo.id, Math.min(Math.max(ultimos, 1), 5000)],
  );
  const vistos = new Map<number, IdentificadorVisto>();
  // Del más antiguo al más reciente, para que «último» sea el último de verdad.
  for (const r of [...rows].reverse()) {
    for (const el of interpretarElementos(r.io as ElementosIo)) {
      const previo = vistos.get(el.id);
      vistos.set(el.id, {
        id: el.id,
        enCatalogo: el.conocido,
        nombre: el.nombre,
        veces: (previo?.veces ?? 0) + 1,
        ultimoCrudo: el.crudo,
        ultimoValor: el.valor,
        unidad: el.unidad,
        revisado: el.revisado,
        avisos: el.avisos,
      });
    }
  }
  return [...vistos.values()].sort((x, y) => Number(x.enCatalogo) - Number(y.enCatalogo) || x.id - y.id);
}

/** Registros de una ventana, interpretados. Acotado a 500. */
export async function registrosDeEquipo(
  db: Consultable,
  a: Ambito,
  imei: string,
  ventana: { desde: Date; hasta: Date; limite?: number },
): Promise<RegistroDiagnostico[] | null> {
  const equipo = await buscarEquipo(db, a, imei);
  if (!equipo) return null;
  const { rows } = await db.query(
    `select momento, prioridad, latitud, longitud, altitud, rumbo, satelites, velocidad, evento_io_id, io, avisos
       from tel_registros
      where dispositivo_id = $1 and momento >= $2 and momento <= $3
      order by momento desc limit $4`,
    [equipo.id, ventana.desde, ventana.hasta, Math.min(Math.max(ventana.limite ?? 200, 1), 500)],
  );
  return rows.map((r) => ({
    momento: (r.momento as Date).toISOString(),
    prioridad: Number(r.prioridad),
    latitud: Number(r.latitud),
    longitud: Number(r.longitud),
    altitud: Number(r.altitud),
    rumbo: Number(r.rumbo),
    satelites: Number(r.satelites),
    velocidad: Number(r.velocidad),
    eventoIoId: Number(r.evento_io_id),
    avisos: (r.avisos as string[] | null) ?? [],
    elementos: interpretarElementos(r.io as ElementosIo),
  }));
}

/**
 * Conexiones rechazadas de los últimos días. Solo con «todas»: un IMEI que
 * no está dado de alta no es de ninguna empresa.
 */
export async function rechazosRecientes(db: Consultable, a: Ambito, dias = 7): Promise<Record<string, unknown>[]> {
  if (!("todas" in a)) return [];
  const { rows } = await db.query(
    `select imei_recibido, resultado, count(*)::int as veces, max(abierta_en) as ultima,
            (array_agg(host(ip_remota) order by abierta_en desc))[1] as ultima_ip
       from tel_conexiones
      where resultado <> 'aceptada' and abierta_en > now() - make_interval(days => $1)
      group by 1, 2 order by ultima desc limit 50`,
    [Math.min(Math.max(dias, 1), 90)],
  );
  return rows;
}
