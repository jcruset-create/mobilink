/**
 * Configuración del receptor, toda por variables de entorno.
 *
 * No hay valores de producción en el código: ni dominio, ni credenciales. El
 * receptor es un proceso aparte del servidor de Mobilink y NO lee
 * `DATABASE_URL`: usa `TEL_DATABASE_URL`, que debe apuntar a un usuario con
 * los permisos mínimos del rol `tel_receptor` (docs/telematica/SEGURIDAD.md).
 *
 * La lista completa, con su explicación, está en docs/telematica/DESPLIEGUE.md.
 */

import fs from "node:fs";
import os from "node:os";

export type Entorno = "desarrollo" | "pruebas" | "staging" | "produccion";

export type Configuracion = {
  entorno: Entorno;
  instancia: string;

  host: string;
  puerto: number;
  /** null = sin servidor de salud y métricas. */
  puertoSalud: number | null;
  hostSalud: string;

  urlBaseDeDatos: string;
  sslBaseDeDatos: "desactivado" | "sin_verificar" | "verificar";
  caBaseDeDatos: string | null;
  conexionesBaseDeDatos: number;
  /** Solo para desarrollo y pruebas: deja arrancar con un rol administrador. */
  permitirRolAdministrador: boolean;

  /** PEM del certificado y de la clave. Los dos o ninguno. */
  tls: { certificado: string; clave: string } | null;
  /** El receptor está detrás de un proxy que antepone la cabecera PROXY. */
  protocoloProxy: boolean;

  maximoConexiones: number;
  maximoConexionesPorIp: number;
  maximoSaludosPorIpYMinuto: number;
  maximoDatosPaquete: number;
  esperaSaludoMs: number;
  esperaInactividadMs: number;
  maximoBytesPorMinuto: number;
  maximoRechazosSeguidos: number;
  maximoRechazosGuardadosPorMinuto: number;
  cacheImeiMs: number;
  mesesDeParticiones: number;
  esperaCierreMs: number;
  /**
   * Comandos Codec 12 de solo lectura (`tel_comandos`). Apagado por defecto:
   * sin TEL_COMANDOS=1 el receptor no escribe en el socket nada más que las
   * respuestas al saludo y los ACK.
   */
  comandosActivos: boolean;
  esperaRespuestaComandoMs: number;
  intervaloComandosMs: number;
};

export class ErrorDeConfiguracion extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "ErrorDeConfiguracion";
  }
}

type Entrada = Record<string, string | undefined>;

function entero(env: Entrada, nombre: string, porDefecto: number, minimo: number, maximo: number): number {
  const bruto = env[nombre];
  if (bruto === undefined || bruto.trim() === "") return porDefecto;
  const n = Number(bruto);
  if (!Number.isInteger(n) || n < minimo || n > maximo) {
    throw new ErrorDeConfiguracion(`${nombre} debe ser un entero entre ${minimo} y ${maximo}`);
  }
  return n;
}

function booleano(env: Entrada, nombre: string, porDefecto: boolean): boolean {
  const bruto = env[nombre]?.trim().toLowerCase();
  if (!bruto) return porDefecto;
  if (["1", "true", "si", "sí"].includes(bruto)) return true;
  if (["0", "false", "no"].includes(bruto)) return false;
  throw new ErrorDeConfiguracion(`${nombre} debe ser 1 o 0`);
}

function esBaseLocal(url: string): boolean {
  return /@(localhost|127\.0\.0\.1|\[::1\]|postgres)[:/]/i.test(url);
}

