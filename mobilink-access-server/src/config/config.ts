/**
 * Configuración de la pasarela. Tres fuentes, cada una con lo suyo:
 *
 *   · variables de entorno (`.env.example`): modo, puerto, secretos de firma
 *     con la app, carpetas;
 *   · registro de dispositivos (`DISPOSITIVOS_FICHERO`, JSON SIN secretos):
 *     IP VPN, puerto, certificado fijado, grupo de teléfonos, formato,
 *     puertas y su impulso, teléfonos protegidos;
 *   · credenciales de cada router: en la variable de entorno cuyo NOMBRE da
 *     el registro (cargada por systemd desde un fichero 0600), nunca en el
 *     registro, en el código ni en los registros.
 *
 * La app de Mobilink NUNCA manda IPs, rutas del router, comandos ni la
 * duración del impulso: sólo la clave de una puerta o de un dispositivo de
 * este registro.
 */

import fs from "node:fs";
import path from "node:path";
import { SECCION_VALIDA, type ConfigRut241, type GrupoTelefonos } from "../adapters/teltonika/rut241.ts";
import { redesValidas } from "../adapters/teltonika/transporte.ts";
import { enmascarar, formatoEquipo, TelefonoNoValido, type FormatoTelefono, type OpcionesFormato, type PoliticaExtranjeros } from "../adapters/teltonika/telefonos.ts";

export type Modo = "simulacion" | "real";

export type Dispositivo = {
  clave: string;
  nombre: string;
  fabricante: "Teltonika";
  modelo: string;
  host: string;
  puerto: number;
  /** Ruta al certificado del router (PEM), obtenido con scripts/fijar-certificado.ts. */
  certificado: string;
  huellaSha256: string;
  /** NOMBRE de la variable de entorno con {"usuario","contrasena"}. */
  credenciales: string;
  grupo: GrupoTelefonos;
  formato: { formato: FormatoTelefono; extranjeros?: PoliticaExtranjeros };
  listaVacia: "borrar_opcion" | "lista_vacia";
  /** Teléfonos que nunca se quitan (accesos administrativos). Datos de operación, no código. */
  telefonosProtegidos: string[];
  /**
   * Números cortos corporativos que admite este router (p. ej. una extensión
   * de 5 cifras autorizada en el grupo): `{ "cifras": [5] }`. Sin esto, el
   * dispositivo no admite ninguno. Con esto, sólo de esas longitudes.
   */
  numerosCortos?: { cifras: number[] };
  /**
   * Redes (CIDR) a las que tiene que resolver `host`. Si no se da, vale
   * `PASARELA_REDES_PERMITIDAS`. Evita que un /etc/hosts o un DNS cambiados
   * manden las credenciales del router fuera de la VPN.
   */
  redesPermitidas?: string[];
  /** «laboratorio»: sólo pruebas autorizadas; «produccion»: uso con clientes. Informativo para la app. */
  etapa?: "laboratorio" | "produccion";
};

export type Puerta = { clave: string; nombre: string; dispositivo: string; salida: string; impulsoMs: number };

export type Registro = { dispositivos: Dispositivo[]; puertas: Puerta[] };

export type Config = {
  modo: Modo;
  host: string;
  puerto: number;
  /** Secretos HMAC compartidos con la app (varios, para poder rotarlos sin cortar). */
  secretos: string[];
  carpetaDatos: string;
  registro: Registro;
  /** Margen de reloj aceptado en las firmas. */
  margenFirmaMs: number;
  /** Redes por defecto a las que pueden resolver los routers (PASARELA_REDES_PERMITIDAS). */
  redesPermitidas: string[];
  /** Cuánto se guarda una conexión libre con un router (PASARELA_CONEXION_LIBRE_MS; 0 = no se reutiliza). */
  conexionLibreMs: number;
};

export class ErrorConfig extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "ErrorConfig";
  }
}

const CLAVE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const VARIABLE = /^[A-Z][A-Z0-9_]{2,80}$/;

