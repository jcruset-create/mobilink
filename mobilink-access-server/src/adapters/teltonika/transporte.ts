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
 * Nunca se usa `NODE_TLS_REJECT_UNAUTHORIZED=0`.
 */

import https from "node:https";
import type { PeerCertificate } from "node:tls";

export type DestinoTls = {
  host: string;
  puerto: number;
  /** Certificado del router (PEM). */
  certificadoPem: string;
  /** Huella SHA-256 del certificado, «AB:CD:…» (como la enseña el navegador). */
  huellaSha256: string;
};

export type Respuesta = { status: number; json: unknown };

/** Error de red con un código estable (no el texto del equipo). */
export type CodigoTransporte = "SIN_CONEXION" | "SIN_RESPUESTA" | "CERTIFICADO" | "RESPUESTA_NO_VALIDA";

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

export function peticion(d: DestinoTls, metodo: "GET" | "POST", ruta: string, cuerpo: unknown, cabeceras: Record<string, string>, tiempoMs: number): Promise<Respuesta> {
  const datos = cuerpo === undefined ? undefined : Buffer.from(JSON.stringify(cuerpo));
  const esperada = normalizarHuella(d.huellaSha256);
  if (esperada.length !== 64) return Promise.reject(new ErrorTransporte("CERTIFICADO", "El dispositivo no tiene una huella SHA-256 de certificado válida configurada.", false));
  return new Promise((resolve, reject) => {
    let enviada = false;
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
        ca: d.certificadoPem,
        rejectUnauthorized: true,
        // La IP de la VPN no está en el certificado: la identidad es la huella.
        checkServerIdentity: (_host: string, cert: PeerCertificate) => {
          if (normalizarHuella(cert.fingerprint256 ?? "") !== esperada) {
            return new Error("La huella del certificado del router no coincide con la fijada");
          }
          return undefined;
        },
        timeout: tiempoMs,
        // Sin reutilizar conexiones: cada orden, su conexión verificada.
        agent: false,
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
          resolve({ status: res.statusCode ?? 0, json });
        });
      }
    );
    req.on("socket", (s) => s.once("secureConnect", () => (enviada = true)));
    req.on("timeout", () => req.destroy(new ErrorTransporte("SIN_RESPUESTA", `El router no contesta en ${tiempoMs} ms.`, enviada)));
    req.on("error", (e: NodeJS.ErrnoException) => {
      if (e instanceof ErrorTransporte) return reject(e);
      const tls = /certificate|self.signed|huella|fingerprint|CERT_|unable to verify/i.test(`${e.code ?? ""} ${e.message}`);
      if (tls) return reject(new ErrorTransporte("CERTIFICADO", "El certificado del router no es el fijado: conexión cortada sin enviar nada.", false));
      reject(new ErrorTransporte(enviada ? "SIN_RESPUESTA" : "SIN_CONEXION", enviada ? "Se perdió la conexión con el router." : `No se llega al router (${e.code ?? "error de red"}).`, enviada));
    });
    if (datos) req.write(datos);
    req.end();
  });
}