export function leerConfiguracion(env: Entrada = process.env): Configuracion {
  const entorno = (env.TEL_ENTORNO?.trim() || "desarrollo") as Entorno;
  if (!["desarrollo", "pruebas", "staging", "produccion"].includes(entorno)) {
    throw new ErrorDeConfiguracion("TEL_ENTORNO debe ser desarrollo, pruebas, staging o produccion");
  }

  const urlBaseDeDatos = env.TEL_DATABASE_URL?.trim();
  if (!urlBaseDeDatos) {
    throw new ErrorDeConfiguracion(
      "Falta TEL_DATABASE_URL. El receptor no usa DATABASE_URL: necesita un usuario propio con permisos mínimos.",
    );
  }

  const sslPedido = env.TEL_BD_SSL?.trim();
  const sslBaseDeDatos = (sslPedido || (esBaseLocal(urlBaseDeDatos) ? "desactivado" : "sin_verificar")) as Configuracion["sslBaseDeDatos"];
  if (!["desactivado", "sin_verificar", "verificar"].includes(sslBaseDeDatos)) {
    throw new ErrorDeConfiguracion("TEL_BD_SSL debe ser desactivado, sin_verificar o verificar");
  }
  // La CA puede venir en la variable (PEM entero) o en un fichero. El fichero
  // es lo cómodo con systemd, cuyo EnvironmentFile no lleva bien un PEM de
  // varias líneas.
  if (env.TEL_BD_CA?.trim() && env.TEL_BD_CA_FICHERO?.trim()) {
    throw new ErrorDeConfiguracion("TEL_BD_CA y TEL_BD_CA_FICHERO no van juntas: una u otra");
  }
  let caBaseDeDatos = env.TEL_BD_CA?.trim() || null;
  const ficheroCa = env.TEL_BD_CA_FICHERO?.trim();
  if (ficheroCa) {
    try {
      caBaseDeDatos = fs.readFileSync(ficheroCa, "utf8").trim() || null;
    } catch {
      throw new ErrorDeConfiguracion(`No se puede leer TEL_BD_CA_FICHERO (${ficheroCa})`);
    }
    if (!caBaseDeDatos?.includes("BEGIN CERTIFICATE")) {
      throw new ErrorDeConfiguracion("TEL_BD_CA_FICHERO no contiene un certificado PEM");
    }
  }
  if (sslBaseDeDatos === "verificar" && !caBaseDeDatos) {
    throw new ErrorDeConfiguracion("TEL_BD_SSL=verificar necesita el certificado raíz en TEL_BD_CA");
  }
  const esReal = entorno === "staging" || entorno === "produccion";
  if (esReal && sslBaseDeDatos === "desactivado") {
    throw new ErrorDeConfiguracion("En staging y producción la conexión a la base de datos va cifrada");
  }

  const certificado = env.TEL_TLS_CERTIFICADO?.trim() || null;
  const clave = env.TEL_TLS_CLAVE?.trim() || null;
  if (Boolean(certificado) !== Boolean(clave)) {
    throw new ErrorDeConfiguracion("TEL_TLS_CERTIFICADO y TEL_TLS_CLAVE van juntos: los dos o ninguno");
  }
  const protocoloProxy = booleano(env, "TEL_PROTOCOLO_PROXY", false);
  if (protocoloProxy && certificado) {
    // La cabecera PROXY llega antes de la negociación TLS: si hay proxy, que
    // termine él el TLS.
    throw new ErrorDeConfiguracion("TEL_PROTOCOLO_PROXY y TLS propio no se pueden combinar");
  }

  const permitirRolAdministrador = booleano(env, "TEL_PERMITIR_ROL_ADMINISTRADOR", false);
  if (esReal && permitirRolAdministrador) {
    throw new ErrorDeConfiguracion("TEL_PERMITIR_ROL_ADMINISTRADOR no se admite en staging ni en producción");
  }

  const puertoSalud = entero(env, "TEL_PUERTO_SALUD", 0, 0, 65535);

  return {
    entorno,
    instancia: (env.TEL_INSTANCIA || env.FLY_MACHINE_ID || os.hostname()).slice(0, 64),
    host: env.TEL_HOST?.trim() || "0.0.0.0",
    puerto: entero(env, "TEL_PUERTO", 5027, 0, 65535),
    puertoSalud: puertoSalud === 0 ? null : puertoSalud,
    hostSalud: env.TEL_HOST_SALUD?.trim() || "127.0.0.1",
    urlBaseDeDatos,
    sslBaseDeDatos,
    caBaseDeDatos,
    conexionesBaseDeDatos: entero(env, "TEL_BD_CONEXIONES", 4, 1, 50),
    permitirRolAdministrador,
    tls: certificado && clave ? { certificado, clave } : null,
    protocoloProxy,
    maximoConexiones: entero(env, "TEL_MAX_CONEXIONES", 2000, 1, 200_000),
    // Generosos a propósito: las SIM M2M salen a internet por la NAT del
    // operador, y cientos de equipos de una flota comparten unas pocas IP.
    maximoConexionesPorIp: entero(env, "TEL_MAX_CONEXIONES_POR_IP", 500, 1, 200_000),
    maximoSaludosPorIpYMinuto: entero(env, "TEL_MAX_SALUDOS_POR_IP_Y_MINUTO", 600, 1, 1_000_000),
    maximoDatosPaquete: entero(env, "TEL_MAX_DATOS_PAQUETE", 8192, 64, 1_048_576),
    esperaSaludoMs: entero(env, "TEL_ESPERA_SALUDO_MS", 15_000, 100, 600_000),
    esperaInactividadMs: entero(env, "TEL_ESPERA_INACTIVIDAD_MS", 1_800_000, 100, 86_400_000),
    maximoBytesPorMinuto: entero(env, "TEL_MAX_BYTES_POR_MINUTO", 2_097_152, 1024, 1_073_741_824),
    maximoRechazosSeguidos: entero(env, "TEL_MAX_RECHAZOS_SEGUIDOS", 3, 1, 100),
    maximoRechazosGuardadosPorMinuto: entero(env, "TEL_MAX_RECHAZOS_GUARDADOS_POR_MINUTO", 30, 0, 10_000),
    cacheImeiMs: entero(env, "TEL_CACHE_IMEI_MS", 30_000, 0, 3_600_000),
    mesesDeParticiones: entero(env, "TEL_MESES_DE_PARTICIONES", 3, 1, 12),
    esperaCierreMs: entero(env, "TEL_ESPERA_CIERRE_MS", 10_000, 0, 120_000),
    comandosActivos: booleano(env, "TEL_COMANDOS", false),
    esperaRespuestaComandoMs: entero(env, "TEL_COMANDOS_ESPERA_MS", 60_000, 100, 600_000),
    intervaloComandosMs: entero(env, "TEL_COMANDOS_INTERVALO_MS", 15_000, 50, 3_600_000),
  };
}

/** Lo que se puede enseñar en un registro de arranque: nada que sea un secreto. */
export function resumenSinSecretos(c: Configuracion): Record<string, unknown> {
  return {
    entorno: c.entorno,
    instancia: c.instancia,
    host: c.host,
    puerto: c.puerto,
    puertoSalud: c.puertoSalud,
    tls: c.tls !== null,
    protocoloProxy: c.protocoloProxy,
    sslBaseDeDatos: c.sslBaseDeDatos,
    conexionesBaseDeDatos: c.conexionesBaseDeDatos,
    maximoConexiones: c.maximoConexiones,
    maximoConexionesPorIp: c.maximoConexionesPorIp,
    maximoDatosPaquete: c.maximoDatosPaquete,
    esperaSaludoMs: c.esperaSaludoMs,
    esperaInactividadMs: c.esperaInactividadMs,
    comandosActivos: c.comandosActivos,
  };
}
