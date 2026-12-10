/**
 * Clasificación de fallos por CAPAS (INC-02 e INC-03).
 *
 *   Mobilink (Render) → Cloudflare Access → Cloudflare Tunnel → pasarela
 *   (VPS, 127.0.0.1:8787) → firma HMAC → registro de la pasarela → VPN RMS →
 *   router (resolución, TLS, autenticación y API de RutOS) → salida DOUT1
 *
 * Reglas:
 *   · se decide con estados HTTP y CÓDIGOS estables, nunca comparando textos;
 *   · una respuesta sólo es «de la pasarela» si trae su JSON (`ok` booleano).
 *     Una página de Cloudflare (HTML) nunca se toma por la pasarela, así que
 *     un 404 o un «sin dispositivos» de Cloudflare NUNCA se convierte en «la
 *     pasarela no tiene ese dispositivo» (INC-03);
 *   · cada diagnóstico dice si la causa es SEGURA («confirmada») o sólo
 *     PROBABLE: con el túnel arriba y la pasarela parada, Cloudflare contesta
 *     502 y lo único seguro es que no contestó el servicio del VPS (INC-02).
 */

import type { CapaFallo, CodigoFallo, Diagnostico, Entrega } from "./types.ts";

export type Clasificacion = { code: CodigoFallo; diagnosis: Diagnostico; delivery: Entrega; message: string };

const d = (capa: CapaFallo, certeza: Diagnostico["certeza"], codigo: string): Diagnostico => ({ capa, certeza, codigo });

/** ¿Es el JSON de la propia pasarela? (todas sus respuestas llevan `ok` booleano). */
export function esDeLaPasarela(j: Record<string, unknown>): boolean {
  return typeof j.ok === "boolean";
}

