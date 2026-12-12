/**
 * Simulador de un equipo Teltonika contra el receptor de Telemática.
 *
 *   npx tsx scripts/telematica-simular.ts --imei 000000000000001 \
 *       [--host 127.0.0.1] [--puerto 5027] [--registros 100] [--por-paquete 10] \
 *       [--codec 8e|8] [--cada-ms 30000] [--pausa-ms 0] [--tls] [--repetir]
 *
 * Envía un recorrido inventado y comprueba que el receptor confirma cada
 * paquete. `--repetir` vuelve a enviar lo mismo al terminar: el receptor debe
 * confirmarlo todo y no guardar nada nuevo.
 *
 * El IMEI tiene que estar dado de alta como equipo SIMULADO y autorizado:
 *
 *   insert into tel_dispositivos (imei, estado, simulado, notas)
 *   values ('000000000000001', 'autorizado', true, 'simulador');
 *
 * Sirve para probar el receptor, no un vehículo: nada de lo que salga de aquí
 * vale como prueba de compatibilidad con un FMC650 real.
 */

import { CODEC_8, CODEC_8_EXTENDIDO } from "../server/telematica/protocolo/tipos.ts";
import { EquipoSimulado, generarRecorrido, MemoriaDeEquipo } from "../server/telematica/simulador/dispositivo.ts";

function argumentos(): Record<string, string> {
  const a: Record<string, string> = {};
  const v = process.argv.slice(2);
  for (let i = 0; i < v.length; i++) {
    if (!v[i].startsWith("--")) continue;
    const clave = v[i].slice(2);
    const siguiente = v[i + 1];
    if (siguiente === undefined || siguiente.startsWith("--")) a[clave] = "1";
    else {
      a[clave] = siguiente;
      i++;
    }
  }
  return a;
}

async function principal(): Promise<number> {
  const a = argumentos();
  const imei = a.imei;
  if (!imei || !/^\d{15}$/.test(imei)) {
    console.error("Falta --imei con 15 dígitos. Ver la cabecera de este fichero.");
    return 2;
  }
  const host = a.host ?? "127.0.0.1";
  const puerto = Number(a.puerto ?? 5027);
  const registros = Number(a.registros ?? 100);
  const porPaquete = Number(a["por-paquete"] ?? 10);
  const codec = (a.codec ?? "8e").toLowerCase() === "8" ? CODEC_8 : CODEC_8_EXTENDIDO;
  const pausaMs = Number(a["pausa-ms"] ?? 0);

  const recorrido = generarRecorrido({
    desdeMs: Date.now() - registros * Number(a["cada-ms"] ?? 30_000),
    registros,
    cadaMs: Number(a["cada-ms"] ?? 30_000),
  });

  const equipo = new EquipoSimulado({ host, puerto, imei, tls: a.tls === "1", esperaMs: 10_000 });
  const saludo = await equipo.conectar();
  console.log(`Saludo con IMEI ${imei} en ${host}:${puerto}: ${saludo}`);
  if (saludo !== "aceptado") {
    equipo.cerrar();
    return 1;
  }

  const pasadas = a.repetir === "1" ? 2 : 1;
  for (let pasada = 1; pasada <= pasadas; pasada++) {
    const memoria = new MemoriaDeEquipo(porPaquete, codec);
    const inicio = Date.now();
    if (pausaMs > 0) {
      for (let i = 0; i < recorrido.length; i += porPaquete) {
        memoria.anotar(...recorrido.slice(i, i + porPaquete));
        await memoria.vaciar(equipo);
        await new Promise((r) => setTimeout(r, pausaMs));
      }
    } else {
      memoria.anotar(...recorrido);
      await memoria.vaciar(equipo);
    }
    const ms = Date.now() - inicio;
    console.log(
      `Pasada ${pasada}: ${memoria.enviados} registros enviados, ${memoria.porEnviar} sin confirmar, ` +
        `${ms} ms (${Math.round((memoria.enviados / Math.max(ms, 1)) * 1000)} registros/s)`,
    );
    if (memoria.porEnviar > 0) {
      console.error("El receptor no ha confirmado todo. Revisa su registro.");
      equipo.cerrar();
      return 1;
    }
  }
  equipo.cerrar();
  return 0;
}

principal().then(
  (codigo) => process.exit(codigo),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
