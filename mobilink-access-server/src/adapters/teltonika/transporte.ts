/**
 * HTTPS al router, con su certificado FIJADO.
 *
 * El RUT241 trae un certificado autofirmado. En las pruebas manuales se usó
 * `curl -k` (no verificar): aquí NO. Cada dispositivo tiene su certificado
 * (PEM) y su huella SHA-256, obtenidos una vez por la VPN con
 * `scripts/fijar-certificado.ts` y comprobados a mano contra la web del router:
 *
 *   · `ca` = el propio certificado del router → la cadena se verifica de
 *     verdad (`rejectUnauthorized` sigue a true);
 *   · `checkServerIdentity` compara la huella SHA-256 en lugar del nombre,
 *     porque el certificado del router no lleva su IP de la VPN.
 *
 * Si alguien suplanta el router dentro de la VPN, o se cambia el certificado
 * sin avisar, la conexión se corta antes de mandar nada (ni la contraseña).
 * Nunca se usa `NODE_TLS_REJECT_UNAUTHORIZED=0` ni `rejectUnauthorized: false`.
 *
 * El `host` puede ser la IP de la VPN o un NOMBRE (p. ej. el del router en
 * /etc/hosts). Con `redesPermitidas`, el destino tiene que resolver a una IP
 * de esas redes (la de la VPN): un /etc/hosts o un DNS manipulado no pueden
 * mandar la contraseña del router a otro sitio.
 *
 * CADENA DEL CERTIFICADO. `ca` tiene que permitir verificar la cadena:
 *   · si el router usa un certificado AUTOFIRMADO, basta su propio PEM;
 *   · si lo firma una CA propia del router, el PEM tiene que llevar también
 *     esa CA (concatenada). curl acepta a veces sólo la hoja («partial
 *     chain»); Node no. `scripts/fijar-certificado.ts --comprobar` lo dice.
 *
 * CONEXIONES. Se reutiliza la conexión TLS unos segundos (keep-alive): con
 * el VPS lejos, cada saludo TLS nuevo cuesta dos viajes de ida y vuelta. Una
 * conexión libre se cierra a los `LIBRE_MS`, muy por debajo de lo que la
 * mantiene el router, para no escribir en una que él ya haya cerrado. Cada
 * conexión nueva se verifica igual (cadena + huella).
 */

import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import type { PeerCertificate } from "node:tls";

export type DestinoTls = {
  host: string;
  puerto: number;
  /** Certificado del router (PEM; con su CA si no es autofirmado). */
  certificadoPem: string;
  /** Huella SHA-256 del certificado, «AB:CD:…» (como la enseña el navegador). */
  huellaSha256: string;
  /** Redes (CIDR IPv4) a las que puede resolver el destino. Sin ellas, no se comprueba. */
  redesPermitidas?: string[];
  /** Cuánto se guarda una conexión libre para reutilizarla (ms). 0 = una conexión por petición. */
  libreMs?: number;
};

export type Respuesta = { status: number; json: unknown; duracionMs: number; reutilizada: boolean };

/** Error de red con un código estable (no el texto del equipo). */
export type CodigoTransporte = "SIN_CONEXION" | "SIN_RESPUESTA" | "CERTIFICADO" | "RESPUESTA_NO_VALIDA" | "DESTINO_NO_PERMITIDO";

export class ErrorTransporte extends Error {
  readonly codigo: CodigoTransporte;
  /** ¿Se llegó a mandar la petición? Si no, es seguro que no se ejecutó. */
  readonly enviada: boolean;
  constructor(codigo: CodigoTransporte, mensaje: string, enviada: boolean) {
    super(mensaje);
    this.name = "ErrorTransporte";
    this.codigo = codigo;
    this.enviada = enviada;
  }
}

export const normalizarHuella = (h: string) => h.replace(/[^0-9a-f]/gi, "").toUpperCase();

const TAM_MAX = 256 * 1024;
/** Una conexión libre se cierra a los 4 s (el router la mantiene bastante más). */
export const LIBRE_MS = 4_000;