/** Opciones de formato del dispositivo, con sus números cortos. */
export function opcionesFormato(d: Pick<Dispositivo, "formato" | "numerosCortos">): OpcionesFormato {
  return {
    formato: d.formato.formato,
    ...(d.formato.extranjeros ? { extranjeros: d.formato.extranjeros } : {}),
    cortos: d.numerosCortos?.cifras ?? [],
  };
}

/** Los protegidos del registro, en el formato en que los tiene el router. */
export function protegidosDelRegistro(d: Dispositivo): string[] {
  return d.telefonosProtegidos.map((n) => formatoEquipo(n, opcionesFormato(d)));
}

/**
 * Cada protegido se comprueba AL ARRANCAR, con las mismas reglas que se usan
 * al escribir en el router: un error aquí sale en `diagnostico config`, no a
 * mitad de una sincronización. Los mensajes dicen la posición y el motivo,
 * pero no el número entero (va a registros).
 */
function validarProtegidos(d: Dispositivo, donde: string) {
  const o = opcionesFormato(d);
  (d.telefonosProtegidos as unknown[]).forEach((t, i) => {
    const pos = `telefonosProtegidos, entrada ${i + 1}`;
    if (typeof t === "number") {
      throw new ErrorConfig(`${donde}: ${pos} está escrita como número, sin comillas. Escríbela entre comillas ("…"): sin ellas se pierden los ceros y el «+».`);
    }
    // Un marcador sin rellenar («<TELEFONO_PROTEGIDO_1>») no puede llegar nunca al router.
    if (typeof t !== "string" || /[<>]|[A-Z_]{4,}/.test(t)) {
      throw new ErrorConfig(`${donde}: ${pos} no es un número (¿un marcador sin rellenar?). Pon los números reales en el VPS o deja la lista vacía.`);
    }
    if (!/^\+?[0-9 ]{3,20}$/.test(t.trim())) {
      throw new ErrorConfig(`${donde}: ${pos} (${enmascarar(t)}) sólo puede llevar cifras, espacios y un «+» delante.`);
    }
    try {
      formatoEquipo(t, o);
    } catch (e) {
      if (!(e instanceof TelefonoNoValido)) throw e;
      throw new ErrorConfig(`${donde}: ${pos} (${enmascarar(t)}): ${e.message.replaceAll(`«${t}»`, "el número")}`);
    }
  });
}

