/**
 * Diagnóstico básico de un equipo de Telemática: ¿ha conectado?, ¿qué ha
 * enviado?, ¿qué decía el último registro?
 *
 *   TEL_DIAGNOSTICO_URL=postgresql://… npx tsx scripts/telematica-diagnostico.ts --imei 350000000000000
 *   TEL_DIAGNOSTICO_URL=postgresql://… npx tsx scripts/telematica-diagnostico.ts            (resumen general)
 *
 * Es de SOLO LECTURA: abre la sesión con `default_transaction_read_only = on`,
 * así que la propia base rechaza cualquier escritura aunque el usuario tenga
 * permiso para hacerla.
 *
 * La conexión NO es la del receptor: el usuario del receptor solo puede leer
 * (id, imei, estado) de los equipos, a propósito. Para diagnosticar hace falta
 * un usuario de lectura sobre las tablas `tel_*`; ver DESPLIEGUE.md.
 *
 * Los valores se interpretan con el catálogo AVL, y cada uno indica si su
 * interpretación está revisada. Ninguno está validado aún con hardware real.
 */

import pg from "pg";
import { interpretarElementos } from "../server/telematica/catalogo/catalogo.ts";
import type { ElementosIo } from "../server/telematica/protocolo/tipos.ts";

function argumento(nombre: string): string | null {
  const i = process.argv.indexOf(`--${nombre}`);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

function fecha(v: Date | null): string {
  return v ? v.toISOString().replace("T", " ").replace(".000Z", "Z") : "—";
}

function hace(v: Date | null): string {
  if (!v) return "";
  const s = Math.round((Date.now() - v.getTime()) / 1000);
  if (s < 0) return " (en el futuro)";
  if (s < 120) return ` (hace ${s} s)`;
  if (s < 7200) return ` (hace ${Math.round(s / 60)} min)`;
  if (s < 172800) return ` (hace ${Math.round(s / 3600)} h)`;
  return ` (hace ${Math.round(s / 86400)} días)`;
}

async function resumenGeneral(c: pg.Client): Promise<void> {
  const { rows: mig } = await c.query(`select coalesce(max(version), 0) as v from tel_migraciones`);
  console.log(`Esquema de Telemática: versión ${mig[0].v}`);

  const { rows: equipos } = await c.query(`
    select d.imei, d.estado, d.simulado, e.ultimo_contacto_en, e.ultimo_momento, e.registros_total
      from tel_dispositivos d
      left join tel_estado_actual e on e.dispositivo_id = d.id
     order by e.ultimo_contacto_en desc nulls last, d.imei
     limit 50
  `);
  console.log(`\nEquipos (${equipos.length}, como mucho 50):`);
  for (const e of equipos) {
    console.log(
      `  ${e.imei}  ${String(e.estado).padEnd(10)} ${e.simulado ? "SIMULADO " : "         "}` +
        `último contacto ${fecha(e.ultimo_contacto_en)}${hace(e.ultimo_contacto_en)}  registros ${e.registros_total ?? 0}`,
    );
  }

  const { rows: rechazos } = await c.query(`
    select imei_recibido, resultado, count(*)::int as veces, max(abierta_en) as ultima
      from tel_conexiones
     where resultado <> 'aceptada' and abierta_en > now() - interval '7 days'
     group by 1, 2 order by ultima desc limit 20
  `);
  console.log(`\nIntentos rechazados en los últimos 7 días (${rechazos.length}):`);
  for (const r of rechazos) console.log(`  ${r.imei_recibido ?? "(sin IMEI)"}  ${r.resultado}  ×${r.veces}  último ${fecha(r.ultima)}`);

  const { rows: cola } = await c.query(`
    select estado_proceso, count(*)::int as n from tel_paquetes
     where recibido_en > now() - interval '7 days' group by 1 order by 1
  `);
  console.log(`\nPaquetes de los últimos 7 días por estado de proceso:`);
  for (const r of cola) console.log(`  ${String(r.estado_proceso).padEnd(10)} ${r.n}`);
}

async function unEquipo(c: pg.Client, imei: string): Promise<number> {
  const { rows } = await c.query(
    `select id, imei, estado, simulado, modelo, firmware, creado_en from tel_dispositivos where imei = $1`,
    [imei],
  );
  if (rows.length === 0) {
    console.log(`El IMEI ${imei} no está dado de alta en tel_dispositivos.`);
    const { rows: intentos } = await c.query(
      `select resultado, ip_remota, abierta_en from tel_conexiones where imei_recibido = $1 order by abierta_en desc limit 5`,
      [imei],
    );
    if (intentos.length === 0) console.log("Tampoco hay intentos de conexión con ese IMEI: el equipo no ha llegado al receptor.");
    for (const i of intentos) console.log(`  intento ${fecha(i.abierta_en)}  ${i.resultado}  desde ${i.ip_remota}`);
    return 1;
  }
  const d = rows[0];
  console.log(`Equipo ${d.imei}  ${d.modelo}  estado: ${d.estado}${d.simulado ? "  (SIMULADO)" : ""}  firmware: ${d.firmware ?? "sin anotar"}`);
  if (d.estado !== "autorizado") console.log(`  ⚠ No está autorizado: el receptor rechazará su conexión.`);

  const { rows: conexiones } = await c.query(
    `select abierta_en, cerrada_en, resultado, motivo_cierre, ip_remota, paquetes, registros, registros_nuevos, bytes_recibidos
       from tel_conexiones where dispositivo_id = $1 or imei_recibido = $2
      order by abierta_en desc limit 8`,
    [d.id, imei],
  );
  console.log(`\nÚltimas conexiones (${conexiones.length}):`);
  for (const x of conexiones) {
    console.log(
      `  ${fecha(x.abierta_en)} → ${x.cerrada_en ? fecha(x.cerrada_en) : "ABIERTA"}  ${x.resultado}` +
        `${x.motivo_cierre ? ` / ${x.motivo_cierre}` : ""}  ip ${x.ip_remota}  paquetes ${x.paquetes}  ` +
        `registros ${x.registros} (${x.registros_nuevos} nuevos)  ${x.bytes_recibidos} B`,
    );
  }

  const { rows: paquetes } = await c.query(
    `select resultado, codec, count(*)::int as n, coalesce(sum(registros), 0)::int as registros, max(recibido_en) as ultimo
       from tel_paquetes where dispositivo_id = $1 and recibido_en > now() - interval '30 days'
      group by 1, 2 order by ultimo desc`,
    [d.id],
  );
  console.log(`\nPaquetes de los últimos 30 días:`);
  if (paquetes.length === 0) console.log("  ninguno");
  for (const p of paquetes) {
    console.log(
      `  ${String(p.resultado).padEnd(12)} códec 0x${Number(p.codec).toString(16).padStart(2, "0")}  ×${p.n}  ` +
        `registros ${p.registros}  último ${fecha(p.ultimo)}`,
    );
  }

  const { rows: estado } = await c.query(`select * from tel_estado_actual where dispositivo_id = $1`, [d.id]);
  if (estado.length === 0) {
    console.log("\nTodavía no ha entregado ningún registro AVL.");
    return 0;
  }
  const e = estado[0];
  console.log(`\nÚltimo contacto: ${fecha(e.ultimo_contacto_en)}${hace(e.ultimo_contacto_en)}`);
  console.log(`Último registro (hora del equipo): ${fecha(e.ultimo_momento)}${hace(e.ultimo_momento)}`);
  console.log(
    e.posicion_momento
      ? `Última posición válida: ${e.latitud}, ${e.longitud}  altitud ${e.altitud} m  rumbo ${e.rumbo}°  ${fecha(e.posicion_momento)}`
      : "Sin posición válida todavía (el equipo no ha fijado satélites).",
  );
  console.log(`Velocidad ${e.velocidad} km/h  satélites ${e.satelites}  prioridad ${e.prioridad}`);
  console.log(`Totales: ${e.paquetes_total} paquetes, ${e.registros_total} registros`);

  console.log(`\nElementos del último registro (R = interpretación revisada; nada validado aún con hardware):`);
  for (const v of interpretarElementos(e.io as ElementosIo)) {
    const valor = v.valor === null ? String(v.crudo) : `${v.valor}${v.unidad ? ` ${v.unidad}` : ""}`;
    const crudo = v.valor !== null && v.valor !== v.crudo ? `  [crudo ${v.crudo}]` : "";
    console.log(
      `  ${v.revisado ? "R" : " "} ${String(v.id).padStart(5)}  ${(v.nombre ?? "(fuera del catálogo)").padEnd(42)} ${valor}${crudo}` +
        `${v.avisos.length ? `  ⚠ ${v.avisos.join(", ")}` : ""}`,
    );
  }
  return 0;
}

async function principal(): Promise<number> {
  const url = process.env.TEL_DIAGNOSTICO_URL;
  if (!url) {
    console.error("Falta TEL_DIAGNOSTICO_URL (un usuario de lectura sobre las tablas tel_*; no el del receptor).");
    return 78;
  }
  const ssl = process.env.TEL_BD_SSL === "desactivado" ? false : { rejectUnauthorized: process.env.TEL_BD_SSL === "verificar" };
  const c = new pg.Client({ connectionString: url, ssl, options: "-c default_transaction_read_only=on" });
  await c.connect();
  try {
    const imei = argumento("imei");
    if (imei !== null && !/^\d{15}$/.test(imei)) {
      console.error("El IMEI tiene que ser de 15 dígitos.");
      return 64;
    }
    if (imei) return await unEquipo(c, imei);
    await resumenGeneral(c);
    return 0;
  } finally {
    await c.end();
  }
}

principal().then(
  (codigo) => process.exit(codigo),
  (e) => {
    // Solo el mensaje: la cadena de conexión no se imprime nunca.
    console.error(`Fallo del diagnóstico: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