// ── Redes permitidas ────────────────────────────────────────────────────────
function ipANumero(ip: string): number | null {
  if (!net.isIPv4(ip)) return null;
  return ip.split(".").reduce((n, o) => n * 256 + Number(o), 0);
}

export function enRedes(ip: string, redes: string[]): boolean {
  const n = ipANumero(ip);
  if (n === null) return false;
  return redes.some((cidr) => {
    const [base, bits] = cidr.split("/");
    const b = ipANumero(base ?? "");
    const m = Number(bits ?? 32);
    if (b === null || !Number.isInteger(m) || m < 0 || m > 32) return false;
    const mascara = m === 0 ? 0 : (0xffffffff << (32 - m)) >>> 0;
    return ((n & mascara) >>> 0) === ((b & mascara) >>> 0);
  });
}

/** Valida una lista CIDR (para la configuración). */
export function redesValidas(redes: string[]): boolean {
  return redes.every((r) => /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(r) && ipANumero(r.split("/")[0]!) !== null && Number(r.split("/")[1]) <= 32);
}

class DestinoNoPermitido extends Error {
  readonly code = "DESTINO_NO_PERMITIDO";
}

function buscarEnRedes(redes: string[]): net.LookupFunction {
  return ((host: string, opciones: dns.LookupOptions, cb: (e: Error | null, a: string | dns.LookupAddress[], f?: number) => void) => {
    dns.lookup(host, { ...opciones, family: 4, all: false }, (e, direccion, familia) => {
      if (e) return cb(e, "", 4);
      if (!enRedes(String(direccion), redes)) return cb(new DestinoNoPermitido(`${host} resuelve a ${String(direccion)}, fuera de las redes permitidas.`), "", 4);
      if (opciones.all) return cb(null, [{ address: String(direccion), family: familia ?? 4 }]);
      cb(null, String(direccion), familia);
    });
  }) as net.LookupFunction;
}

// ── Conexiones reutilizables, una piscina por destino fijado ────────────────
const agentes = new Map<string, https.Agent>();

function agenteDe(d: DestinoTls, esperada: string): https.Agent {
  const libre = d.libreMs ?? LIBRE_MS;
  const clave = `${d.host}|${d.puerto}|${esperada}|${(d.redesPermitidas ?? []).join(",")}|${libre}`;
  let a = agentes.get(clave);
  if (!a) {
    a = new https.Agent({
      keepAlive: libre > 0,
      keepAliveMsecs: 1_000,
      maxSockets: 4,
      maxFreeSockets: 1,
      ...(libre > 0 ? { timeout: libre } : {}),
      ca: d.certificadoPem,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      // La identidad es la huella fijada (la IP de la VPN no está en el certificado).
      checkServerIdentity: (_host: string, cert: PeerCertificate) =>
        normalizarHuella(cert.fingerprint256 ?? "") !== esperada ? Object.assign(new Error("La huella del certificado del router no coincide con la fijada"), { code: "HUELLA_DISTINTA" }) : undefined,
    });
    agentes.set(clave, a);
  }
  return a;
}

/** Cierra las conexiones abiertas (al parar la pasarela y en las pruebas). */
export function cerrarConexiones(): void {
  for (const a of agentes.values()) a.destroy();
  agentes.clear();
}

/** Mensaje claro según el fallo del certificado; nunca se acepta «a pesar de». */
export function explicarCertificado(e: NodeJS.ErrnoException): string {
  const c = `${e.code ?? ""}`;
  if (c === "HUELLA_DISTINTA" || /huella/i.test(e.message)) return "La huella del certificado del router no es la fijada: conexión cortada sin enviar nada.";
  if (/UNABLE_TO_GET_ISSUER_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN/.test(c)) {
    return "No se puede verificar la cadena del certificado del router con el PEM configurado: falta la CA que lo firma (añádela al PEM; ver docs/CERTIFICADOS.md).";
  }
  if (c === "DEPTH_ZERO_SELF_SIGNED_CERT") return "El router presenta un certificado autofirmado distinto del configurado.";
  if (c === "CERT_HAS_EXPIRED") return "El certificado del router ha caducado: renuévalo en el router y vuelve a fijarlo.";
  if (c === "CERT_NOT_YET_VALID") return "El certificado del router aún no es válido (¿reloj del router o del VPS?).";
  return "El certificado del router no se ha podido verificar: conexión cortada sin enviar nada.";
}