/** Valida el registro: mejor no arrancar que arrancar con una puerta mal apuntada. */
export function validarRegistro(r: unknown): Registro {
  const reg = r as Partial<Registro> | null;
  if (!reg || !Array.isArray(reg.dispositivos) || !Array.isArray(reg.puertas)) throw new ErrorConfig("El registro necesita «dispositivos» y «puertas».");
  const claves = new Set<string>();
  for (const d of reg.dispositivos) {
    const donde = `dispositivo «${d?.clave ?? "?"}»`;
    if (!CLAVE.test(d.clave ?? "")) throw new ErrorConfig(`${donde}: clave no válida (minúsculas, cifras y guiones).`);
    if (claves.has(d.clave)) throw new ErrorConfig(`${donde}: clave repetida.`);
    claves.add(d.clave);
    if (d.fabricante !== "Teltonika") throw new ErrorConfig(`${donde}: sólo hay adaptador para Teltonika.`);
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(d.host ?? "") && !/^[a-z0-9.-]+$/i.test(d.host ?? "")) throw new ErrorConfig(`${donde}: host no válido.`);
    if (!Number.isInteger(d.puerto) || d.puerto < 1 || d.puerto > 65535) throw new ErrorConfig(`${donde}: puerto no válido.`);
    if (!VARIABLE.test(d.credenciales ?? "")) throw new ErrorConfig(`${donde}: «credenciales» es el NOMBRE de una variable de entorno (MAYÚSCULAS_Y_GUIONES), no la contraseña.`);
    if ((d.huellaSha256 ?? "").replace(/[^0-9a-f]/gi, "").length !== 64) throw new ErrorConfig(`${donde}: falta la huella SHA-256 del certificado (scripts/fijar-certificado.ts).`);
    if (!d.grupo?.config || !d.grupo.seccion || !d.grupo.nombre || !d.grupo.campo) throw new ErrorConfig(`${donde}: grupo de teléfonos incompleto.`);
    if (d.grupo.seccion !== "auto" && !SECCION_VALIDA.test(d.grupo.seccion)) throw new ErrorConfig(`${donde}: grupo.seccion tiene que ser «auto» o un identificador uci (letras, cifras y _).`);
    if (d.redesPermitidas !== undefined && (!Array.isArray(d.redesPermitidas) || !redesValidas(d.redesPermitidas))) throw new ErrorConfig(`${donde}: redesPermitidas tiene que ser una lista CIDR IPv4 (p. ej. ["192.168.255.0/24"]).`);
    if (!["es_nacional", "e164"].includes(d.formato?.formato)) throw new ErrorConfig(`${donde}: formato de teléfono no válido.`);
    if (d.etapa !== undefined && !["laboratorio", "produccion"].includes(d.etapa)) throw new ErrorConfig(`${donde}: etapa tiene que ser «laboratorio» o «produccion».`);
    if (!["borrar_opcion", "lista_vacia"].includes(d.listaVacia)) throw new ErrorConfig(`${donde}: listaVacia no válida.`);
    const f = d.formato as unknown as Record<string, unknown>;
    if ("permitirCortos" in f || "cortos" in f) throw new ErrorConfig(`${donde}: los números cortos ya no van en «formato»: decláralos en «numerosCortos» (p. ej. {"cifras": [5]}).`);
    if (f.extranjeros !== undefined && !["rechazar", "e164"].includes(String(f.extranjeros))) throw new ErrorConfig(`${donde}: formato.extranjeros tiene que ser «rechazar» o «e164».`);
    if (d.numerosCortos !== undefined) {
      const c = (d.numerosCortos as { cifras?: unknown } | null)?.cifras;
      if (!Array.isArray(c) || !c.length || c.length > 6 || new Set(c).size !== c.length || !c.every((n) => Number.isInteger(n) && n >= 3 && n <= 8)) {
        throw new ErrorConfig(`${donde}: numerosCortos tiene que ser {"cifras": [5]}: longitudes entre 3 y 8, sin repetir.`);
      }
    }
    if (!Array.isArray(d.telefonosProtegidos)) throw new ErrorConfig(`${donde}: telefonosProtegidos tiene que ser una lista (puede estar vacía).`);
    validarProtegidos(d, donde);
  }
  const puertas = new Set<string>();
  for (const p of reg.puertas) {
    const donde = `puerta «${p?.clave ?? "?"}»`;
    if (!CLAVE.test(p.clave ?? "") || puertas.has(p.clave)) throw new ErrorConfig(`${donde}: clave no válida o repetida.`);
    puertas.add(p.clave);
    if (!claves.has(p.dispositivo)) throw new ErrorConfig(`${donde}: el dispositivo «${p.dispositivo}» no está en el registro.`);
    if (!/^dout\d{1,2}$/.test(p.salida ?? "")) throw new ErrorConfig(`${donde}: la salida tiene que ser doutN.`);
    if (!Number.isInteger(p.impulsoMs) || p.impulsoMs < 500 || p.impulsoMs > 10_000) throw new ErrorConfig(`${donde}: impulso entre 500 y 10 000 ms.`);
  }
  return reg as Registro;
}