/** Errores de red de Node antes de mandar nada (la orden NO salió). */
const DNS = new Set(["ENOTFOUND", "EAI_AGAIN"]);
const SIN_RUTA = new Set(["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
const TLS = new Set([
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

export function codigoDeRed(e: unknown): string | null {
  const causa = (e as { cause?: { code?: unknown; cause?: { code?: unknown } } })?.cause;
  const c = causa?.code ?? causa?.cause?.code;
  return typeof c === "string" ? c : null;
}

/** Excepción de `fetch` hacia la pasarela. */
export function clasificarErrorDeRed(e: unknown): Clasificacion {
  const c = codigoDeRed(e);
  if (c && DNS.has(c)) {
    return { code: "OFFLINE", delivery: "no_enviada", diagnosis: d("config_mobilink", "probable", "DNS_PASARELA"), message: "No se resuelve el nombre de la pasarela (DNS o ACCESS_GATEWAY_URL). La orden no salió." };
  }
  if (c && SIN_RUTA.has(c)) {
    return { code: "OFFLINE", delivery: "no_enviada", diagnosis: d("pasarela", "probable", "SIN_CONEXION_PASARELA"), message: "No se llega a la pasarela de accesos. La orden no salió." };
  }
  if (c && TLS.has(c)) {
    return { code: "OFFLINE", delivery: "no_enviada", diagnosis: d("pasarela", "confirmada", "TLS_PASARELA"), message: "El certificado de la pasarela no es válido: se cortó antes de mandar nada." };
  }
  if ((e as Error)?.name === "TimeoutError") {
    return { code: "TIMEOUT", delivery: "desconocida", diagnosis: d("tiempo_agotado", "confirmada", "TIEMPO_PASARELA"), message: "La pasarela de accesos no contesta a tiempo: no se sabe si la orden llegó." };
  }
  return { code: "TIMEOUT", delivery: "desconocida", diagnosis: d("apertura_incierta", "probable", "CONEXION_CORTADA"), message: "Se cortó la conexión con la pasarela: no se sabe si la orden llegó." };
}

/**
 * Respuesta HTTP que NO es de la pasarela (Cloudflare u otro proxy delante).
 * Devuelve null si no hay nada que decir (la trata quien llama).
 */
export function clasificarRespuestaAjena(status: number): Clasificacion {
  // Cloudflare Access corta ANTES de llegar al túnel: no salió nada.
  if (status === 302 || status === 301 || status === 303 || status === 307) {
    return { code: "AUTH_FAILED", delivery: "no_enviada", diagnosis: d("cloudflare_access", "confirmada", "CF_ACCESS_REDIRECCION"), message: "Cloudflare Access redirige al inicio de sesión: el token de servicio falta o no vale. La orden no salió." };
  }
  if (status === 401 || status === 403) {
    return { code: "AUTH_FAILED", delivery: "no_enviada", diagnosis: d("cloudflare_access", "probable", "CF_ACCESS_DENEGADO"), message: "Cloudflare Access rechazó al servidor (revisa el token de servicio). La orden no salió." };
  }
  // 530 (con error 1033): el túnel no está conectado. Cloudflare no llegó al VPS.
  if (status === 530) {
    return { code: "OFFLINE", delivery: "no_enviada", diagnosis: d("cloudflare_tunnel", "confirmada", "CF_TUNEL_DESCONECTADO"), message: "El túnel de Cloudflare no está conectado (cloudflared parado o sin red en el VPS). La orden no salió." };
  }
  // 502 con el túnel conectado: cloudflared no pudo hablar con 127.0.0.1:8787.
  // Lo más probable, el servicio de la pasarela parado. No dice nada del router.
  if (status === 502) {
    return { code: "OFFLINE", delivery: "desconocida", diagnosis: d("pasarela", "probable", "PASARELA_NO_CONTESTA"), message: "El túnel funciona pero la pasarela del VPS no contesta (probablemente el servicio está parado). No es el router." };
  }
  if (status === 521 || status === 522 || status === 523) {
    return { code: "OFFLINE", delivery: "no_enviada", diagnosis: d("pasarela", "probable", "ORIGEN_INALCANZABLE"), message: "Cloudflare no alcanza el origen de la pasarela. La orden no salió." };
  }
  if (status === 504 || status === 524) {
    return { code: "TIMEOUT", delivery: "desconocida", diagnosis: d("tiempo_agotado", "probable", "PROXY_TIEMPO"), message: "El proxy delante de la pasarela agotó el tiempo: no se sabe si la orden llegó." };
  }
  if (status === 404) {
    return { code: "ERROR", delivery: "no_enviada", diagnosis: d("config_mobilink", "probable", "RUTA_NO_ENCONTRADA"), message: "Contestó un 404 que NO es de la pasarela (¿ACCESS_GATEWAY_URL apunta a otro sitio?). No se ha consultado su registro." };
  }
  return { code: "TIMEOUT", delivery: "desconocida", diagnosis: d("desconocida", "probable", `HTTP_${status}`), message: `Respuesta inesperada (${status}) entre Mobilink y la pasarela: no se sabe si la orden llegó.` };
}

/** Códigos que la pasarela devuelve del router (transporte.ts y rut241.ts del VPS) → capa. */
const CAPA_ROUTER: Record<string, { capa: CapaFallo; certeza: Diagnostico["certeza"] }> = {
  SIN_CONEXION: { capa: "vpn_rms", certeza: "probable" },
  SIN_RESPUESTA: { capa: "tiempo_agotado", certeza: "probable" },
  CERTIFICADO: { capa: "tls_router", certeza: "confirmada" },
  HUELLA_DISTINTA: { capa: "tls_router", certeza: "confirmada" },
  DESTINO_NO_PERMITIDO: { capa: "resolucion_router", certeza: "confirmada" },
  AUTENTICACION: { capa: "auth_rutos", certeza: "confirmada" },
  HTTP: { capa: "api_rutos", certeza: "confirmada" },
  RESPUESTA_NO_VALIDA: { capa: "api_rutos", certeza: "confirmada" },
  UCI: { capa: "api_rutos", certeza: "confirmada" },
  GRUPO_NO_COINCIDE: { capa: "api_rutos", certeza: "confirmada" },
  CONFIGURACION: { capa: "registro_pasarela", certeza: "confirmada" },
  SIN_CONFIRMAR: { capa: "estado_salida", certeza: "confirmada" },
  INTERRUMPIDA: { capa: "apertura_incierta", certeza: "confirmada" },
  EN_LABORATORIO: { capa: "registro_pasarela", certeza: "confirmada" },
  NO_EXISTE: { capa: "registro_pasarela", certeza: "confirmada" },
  FIRMA_NO_VALIDA: { capa: "firma_hmac", certeza: "confirmada" },
};

/** Diagnóstico de un código que viene en el JSON de la pasarela. */
export function diagnosticoDeCodigo(codigo: unknown, porDefecto: CapaFallo = "desconocida"): Diagnostico {
  const c = typeof codigo === "string" && /^[A-Z0-9_]{2,40}$/.test(codigo) ? codigo : "SIN_CODIGO";
  const m = CAPA_ROUTER[c];
  return m ? d(m.capa, m.certeza, c) : d(porDefecto, "probable", c);
}

/** Texto para el panel: «Capa · confirmada/probable · código». */
export function resumenDiagnostico(x: Diagnostico | undefined | null): string {
  return x ? `${x.capa} · ${x.certeza} · ${x.codigo}` : "";
}