const ES_TLS = /certificate|self.signed|huella|fingerprint|CERT_|unable to verify|HUELLA_DISTINTA|UNABLE_TO|DEPTH_ZERO/i;

export function peticion(d: DestinoTls, metodo: "GET" | "POST", ruta: string, cuerpo: unknown, cabeceras: Record<string, string>, tiempoMs: number): Promise<Respuesta> {
  const datos = cuerpo === undefined ? undefined : Buffer.from(JSON.stringify(cuerpo));
  const esperada = normalizarHuella(d.huellaSha256);
  if (esperada.length !== 64) return Promise.reject(new ErrorTransporte("CERTIFICADO", "El dispositivo no tiene una huella SHA-256 de certificado válida configurada.", false));
  const redes = d.redesPermitidas?.length ? d.redesPermitidas : null;
  if (redes && net.isIP(d.host) && !enRedes(d.host, redes)) {
    return Promise.reject(new ErrorTransporte("DESTINO_NO_PERMITIDO", `El destino ${d.host} está fuera de las redes permitidas.`, false));
  }
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    let enviada = false;
    let reutilizada = false;
    const req = https.request(
      {
        host: d.host,
        port: d.puerto,
        method: metodo,
        path: ruta,
        headers: {
          Accept: "application/json",
          ...(datos ? { "Content-Type": "application/json", "Content-Length": String(datos.length) } : {}),
          ...cabeceras,
        },
        agent: agenteDe(d, esperada),
        ...(redes && !net.isIP(d.host) ? { lookup: buscarEnRedes(redes) } : {}),
        timeout: tiempoMs,
      },
      (res) => {
        const trozos: Buffer[] = [];
        let tam = 0;
        res.on("data", (c: Buffer) => {
          tam += c.length;
          if (tam > TAM_MAX) req.destroy(new ErrorTransporte("RESPUESTA_NO_VALIDA", "Respuesta del router demasiado grande.", true));
          else trozos.push(c);
        });
        res.on("end", () => {
          let json: unknown = null;
          try {
            json = JSON.parse(Buffer.concat(trozos).toString("utf8") || "null");
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, json, duracionMs: Date.now() - t0, reutilizada });
        });
      }
    );
    req.on("socket", (s) => {
      // Una conexión reutilizada ya está verificada: la petición sale al escribirla.
      reutilizada = req.reusedSocket;
      if (reutilizada) enviada = true;
      else s.once("secureConnect", () => (enviada = true));
    });
    req.on("timeout", () => req.destroy(new ErrorTransporte("SIN_RESPUESTA", `El router no contesta en ${tiempoMs} ms.`, enviada)));
    req.on("error", (e: NodeJS.ErrnoException) => {
      if (e instanceof ErrorTransporte) return reject(e);
      if (e instanceof DestinoNoPermitido || e.code === "DESTINO_NO_PERMITIDO") return reject(new ErrorTransporte("DESTINO_NO_PERMITIDO", e.message, false));
      if (ES_TLS.test(`${e.code ?? ""} ${e.message}`)) return reject(new ErrorTransporte("CERTIFICADO", explicarCertificado(e), false));
      reject(new ErrorTransporte(enviada ? "SIN_RESPUESTA" : "SIN_CONEXION", enviada ? "Se perdió la conexión con el router." : `No se llega al router (${e.code ?? "error de red"}).`, enviada));
    });
    if (datos) req.write(datos);
    req.end();
  });
}
