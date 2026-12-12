/**
 * Punto de entrada del receptor TCP de Mobilink Telemática.
 *
 *   npx tsx server/telematica/receptor/principal.ts
 *
 * Es un proceso propio, pensado para un contenedor Docker fuera de Render
 * (Render no publica puertos TCP). No importa nada del servidor de Mobilink:
 * lo único que comparten es la base de datos, y este proceso entra en ella con
 * su propio usuario de permisos mínimos.
 *
 * Arranque: configuración → base de datos y esquema → particiones → escuchar.
 * Si la configuración o el esquema no valen, termina con un mensaje claro en
 * vez de arrancar a medias.
 */

import { ErrorDeEsquema } from "../esquema.ts";
import { AlmacenPostgres } from "./almacen.ts";
import { ErrorDeConfiguracion, leerConfiguracion, resumenSinSecretos } from "./config.ts";
import { Metricas } from "./metricas.ts";
import { crearRegistro, describirError, type Nivel } from "./registro.ts";
import { crearServidorDeSalud } from "./salud.ts";
import { crearReceptor } from "./servidor.ts";

const DOCE_HORAS = 12 * 3600 * 1000;

async function principal(): Promise<void> {
  const registro = crearRegistro((process.env.TEL_NIVEL_REGISTRO as Nivel) || "info");

  let config;
  try {
    config = leerConfiguracion();
  } catch (e) {
    if (e instanceof ErrorDeConfiguracion) {
      registro.error("Configuración no válida", { error: e.message });
      process.exit(78);
    }
    throw e;
  }
  registro.info("Arrancando el receptor de Telemática", resumenSinSecretos(config));

  const almacen = new AlmacenPostgres(config);
  const metricas = new Metricas();

  try {
    const estado = await almacen.preparar();
    registro.info("Base de datos lista", estado);
  } catch (e) {
    registro.error(e instanceof ErrorDeEsquema ? "Esquema no válido" : "No se puede usar la base de datos", describirError(e));
    await almacen.terminar().catch(() => {});
    process.exit(e instanceof ErrorDeEsquema ? 78 : 1);
  }

  const huerfanas = await almacen.cerrarHuerfanas(config.instancia).catch(() => 0);
  if (huerfanas) registro.info("Conexiones de una ejecución anterior marcadas como cerradas", { huerfanas });

  const mantenerParticiones = async () => {
    try {
      const creadas = await almacen.asegurarParticiones(config.mesesDeParticiones);
      if (creadas) registro.info("Particiones mensuales creadas", { creadas });
    } catch (e) {
      // No impide recibir: lo que no tenga partición va a la de «resto».
      metricas.sumar("tel_errores_bd_total", { operacion: "particiones" });
      registro.aviso("No se pudieron asegurar las particiones", describirError(e));
    }
  };
  await mantenerParticiones();
  const temporizador = setInterval(() => void mantenerParticiones(), DOCE_HORAS);
  temporizador.unref();

  const receptor = crearReceptor({ config, almacen, registro, metricas });
  const { puerto } = await receptor.escuchar();
  registro.info("Receptor escuchando", { host: config.host, puerto, tls: config.tls !== null });

  const salud = config.puertoSalud
    ? crearServidorDeSalud({
        host: config.hostSalud,
        puerto: config.puertoSalud,
        almacen,
        metricas,
        registro,
        conexionesAbiertas: receptor.conexionesAbiertas,
        entorno: config.entorno,
      })
    : null;
  if (salud) {
    const s = await salud.escuchar();
    registro.info("Salud y métricas escuchando", { host: config.hostSalud, puerto: s.puerto });
  }

  let apagando = false;
  const apagar = async (senal: string) => {
    if (apagando) return;
    apagando = true;
    registro.info("Apagando", { senal, conexiones: receptor.conexionesAbiertas() });
    clearInterval(temporizador);
    await receptor.cerrar();
    await salud?.cerrar();
    await almacen.terminar().catch(() => {});
    registro.info("Apagado");
    process.exit(0);
  };
  process.on("SIGTERM", () => void apagar("SIGTERM"));
  process.on("SIGINT", () => void apagar("SIGINT"));

  // Último recurso. Nada de lo que envíe un equipo debería llegar aquí; si
  // llega, es un fallo nuestro y lo correcto es dejar constancia y reiniciar.
  process.on("uncaughtException", (e) => {
    registro.error("Excepción no capturada", describirError(e));
    process.exit(1);
  });
  process.on("unhandledRejection", (e) => {
    registro.error("Promesa rechazada sin capturar", describirError(e));
    process.exit(1);
  });
}

void principal();