export function cargarConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const modo = env.PASARELA_MODO === "real" ? "real" : env.PASARELA_MODO === "simulacion" ? "simulacion" : null;
  if (!modo) throw new ErrorConfig("PASARELA_MODO tiene que ser «simulacion» o «real».");
  const secretos = (env.PASARELA_SECRETOS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!secretos.length || secretos.some((s) => s.length < 32)) throw new ErrorConfig("PASARELA_SECRETOS: al menos un secreto de 32 caracteres o más (openssl rand -hex 32).");
  // El de .env.example no vale: el instalador lo copia y se podría olvidar cambiarlo.
  if (secretos.some((s) => /cambia|ejemplo|example|changeme/i.test(s) || new Set(s).size < 8)) {
    throw new ErrorConfig("PASARELA_SECRETOS tiene el valor de ejemplo o uno trivial: genera uno con «openssl rand -hex 32».");
  }
  const fichero = env.DISPOSITIVOS_FICHERO;
  if (!fichero) throw new ErrorConfig("Falta DISPOSITIVOS_FICHERO.");
  let registro: Registro;
  try {
    registro = validarRegistro(JSON.parse(fs.readFileSync(fichero, "utf8")));
  } catch (e) {
    throw e instanceof ErrorConfig ? e : new ErrorConfig(`No se puede leer el registro ${fichero}: ${(e as Error).message}`);
  }
  const redesPermitidas = (env.PASARELA_REDES_PERMITIDAS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!redesValidas(redesPermitidas)) throw new ErrorConfig("PASARELA_REDES_PERMITIDAS: lista CIDR IPv4 separada por comas (p. ej. 192.168.255.0/24).");
  if (modo === "real" && !redesPermitidas.length && registro.dispositivos.some((d) => !d.redesPermitidas?.length)) {
    throw new ErrorConfig("En modo real hace falta PASARELA_REDES_PERMITIDAS (la red de la VPN, p. ej. 192.168.255.0/24) o redesPermitidas en cada dispositivo.");
  }
  const conexionLibreMs = Number(env.PASARELA_CONEXION_LIBRE_MS ?? 4_000);
  if (!Number.isInteger(conexionLibreMs) || conexionLibreMs < 0 || conexionLibreMs > 30_000) throw new ErrorConfig("PASARELA_CONEXION_LIBRE_MS: entre 0 (no reutilizar) y 30000 ms.");
  return {
    modo,
    host: env.PASARELA_HOST || "127.0.0.1",
    puerto: Number(env.PASARELA_PUERTO || 8787),
    secretos,
    carpetaDatos: env.PASARELA_DATOS || path.resolve("datos"),
    registro,
    margenFirmaMs: 60_000,
    redesPermitidas,
    conexionLibreMs,
  };
}

/** Credenciales de un router, leídas en el momento de usarlas (nunca se guardan ni se registran). */
export function credencialesDe(nombreVariable: string, env: NodeJS.ProcessEnv = process.env): () => { usuario: string; contrasena: string } {
  return () => {
    const crudo = env[nombreVariable];
    if (!crudo) throw new ErrorConfig(`Falta la variable ${nombreVariable} con las credenciales del router.`);
    let c: { usuario?: string; contrasena?: string };
    try {
      c = JSON.parse(crudo);
    } catch {
      throw new ErrorConfig(`La variable ${nombreVariable} no es un JSON {"usuario","contrasena"} (en secretos.env, entre comillas simples: ${nombreVariable}='{"usuario":"…","contrasena":"…"}').`);
    }
    if (!c.usuario || !c.contrasena) throw new ErrorConfig(`La variable ${nombreVariable} no tiene usuario y contraseña.`);
    return { usuario: c.usuario, contrasena: c.contrasena };
  };
}

/** De la entrada del registro a la configuración del adaptador. */
export function configAdaptador(
  d: Dispositivo,
  extra: { host?: string; puerto?: number; certificadoPem?: string; redesPermitidas?: string[]; libreMs?: number } = {},
  env: NodeJS.ProcessEnv = process.env
): Omit<ConfigRut241, "salida"> {
  const redes = extra.redesPermitidas ?? (d.redesPermitidas?.length ? d.redesPermitidas : undefined);
  return {
    id: d.clave,
    nombre: d.nombre,
    host: extra.host ?? d.host,
    puerto: extra.puerto ?? d.puerto,
    ...(redes?.length ? { redesPermitidas: redes } : {}),
    ...(extra.libreMs !== undefined ? { libreMs: extra.libreMs } : {}),
    certificadoPem: extra.certificadoPem ?? fs.readFileSync(d.certificado, "utf8"),
    huellaSha256: d.huellaSha256,
    grupo: d.grupo,
    formato: opcionesFormato(d),
    listaVacia: d.listaVacia,
    credenciales: credencialesDe(d.credenciales, env),
  };
}
